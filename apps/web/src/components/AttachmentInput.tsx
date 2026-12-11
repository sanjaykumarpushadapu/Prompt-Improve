import { useRef, useState } from "react";
import type { Config } from "../api";
import { Alert, Button } from "./ui";

/** In-memory file picker with equivalent drop, paste and keyboard paths; validation is repeated server-side. */
export function AttachmentInput({ files, policy, disabled, onChange }: {
  files: File[];
  policy?: Config["attachments"];
  disabled: boolean;
  onChange: (files: File[]) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");

  /** Reject an invalid batch as a whole so no file is silently omitted from the user's context. */
  function addFiles(incoming: File[]) {
    if (disabled || !policy || !incoming.length) return;
    setError("");
    const next = [...files, ...incoming];
    if (next.length > policy.maxFiles) return setError("Attach at most 5 files.");
    if (next.some((file) => file.size > policy.maxFileBytes)) return setError("Each file must be at most 5 MB.");
    if (next.reduce((sum, file) => sum + file.size, 0) > policy.maxTotalBytes) return setError("Attachments must total at most 15 MB.");
    for (const file of incoming) {
      const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
      if (!policy.extensions.includes(extension)) return setError("Unsupported file. Choose PNG, JPEG, WebP, PDF, DOCX, or a supported text/code file.");
      if (!file.size) return setError("Empty files cannot be attached.");
      if (["png", "jpg", "jpeg", "webp"].includes(extension) && !policy.supportsImages) {
        return setError("This provider does not support image attachments. Switch to an HTTP provider with a vision-capable model.");
      }
    }
    onChange(next);
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        role="group"
        aria-label="Attachments: drop files or paste screenshots"
        aria-describedby="attachment-help"
        tabIndex={disabled ? -1 : 0}
        onDragOver={(event) => { event.preventDefault(); }}
        onDrop={(event) => { event.preventDefault(); addFiles(Array.from(event.dataTransfer.files)); }}
        onPaste={(event) => {
          if (event.clipboardData.files.length) {
            event.preventDefault();
            addFiles(Array.from(event.clipboardData.files));
          }
        }}
        className="rounded-lg border border-dashed border-zinc-400 p-3 focus-visible:outline-2 focus-visible:outline-accent-500 dark:border-zinc-600"
      >
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={disabled || !policy} onClick={() => picker.current?.click()}>Attach files</Button>
          <span className="text-sm text-zinc-600 dark:text-zinc-400">Drop files or paste screenshots here</span>
        </div>
        <input
          ref={picker}
          type="file"
          multiple
          aria-label="Choose attachments"
          className="hidden"
          disabled={disabled || !policy}
          accept={policy?.extensions.map((extension) => `.${extension}`).join(",")}
          onChange={(event) => {
            addFiles(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
        <p id="attachment-help" className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
          PNG, JPEG, WebP, PDF, DOCX, text/code. Up to 5 files, 5 MB each, 15 MB total.
          {" "}Attachments apply to Improve prompt; Rephrase is text-only. Files are sent to the configured model provider.
          {" "}Images require a vision-capable model.
          {" "}Do not attach secrets. Original files are not saved; generated prompts may contain extracted facts.
        </p>
        {policy && !policy.supportsImages && (
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">This provider supports document text only, not screenshots.</p>
        )}
        {files.length > 0 && (
          <ul aria-label="Attached files" className="mt-3 flex flex-col gap-1">
            {files.map((file, index) => (
              <li key={`${index}-${file.name}`} className="flex min-w-0 items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 break-all">{file.name} <span className="text-zinc-500 dark:text-zinc-400">({Math.ceil(file.size / 1024)} KB)</span></span>
                <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Remove ${file.name}`} onClick={() => {
                  setError("");
                  onChange(files.filter((_, position) => position !== index));
                }}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
