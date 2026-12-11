import { useMemo } from "react";
import type { RephraseChange, RephraseResult } from "../api";
import { wordDiff, type DiffPart } from "../diff";
import { Button, Card } from "./ui";

const TYPE_STYLE: Record<RephraseChange["type"], string> = {
  spelling: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30",
  grammar: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-500/30",
  rephrase: "bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-500/30",
};

/** One side of the comparison; changed parts are struck through (removed) or highlighted (added). */
function DiffPane({ label, parts, kind }: { label: string; parts: DiffPart[]; kind: "removed" | "added" }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-semibold text-zinc-700 dark:text-zinc-300">{label}</h3>
      <div className="min-h-32 flex-1 whitespace-pre-wrap break-words rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-sm leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
        {parts.map((p, i) =>
          !p.changed ? (
            <span key={i}>{p.text}</span>
          ) : kind === "removed" ? (
            <del key={i} className="rounded bg-red-100 text-red-800 decoration-red-500 dark:bg-red-500/15 dark:text-red-300 dark:decoration-red-400">{p.text}</del>
          ) : (
            <ins key={i} className="rounded bg-emerald-100 text-emerald-900 no-underline dark:bg-emerald-500/15 dark:text-emerald-300">{p.text}</ins>
          ),
        )}
      </div>
    </div>
  );
}

export function RephraseCard({ result, copied, onCopy, onUse, onReset }: {
  result: RephraseResult;
  copied: string;
  onCopy: (text: string, key: string) => void;
  onUse: (text: string) => void;
  onReset: () => void;
}) {
  const diff = useMemo(() => wordDiff(result.original_text, result.corrected_text), [result]);
  const { spelling_errors, grammar_issues } = result.metadata;
  const rephrased = result.changes.filter((c) => c.type === "rephrase").length;
  // The copied JSON follows the documented contract, without the server's run id.
  const json = JSON.stringify(
    { original_text: result.original_text, corrected_text: result.corrected_text, changes: result.changes, metadata: result.metadata },
    null,
    2,
  );

  return (
    <Card
      title="Rephrased text"
      actions={
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-zinc-600 dark:text-zinc-400">
            {spelling_errors.length} spelling · {grammar_issues.length} grammar{rephrased > 0 && ` · ${rephrased} rephrased`}
          </span>
          <Button variant="primary" onClick={() => onCopy(result.corrected_text, "rephrase-text")}>
            {copied === "rephrase-text" ? "Copied" : "Copy rephrased text"}
          </Button>
        </div>
      }
    >
      {result.original_text === result.corrected_text ? (
        <p className="whitespace-pre-wrap break-words text-sm">{result.corrected_text}</p>
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-4">
            <DiffPane label="Original" parts={diff.before} kind="removed" />
            <DiffPane label="Rephrased" parts={diff.after} kind="added" />
          </div>
          {result.changes.length > 0 && (
            <div className="mt-5">
              <h3 className="text-sm font-semibold text-zinc-700 dark:text-zinc-300">Changes ({result.changes.length})</h3>
              <ul className="mt-2 divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                {result.changes.map((c, i) => (
                  <li key={i} className="flex items-start gap-3 px-3 py-2 text-sm">
                    <span className={"mt-0.5 w-20 shrink-0 rounded-full py-0.5 text-center text-xs font-medium capitalize ring-1 ring-inset " + TYPE_STYLE[c.type]}>{c.type}</span>
                    <div className="min-w-0">
                      <p className="break-words">
                        <del className="text-red-700 decoration-red-500 dark:text-red-400 dark:decoration-red-400">{c.original}</del>
                        <span aria-hidden="true" className="mx-1.5 text-zinc-400 dark:text-zinc-500">→</span>
                        <span className="sr-only"> changed to </span>
                        <ins className="text-emerald-700 no-underline dark:text-emerald-400">{c.corrected}</ins>
                      </p>
                      {c.reason && <p className="text-[13px] text-zinc-500 dark:text-zinc-400">{c.reason}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button onClick={() => onCopy(json, "rephrase-json")}>{copied === "rephrase-json" ? "Copied" : "Copy JSON"}</Button>
        <Button variant="ghost" onClick={() => onUse(result.corrected_text)} title="Replace the text in the box above with the rephrased text">
          Use rephrased text
        </Button>
        <Button variant="ghost" onClick={onReset} className="ml-auto">New text</Button>
      </div>
      <span className="sr-only" aria-live="polite">{copied.startsWith("rephrase-") ? "Copied to clipboard" : ""}</span>
      <details className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <summary className="cursor-pointer text-sm font-medium text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white">View JSON</summary>
        <pre className="mt-3 max-h-80 overflow-auto rounded-lg border border-zinc-200 bg-zinc-50 p-3 font-mono text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">{json}</pre>
      </details>
    </Card>
  );
}
