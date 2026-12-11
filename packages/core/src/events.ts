import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { TargetId } from "./types.js";

/** One "improve" run, logged by the server. */
export interface ImproveEvent {
  type: "improve";
  id: string;
  at: string;
  input: string;
  target: TargetId;
  mode: string;
  provider: string;
  taskType: string;
  questions: number;
  answers: Record<string, string>;
  prompt: string;
  before: number;
  after: number;
  ms: number;
  /** Self-check loop, when it ran: steps taken and revisions kept. */
  selfCheckSteps?: number;
  selfCheckRevisions?: number;
  /** Instruction version used to write the prompt (missing on old events: treat as "v1"). */
  instructionVersion?: string;
  /** Ids of past runs shown to the writer as few-shot examples. */
  exampleIds?: string[];
}

/** Rubric score for an improve run, written in the background after the response. */
export interface ScoreEvent {
  type: "score";
  id: string;
  at: string;
  /** 1-5 per dimension. */
  scores: Record<string, number>;
  /** Mean of the dimensions, 1-5. */
  mean: number;
  /** Same as mean on a 0-100 scale. */
  total: number;
  comment: string;
  judge: string;
}

/** Feedback about an improve run, sent by the web app. */
export type FeedbackEvent =
  | { type: "rating"; id: string; at: string; value: 1 | -1; note?: string }
  | { type: "copy"; id: string; at: string; edited: boolean; editRatio: number; /** The edited text, only when edited. */ copied?: string }
  | { type: "regenerate"; id: string; at: string };

/** Text revision runs keep the existing "proofread" tag in the event log. */
export interface RephraseEvent {
  type: "proofread";
  id: string;
  at: string;
  input: string;
  corrected: string;
  rephrase: boolean;
  provider: string;
  changes: number;
  spellingErrors: number;
  grammarIssues: number;
  ms: number;
}

export type AppEvent = ImproveEvent | FeedbackEvent | ScoreEvent | RephraseEvent;

export interface UsageStats {
  prompts: number;
  rated: number;
  thumbsUpRate: number | null;
  copied: number;
  copyWithoutEditRate: number | null;
  regenerated: number;
  avgQuestions: number | null;
  avgSeconds: number | null;
}

/** Rough share of characters changed between two texts (0 = same, 1 = completely different). */
export function editRatio(original: string, edited: string): number {
  if (original === edited) return 0;
  let start = 0;
  while (start < original.length && start < edited.length && original[start] === edited[start]) start++;
  let endA = original.length;
  let endB = edited.length;
  while (endA > start && endB > start && original[endA - 1] === edited[endB - 1]) { endA--; endB--; }
  const changed = Math.max(endA - start, endB - start);
  return Math.min(1, changed / Math.max(original.length, edited.length, 1));
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round = (x: number | null, d = 2) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);

export function summarize(events: AppEvent[]): UsageStats {
  const runs = events.filter((e): e is ImproveEvent => e.type === "improve");
  // Latest rating per run wins (the person may change their mind).
  const ratings = new Map<string, 1 | -1>();
  const copies = new Map<string, boolean>(); // id -> copied without edit at least once
  let regenerated = 0;
  for (const e of events) {
    if (e.type === "rating") ratings.set(e.id, e.value);
    else if (e.type === "copy") copies.set(e.id, (copies.get(e.id) ?? false) || !e.edited);
    else if (e.type === "regenerate") regenerated++;
  }
  const up = [...ratings.values()].filter((v) => v === 1).length;
  const clean = [...copies.values()].filter(Boolean).length;
  return {
    prompts: runs.length,
    rated: ratings.size,
    thumbsUpRate: round(ratings.size ? up / ratings.size : null),
    copied: copies.size,
    copyWithoutEditRate: round(copies.size ? clean / copies.size : null),
    regenerated,
    avgQuestions: round(avg(runs.map((r) => r.questions))),
    avgSeconds: round(avg(runs.map((r) => r.ms / 1000)), 1),
  };
}

/** Append-only JSON Lines log. One file, easy to read, back up or delete. */
export class EventStore {
  constructor(readonly file: string) {}

  async append(event: AppEvent): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await appendFile(this.file, JSON.stringify(event) + "\n", "utf8");
  }

  async readAll(): Promise<AppEvent[]> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (e: any) {
      if (e?.code === "ENOENT") return [];
      throw e;
    }
    const out: AppEvent[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* skip a torn line */ }
    }
    return out;
  }
}
