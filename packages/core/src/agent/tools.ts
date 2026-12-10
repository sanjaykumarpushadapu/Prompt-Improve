/** A tool the ReAct research loop can call. Implementations must never throw for bad input; return an error string. */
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

export type SearchFn = (query: string) => Promise<string>;

/**
 * Placeholder web search. Pass a real `search` function later (any search API);
 * without one it tells the model search is not configured, so the loop moves on.
 */
export function webSearchTool(search?: SearchFn): Tool {
  return {
    name: "web_search",
    description: "Search the web for current facts (library versions, API names, definitions).",
    inputHint: "a short search query",
    async run(input) {
      const q = input.trim();
      if (!q) return "Error: empty query.";
      if (!search) return "Web search is not configured in this installation. Continue without it.";
      try {
        return await search(q);
      } catch (e: any) {
        return `Error: search failed (${e?.message ?? e}).`;
      }
    },
  };
}

/** Safe arithmetic: + - * / % ^, parentheses, decimals. No eval. */
export function evaluateArithmetic(expr: string): number {
  const src = expr.replace(/\s+/g, "");
  if (!src) throw new Error("empty expression");
  if (src.length > 200) throw new Error("expression too long");
  let i = 0;
  const peek = () => src[i];
  const eat = (c: string) => (src[i] === c ? (i++, true) : false);

  function number(): number {
    const start = i;
    while (i < src.length && /[0-9.]/.test(src[i])) i++;
    const s = src.slice(start, i);
    if (!s || !/^\d*\.?\d+$|^\d+\.$/.test(s)) throw new Error(`bad number at ${start}`);
    return parseFloat(s);
  }
  function factor(): number {
    if (eat("-")) return -factor();
    if (eat("+")) return factor();
    let v: number;
    if (eat("(")) {
      v = expression();
      if (!eat(")")) throw new Error("missing )");
    } else v = number();
    if (eat("^")) v = Math.pow(v, factor());
    return v;
  }
  function term(): number {
    let v = factor();
    for (;;) {
      if (eat("*")) v *= factor();
      else if (eat("/")) {
        const d = factor();
        if (d === 0) throw new Error("division by zero");
        v /= d;
      } else if (eat("%")) v %= factor();
      else return v;
    }
  }
  function expression(): number {
    let v = term();
    for (;;) {
      if (eat("+")) v += term();
      else if (eat("-")) v -= term();
      else return v;
    }
  }
  const v = expression();
  if (i !== src.length) throw new Error(`unexpected "${peek()}" at ${i}`);
  if (!Number.isFinite(v)) throw new Error("result is not finite");
  return v;
}

export function calculatorTool(): Tool {
  return {
    name: "calculator",
    description: "Evaluate an arithmetic expression exactly (token budgets, sizes, percentages).",
    inputHint: "an expression like (128000 * 0.75) / 4",
    async run(input) {
      try {
        const v = evaluateArithmetic(input);
        return String(Math.round(v * 1e10) / 1e10);
      } catch (e: any) {
        return `Error: ${e.message}`;
      }
    },
  };
}

export function defaultTools(opts: { search?: SearchFn } = {}): ToolRegistry {
  return new ToolRegistry([webSearchTool(opts.search), calculatorTool()]);
}
