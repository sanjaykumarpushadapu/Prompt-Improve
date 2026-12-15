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
  /** Instruction version used to write the prompt (missing on old events: treat as "v1"). */
  instructionVersion?: string;
  /** Ids of past runs shown to the writer as few-shot examples. */
  exampleIds?: string[];
  /** For revise runs (mode "revise"): the run whose prompt was revised, and the person's feedback. */
  revisedFrom?: string;
  feedback?: string;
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

/** Any line in the event log. Events for one run are linked by `id`. */
export type AppEvent = ImproveEvent | FeedbackEvent | ScoreEvent | RephraseEvent;

/** Usage numbers for `GET /api/stats`. Rates are 0-1 and null when there is nothing to divide by. */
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

/**
 * Rough share of characters changed between two texts (0 = same, 1 = completely different).
 * Only the span between the common prefix and common suffix counts as changed, so it is O(n)
 * and cheap, but a move or several scattered edits count as one large change.
 */
export function editRatio(original: string, edited: string): number {
  if (original === edited) return 0;
  // Skip the common prefix, then the common suffix (never crossing the prefix).
  let start = 0;
  while (start < original.length && start < edited.length && original[start] === edited[start]) start++;
  let endA = original.length;
  let endB = edited.length;
  while (endA > start && endB > start && original[endA - 1] === edited[endB - 1]) { endA--; endB--; }
  const changed = Math.max(endA - start, endB - start);
  // The `1` guards against dividing by zero when both texts are empty.
  return Math.min(1, changed / Math.max(original.length, edited.length, 1));
}

/** Mean of a list, or null for an empty list. */
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
/** Round to `d` decimals, passing null through. */
const round = (x: number | null, d = 2) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);

/**
 * Usage stats over the whole event log. Ratings and copies are counted per run, not per event,
 * so repeated clicks on the same run do not skew the rates.
 */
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

/**
 * Append-only JSON Lines log. One file, easy to read, back up or delete.
 * It holds the user's prompts, so it stays local. There is no locking: callers append one
 * small line at a time, and readers tolerate a partly written last line.
 */
export class EventStore {
  /** @param file Path to the `.jsonl` file; it and its folder are created on first append. */
  constructor(readonly file: string) {}

  /** Append one event as a single line, creating the folder if needed. */
  async append(event: AppEvent): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await appendFile(this.file, JSON.stringify(event) + "\n", "utf8");
  }

  /**
   * Read every event in file order. Reads the whole file into memory on each call.
   * @returns An empty list when the file does not exist yet; unparseable lines are skipped.
   * @throws On file errors other than a missing file (for example permissions).
   */
  async readAll(): Promise<AppEvent[]> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (e: any) {
      // No log yet is normal on a fresh install.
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
