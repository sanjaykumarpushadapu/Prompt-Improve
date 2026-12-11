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
  extensions: [...TEXT_EXTENSIONS, ...Object.keys(IMAGE_TYPES), "pdf", "docx"],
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

/** Bound actual expanded ZIP data before Mammoth inflates a DOCX into memory. */
async function extractDocx(bytes: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  if (entries.length > 1000) throw new AttachmentError("DOCX has too many archive entries.", 422);
  let expanded = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    // JSZip exposes a legacy stream without an async iterator; wrap it with Node's bounded reader.
    const stream = new Readable().wrap(entry.nodeStream());
    try {
      for await (const chunk of stream) {
        expanded += Buffer.byteLength(chunk);
        if (expanded > 20 * 1024 * 1024) throw new AttachmentError("DOCX expanded contents exceed 20 MB.", 422);
      }
    } finally {
      stream.destroy();
    }
  }
  const result = await mammoth.extractRawText({ buffer: bytes });
  return result.value;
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
      } else {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw new AttachmentError("Text files must contain readable UTF-8 text.");
      }
    } catch (error) {
      if (error instanceof AttachmentError) throw error;
      throw new AttachmentError(`Could not read ${extension.toUpperCase()} attachment. Use a valid, unencrypted ${extension === "pdf" || extension === "docx" ? "document" : "UTF-8 text file"}.`, 422);
    }
    if (!text.trim()) throw new AttachmentError("Attachment has no readable text. For scanned documents, attach screenshots or supply OCR text.", 422);
    characters += text.length;
    if (characters > MAX_TEXT) throw new AttachmentError("Attachments exceed 60,000 extracted characters. Attach a smaller excerpt.", 422);
    attachments.push({ kind: "text", name, text });
  }
  return attachments;
}
