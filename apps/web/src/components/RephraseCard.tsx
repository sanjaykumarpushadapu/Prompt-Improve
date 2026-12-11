import { useMemo, useState } from "react";
import type { RephraseChange, RephraseResult } from "../api";
import { wordDiff, type DiffPart } from "../lib/diff";
import { Button, Card, Elapsed } from "./ui";

/** Badge colours for each change type in the change list. */
const TYPE_STYLE: Record<RephraseChange["type"], string> = {
  spelling: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30",
  grammar: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-500/30",
  rephrase: "bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-500/30",
};

/** Same thresholds as ScoreBadge: green from 80, amber from 50, red below. */
function scoreTone(score: number): string {
  return score >= 80 ? "text-emerald-700 dark:text-emerald-400" : score >= 50 ? "text-amber-700 dark:text-amber-400" : "text-red-700 dark:text-red-400";
}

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

/**
 * Result card for the rephrase/proofread flow: quality score with an expandable breakdown,
 * side-by-side word diff, list of changes, and copy / reuse / reset actions.
 * Copy state is owned by the parent; `copied` holds the key of the last copied item.
 */
export function RephraseCard({ result, elapsedMs, copied, onCopy, onUse, onReset }: {
  result: RephraseResult;
  /** How long the rephrase request took, shown next to the title; null hides it. */
  elapsedMs: number | null;
  /** Key of the most recently copied item ("rephrase-text", "rephrase-json", ...) used to show "Copied". */
  copied: string;
  /** Copy `text` to the clipboard and remember `key` as the copied item. */
  onCopy: (text: string, key: string) => void;
  /** Put the rephrased text back into the editor. */
  onUse: (text: string) => void;
  /** Clear the result to start with new text. */
  onReset: () => void;
}) {
  // The LCS diff is O(n·m); memoize so it only reruns when the result changes, not on every toggle.
  const diff = useMemo(() => wordDiff(result.original_text, result.corrected_text), [result]);
  // Local UI state: whether the quality breakdown panel is open.
  const [showQuality, setShowQuality] = useState(false);
  const { quality } = result;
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
      title={<>Rephrased text<Elapsed ms={elapsedMs} /></>}
      actions={
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setShowQuality(!showQuality)}
            aria-expanded={showQuality}
            aria-controls="rephrase-quality-panel"
            className="inline-flex items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-sm text-zinc-700 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Rephrase quality
            <span className={"font-semibold tabular-nums " + scoreTone(quality.score)}>{quality.score}</span>
            <span aria-hidden="true" className="grid size-4 place-items-center rounded-full border border-current text-[10px] font-bold text-zinc-500 dark:text-zinc-400">i</span>
            <span className="sr-only">(out of 100, show details)</span>
          </button>
          <span className="text-sm text-zinc-600 dark:text-zinc-400">
            {spelling_errors.length} spelling · {grammar_issues.length} grammar{rephrased > 0 && ` · ${rephrased} rephrased`}
          </span>
          <Button variant="primary" onClick={() => onCopy(result.corrected_text, "rephrase-text")}>
            {copied === "rephrase-text" ? "Copied" : "Copy rephrased text"}
          </Button>
        </div>
      }
    >
      {/* Quality breakdown, toggled by the "Rephrase quality" button; kept in the DOM (hidden) for aria-controls. */}
      <div id="rephrase-quality-panel" hidden={!showQuality} className="mb-4 rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm dark:border-zinc-800 dark:bg-zinc-950">
        <p className="text-zinc-700 dark:text-zinc-300">
          A quick automatic check (0–100) of how well the rephrased text keeps the original. Overall <b>{quality.score}</b> = 40% meaning + 40% technical terms + 20% clarity. A high score means close to the original and easy to read, not guaranteed perfect.
        </p>
        <dl className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-x-6 gap-y-3">
          <div>
            <dt className="text-zinc-500 dark:text-zinc-400">Semantic similarity</dt>
            <dd className="font-semibold tabular-nums text-zinc-800 dark:text-zinc-200">{quality.semanticSimilarity}% <span className="font-normal text-zinc-500 dark:text-zinc-400">(word cosine similarity)</span></dd>
          </div>
          <div>
            <dt className="text-zinc-500 dark:text-zinc-400">Technical fidelity</dt>
            <dd className="font-semibold tabular-nums text-zinc-800 dark:text-zinc-200">
              {quality.technicalFidelity}%{" "}
              <span className="font-normal text-zinc-500 dark:text-zinc-400">
                ({quality.termsChecked ? `${quality.termsChecked - quality.missingTerms.length} of ${quality.termsChecked} terms kept exactly` : "no technical terms found"})
              </span>
            </dd>
          </div>
          <div>
            <dt className="text-zinc-500 dark:text-zinc-400">Clarity</dt>
            <dd className="font-semibold tabular-nums text-zinc-800 dark:text-zinc-200">
              {quality.clarity.before}/5 <span aria-hidden="true" className="text-zinc-400">→</span><span className="sr-only"> to </span> {quality.clarity.after}/5{" "}
              <span className="font-normal text-zinc-500 dark:text-zinc-400">(Flesch reading ease {quality.readingEase.before} → {quality.readingEase.after})</span>
            </dd>
          </div>
        </dl>
        {/* List terms that were not kept exactly; very long terms are truncated to 60 chars. */}
        {quality.missingTerms.length > 0 && (
          <p className="mt-3 break-words text-amber-800 dark:text-amber-300">
            Changed or missing terms: {quality.missingTerms.map((t, i) => (
              <span key={i}>{i > 0 && ", "}<code className="rounded bg-amber-100 px-1 font-mono text-xs dark:bg-amber-500/15">{t.length > 60 ? t.slice(0, 60) + "…" : t}</code></span>
            ))}
          </p>
        )}
      </div>
      {/* No edits: show the text once instead of an empty diff. Otherwise show the diff and change list. */}
      {result.original_text === result.corrected_text ? (
        <p className="whitespace-pre-wrap break-words text-sm">{result.corrected_text}</p>
      ) : (
        <>
          {/* Side-by-side diff: two columns when wide enough, stacked otherwise. */}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-4">
            <DiffPane label="Original" parts={diff.before} kind="removed" />
            <DiffPane label="Rephrased" parts={diff.after} kind="added" />
          </div>
          {/* Per-change list with type badge, before → after and the model's reason. */}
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
      {/* Footer actions: copy JSON, send the text back to the editor, start over. */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button onClick={() => onCopy(json, "rephrase-json")}>{copied === "rephrase-json" ? "Copied" : "Copy JSON"}</Button>
        <Button variant="ghost" onClick={() => onUse(result.corrected_text)} title="Replace the text in the box above with the rephrased text">
          Use rephrased text
        </Button>
        <Button variant="ghost" onClick={onReset} className="ml-auto">New text</Button>
      </div>
      {/* Screen-reader announcement for copies made from this card only. */}
      <span className="sr-only" aria-live="polite">{copied.startsWith("rephrase-") ? "Copied to clipboard" : ""}</span>
      {/* Collapsible raw JSON view (same payload as "Copy JSON"). */}
      <details className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <summary className="cursor-pointer text-sm font-medium text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white">View JSON</summary>
        <pre className="mt-3 max-h-80 overflow-auto rounded-lg border border-zinc-200 bg-zinc-50 p-3 font-mono text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">{json}</pre>
      </details>
    </Card>
  );
}
