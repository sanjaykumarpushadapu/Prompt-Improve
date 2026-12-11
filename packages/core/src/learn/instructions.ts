import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { BASELINE_VERSION } from "./history.js";

/**
 * Lifecycle of an instruction version: `candidate` until tested, then `active`, `rejected` or
 * `insufficient-data`; a replaced or rolled-back active version becomes `retired`.
 */
export type VersionStatus = "active" | "candidate" | "rejected" | "retired" | "insufficient-data";

/** Result of comparing a version with its parent on the same held-out requests. */
export interface HeldOutResult {
  at: string;
  /** Number of held-out prompts compared. */
  n: number;
  /** Mean rubric (1-5) for this version and for the version it was compared with, on the same prompts. */
  mean: number;
  baselineMean: number;
  baselineVersion: string;
  wins: number;
  losses: number;
  ties: number;
}

/** One set of learned extra rules, with its history of decisions. */
export interface InstructionVersion {
  id: string;
  createdAt: string;
  parent: string | null;
  /** Extra rules appended to the compose instructions. Empty for the baseline. */
  guidance: string;
  status: VersionStatus;
  /** Why it was created, promoted, rejected or rolled back. */
  notes: string[];
  heldOut?: HeldOutResult;
  promotedAt?: string;
}

/** Shape of `instructions.json`: the id of the active version and every version ever created. */
export interface InstructionFile {
  active: string;
  versions: InstructionVersion[];
}

/** Fresh file contents with only the built-in v1 active; a new object each call so callers may mutate it. */
const baseline = (): InstructionFile => ({
  active: BASELINE_VERSION,
  versions: [{ id: BASELINE_VERSION, createdAt: new Date(0).toISOString(), parent: null, guidance: "", status: "active", notes: ["Built-in instructions, no learned rules."] }],
});

/**
 * Every instruction version with its metrics, in one JSON file next to the event log.
 * Each method re-reads the file and writes it back whole; there is no locking, so assume a
 * single writer (the refine job or a manual rollback) at a time.
 */
export class InstructionStore {
  /** @param file Path to `instructions.json`; it need not exist yet. */
  constructor(readonly file: string) {}

  /**
   * Read the file, falling back to the baseline when it is missing or has no versions.
   * @throws On invalid JSON or other read errors, rather than silently resetting learned versions.
   */
  async load(): Promise<InstructionFile> {
    try {
      const data = JSON.parse(await readFile(this.file, "utf8")) as InstructionFile;
      if (!data.versions?.length) return baseline();
      return data;
    } catch (e: any) {
      if (e?.code === "ENOENT") return baseline();
      throw e;
    }
  }

  /** Write through a temp file so a crash never leaves half a file. */
  async save(data: InstructionFile): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    // The pid in the temp name keeps two processes from clobbering each other's temp file.
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    await rename(tmp, this.file);
  }

  /** The active version; falls back to the baseline if `active` points at an unknown id. */
  async active(): Promise<InstructionVersion> {
    const data = await this.load();
    return data.versions.find((v) => v.id === data.active) ?? baseline().versions[0];
  }

  /**
   * Store new guidance as a `candidate` child of the active version. It is not used until
   * `decide` promotes it.
   * @returns The new version, numbered one past the highest existing `vN`.
   */
  async addCandidate(guidance: string, note: string): Promise<InstructionVersion> {
    const data = await this.load();
    // Ids that are not `v<number>` count as 0, so numbering keeps working with hand-made ids.
    const n = Math.max(...data.versions.map((v) => Number(v.id.replace(/^v/, "")) || 0)) + 1;
    const version: InstructionVersion = { id: `v${n}`, createdAt: new Date().toISOString(), parent: data.active, guidance, status: "candidate", notes: [note] };
    data.versions.push(version);
    await this.save(data);
    return version;
  }

  /**
   * Record the held-out comparison and the decision. Only a candidate with a held-out result can be promoted.
   * Promoting retires the previously active version.
   * @throws For an unknown id, or when promoting without a held-out result.
   */
  async decide(id: string, status: "active" | "rejected" | "insufficient-data", heldOut: HeldOutResult | undefined, note: string): Promise<InstructionFile> {
    const data = await this.load();
    const v = data.versions.find((x) => x.id === id);
    if (!v) throw new Error(`Unknown instruction version ${id}`);
    // Safety net: nothing becomes active without evidence from the held-out comparison.
    if (status === "active" && !heldOut) throw new Error("Refusing to promote without a held-out comparison.");
    v.heldOut = heldOut;
    v.notes.push(note);
    if (status === "active") {
      const old = data.versions.find((x) => x.id === data.active);
      if (old && old.id !== id) { old.status = "retired"; old.notes.push(`Replaced by ${id}.`); }
      v.status = "active";
      v.promotedAt = new Date().toISOString();
      data.active = id;
    } else {
      v.status = status;
    }
    await this.save(data);
    return data;
  }

  /**
   * Make an earlier version active again: the given id, or the parent of the active version.
   * Skips the held-out check on purpose: rollback is the manual escape hatch.
   * @throws For an unknown id, or when no id is given and the active version has no parent.
   */
  async rollback(to?: string): Promise<InstructionFile> {
    const data = await this.load();
    const current = data.versions.find((v) => v.id === data.active);
    const targetId = to ?? current?.parent;
    const target = data.versions.find((v) => v.id === targetId);
    if (!target) throw new Error(to ? `Unknown instruction version ${to}` : "Nothing to roll back to: the active version has no parent.");
    // Already active: nothing to change or save.
    if (target.id === data.active) return data;
    if (current) { current.status = "retired"; current.notes.push(`Rolled back to ${target.id} at ${new Date().toISOString()}.`); }
    target.status = "active";
    target.notes.push(`Made active again by rollback from ${current?.id ?? "?"}.`);
    data.active = target.id;
    await this.save(data);
    return data;
  }
}
