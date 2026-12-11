import { useEffect, useRef, useState } from "react";
import { api, type Analysis, type Config, type ImproveResult, type RephraseResult, type UsageStats } from "./api";
import { RephraseCard } from "./components/RephraseCard";
import { ThemeToggle } from "./components/ThemeToggle";
import { Alert, Button, Card, Elapsed, Field, Spinner, TextArea, TextInput } from "./components/ui";

type Stage = "idle" | "analyzing" | "questions" | "composing" | "done" | "rephrasing" | "rephrased";
interface HistoryItem { at: number; input: string; target: string; prompt: string }

function timeAgo(at: number): string {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString();
}

function loadHistory(): HistoryItem[] {
  try { return JSON.parse(localStorage.getItem("pi.history") ?? "[]"); } catch { return []; }
}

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

export default function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [configError, setConfigError] = useState("");
  const [input, setInput] = useState("");
  const [askFirst, setAskFirst] = useState(localStorage.getItem("pi.ask") !== "no");
  const [selfCheck, setSelfCheck] = useState(localStorage.getItem("pi.selfcheck") === "yes");
  const [rephraseResult, setRephraseResult] = useState<RephraseResult | null>(null);
  const [stage, setStage] = useState<Stage>("idle");
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ImproveResult | null>(null);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [copied, setCopied] = useState("");
  const [edited, setEdited] = useState("");
  const [rating, setRating] = useState<1 | -1 | null>(null);
  const [note, setNote] = useState("");
  const [noteSent, setNoteSent] = useState(false);
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [showQuality, setShowQuality] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>(loadHistory);
  const [cancelled, setCancelled] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const activeRequestRef = useRef<AbortController | null>(null);
  // Model time spent on the analyze call of the current run. Kept apart from compose time so the
  // shown duration excludes the time the person spends answering clarifying questions.
  const analyzeMsRef = useRef(0);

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
  useEffect(() => { localStorage.setItem("pi.ask", askFirst ? "yes" : "no"); }, [askFirst]);
  useEffect(() => { localStorage.setItem("pi.selfcheck", selfCheck ? "yes" : "no"); }, [selfCheck]);

  const busy = stage === "analyzing" || stage === "composing" || stage === "rephrasing";
  const resultRef = useRef<HTMLElement>(null);

  useEffect(() => () => activeRequestRef.current?.abort(), []);

  // Keep keyboard and screen-reader users oriented as new output is shown.
  useEffect(() => {
    if (stage === "questions" || stage === "done" || stage === "rephrased") {
      if (stage !== "questions") resultRef.current?.focus({ preventScroll: true });
      resultRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    }
  }, [stage]);
  useEffect(() => {
    if (cancelled && stage === "idle") document.getElementById("input")?.focus();
  }, [cancelled, stage]);
  const mode = askFirst ? "guided" : "quick";

  async function compose(a?: Analysis, ans?: Record<string, string>) {
    const controller = activeRequestRef.current ?? new AbortController();
    activeRequestRef.current = controller;
    setError("");
    setCancelled(false);
    setStage("composing");
    try {
      const startedAt = performance.now();
      const r = await api.improve({ input, mode, analysis: a, answers: ans, selfCheck }, controller.signal);
      if (activeRequestRef.current !== controller || controller.signal.aborted) return;
      activeRequestRef.current = null;
      setElapsedMs(analyzeMsRef.current + performance.now() - startedAt);
      setResult(r);
      setEdited(r.prompt);
      setRating(null); setNote(""); setNoteSent(false);
      setAnnouncement("Improved prompt is ready.");
      setStage("done");
      const next = [{ at: Date.now(), input, target: r.target, prompt: r.prompt }, ...history].slice(0, 30);
      setHistory(next);
      localStorage.setItem("pi.history", JSON.stringify(next));
    } catch (e: any) {
      if (e.name === "AbortError" || controller.signal.aborted) return;
      if (activeRequestRef.current === controller) activeRequestRef.current = null;
      setError(e.message);
      setAnnouncement(`Request failed: ${e.message}`);
      setStage(a?.questions.length ? "questions" : "idle");
    }
  }

  async function start() {
    if (!input.trim() || busy) return;
    const controller = new AbortController();
    activeRequestRef.current = controller;
    setError(""); setResult(null); setRephraseResult(null); setCopied(""); setCancelled(false);
    analyzeMsRef.current = 0;
    if (!askFirst) return compose();
    setStage("analyzing");
    try {
      const startedAt = performance.now();
      const { analysis: a } = await api.analyze({ input, mode }, controller.signal);
      if (activeRequestRef.current !== controller || controller.signal.aborted) return;
      analyzeMsRef.current = performance.now() - startedAt;
      setAnalysis(a);
      setAnswers({});
      if (a.questions.length) setStage("questions");
      else await compose(a, {});
    } catch (e: any) {
      if (e.name === "AbortError" || controller.signal.aborted) return;
      if (activeRequestRef.current === controller) activeRequestRef.current = null;
      setError(e.message);
      setAnnouncement(`Request failed: ${e.message}`);
      setStage("idle");
    }
  }

  async function startRephrase() {
    if (!input.trim() || busy) return;
    const controller = new AbortController();
    activeRequestRef.current = controller;
    setError(""); setResult(null); setRephraseResult(null); setCopied(""); setCancelled(false);
    setStage("rephrasing");
    try {
      const startedAt = performance.now();
      const r = await api.rephraseText(input, controller.signal);
      if (activeRequestRef.current !== controller || controller.signal.aborted) return;
      activeRequestRef.current = null;
      setElapsedMs(performance.now() - startedAt);
      setRephraseResult(r);
      setAnnouncement("Rephrased text is ready.");
      setStage("rephrased");
    } catch (e: any) {
      if (e.name === "AbortError" || controller.signal.aborted) return;
      if (activeRequestRef.current === controller) activeRequestRef.current = null;
      setError(e.message);
      setAnnouncement(`Request failed: ${e.message}`);
      setStage("idle");
    }
  }

  function cancelGeneration() {
    const controller = activeRequestRef.current;
    if (!controller) return;
    controller.abort();
    activeRequestRef.current = null;
    setError("");
    setAnnouncement("Generation canceled.");
    setCancelled(true);
    setStage("idle");
  }

  function copyResult() {
    if (!result) return;
    copy(edited, "result");
    api.feedback({ id: result.id, type: "copy", original: result.prompt, copied: edited });
  }

  function rate(value: 1 | -1) {
    if (!result) return;
    setRating(value);
    api.feedback({ id: result.id, type: "rating", value });
  }

  function sendNote() {
    if (!result || !note.trim()) return;
    api.feedback({ id: result.id, type: "rating", value: -1, note: note.trim() });
    setNoteSent(true);
  }

  function regenerate() {
    if (!result) return;
    api.feedback({ id: result.id, type: "regenerate" });
    // A regenerate reuses the earlier analysis, so only the new compose call is timed.
    analyzeMsRef.current = 0;
    compose(analysis ?? undefined, analysis ? answers : undefined);
  }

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

  const targetLabel = (id: string) => config?.targets.find((t) => t.id === id)?.label ?? id;
  const targetName = (id: string) => targetLabel(id).replace(/ \(.*\)$/, "");
  const focusInput = () => document.getElementById("input")?.focus();

  function loadHistoryItem(item: HistoryItem) {
    if (input.trim() && input !== item.input && !window.confirm("Replace your current text with this recent prompt?")) return;
    setInput(item.input);
    setStage("idle");
    setAnalysis(null);
    setAnswers({});
    setResult(null);
    setRephraseResult(null);
    setError("");
    setAnnouncement("Recent prompt loaded.");
    focusInput();
  }

  const clearHistory = () => {
    if (!history.length || !window.confirm("Clear all recent prompts?")) return;
    setHistory([]);
    localStorage.removeItem("pi.history");
    setAnnouncement("Recent prompts cleared.");
    focusInput();
  };

  return (
    <div className="flex h-dvh min-w-0 flex-col">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
      {/* Header: brand left, theme toggle right */}
      <header className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-y-2 border-b border-zinc-200 bg-white px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="grid size-8 place-items-center rounded-lg bg-accent-600 text-sm font-bold text-white dark:bg-accent-500 dark:text-zinc-950">P</span>
          <span className="text-[15px] font-semibold tracking-tight">Prompt Improver</span>
        </div>
        <div className="flex flex-wrap items-center gap-4">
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

              {config?.setupError && <Alert>{config.setupError}</Alert>}
              {configError && (
                <Alert>Cannot reach the server: {configError}. Start it with <code className="font-mono">npm run dev</code>.</Alert>
              )}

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
                      if (stage === "questions") {
                        setStage("idle");
                        setAnalysis(null);
                        setAnswers({});
                        setAnnouncement("Text changed. Choose Improve prompt to analyze the updated request.");
                      }
                    }}
                    onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start(); } }}
                    placeholder="e.g. summarize this paper and tell me if it works for my project"
                  />
                </Field>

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
                      <label
                        className="flex cursor-pointer items-center gap-2 text-sm text-zinc-700 select-none dark:text-zinc-300"
                        title="After writing, the tool checks its own prompt (quality checks, fit for the tool, placeholders) and fixes what fails. Works offline. Takes a few extra model calls."
                      >
                        <input
                          type="checkbox"
                          checked={selfCheck}
                          onChange={(e) => setSelfCheck(e.target.checked)}
                          className="size-4 shrink-0 rounded accent-accent-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
                        />
                        Self-check and fix (slower)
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
                        disabled={!input.trim()}
                        className="shrink-0 whitespace-nowrap px-5"
                        title="Fix spelling and grammar, then rephrase for clarity"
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
                        {stage === "analyzing" ? "Reading..." : stage === "composing" ? (selfCheck ? "Writing & checking..." : "Writing prompt...") : "Improve prompt"}
                      </Button>
                    )}
                  </div>
                </div>

                {error && stage !== "questions" && <Alert>{error}</Alert>}
              </form>
              </Card>
            </section>

            {/* Result: questions, progress or the finished prompt */}
            <section aria-label="Result" ref={resultRef} tabIndex={-1} className="flex scroll-mt-6 flex-col focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-500">

              {cancelled && stage === "idle" && (
                <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  Generation canceled. You can change the request and try again.
                </div>
              )}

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
                      <Button onClick={() => compose(analysis, {})}>Skip</Button>
                      <Button type="submit" variant="primary">Write the prompt</Button>
                    </div>
                  </form>
                </Card>
              )}

              {stage === "composing" && (
                <Card>
                  <div className="flex items-center justify-between gap-4">
                    <div role="status" className="flex items-center gap-3 text-sm text-zinc-600 dark:text-zinc-400">
                      <Spinner className="size-5 text-accent-600 dark:text-accent-400" />
                      {selfCheck ? "Writing your prompt, then checking and fixing it. This can take 20 to 60 seconds." : "Writing and reviewing your prompt. This can take 10 to 30 seconds."}
                    </div>
                  </div>
                </Card>
              )}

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

              {result && stage === "done" && (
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
                  <TextArea
                    id="result-prompt"
                    aria-label="Improved prompt (you can edit it before copying)"
                    value={edited}
                    onChange={(e) => setEdited(e.target.value)}
                    rows={Math.min(24, Math.max(8, edited.split("\n").length + 1))}
                    className="font-mono text-[13px]"
                  />
                  <div className="mt-4 flex items-center gap-2">
                    <Button variant="primary" onClick={copyResult}>
                      {copied === "result" ? "Copied" : "Copy prompt"}
                    </Button>
                    <Button variant="ghost" onClick={regenerate}>Regenerate</Button>
                    <Button variant="ghost" onClick={() => { setStage("idle"); setResult(null); setInput(""); focusInput(); }}>New prompt</Button>
                    <div className="ml-auto flex items-center gap-1" role="group" aria-label="Rate this prompt">
                      <span className="mr-1 text-sm text-zinc-600 dark:text-zinc-400">Was this useful?</span>
                      <RateButton up active={rating === 1} onClick={() => rate(1)} />
                      <RateButton up={false} active={rating === -1} onClick={() => rate(-1)} />
                    </div>
                  </div>
                  <span className="sr-only" aria-live="polite">{copied ? "Copied to clipboard" : rating ? "Thanks for the feedback" : ""}</span>
                  {rating === -1 && !noteSent && (
                    <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); sendNote(); }}>
                      <TextInput aria-label="What was wrong?" placeholder="What was wrong? (optional, helps the tool learn)" value={note} onChange={(e) => setNote(e.target.value)} />
                      <Button type="submit" disabled={!note.trim()}>Send</Button>
                    </form>
                  )}
                  {result.selfCheck && (
                    <details className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                      <summary className="cursor-pointer text-sm font-medium text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white">
                        How it checked itself ({result.selfCheck.trace.length} step{result.selfCheck.trace.length === 1 ? "" : "s"}, {result.selfCheck.rolledBack || result.selfCheck.revisions === 0 ? "no changes kept" : `${result.selfCheck.revisions} fix${result.selfCheck.revisions === 1 ? "" : "es"}`})
                      </summary>
                      {result.selfCheck.trace.length > 0 && (
                        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-zinc-600 dark:text-zinc-400">
                          {result.selfCheck.trace.map((s, i) => (
                            <li key={i}>
                              <span className="font-mono text-xs text-zinc-800 dark:text-zinc-200">{s.action === "revise" ? "revise prompt" : s.action}</span>
                              {s.thought && <span className="block">{s.thought}</span>}
                              {s.observation && <span className="mt-0.5 block whitespace-pre-wrap text-xs text-zinc-500 dark:text-zinc-500">→ {s.observation.slice(0, 400)}</span>}
                            </li>
                          ))}
                        </ol>
                      )}
                      <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
                        {result.selfCheck.rolledBack
                          ? "Its changes scored lower than the first draft, so the first draft was kept."
                          : `Quality score during self-check: ${result.selfCheck.before} → ${result.selfCheck.after}.`}
                      </p>
                    </details>
                  )}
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
