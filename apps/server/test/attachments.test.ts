import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";
import { processAttachments } from "../src/attachments.js";

const file = (name: string, text: string | Buffer, mediaType = "text/plain") => ({
  name, mediaType, data: Buffer.from(text).toString("base64"),
});

test("text, code and image files are decoded and validated without altering their content", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  assert.deepEqual(await processAttachments([
    file("notes.md", "# Requirements\nUse SSO"), file("main.ts", "const value = 1;"),
    file("screen.png", png, "image/png"),
  ]), [
    { kind: "text", name: "notes.md", text: "# Requirements\nUse SSO" },
    { kind: "text", name: "main.ts", text: "const value = 1;" },
    { kind: "image", name: "screen.png", mediaType: "image/png", data: png.toString("base64") },
  ]);
  assert.deepEqual(await processAttachments(undefined), []);
  const boundary = await processAttachments([file("boundary.txt", "a".repeat(60_000))]);
  assert.equal(boundary[0].kind === "text" ? boundary[0].text.length : 0, 60_000);
});

test("invalid uploads and extraction limits fail explicitly", async () => {
  for (const [uploads, message] of [
    [{}, /array/],
    [Array.from({ length: 6 }, () => file("a.txt", "a")), /5 files/],
    [[file("run.exe", "bad")], /Unsupported/],
    [[{ ...file("a.txt", "a"), data: "!!" }], /base64/],
    [[file("fake.png", "not an image", "image/png")], /contents/],
    [[file("a.png", "bad", "text/plain")], /type/],
    [[file("empty.txt", "  ")], /no readable text/i],
    [[file("binary.txt", Buffer.from([0xff, 0x00]))], /UTF-8/],
    [[file("long.txt", "a".repeat(60_001))], /60,000/],
    [[file("first.txt", "a".repeat(30_001)), file("second.txt", "b".repeat(30_000))], /60,000/],
    [[file("large.txt", Buffer.alloc(5 * 1024 * 1024 + 1, 97))], /5 MB/],
    [Array.from({ length: 4 }, () => file("a.txt", Buffer.alloc(4 * 1024 * 1024, 97))), /15 MB/],
  ] as const) {
    await assert.rejects(processAttachments(uploads), message);
  }
});

test("DOCX extracts paragraphs as text and rejects archive expansion bombs", async () => {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Use single sign-on</w:t></w:r></w:p></w:body></w:document>');
  const result = await processAttachments([file("spec.docx", await zip.generateAsync({ type: "nodebuffer" }))]);
  assert.equal(result[0].kind, "text");
  assert.match(result[0].kind === "text" ? result[0].text : "", /Use single sign-on/);
  zip.file("huge.txt", "x".repeat(21 * 1024 * 1024));
  await assert.rejects(processAttachments([file("bomb.docx", await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }))]), /expanded/);
});

test("PPTX extracts slide text and speaker notes in slide order; old PPT asks for PPTX", async () => {
  const a = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const slide = (...paras: string[]) => `<p:sld ${a}><p:cSld><p:spTree><p:sp><p:txBody>${paras.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const zip = new JSZip();
  zip.file("ppt/slides/slide10.xml", slide("Rollout plan"));
  zip.file("ppt/slides/slide2.xml", slide("Goals &amp; scope", "Ship SSO by Q3"));
  zip.file("ppt/slides/_rels/slide2.xml.rels", '<Relationships><Relationship Id="rId2" Target="../notesSlides/notesSlide1.xml"/></Relationships>');
  zip.file("ppt/notesSlides/notesSlide1.xml", `<p:notes ${a}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>2</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Mention the pilot team</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`);
  const result = await processAttachments([file("deck.pptx", await zip.generateAsync({ type: "nodebuffer" }))]);
  assert.deepEqual(result, [{ kind: "text", name: "deck.pptx", text: "Slide 1\nGoals & scope\nShip SSO by Q3\nSpeaker notes:\nMention the pilot team\n\nSlide 2\nRollout plan" }]);
  const empty = new JSZip();
  empty.file("ppt/presentation.xml", "<p:presentation/>");
  await assert.rejects(processAttachments([file("empty.pptx", await empty.generateAsync({ type: "nodebuffer" }))]), /no slides/);
  await assert.rejects(processAttachments([file("broken.pptx", "not a zip")]), /Could not read PPTX/);
  await assert.rejects(processAttachments([file("old.ppt", "binary")]), /save it as \.pptx/);
  zip.file("huge.txt", "x".repeat(21 * 1024 * 1024));
  await assert.rejects(processAttachments([file("bomb.pptx", await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }))]), /expanded/);
});

test("PDF extracts actual page text and rejects corrupt documents", async () => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length 49 >>\nstream\nBT /F1 12 Tf 10 100 Td (Attachment evidence) Tj ET\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  const result = await processAttachments([file("spec.pdf", pdf)]);
  assert.match(result[0].kind === "text" ? result[0].text : "", /Attachment evidence/);
  await assert.rejects(processAttachments([file("broken.pdf", "%PDF-1.4\nbroken")]), /Could not read/);
});
