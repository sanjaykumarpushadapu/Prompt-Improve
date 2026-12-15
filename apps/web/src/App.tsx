import { useEffect, useRef, useState } from "react";
import { api, encodeAttachments, type Analysis, type Config, type ImproveResult, type RephraseResult, type UsageStats } from "./api";
import { AttachmentInput } from "./components/AttachmentInput";
import { RephraseCard } from "./components/RephraseCard";
import { ThemeToggle } from "./components/ThemeToggle";
import { Alert, Button, Card, Elapsed, Field, Spinner, TextArea, TextInput } from "./components/ui";

/**
 * UI state machine for the single page:
 * idle → reshaping → analyzing → questions → composing → done (improve flow), done → revising → done
 * (feedback loop), or idle → rephrasing → rephrased.
 * Cancel and errors return to idle (or questions, if a compose fails after questions were shown; or done,
 * if a revise fails).
 */
type Stage = "idle" | "reshaping" | "analyzing" | "questions" | "composing" | "done" | "revising" | "rephrasing" | "rephrased";
/** One saved improve run in the recent-prompts list (persisted under localStorage `pi.history`). */
interface HistoryItem { at: number; input: string; target: string; prompt: string }

/** Short relative time for history entries; falls back to a locale date after a day. */
function timeAgo(at: number): string {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString();
}

/** Read recent prompts from localStorage `pi.history`; returns [] on missing, corrupt or blocked storage. */
function loadHistory(): HistoryItem[] {
  try { return JSON.parse(localStorage.getItem("pi.history") ?? "[]"); } catch { return []; }
}

/** Thumbs up/down toggle for rating a result; the down variant is the same icon rotated 180°. */
function RateButton({ up, active, onClick }: { up: boolean; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={up ? "Useful" : "Not useful"}
      title={up ? "Useful" : "Not useful"}
      className={
        "inline-flex size-9 items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 " +
        (active
          ? up
            ? "border-emerald-600 bg-emerald-50 text-emerald-700 dark:border-emerald-500 dark:bg-emerald-500/10 dark:text-emerald-400"
            : "border-red-600 bg-red-50 text-red-700 dark:border-red-500 dark:bg-red-500/10 dark:text-red-400"
          : "border-zinc-300 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100")
      }
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className={"size-4" + (up ? "" : " rotate-180")} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7 10v11M7 10l4-7a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.4 7A2 2 0 0 1 17.6 21H7" />
        <path d="M3 10h4v11H3z" />
      </svg>
    </button>
  );
}

/**
 * The whole single-page app: header, input editor, clarifying questions, improved-prompt or rephrase result,
 * feedback, usage stats and recent-prompt history.
 * All request state lives here; only one model request runs at a time, tracked by `activeRequestRef`.
 */
export default function App() {
  // Server config (provider, model, health) and its polling error.
  const [config, setConfig] = useState<Config | null>(null);
  const [configError, setConfigError] = useState("");
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<File[]>([]);
  // User preference persisted in localStorage: `pi.ask` (ask clarifying questions first, default on).
  const [askFirst, setAskFirst] = useState(localStorage.getItem("pi.ask") !== "no");
  const [rephraseResult, setRephraseResult] = useState<RephraseResult | null>(null);
  // Improve-flow state: current stage, analysis with its questions, the user's answers and the final result.
  const [stage, setStage] = useState<Stage>("idle");
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ImproveResult | null>(null);
  const [error, setError] = useState("");
  // Text for the polite aria-live region, so status changes are announced to screen readers.
  const [announcement, setAnnouncement] = useState("");
  // Key of the last copied item, used to flip button labels to "Copied".
  const [copied, setCopied] = useState("");
  // Editable copy of the generated prompt; compared with the original when copied (edit-ratio feedback).
  const [edited, setEdited] = useState("");
  // Feedback state for the current result; reset whenever a new result arrives.
  const [rating, setRating] = useState<1 | -1 | null>(null);
  const [note, setNote] = useState("");
  const [noteSent, setNoteSent] = useState(false);
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [showQuality, setShowQuality] = useState(false);
  // Lazy initializer so localStorage is read once on mount, not on every render.
  const [history, setHistory] = useState<HistoryItem[]>(loadHistory);
  const [cancelled, setCancelled] = useState(false);
  // The request after the automatic reshape (spelling, grammar and clarity) that runs before every generate.
  // Analyze, compose, regenerate and revise all use this text; the editor keeps what the person typed.
  const [request, setRequest] = useState("");
  // Feedback for revising the current prompt, and how many revisions this result has had.
  const [feedback, setFeedback] = useState("");
  const [revisions, setRevisions] = useState(0);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  // Controller of the in-flight request. Each request compares against it after awaiting, so a response
  // that arrives after cancel or after a newer request started is ignored (stale-request guard).
  const activeRequestRef = useRef<AbortController | null>(null);
  // Model time spent on the analyze call of the current run. Kept apart from compose time so the
  // shown duration excludes the time the person spends answering clarifying questions.
  const analyzeMsRef = useRef(0);

  // Poll /api/config every 15 s so the provider health badge updates without a reload
  // (e.g. after the person starts Ollama or signs in). `active` drops responses after unmount.
  useEffect(() => {
    let active = true;
    const refreshProviderStatus = () => {
      api.config()
        .then((nextConfig) => {
          if (active) {
            setConfig(nextConfig);
            setConfigError("");
          }
        })
        .catch((e) => {
          if (active) setConfigError(e.message);
        });
    };
    refreshProviderStatus();
    const interval = window.setInterval(refreshProviderStatus, 15_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);
  // Refresh usage stats when a new result arrives or is rated.
  useEffect(() => { api.stats().then(setStats).catch(() => {}); }, [result, rating]);
  // Persist the toggle whenever it changes (key `pi.ask`).
  useEffect(() => { localStorage.setItem("pi.ask", askFirst ? "yes" : "no"); }, [askFirst]);

  // Any in-flight model call disables the inputs and shows the cancel button.
  const busy = stage === "reshaping" || stage === "analyzing" || stage === "composing" || stage === "revising" || stage === "rephrasing";
  const resultRef = useRef<HTMLElement>(null);

  // Abort any in-flight request on unmount.
  useEffect(() => () => activeRequestRef.current?.abort(), []);

  // Keep keyboard and screen-reader users oriented as new output is shown.
  // Results get focus; questions are only scrolled to so focus stays where the person is typing.
  useEffect(() => {
    if (stage === "questions" || (stage === "done" && revisions === 0) || stage === "rephrased") {
      if (stage !== "questions") resultRef.current?.focus({ preventScroll: true });
      resultRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    }
  }, [stage]);
  // After a cancel, return focus to the input so the person can edit and retry.
  useEffect(() => {
    if (cancelled && stage === "idle") document.getElementById("input")?.focus();
  }, [cancelled, stage]);
  // "quick" skips questions and critique in the engine; "guided" asks them.
  const mode = askFirst ? "guided" : "quick";

  /**
   * Second half of the improve flow: calls /api/improve and shows the result.
   * Reuses the controller created by `start()` (it stays active through the questions step) so one
   * cancel covers analyze and compose; a new controller is created only when none is active.
   * On success, records elapsed model time and prepends the run to history (max 30, `pi.history`).
   * @param a Analysis from the analyze step; omitted in quick mode (the server analyzes itself).
   * @param ans Answers to clarifying questions, keyed by question id.
   * @param text The reshaped request; defaults to the one from the current run.
   */
  async function compose(a?: Analysis, ans?: Record<string, string>, text = request || input) {
    const controller = activeRequestRef.current ?? new AbortController();
    activeRequestRef.current = controller;
    setError("");
    setCancelled(false);
    setStage("composing");
    try {
      const startedAt = performance.now();
      const uploads = await encodeAttachments(attachments);
      if (controller.signal.aborted) return;
      const r = await api.improve({ input: text, mode, analysis: a, answers: ans, attachments: uploads }, controller.signal);
      // Stale-request guard: drop the response if it was cancelled or superseded meanwhile.
      if (activeRequestRef.current !== controller || controller.signal.aborted) return;
      activeRequestRef.current = null;
      setElapsedMs(analyzeMsRef.current + performance.now() - startedAt);
      setResult(r);
      setEdited(r.prompt);
      // New result: clear feedback from the previous one.
      setRating(null); setNote(""); setNoteSent(false); setFeedback(""); setRevisions(0);
      setAnnouncement("Improved prompt is ready.");
      setStage("done");
      const next = [{ at: Date.now(), input, target: r.target, prompt: r.prompt }, ...history].slice(0, 30);
      setHistory(next);
      localStorage.setItem("pi.history", JSON.stringify(next));
    } catch (e: any) {
      // Aborts are user-initiated (cancel/unmount), not errors.
      if (e.name === "AbortError" || controller.signal.aborted) return;
      if (activeRequestRef.current === controller) activeRequestRef.current = null;
      setError(e.message);
      setAnnouncement(`Request failed: ${e.message}`);
      // Return to the questions step if there were any, so the answers are not lost.
      setStage(a?.questions.length ? "questions" : "idle");
    }
  }

  /**
   * Main "Improve" action. In quick mode goes straight to `compose()`; otherwise analyzes first
   * and either shows clarifying questions or composes immediately when there are none.
   * Ignored while busy or when the input is blank.
   */
  async function start() {
    if (!input.trim() || busy) return;
    const controller = new AbortController();
    activeRequestRef.current = controller;
    // Clear output from any previous run (improve or rephrase).
    setError(""); setResult(null); setRephraseResult(null); setCopied(""); setCancelled(false);
    setAnalysis(null); setAnswers({}); setRequest("");
    analyzeMsRef.current = 0;
    const startedAt = performance.now();
    // Every generate starts by reshaping the request (spelling, grammar, clarity) with the rephrase step.
    // A failed reshape never blocks generating: the typed text is used as it is.
    setStage("reshaping");
    let text = input;
    try {
      const reshaped = await api.rephraseText(input, controller.signal);
      if (activeRequestRef.current !== controller || controller.signal.aborted) return;
      if (reshaped.corrected_text.trim()) text = reshaped.corrected_text;
    } catch (e: any) {
      if (e.name === "AbortError" || controller.signal.aborted) return;
    }
    setRequest(text);
    analyzeMsRef.current = performance.now() - startedAt;
    if (!askFirst) return compose(undefined, undefined, text);
    setStage("analyzing");
    try {
      const uploads = await encodeAttachments(attachments);
      if (controller.signal.aborted) return;
      const { analysis: a } = await api.analyze({ input: text, mode, attachments: uploads }, controller.signal);
      // Stale-request guard, same as in compose().
      if (activeRequestRef.current !== controller || controller.signal.aborted) return;
      analyzeMsRef.current = performance.now() - startedAt;
      setAnalysis(a);
      setAnswers({});
      // The controller stays active during the questions step so Cancel still works and compose() reuses it.
      if (a.questions.length) setStage("questions");
      else await compose(a, {}, text);
    } catch (e: any) {
      if (e.name === "AbortError" || controller.signal.aborted) return;
      if (activeRequestRef.current === controller) activeRequestRef.current = null;
      setError(e.message);
      setAnnouncement(`Request failed: ${e.message}`);
      setStage("idle");
    }
  }

  /**
   * "Rephrase" action: one /api/proofread call that fixes spelling/grammar and rephrases the input.
   * Clears any previous improve or rephrase output first; ignored while busy or when the input is blank.
   */
  async function startRephrase() {
    if (!input.trim() || busy || attachments.length) return;
    const controller = new AbortController();
    activeRequestRef.current = controller;
    setError(""); setResult(null); setRephraseResult(null); setCopied(""); setCancelled(false);
    setStage("rephrasing");
    try {
      const startedAt = performance.now();
      const r = await api.rephraseText(input, controller.signal);
      // Stale-request guard: ignore responses for a cancelled or superseded request.
      if (activeRequestRef.current !== controller || controller.signal.aborted) return;
      activeRequestRef.current = null;
      setElapsedMs(performance.now() - startedAt);
      setRephraseResult(r);
      setAnnouncement("Rephrased text is ready.");
      setStage("rephrased");
    } catch (e: any) {
      // Aborts come from Cancel or unmount and are not shown as errors.
      if (e.name === "AbortError" || controller.signal.aborted) return;
      if (activeRequestRef.current === controller) activeRequestRef.current = null;
      setError(e.message);
      setAnnouncement(`Request failed: ${e.message}`);
      setStage("idle");
    }
  }

  /**
   * Abort the in-flight request (analyze, compose or rephrase) and return to idle.
   * Clearing the ref first makes any late response fail the stale-request guard.
   */
  function cancelGeneration() {
    const controller = activeRequestRef.current;
    if (!controller) return;
    controller.abort();
    activeRequestRef.current = null;
    setError("");
    setAnnouncement("Generation canceled.");
    // Cancelling a revision keeps the prompt the person already has.
    if (stage === "revising" && result) return setStage("done");
    setCancelled(true);
    setStage("idle");
  }

  /** Copy the (possibly edited) prompt and log a copy event so the server can measure how much people edit. */
  function copyResult() {
    if (!result) return;
    copy(edited, "result");
    api.feedback({ id: result.id, type: "copy", original: result.prompt, copied: edited });
  }

  /** Record a thumbs up/down for the current result (fire-and-forget). */
  function rate(value: 1 | -1) {
    if (!result) return;
    setRating(value);
    api.feedback({ id: result.id, type: "rating", value });
  }

  /** Send the optional "what was wrong" note as a thumbs-down rating with text; blank notes are ignored. */
  function sendNote() {
    if (!result || !note.trim()) return;
    api.feedback({ id: result.id, type: "rating", value: -1, note: note.trim() });
    setNoteSent(true);
  }

  /** Log a regenerate event for the current result, then compose again with the same analysis and answers. */
  function regenerate() {
    if (!result) return;
    api.feedback({ id: result.id, type: "regenerate" });
    // A regenerate reuses the earlier analysis, so only the new compose call is timed.
    analyzeMsRef.current = 0;
    compose(analysis ?? undefined, analysis ? answers : undefined);
  }

  /**
   * Revise the current prompt from the person's feedback (one /api/revise call). The revised prompt
   * replaces the result, gets its own run id for copy/rating feedback, and can be revised again.
   * The prompt being revised is the edited one, so manual edits are kept. On failure the old result stays.
   */
  async function revise() {
    if (!result || !feedback.trim() || busy) return;
    const controller = new AbortController();
    activeRequestRef.current = controller;
    setError(""); setCancelled(false);
    setStage("revising");
    try {
      const startedAt = performance.now();
      const uploads = await encodeAttachments(attachments);
      if (controller.signal.aborted) return;
      const r = await api.revise({
        id: result.id, input: result.input, prompt: edited, feedback: feedback.trim(),
        analysis: result.analysis, answers: result.answers, attachments: uploads,
      }, controller.signal);
      if (activeRequestRef.current !== controller || controller.signal.aborted) return;
      activeRequestRef.current = null;
      setElapsedMs(performance.now() - startedAt);
      setResult(r);
      setEdited(r.prompt);
      setRating(null); setNote(""); setNoteSent(false); setFeedback("");
      setRevisions((n) => n + 1);
      setAnnouncement("Prompt updated from your feedback.");
      setStage("done");
      const next = [{ at: Date.now(), input: r.input, target: r.target, prompt: r.prompt }, ...history].slice(0, 30);
      setHistory(next);
      localStorage.setItem("pi.history", JSON.stringify(next));
    } catch (e: any) {
      if (e.name === "AbortError" || controller.signal.aborted) return;
      if (activeRequestRef.current === controller) activeRequestRef.current = null;
      setError(e.message);
      setAnnouncement(`Request failed: ${e.message}`);
      setStage("done");
    }
  }

  /**
   * Copy text to the clipboard and flash "Copied" on the button identified by `key` for 1.5 s.
   * Clipboard access can fail (insecure context, permission denied); then ask the person to copy manually.
   */
  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setAnnouncement("Copied to clipboard.");
      setTimeout(() => setCopied(""), 1500);
    } catch {
      setError("Could not copy automatically. Select the prompt text and copy it manually.");
      setAnnouncement("Could not copy automatically. Select the text and copy it manually.");
    }
  }

  /** Display label for a target id from server config; falls back to the raw id before config loads. */
  const targetLabel = (id: string) => config?.targets.find((t) => t.id === id)?.label ?? id;
  /** Target label without its trailing "(...)" detail, for compact lists. */
  const targetName = (id: string) => targetLabel(id).replace(/ \(.*\)$/, "");
  /** Move focus to the main input textarea. */
  const focusInput = () => document.getElementById("input")?.focus();

  /**
   * Load a history entry into the editor and reset the flow to idle.
   * Asks for confirmation before overwriting different, non-empty text.
   */
  function loadHistoryItem(item: HistoryItem) {
    if (busy) return;
    if (input.trim() && input !== item.input && !window.confirm("Replace your current text with this recent prompt?")) return;
    setInput(item.input);
    setRequest("");
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
    setAttachments([]);
    setStage("idle");
    setAnalysis(null);
    setAnswers({});
    setResult(null);
    setRephraseResult(null);
    setError("");
    setAnnouncement("Recent prompt loaded. Reattach any files needed for this request.");
    focusInput();
  }

  /** After confirmation, remove all recent prompts from state and from localStorage `pi.history`. */
  const clearHistory = () => {
    if (!history.length || !window.confirm("Clear all recent prompts?")) return;
    setHistory([]);
    localStorage.removeItem("pi.history");
    setAnnouncement("Recent prompts cleared.");
    focusInput();
  };

  return (
    <div className="flex h-dvh min-w-0 flex-col">
      {/* Single live region for status announcements (ready, copied, failed, cancelled). */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
      {/* Header: brand left, theme toggle right */}
      <header className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-y-2 border-b border-zinc-200 bg-white px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="grid size-8 place-items-center rounded-lg bg-accent-600 text-sm font-bold text-white dark:bg-accent-500 dark:text-zinc-950">P</span>
          <span className="text-[15px] font-semibold tracking-tight">Prompt Improver</span>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {/* Provider status pill (refreshed by the 15 s config poll); hidden until config loads. */}
          {config && (
            <div
              role="status"
              aria-live="polite"
              className={
                "inline-flex h-8 items-center gap-2 self-center whitespace-nowrap rounded-full border px-3 text-xs leading-none " +
                (config.healthy
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-400"
                  : "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-400")
              }
              title={config.model ? `${config.provider} · ${config.model}` : config.provider}
            >
              <span
                aria-hidden="true"
                className={"size-2 rounded-full " + (config.healthy ? "bg-emerald-500" : "bg-red-600 dark:bg-red-500")}
              />
              <span className="inline-flex items-center leading-none">
                {config.provider.charAt(0).toUpperCase() + config.provider.slice(1)}
              </span>
              {config.model && (
                <span className="inline-flex items-center text-[11px] leading-none opacity-75">
                  {config.model.charAt(0).toUpperCase() + config.model.slice(1)}
                </span>
              )}
              <span>{config.healthy ? "Online" : "Offline"}</span>
            </div>
          )}
          <ThemeToggle />
        </div>
      </header>

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="flex w-full flex-row-reverse flex-wrap items-start gap-6 px-4 py-8">
          {/* Recent prompts disclosure; first in the DOM but shown at the right edge via flex-row-reverse. */}
          {history.length > 0 && (
            <details className="w-72 max-w-full rounded-card border border-zinc-200 bg-white p-4 shadow-card dark:border-zinc-800 dark:bg-zinc-900/60">
              <summary className="cursor-pointer font-semibold text-zinc-800 dark:text-zinc-200">
                Recent prompts ({history.length})
              </summary>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-zinc-600 dark:text-zinc-400">Load a previous request or copy its prompt.</span>
                <Button variant="ghost" size="sm" onClick={clearHistory}>Clear history</Button>
              </div>
              <ul className="mt-3 grid gap-2">
                {history.map((h) => (
                  <li key={h.at} className="min-w-0 rounded-lg border border-zinc-500 p-3 dark:border-zinc-500">
                    <button
                      type="button"
                      onClick={() => loadHistoryItem(h)}
                      title="Load this request into the editor"
                      className="block w-full break-words text-left text-sm text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 dark:text-zinc-200"
                    >
                      {h.input}
                    </button>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className="text-[13px] text-zinc-600 dark:text-zinc-400">{targetName(h.target)} · {timeAgo(h.at)}</span>
                      <Button variant="ghost" size="sm" onClick={() => copy(h.prompt, String(h.at))} aria-label={`Copy prompt for: ${h.input}`}>
                        {copied === String(h.at) ? "Copied" : "Copy"}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
              {/* Usage stats from /api/stats, nested inside the history panel. */}
              {stats && stats.prompts > 0 && (
                <details className="mt-3 border-t border-zinc-200 pt-3 text-[13px] text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
                  <summary className="cursor-pointer font-medium text-zinc-700 dark:text-zinc-300">Usage stats</summary>
                  <p className="mt-2">{stats.prompts} prompts · {stats.rated} rated{stats.thumbsUpRate !== null && ` · ${Math.round(stats.thumbsUpRate * 100)}% useful`}</p>
                  {stats.copyWithoutEditRate !== null && <p>{Math.round(stats.copyWithoutEditRate * 100)}% copied without edits</p>}
                </details>
              )}
            </details>
          )}
          <div className="mx-auto flex min-w-0 max-w-3xl flex-[1_1_36rem] flex-col gap-6">
            {/* Input */}
            <section aria-labelledby="input-heading" className="flex flex-col gap-6">
              <div>
                <h1 id="input-heading" className="text-2xl font-bold tracking-tight">Improve a prompt or rephrase your text</h1>
                <p className="mt-1.5 text-zinc-600 dark:text-zinc-400">Turn your text into a prompt or fix spelling and grammar before rephrasing for clarity.</p>
              </div>

              {/* Setup problems reported by the server, or the server being unreachable. */}
              {config?.setupError && <Alert>{config.setupError}</Alert>}
              {configError && (
                <Alert>Cannot reach the server: {configError}. Start it with <code className="font-mono">npm run dev</code>.</Alert>
              )}

              {/* Editor card: request text, improve options and the action buttons. */}
              <Card>
              <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); start(); }}>
                <Field
                  label="Your text"
                  htmlFor="input"
                >
                  <TextArea
                    id="input"
                    autoFocus
                    rows={6}
                    value={input}
                    disabled={busy}
                    onChange={(e) => {
                      const nextInput = e.target.value;
                      setInput(nextInput);
                      setRequest("");
                      setAnalysis(null);
                      setAnswers({});
                      // Pending questions belong to the old text; drop them so the person re-analyzes.
                      if (stage === "questions") {
                        setStage("idle");
                        setAnnouncement("Text changed. Choose Improve prompt to analyze the updated request.");
                      }
                    }}
                    onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start(); } }}
                    placeholder="e.g. summarize this paper and tell me if it works for my project"
                  />
                </Field>

                <AttachmentInput
                  files={attachments}
                  policy={config?.attachments}
                  disabled={busy}
                  onChange={(files) => {
                    activeRequestRef.current?.abort();
                    activeRequestRef.current = null;
                    setAttachments(files);
                    setRequest("");
                    setAnalysis(null);
                    setAnswers({});
                    setResult(null);
                    setRephraseResult(null);
                    setError("");
                    setStage("idle");
                    setAnnouncement("Attachments changed. Choose Improve prompt to analyze the updated context.");
                  }}
                />

                {/* Options (persisted to pi.ask) on the left, actions on the right. */}
                <div className="flex flex-wrap items-end gap-4">
                    <fieldset className="flex min-w-0 flex-col gap-1.5">
                      <legend className="mb-1 text-sm font-medium text-zinc-700 dark:text-zinc-300">Improve prompt options</legend>
                      <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-700 select-none dark:text-zinc-300">
                        <input
                          type="checkbox"
                          checked={askFirst}
                          onChange={(e) => setAskFirst(e.target.checked)}
                          className="size-4 shrink-0 rounded accent-accent-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
                        />
                        Ask questions if unclear
                      </label>
                    </fieldset>
                  <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
                    {busy && (
                      <Button variant="secondary" onClick={cancelGeneration} className="shrink-0">
                        Cancel
                      </Button>
                    )}
                    {/* While a request runs, show only Cancel and the running action so the row fits the card. */}
                    {(!busy || stage === "rephrasing") && (
                      <Button
                        variant="secondary"
                        onClick={startRephrase}
                        loading={stage === "rephrasing"}
                        disabled={!input.trim() || attachments.length > 0}
                        className="shrink-0 whitespace-nowrap px-5"
                        title={attachments.length ? "Remove attachments to rephrase text, or choose Improve prompt" : "Fix spelling and grammar, then rephrase for clarity"}
                      >
                        {stage === "rephrasing" ? "Rephrasing..." : "Rephrase"}
                      </Button>
                    )}
                    {stage !== "rephrasing" && (
                      <Button
                        type="submit"
                        variant="primary"
                        loading={busy}
                        disabled={!input.trim()}
                        className="shrink-0 whitespace-nowrap px-6"
                        title="Shortcut: ⌘/Ctrl + Enter"
                      >
                        {stage === "reshaping" ? "Reshaping..." : stage === "analyzing" ? "Reading..." : stage === "composing" || stage === "revising" ? "Writing prompt..." : "Improve prompt"}
                      </Button>
                    )}
                  </div>
                </div>

                {/* During the questions stage the error is shown inside the questions form instead. */}
                {error && stage !== "questions" && stage !== "done" && <Alert>{error}</Alert>}
              </form>
              </Card>
            </section>

            {/* Result: questions, progress or the finished prompt */}
            <section aria-label="Result" ref={resultRef} tabIndex={-1} className="flex scroll-mt-6 flex-col focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-500">

              {/* Shown after Cancel until the next run starts. */}
              {cancelled && stage === "idle" && (
                <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  Generation canceled. You can change the request and try again.
                </div>
              )}

              {/* Progress: reshape (rephrase) call in flight, the first step of every generate. */}
              {stage === "reshaping" && (
                <Card>
                  <div role="status" className="flex items-center gap-3 text-sm text-zinc-600 dark:text-zinc-400">
                    <Spinner className="size-5 text-accent-600 dark:text-accent-400" />
                    Reshaping your request (spelling, grammar and clarity)...
                  </div>
                </Card>
              )}

              {/* Progress: analyze call in flight. */}
              {stage === "analyzing" && (
                <Card>
                  <div className="flex items-center justify-between gap-4">
                    <div role="status" className="flex items-center gap-3 text-sm text-zinc-600 dark:text-zinc-400">
                      <Spinner className="size-5 text-accent-600 dark:text-accent-400" />
                      Reading your request...
                    </div>
                  </div>
                </Card>
              )}

              {/* Clarifying questions; blank answers fall back to each question's default (shown as placeholder). */}
              {stage === "questions" && analysis && (
                <Card title="A few quick questions">
                  <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); compose(analysis, answers); }}>
                    <p className="-mt-2 text-sm text-zinc-600 dark:text-zinc-400">Leave any blank to use the suggested answer shown in grey.</p>
                    {analysis.questions.map((q, i) => (
                      <Field key={q.id} label={q.question} htmlFor={`q-${q.id}`} hint={q.why} hintId={q.why ? `q-${q.id}-hint` : undefined}>
                        <TextInput
                          id={`q-${q.id}`}
                          autoFocus={i === 0}
                          value={answers[q.id] ?? ""}
                          placeholder={q.defaultAnswer}
                          aria-describedby={q.why ? `q-${q.id}-hint` : undefined}
                          onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                        />
                      </Field>
                    ))}
                    {error && <Alert>{error}</Alert>}
                    <div className="flex justify-end gap-3">
                      {/* Skip sends no answers, so every question uses its default. */}
                      <Button onClick={() => compose(analysis, {})}>Skip</Button>
                      <Button type="submit" variant="primary">Write the prompt</Button>
                    </div>
                  </form>
                </Card>
              )}

              {/* Progress: compose in flight. */}
              {stage === "composing" && (
                <Card>
                  <div className="flex items-center justify-between gap-4">
                    <div role="status" className="flex items-center gap-3 text-sm text-zinc-600 dark:text-zinc-400">
                      <Spinner className="size-5 text-accent-600 dark:text-accent-400" />
                      Writing and reviewing your prompt. This can take 10 to 30 seconds.
                    </div>
                  </div>
                </Card>
              )}

              {/* Progress: proofread/rephrase call in flight. */}
              {stage === "rephrasing" && (
                <Card>
                  <div className="flex items-center justify-between gap-4">
                    <div role="status" className="flex items-center gap-3 text-sm text-zinc-600 dark:text-zinc-400">
                      <Spinner className="size-5 text-accent-600 dark:text-accent-400" />
                      Checking spelling and grammar before rephrasing...
                    </div>
                  </div>
                </Card>
              )}

              {/* Rephrase result; "Use" moves the text back into the editor, "New text" clears everything. */}
              {rephraseResult && stage === "rephrased" && (
                <RephraseCard
                  result={rephraseResult}
                  elapsedMs={elapsedMs}
                  copied={copied}
                  onCopy={copy}
                  onUse={(text) => { setInput(text); setRephraseResult(null); setStage("idle"); focusInput(); }}
                  onReset={() => { setStage("idle"); setRephraseResult(null); setInput(""); focusInput(); }}
                />
              )}

              {/* Improved prompt: before → after score, editable prompt, actions and feedback. */}
              {result && (stage === "done" || stage === "revising") && (
                <Card
                  title={<>Your prompt <span className="ml-1 text-sm font-normal text-zinc-500 dark:text-zinc-400">for {targetLabel(result.target)}</span><Elapsed ms={elapsedMs} /></>}
                  actions={
                    <button
                      type="button"
                      onClick={() => setShowQuality(!showQuality)}
                      aria-expanded={showQuality}
                      aria-controls="quality-panel"
                      className="inline-flex items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-sm text-zinc-700 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      Prompt quality
                      <span className="font-semibold tabular-nums text-zinc-500 dark:text-zinc-400">{result.before.score}</span>
                      <span aria-hidden="true" className="text-zinc-400">→</span>
                      <span className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">{result.after.score}</span>
                      <span aria-hidden="true" className="grid size-4 place-items-center rounded-full border border-current text-[10px] font-bold text-zinc-500 dark:text-zinc-400">i</span>
                      <span className="sr-only">(out of 100, show details)</span>
                    </button>
                  }
                >
                  {/* Quality breakdown toggled by the "Prompt quality" button; lists the after-score checks. */}
                  <div id="quality-panel" hidden={!showQuality} className="mb-4 rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm dark:border-zinc-800 dark:bg-zinc-950">
                    <p className="text-zinc-700 dark:text-zinc-300">
                      A quick automatic check (0–100) of 8 things good prompts have. Your text scored <b>{result.before.score}</b>; the new prompt scores <b>{result.after.score}</b>. A high score means well structured, not guaranteed perfect.
                    </p>
                    <ul className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-x-6 gap-y-1">
                      {result.after.checks.map((c) => (
                        <li key={c.id} className={c.passed ? "text-zinc-700 dark:text-zinc-300" : "text-zinc-500 dark:text-zinc-400"}>
                          <span aria-hidden="true" className={c.passed ? "text-emerald-700 dark:text-emerald-400" : ""}>{c.passed ? "✓" : "○"}</span>{" "}
                          {c.label}<span className="sr-only">{c.passed ? " (passed)" : " (missing)"}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {/* Editable result; height follows the line count, clamped to 8–24 rows. */}
                  <TextArea
                    id="result-prompt"
                    aria-label="Improved prompt (you can edit it before copying)"
                    value={edited}
                    readOnly={stage === "revising"}
                    onChange={(e) => setEdited(e.target.value)}
                    rows={Math.min(24, Math.max(8, edited.split("\n").length + 1))}
                    className="font-mono text-[13px]"
                  />
                  {/* Result actions on the left, thumbs rating on the right. */}
                  <div className="mt-4 flex items-center gap-2">
                    <Button variant="primary" onClick={copyResult}>
                      {copied === "result" ? "Copied" : "Copy prompt"}
                    </Button>
                    <Button variant="ghost" onClick={regenerate} disabled={stage === "revising"}>Regenerate</Button>
                    <Button variant="ghost" disabled={stage === "revising"} onClick={() => { setStage("idle"); setResult(null); setInput(""); setRequest(""); setFeedback(""); setError(""); setAttachments([]); setAnalysis(null); setAnswers({}); focusInput(); }}>New prompt</Button>
                    <div className="ml-auto flex items-center gap-1" role="group" aria-label="Rate this prompt">
                      <span className="mr-1 text-sm text-zinc-600 dark:text-zinc-400">Was this useful?</span>
                      <RateButton up active={rating === 1} onClick={() => rate(1)} />
                      <RateButton up={false} active={rating === -1} onClick={() => rate(-1)} />
                    </div>
                  </div>
                  <span className="sr-only" aria-live="polite">{copied ? "Copied to clipboard" : rating ? "Thanks for the feedback" : ""}</span>
                  {/* Optional note after a thumbs-down; hidden once sent. */}
                  {rating === -1 && !noteSent && (
                    <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); sendNote(); }}>
                      <TextInput aria-label="What was wrong?" placeholder="What was wrong? (optional, helps the tool learn)" value={note} onChange={(e) => setNote(e.target.value)} />
                      <Button type="submit" disabled={!note.trim()}>Send</Button>
                    </form>
                  )}
                  {/* Feedback loop: describe a change and get an updated prompt; can be repeated. */}
                  <form className="mt-4 flex flex-col gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800" onSubmit={(e) => { e.preventDefault(); revise(); }}>
                    <Field label={revisions ? `Improve it further (revision ${revisions})` : "Improve it with feedback"} htmlFor="revise-feedback">
                      <TextArea
                        id="revise-feedback"
                        rows={2}
                        value={feedback}
                        disabled={stage === "revising"}
                        onChange={(e) => setFeedback(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); revise(); } }}
                        placeholder="e.g. make it shorter, ask for a table, add that the code is TypeScript"
                      />
                    </Field>
                    {error && <Alert>{error}</Alert>}
                    <div className="flex items-center justify-end gap-2">
                      {stage === "revising" && (
                        <>
                          <span role="status" className="mr-auto flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
                            <Spinner className="size-4 text-accent-600 dark:text-accent-400" />
                            Updating the prompt from your feedback...
                          </span>
                          <Button variant="secondary" onClick={cancelGeneration}>Cancel</Button>
                        </>
                      )}
                      <Button type="submit" variant="primary" loading={stage === "revising"} disabled={!feedback.trim() || stage === "revising"} title="Shortcut: ⌘/Ctrl + Enter">
                        {stage === "revising" ? "Updating..." : "Update prompt"}
                      </Button>
                    </div>
                  </form>
                  {/* The reshaped request the prompt was generated from, when the reshape changed it. */}
                  {result.input.trim() !== input.trim() && (
                    <details className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                      <summary className="cursor-pointer text-sm font-medium text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white">
                        Reshaped request used
                      </summary>
                      <p className="mt-3 whitespace-pre-wrap text-sm text-zinc-600 dark:text-zinc-400">{result.input}</p>
                    </details>
                  )}
                  {/* Model's notes on what changed versus the original request. */}
                  {result.notes.length > 0 && (
                    <details className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                      <summary className="cursor-pointer text-sm font-medium text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white">
                        What was improved ({result.notes.length})
                      </summary>
                      <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-zinc-600 dark:text-zinc-400">
                        {result.notes.map((n, i) => <li key={i}>{n}</li>)}
                      </ul>
                    </details>
                  )}
                </Card>
              )}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
