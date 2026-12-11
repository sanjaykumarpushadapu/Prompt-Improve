import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { BASELINE_VERSION } from "./history.js";

export type VersionStatus = "active" | "candidate" | "rejected" | "retired" | "insufficient-data";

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

export interface InstructionFile {
  active: string;
  versions: InstructionVersion[];
}

const baseline = (): InstructionFile => ({
  active: BASELINE_VERSION,
  versions: [{ id: BASELINE_VERSION, createdAt: new Date(0).toISOString(), parent: null, guidance: "", status: "active", notes: ["Built-in instructions, no learned rules."] }],
});

/** Every instruction version with its metrics, in one JSON file next to the event log. */
export class InstructionStore {
  constructor(readonly file: string) {}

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
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    await rename(tmp, this.file);
  }

  async active(): Promise<InstructionVersion> {
    const data = await this.load();
    return data.versions.find((v) => v.id === data.active) ?? baseline().versions[0];
  }

  async addCandidate(guidance: string, note: string): Promise<InstructionVersion> {
    const data = await this.load();
    const n = Math.max(...data.versions.map((v) => Number(v.id.replace(/^v/, "")) || 0)) + 1;
    const version: InstructionVersion = { id: `v${n}`, createdAt: new Date().toISOString(), parent: data.active, guidance, status: "candidate", notes: [note] };
    data.versions.push(version);
    await this.save(data);
    return version;
  }

  /** Record the held-out comparison and the decision. Only a candidate with a held-out result can be promoted. */
  async decide(id: string, status: "active" | "rejected" | "insufficient-data", heldOut: HeldOutResult | undefined, note: string): Promise<InstructionFile> {
    const data = await this.load();
    const v = data.versions.find((x) => x.id === id);
    if (!v) throw new Error(`Unknown instruction version ${id}`);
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

  /** Make an earlier version active again: the given id, or the parent of the active version. */
  async rollback(to?: string): Promise<InstructionFile> {
    const data = await this.load();
    const current = data.versions.find((v) => v.id === data.active);
    const targetId = to ?? current?.parent;
    const target = data.versions.find((v) => v.id === targetId);
    if (!target) throw new Error(to ? `Unknown instruction version ${to}` : "Nothing to roll back to: the active version has no parent.");
    if (target.id === data.active) return data;
    if (current) { current.status = "retired"; current.notes.push(`Rolled back to ${target.id} at ${new Date().toISOString()}.`); }
    target.status = "active";
    target.notes.push(`Made active again by rollback from ${current?.id ?? "?"}.`);
    data.active = target.id;
    await this.save(data);
    return data;
  }
}
