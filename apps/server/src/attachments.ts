import JSZip from "jszip";
import mammoth from "mammoth";
import { Readable } from "node:stream";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Attachment } from "@prompt-improver/core";

const TEXT_EXTENSIONS = ["txt", "md", "csv", "json", "xml", "html", "css", "js", "jsx", "ts", "tsx", "py", "java", "cs", "cpp", "c", "h", "go", "rs", "sql", "yaml", "yml", "log"];
const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" } as const;
const MAX_TEXT = 60_000;

/** Public upload policy, mirrored by the browser through /api/config. */
export const ATTACHMENT_LIMITS = {
  maxFiles: 5,
  maxFileBytes: 5 * 1024 * 1024,
  maxTotalBytes: 15 * 1024 * 1024,
  extensions: [...TEXT_EXTENSIONS, ...Object.keys(IMAGE_TYPES), "pdf", "docx", "pptx"],
};

/** Expected upload failures are client errors, never success-shaped empty context. */
export class AttachmentError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** Check image magic bytes instead of trusting a browser-supplied MIME type alone. */
function matchesImage(bytes: Buffer, type: string): boolean {
  if (type === "image/png") return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (type === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
}

/** Open an Office (ZIP) file, bounding entry count and actual expanded size before anything is parsed. */
async function loadBoundedZip(bytes: Buffer, label: string): Promise<JSZip> {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  if (entries.length > 1000) throw new AttachmentError(`${label} has too many archive entries.`, 422);
  let expanded = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    // JSZip exposes a legacy stream without an async iterator; wrap it with Node's bounded reader.
    const stream = new Readable().wrap(entry.nodeStream());
    try {
      for await (const chunk of stream) {
        expanded += Buffer.byteLength(chunk);
        if (expanded > 20 * 1024 * 1024) throw new AttachmentError(`${label} expanded contents exceed 20 MB.`, 422);
      }
    } finally {
      stream.destroy();
    }
  }
  return zip;
}

/** Bound actual expanded ZIP data before Mammoth inflates a DOCX into memory. */
async function extractDocx(bytes: Buffer): Promise<string> {
  await loadBoundedZip(bytes, "DOCX");
  const result = await mammoth.extractRawText({ buffer: bytes });
  return result.value;
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] !== "#") return XML_ENTITIES[code.toLowerCase()] ?? match;
    const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
  });
}

/** Text of DrawingML paragraphs (<a:p>) in an XML fragment, one line per paragraph. */
function drawingText(xml: string): string {
  const paragraphs = xml.match(/<a:p[\s>][\s\S]*?<\/a:p>/g) ?? [];
  return paragraphs
    .map((p) => (p.match(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>/g) ?? [])
      .map((run) => (run.startsWith("<a:br") ? "\n" : decodeXml(run.replace(/^<a:t(?:\s[^>]*)?>|<\/a:t>$/g, ""))))
      .join(""))
    .filter((line) => line.trim())
    .join("\n");
}

/** Slide text and speaker notes from a PPTX, in slide order. No macros, media or embedded objects are read. */
async function extractPptx(bytes: Buffer): Promise<string> {
  const zip = await loadBoundedZip(bytes, "PPTX");
  const slides = Object.keys(zip.files)
    .map((path) => ({ path, n: Number(path.match(/^ppt\/slides\/slide(\d+)\.xml$/)?.[1]) }))
    .filter((s) => Number.isInteger(s.n) && s.n > 0)
    .sort((a, b) => a.n - b.n);
  if (!slides.length) throw new AttachmentError("PPTX has no slides.", 422);
  if (slides.length > 300) throw new AttachmentError("PPTX exceeds the 300-slide limit.", 422);
  const parts: string[] = [];
  for (const [i, slide] of slides.entries()) {
    const body = drawingText(await zip.file(slide.path)!.async("string"));
    // Speaker notes are linked from the slide's relationships file; only the notes body is kept (not slide number or header placeholders).
    let notes = "";
    const rels = await zip.file(`ppt/slides/_rels/slide${slide.n}.xml.rels`)?.async("string");
    const target = rels?.match(/Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/)?.[1];
    const notesXml = target ? await zip.file(`ppt/notesSlides/${target}`)?.async("string") : undefined;
    if (notesXml) {
      notes = (notesXml.match(/<p:sp>[\s\S]*?<\/p:sp>/g) ?? [])
        .filter((shape) => /<p:ph\b[^>]*type="body"/.test(shape))
        .map(drawingText)
        .filter(Boolean)
        .join("\n");
    }
    if (!body && !notes) continue;
    parts.push(`Slide ${i + 1}${body ? `\n${body}` : ""}${notes ? `\nSpeaker notes:\n${notes}` : ""}`);
    if (parts.join("\n\n").length > MAX_TEXT) throw new AttachmentError("Attachments exceed 60,000 extracted characters.", 422);
  }
  return parts.join("\n\n");
}

/** Extract PDF page text only: no scripts, embedded files, font rendering or OCR. */
async function extractPdf(bytes: Buffer): Promise<string> {
  const task = getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 50) throw new AttachmentError("PDF exceeds the 50-page limit.", 422);
    let text = "";
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      text += content.items.map((item) => "str" in item ? `${item.str}${item.hasEOL ? "\n" : " "}` : "").join("") + "\n";
      page.cleanup();
      if (text.length > MAX_TEXT) throw new AttachmentError("Attachments exceed 60,000 extracted characters.", 422);
    }
    return text;
  } finally {
    await task.destroy();
  }
}

/** Validate every upload before extraction; never write files or include their contents in errors. */
export async function processAttachments(raw: unknown): Promise<Attachment[]> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new AttachmentError("attachments must be an array.");
  if (raw.length > ATTACHMENT_LIMITS.maxFiles) throw new AttachmentError("Attach at most 5 files.");
  let total = 0;
  const files = raw.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || !("name" in entry) || !("data" in entry) || !("mediaType" in entry) ||
      typeof entry.name !== "string" || typeof entry.data !== "string" || typeof entry.mediaType !== "string") {
      throw new AttachmentError("Each attachment needs name, mediaType and base64 data strings.");
    }
    const { name, mediaType, data } = entry;
    if (!name.trim() || name.length > 200 || /[\\/\x00-\x1f\x7f]/.test(name)) {
      throw new AttachmentError("Attachment names must be plain filenames up to 200 characters.");
    }
    const extension = name.split(".").pop()?.toLowerCase() ?? "";
    if (extension === "ppt") throw new AttachmentError("Old .ppt files can't be read. Open the file in PowerPoint or Keynote, save it as .pptx, and attach that.");
    if (!ATTACHMENT_LIMITS.extensions.includes(extension)) throw new AttachmentError(`Unsupported attachment format: ${extension}.`);
    if (data.length > 4 * Math.ceil(ATTACHMENT_LIMITS.maxFileBytes / 3)) throw new AttachmentError("Each file must be at most 5 MB.", 413);
    if (!data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      throw new AttachmentError("Attachment data must be valid base64.");
    }
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data) throw new AttachmentError("Attachment data must be canonical base64.");
    if (bytes.length > ATTACHMENT_LIMITS.maxFileBytes) throw new AttachmentError("Each file must be at most 5 MB.", 413);
    total += bytes.length;
    if (total > ATTACHMENT_LIMITS.maxTotalBytes) throw new AttachmentError("Attachments must total at most 15 MB.", 413);
    return { name, extension, mediaType, bytes };
  });
  const attachments: Attachment[] = [];
  let characters = 0;
  for (const { name, extension, mediaType, bytes } of files) {
    const imageType = Object.entries(IMAGE_TYPES).find(([key]) => key === extension)?.[1];
    if (imageType) {
      if (mediaType !== imageType) throw new AttachmentError("Image MIME type does not match the filename.");
      if (!matchesImage(bytes, imageType)) throw new AttachmentError("Image contents do not match the file type.");
      attachments.push({ kind: "image", name, mediaType: imageType, data: bytes.toString("base64") });
      continue;
    }
    let text: string;
    try {
      if (extension === "pdf") {
        if (bytes.toString("ascii", 0, 5) !== "%PDF-") throw new AttachmentError("PDF contents do not match the file type.");
        text = await extractPdf(bytes);
      } else if (extension === "docx") {
        text = await extractDocx(bytes);
      } else if (extension === "pptx") {
        text = await extractPptx(bytes);
      } else {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw new AttachmentError("Text files must contain readable UTF-8 text.");
      }
    } catch (error) {
      if (error instanceof AttachmentError) throw error;
      throw new AttachmentError(`Could not read ${extension.toUpperCase()} attachment. Use a valid, unencrypted ${["pdf", "docx", "pptx"].includes(extension) ? "document" : "UTF-8 text file"}.`, 422);
    }
    if (!text.trim()) throw new AttachmentError("Attachment has no readable text. For scanned documents, attach screenshots or supply OCR text.", 422);
    characters += text.length;
    if (characters > MAX_TEXT) throw new AttachmentError("Attachments exceed 60,000 extracted characters. Attach a smaller excerpt.", 422);
    attachments.push({ kind: "text", name, text });
  }
  return attachments;
}
