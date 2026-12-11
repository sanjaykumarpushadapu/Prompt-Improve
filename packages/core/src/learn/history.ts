import type { AppEvent, ImproveEvent } from "../events.js";
import type { TargetId } from "../types.js";

/** Instruction version of the built-in rules; also assumed for old events that predate versioning. */
export const BASELINE_VERSION = "v1";

/** One improve request joined with everything learned about it afterwards. */
export interface HistoryRecord {
  id: string;
  at: string;
  /** YYYY-MM-DD (UTC). */
  day: string;
  input: string;
  improved: string;
  target: TargetId;
  taskType: string;
  instructionVersion: string;
  rubric?: { mean: number; total: number; comment: string };
  /** Latest thumbs value. */
  rating?: 1 | -1;
  ratingNote?: string;
  /** Copied at least once without changes. */
  accepted: boolean;
  /** The person's edited version, from their latest edited copy. */
  editedText?: string;
  editRatio?: number;
  regenerated: boolean;
}

/**
 * Join the append-only event log into one record per improve run (latest feedback wins).
 * Feedback for unknown ids (e.g. a pruned log) is ignored; rephrase events are not included.
 * @returns Records sorted oldest first.
 */
export function buildHistory(events: AppEvent[]): HistoryRecord[] {
  const byId = new Map<string, HistoryRecord>();
  // Pass 1: one record per improve run. Done first so feedback is matched regardless of order.
  for (const e of events) {
    if (e.type !== "improve") continue;
    const r = e as ImproveEvent;
    byId.set(r.id, {
      id: r.id, at: r.at, day: r.at.slice(0, 10), input: r.input, improved: r.prompt, target: r.target,
      taskType: r.taskType, instructionVersion: r.instructionVersion ?? BASELINE_VERSION, accepted: false, regenerated: false,
    });
  }
  // Pass 2: fold feedback and scores into their run, in log order so later events overwrite earlier ones.
  for (const e of events) {
    const rec = byId.get(e.id);
    if (!rec) continue;
    if (e.type === "score") rec.rubric = { mean: e.mean, total: e.total, comment: e.comment };
    else if (e.type === "rating") { rec.rating = e.value; rec.ratingNote = e.note; }
    else if (e.type === "copy") {
      // An unedited copy marks acceptance; an edited copy keeps the person's latest text.
      if (!e.edited) rec.accepted = true;
      else if (e.copied) { rec.editedText = e.copied; rec.editRatio = e.editRatio; }
    } else if (e.type === "regenerate") rec.regenerated = true;
  }
  return [...byId.values()].sort((a, b) => a.at.localeCompare(b.at));
}

/** FNV-1a, so the split is stable across runs and machines. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * About 1 in 5 runs is held out: never used as a few-shot example or as a refinement case,
 * only to compare instruction versions. Decided by id, so a run never changes sides.
 */
export function isHeldOut(id: string, every = 5): boolean {
  return hash(id) % every === 0;
}

/** Best text for a record: the person's own edit beats the tool's output, unless it is a tiny (<2%) tweak. */
export function goldText(r: HistoryRecord): string {
  return r.editedText && (r.editRatio ?? 0) >= 0.02 ? r.editedText : r.improved;
}
