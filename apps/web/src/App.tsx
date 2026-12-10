import { useEffect, useState } from "react";
import { api, type Analysis, type Config, type ImproveResult, type QualityReport } from "./api";

type Stage = "idle" | "analyzing" | "questions" | "composing" | "done";
interface HistoryItem { at: number; input: string; target: string; prompt: string }

const EXAMPLES = [
  "summarize this paper and tell me if the method works for my project",
  "my react app is slow when the list has 5000 items, fix it",
  "go through my repo and add tests for the payment module",
];

function loadHistory(): HistoryItem[] {
  try { return JSON.parse(localStorage.getItem("pi.history") ?? "[]"); } catch { return []; }
}

function Score({ label, report }: { label: string; report: QualityReport }) {
  const tone = report.score >= 80 ? "good" : report.score >= 50 ? "ok" : "low";
  return (
    <div className={`score ${tone}`}>
      <span className="score-num">{report.score}</span>
      <span className="score-label">{label}</span>
    </div>
  );
}

export default function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [configError, setConfigError] = useState("");
  const [input, setInput] = useState("");
  const [target, setTarget] = useState(localStorage.getItem("pi.target") ?? "claude");
  const [askFirst, setAskFirst] = useState(localStorage.getItem("pi.ask") !== "no");
  const [stage, setStage] = useState<Stage>("idle");
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ImproveResult | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>(loadHistory);

  useEffect(() => { api.config().then(setConfig).catch((e) => setConfigError(e.message)); }, []);
  useEffect(() => { localStorage.setItem("pi.target", target); }, [target]);
  useEffect(() => { localStorage.setItem("pi.ask", askFirst ? "yes" : "no"); }, [askFirst]);

  const busy = stage === "analyzing" || stage === "composing";
  const mode = askFirst ? "guided" : "quick";

  async function compose(a?: Analysis, ans?: Record<string, string>) {
    setStage("composing");
    try {
      const r = await api.improve({ input, mode, target, analysis: a, answers: ans });
      setResult(r);
      setStage("done");
      const next = [{ at: Date.now(), input, target, prompt: r.prompt }, ...history].slice(0, 30);
      setHistory(next);
      localStorage.setItem("pi.history", JSON.stringify(next));
    } catch (e: any) {
      setError(e.message);
      setStage(a?.questions.length ? "questions" : "idle");
    }
  }

  async function start() {
    if (!input.trim() || busy) return;
    setError(""); setResult(null); setCopied(false);
    if (!askFirst) return compose();
    setStage("analyzing");
    try {
      const { analysis: a } = await api.analyze({ input, mode });
      setAnalysis(a);
      setAnswers({});
      if (a.questions.length) setStage("questions");
      else await compose(a, {});
    } catch (e: any) {
      setError(e.message);
      setStage("idle");
    }
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="page">
      <header>
        <h1>Prompt Improver</h1>
        <p className="sub">Type what you want in plain words. Get a well-structured prompt to paste anywhere.</p>
        {config?.setupError && <p className="error">{config.setupError}</p>}
        {configError && <p className="error">Cannot reach the server: {configError}. Run <code>npm run dev</code>.</p>}
      </header>

      <section className="card">
        <textarea
          autoFocus
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) start(); }}
          placeholder="e.g. summarize this paper and tell me if it works for my project"
          rows={5}
        />
        {!input && (
          <div className="examples">
            {EXAMPLES.map((ex) => <button key={ex} className="chip" onClick={() => setInput(ex)}>{ex}</button>)}
          </div>
        )}
        <div className="controls">
          <label>I will use it in
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {(config?.targets ?? [{ id: "claude", label: "Claude" }]).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={askFirst} onChange={(e) => setAskFirst(e.target.checked)} />
            Ask me questions if my text is unclear
          </label>
          <button className="primary" disabled={busy || !input.trim()} onClick={start}>
            {stage === "analyzing" ? "Reading..." : stage === "composing" ? "Writing prompt..." : "Improve prompt"}
          </button>
        </div>
        {error && <p className="error">{error}</p>}
      </section>

      {stage === "questions" && analysis && (
        <section className="card">
          <h2>A few quick questions</h2>
          <p className="muted">Leave any blank to use the suggested answer.</p>
          {analysis.questions.map((q) => (
            <div className="question" key={q.id}>
              <label>{q.question}</label>
              <input
                value={answers[q.id] ?? ""}
                placeholder={q.defaultAnswer}
                onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                onKeyDown={(e) => { if (e.key === "Enter") compose(analysis, answers); }}
              />
            </div>
          ))}
          <div className="controls">
            <button className="primary" onClick={() => compose(analysis, answers)}>Write the prompt</button>
            <button onClick={() => compose(analysis, {})}>Skip</button>
          </div>
        </section>
      )}

      {stage === "composing" && <section className="card muted">Writing and reviewing your prompt...</section>}

      {result && stage === "done" && (
        <section className="card">
          <div className="result-head">
            <h2>Your prompt</h2>
            <div className="scores">
              <Score label="before" report={result.before} />
              <span className="arrow">→</span>
              <Score label="after" report={result.after} />
            </div>
          </div>
          <pre className="prompt">{result.prompt}</pre>
          <div className="controls">
            <button className="primary" onClick={() => copy(result.prompt)}>{copied ? "Copied" : "Copy prompt"}</button>
            <button onClick={() => { setStage("idle"); setResult(null); setInput(""); }}>New prompt</button>
          </div>
          {result.notes.length > 0 && (
            <details>
              <summary>What was improved</summary>
              <ul>{result.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </details>
          )}
        </section>
      )}

      {history.length > 0 && (
        <section className="card">
          <h2>Recent prompts</h2>
          <ul className="history">
            {history.map((h) => (
              <li key={h.at}>
                <span>{h.input}</span>
                <span className="muted small"> · {h.target}</span>
                <button className="link small" onClick={() => copy(h.prompt)}>copy prompt</button>
              </li>
            ))}
          </ul>
          <button className="link small" onClick={() => { setHistory([]); localStorage.removeItem("pi.history"); }}>Clear</button>
        </section>
      )}
    </div>
  );
}
