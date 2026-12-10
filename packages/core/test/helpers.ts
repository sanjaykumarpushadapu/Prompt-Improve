import type { CompletionRequest, Provider } from "../src/types.js";

/** Replays scripted responses and records every request. */
export class ScriptedProvider implements Provider {
  readonly name = "scripted";
  calls: CompletionRequest[] = [];
  constructor(private responses: string[]) {}
  async complete(req: CompletionRequest): Promise<string> {
    this.calls.push(req);
    const next = this.responses.shift();
    if (next === undefined) throw new Error("No scripted response left");
    return next;
  }
}
