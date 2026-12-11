import type { AppEvent } from "../events.js";
import { buildHistory, type HistoryRecord } from "./history.js";
import type { InstructionFile } from "./instructions.js";

/** Usage and quality numbers for one group of improve runs. Rates are 0-1, null when nothing to divide by. */
export interface MetricRow {
  prompts: number;
  scored: number;
  /** Mean rubric score, 1-5. */
  avgRubric: number | null;
  rated: number;
  thumbsUpRate: number | null;
  /** Copied without edits, as a share of runs that were copied. */
  acceptRate: number | null;
}

/** Response of `GET /api/metrics` and `npm run metrics`. */
export interface Metrics {
  byDay: (MetricRow & { day: string })[];
  byVersion: (MetricRow & { version: string; status: string; heldOutMean: number | null; heldOutBaseline: number | null; heldOutN: number | null })[];
  active: string;
}

/** Round to 2 decimals. */
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Compute one metric row. Each rate only counts runs that have that signal (scored, rated or copied). */
function row(records: HistoryRecord[]): MetricRow {
  const scored = records.filter((r) => r.rubric);
  const rated = records.filter((r) => r.rating !== undefined);
  const copied = records.filter((r) => r.accepted || r.editedText);
  return {
    prompts: records.length,
    scored: scored.length,
    avgRubric: scored.length ? r2(scored.reduce((s, r) => s + r.rubric!.mean, 0) / scored.length) : null,
    rated: rated.length,
    thumbsUpRate: rated.length ? r2(rated.filter((r) => r.rating === 1).length / rated.length) : null,
    acceptRate: copied.length ? r2(copied.filter((r) => r.accepted).length / copied.length) : null,
  };
}

/**
 * Average rubric score and thumbs-up rate per day and per instruction version.
 * Days are sorted ascending and only include days with runs; versions follow the instruction
 * file and include versions with no runs yet (zero counts, null rates) so held-out results still show.
 */
export function computeMetrics(events: AppEvent[], instructions: InstructionFile): Metrics {
  const history = buildHistory(events);
  /** Group history records by a key, keeping record order within each group. */
  const group = (key: (r: HistoryRecord) => string) => {
    const m = new Map<string, HistoryRecord[]>();
    for (const r of history) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
    return m;
  };
  const days = group((r) => r.day);
  const versions = group((r) => r.instructionVersion);
  return {
    active: instructions.active,
    byDay: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, rs]) => ({ day, ...row(rs) })),
    byVersion: instructions.versions.map((v) => ({
      version: v.id,
      status: v.status,
      ...row(versions.get(v.id) ?? []),
      heldOutMean: v.heldOut?.mean ?? null,
      heldOutBaseline: v.heldOut?.baselineMean ?? null,
      heldOutN: v.heldOut?.n ?? null,
    })),
  };
}
