import { scorePrompt } from "../score.js";
import type { TargetProfile } from "../targets/profiles.js";

/** A tool the ReAct self-check loop can call. Implementations must never throw for bad input; return an error string. */
export interface Tool {
  name: string;
  description: string;
  /** Short description of the expected input, shown to the model. */
  inputHint: string;
  run(input: string): Promise<string>;
}

export class ToolRegistry {
  private tools = new Map<string, Tool>();
  constructor(tools: Tool[] = []) {
    for (const t of tools) this.register(t);
  }
  register(tool: Tool): this {
    if (!/^[a-z][a-z0-9_]*$/.test(tool.name)) throw new Error(`Invalid tool name "${tool.name}"`);
    this.tools.set(tool.name, tool);
    return this;
  }
  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }
  list(): Tool[] {
    return [...this.tools.values()];
  }
  describe(): string {
    return this.list()
      .map((t) => `- ${t.name}: ${t.description} Input: ${t.inputHint}`)
      .join("\n");
  }
}

/** The draft the loop is working on. Tools read it; the loop's "revise" action replaces it. */
export interface DraftState {
  prompt: string;
  target: TargetProfile;
}

const words = (t: string) => t.split(/\s+/).filter(Boolean).length;

/** Quality checks from the offline scorer: which of the 8 checks fail, with a fix tip for each. */
export function checkQualityTool(state: DraftState): Tool {
  return {
    name: "check_quality",
    description: "Score the current draft (0-100) on role, context, task, constraints, output format, success criteria, handling uncertainty, and detail. Lists failing checks with tips.",
    inputHint: "none (use an empty string)",
    async run() {
      const r = scorePrompt(state.prompt);
      const failing = r.checks.filter((c) => !c.passed);
      return `Score ${r.score}/100.${failing.length ? "\nFailing:\n" + failing.map((c) => `- ${c.label}: ${c.tip}`).join("\n") : " All checks pass."}`;
    },
  };
}

/** Fit with the target tool: length limit, expected structure, and the tool's style rules. */
export function checkTargetTool(state: DraftState): Tool {
  return {
    name: "check_target",
    description: "Check the current draft against the target tool: length limit, expected structure (XML tags, Markdown headings or plain), and its style rules.",
    inputHint: "none (use an empty string)",
    async run() {
      const t = state.target;
      const n = words(state.prompt);
      const lines = [`Target: ${t.label}. Draft length: ${n} words.`];
      if (t.maxWords) lines.push(n > t.maxWords ? `Too long: aim for about ${t.maxWords} words or fewer.` : `Length OK (limit about ${t.maxWords}).`);
      const hasXml = /<([a-z_]+)>[\s\S]*?<\/\1>/i.test(state.prompt);
      const hasMd = /^#{1,6}\s+\S/m.test(state.prompt);
      if (t.structure === "xml" && !hasXml) lines.push("Structure: expected sections in XML tags such as <context> and <task>; none found.");
      else if (t.structure === "markdown" && !hasMd) lines.push("Structure: expected Markdown headings (## Task ...); none found.");
      else if (t.structure === "plain" && (hasXml || hasMd)) lines.push("Structure: this tool works best with plain sentences; remove headings and tags.");
      else lines.push("Structure OK.");
      lines.push("Style rules:\n" + t.style.map((s) => `- ${s}`).join("\n"));
      return lines.join("\n");
    },
  };
}

/** Placeholders the person must fill in, plus malformed ones. */
export function checkPlaceholdersTool(state: DraftState): Tool {
  return {
    name: "check_placeholders",
    description: "List the {{PLACEHOLDERS}} the person must fill in, and flag malformed ones like {NAME} or [NAME].",
    inputHint: "none (use an empty string)",
    async run() {
      const good = [...new Set(state.prompt.match(/\{\{[A-Z0-9_ ]+\}\}/g) ?? [])];
      const bad = [...new Set(state.prompt.match(/(?<!\{)\{[A-Z][A-Z0-9_]+\}(?!\})|\[[A-Z][A-Z0-9_]{2,}\]/g) ?? [])];
      const lines = [good.length ? `Placeholders (${good.length}): ${good.join(", ")}` : "No placeholders."];
      if (good.length > 6) lines.push("Many placeholders: keep only material the person must supply; assume sensible defaults for the rest.");
      if (bad.length) lines.push(`Malformed (use {{UPPER_CASE}}): ${bad.join(", ")}`);
      return lines.join("\n");
    },
  };
}

/** The offline tools the self-check loop uses. Nothing leaves the machine. */
export function selfCheckTools(state: DraftState): ToolRegistry {
  return new ToolRegistry([checkQualityTool(state), checkTargetTool(state), checkPlaceholdersTool(state)]);
}
