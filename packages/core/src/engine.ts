import { runSelfCheck } from "./agent/react.js";
import { parseJsonObject } from "./json.js";
import { analyzeSystem, composeSystem, composeUser, critiqueSystem, critiqueUser } from "./prompts.js";
import { TEMPLATES } from "./rules/templates.js";
import { scorePrompt } from "./score.js";
import { TARGETS } from "./targets/profiles.js";
import type { Analysis, ImproveOptions, ImproveResult, Provider, TaskType } from "./types.js";

/** Parse a <prompt>...</prompt><notes>...</notes> response. */
export function parseTagged(text: string): { prompt: string; notes: string[] } {
  const p = text.match(/<prompt>\s*([\s\S]*?)\s*<\/prompt>/i);
  const n = text.match(/<notes>\s*([\s\S]*?)\s*<\/notes>/i);
  const prompt = (p ? p[1] : text.replace(/<notes>[\s\S]*$/i, "")).trim();
  const notes = n
    ? n[1]
        .split("\n")
        .map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
        .filter((l) => l && !/^no changes needed\.?$/i.test(l))
    : [];
  return { prompt, notes };
}

export function normalizeAnalysis(raw: Partial<Analysis>, maxQuestions: number): Analysis {
  const taskType = (raw.taskType && raw.taskType in TEMPLATES ? raw.taskType : "general") as TaskType;
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  const questions = (Array.isArray(raw.questions) ? raw.questions : [])
    .filter((q: any) => q && typeof q.question === "string")
    .slice(0, maxQuestions)
    .map((q: any, i: number) => ({
      id: typeof q.id === "string" && q.id ? q.id : `q${i + 1}`,
      question: q.question,
      defaultAnswer: typeof q.defaultAnswer === "string" ? q.defaultAnswer : "Use your best judgment",
      why: typeof q.why === "string" ? q.why : undefined,
    }));
  return {
    taskType,
    goal: typeof raw.goal === "string" ? raw.goal : "",
    audience: typeof raw.audience === "string" ? raw.audience : undefined,
    inputs: arr(raw.inputs),
    constraints: arr(raw.constraints),
    desiredOutput: typeof raw.desiredOutput === "string" ? raw.desiredOutput : undefined,
    missing: arr(raw.missing),
    questions,
    needsReasoning: Boolean(raw.needsReasoning),
  };
}

export class PromptEngine {
  constructor(private provider: Provider) {}

  async analyze(input: string, maxQuestions = 3, context?: string): Promise<Analysis> {
    const text = await this.provider.complete({
      system: analyzeSystem(maxQuestions),
      messages: [
        {
          role: "user",
          content: `<request>\n${input}\n</request>${context ? `\n<extra_context>\n${context.slice(0, 4000)}\n</extra_context>` : ""}`,
        },
      ],
      json: true,
      maxTokens: 1500,
      // Classifying the request and picking questions is a simple JSON task; extra reasoning only adds latency.
      effort: "low",
    });
    return normalizeAnalysis(parseJsonObject<Partial<Analysis>>(text), maxQuestions);
  }

  async improve(input: string, options: ImproveOptions = {}): Promise<ImproveResult> {
    const trimmed = input.trim();
    if (!trimmed) throw new Error("Input is empty: type what you want the AI to do.");
    const targetId = options.target ?? "generic";
    const target = TARGETS[targetId];
    if (!target) throw new Error(`Unknown target "${targetId}".`);
    const mode = options.mode ?? "guided";
    const maxQuestions = mode === "quick" ? 0 : options.maxQuestions ?? 3;
    const step = options.onStep ?? (() => {});

    let analysis: Analysis;
    if (options.analysis) {
      analysis = normalizeAnalysis(options.analysis, maxQuestions);
    } else {
      step("analyze");
      analysis = await this.analyze(trimmed, maxQuestions, options.context);
    }

    const answers: Record<string, string> = {};
    if (options.answers) {
      for (const q of analysis.questions) {
        const a = options.answers[q.id]?.trim();
        answers[q.id] = a ? a : q.defaultAnswer;
      }
    } else if (analysis.questions.length && options.askQuestions && mode !== "quick") {
      step("clarify", `${analysis.questions.length} question(s)`);
      const given = await options.askQuestions(analysis.questions, analysis);
      for (const q of analysis.questions) {
        const a = given[q.id]?.trim();
        answers[q.id] = a ? a : q.defaultAnswer;
      }
    } else {
      for (const q of analysis.questions) answers[q.id] = q.defaultAnswer;
    }

    const examples = typeof options.examples === "function" ? options.examples(analysis) : options.examples ?? [];

    step("compose");
    const composed = parseTagged(
      await this.provider.complete({
        system: composeSystem(analysis, target, options.guidance),
        messages: [{ role: "user", content: composeUser(trimmed, analysis, answers, options.context, examples) }],
      }),
    );
    let prompt = composed.prompt;
    const notes = [...composed.notes];

    // A separate review call catches invented facts much better than asking compose to review itself
    // (eval on qwen3:8b: faithful 3.6 vs 2.9), so keep it even though it costs one more call.
    if (!options.skipCritique && mode !== "quick") {
      step("critique");
      const revised = parseTagged(
        await this.provider.complete({
          system: critiqueSystem(target),
          messages: [{ role: "user", content: critiqueUser(trimmed, prompt) }],
        }),
      );
      if (revised.prompt) {
        prompt = revised.prompt;
        notes.push(...revised.notes);
      }
    }

    let selfCheck: ImproveResult["selfCheck"];
    if (options.selfCheck) {
      step("self-check");
      const sc = typeof options.selfCheck === "object" ? options.selfCheck : {};
      selfCheck = await runSelfCheck(this.provider, {
        request: trimmed,
        draft: prompt,
        target,
        analysis,
        answers,
        maxSteps: sc.maxSteps,
        maxRevisions: sc.maxRevisions,
      });
      prompt = selfCheck.prompt;
      if (selfCheck.revisions && !selfCheck.rolledBack) {
        notes.push(`Self-check: ${selfCheck.revisions} revision(s), quality score ${selfCheck.before} → ${selfCheck.after}.`);
      }
    }

    step("adapt");
    if (target.maxWords) {
      const words = prompt.split(/\s+/).filter(Boolean).length;
      if (words > target.maxWords * 1.5) {
        notes.push(`This prompt is ${words} words; ${target.label} works best under about ${target.maxWords}.`);
      }
    }
    const unfilled = prompt.match(/\{\{[A-Z0-9_ ]+\}\}/g);
    if (unfilled) notes.push(`Fill in before sending: ${[...new Set(unfilled)].join(", ")}`);

    step("done");
    return {
      input: trimmed,
      target: targetId,
      analysis,
      answers,
      prompt,
      notes: [...new Set(notes)],
      before: scorePrompt(trimmed),
      after: scorePrompt(prompt),
      ...(examples.length ? { examples } : {}),
      ...(selfCheck ? { selfCheck } : {}),
    };
  }
}
