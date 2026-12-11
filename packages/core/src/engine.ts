import { runSelfCheck } from "./agent/react.js";
import { parseJsonObject } from "./json.js";
import { analyzeSystem, composeSystem, composeUser, critiqueSystem, critiqueUser } from "./prompts.js";
import { TEMPLATES } from "./rules/templates.js";
import { scorePrompt } from "./score.js";
import { TARGETS } from "./targets/profiles.js";
import type { Analysis, ImproveOptions, ImproveResult, Provider, TaskType } from "./types.js";

/**
 * Parse a <prompt>...</prompt><notes>...</notes> response.
 * If the model omitted the <prompt> tags, the whole reply (minus any trailing notes) is used as the prompt.
 * Note lines are stripped of bullets, and the "No changes needed" placeholder is dropped.
 */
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

/**
 * Coerce an untrusted analysis (model JSON or a client-supplied object) into a valid `Analysis`.
 * Unknown task types fall back to "general", non-string list items are dropped, questions are capped at
 * `maxQuestions` and given stable ids (`q1`, `q2`, ...) and a default answer when missing.
 */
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

/**
 * The prompt-improvement pipeline: analyze -> clarify -> compose -> critique -> self-check (optional) -> adapt.
 * Stateless apart from the provider, so one instance can serve concurrent requests.
 */
export class PromptEngine {
  constructor(private provider: Provider) {}

  /**
   * Classify the request and pick up to `maxQuestions` clarifying questions (one model call, JSON mode).
   * Extra context is truncated to 4000 characters to keep this cheap call small.
   * @throws Error when the model reply contains no parseable JSON object.
   */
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

  /**
   * Turn a rough request into a structured prompt for the chosen target.
   * Model calls: analyze (skipped when `options.analysis` is given), compose, critique (skipped in quick mode
   * or with `skipCritique`), plus up to `maxSteps + 2` for the optional self-check. Usually 2–3 calls in total.
   * @throws Error for empty input or an unknown target, and propagates provider/parse errors.
   */
  async improve(input: string, options: ImproveOptions = {}): Promise<ImproveResult> {
    const trimmed = input.trim();
    if (!trimmed) throw new Error("Input is empty: type what you want the AI to do.");
    const targetId = options.target ?? "generic";
    const target = TARGETS[targetId];
    if (!target) throw new Error(`Unknown target "${targetId}".`);
    const mode = options.mode ?? "guided";
    // Quick mode never asks questions, regardless of `maxQuestions`.
    const maxQuestions = mode === "quick" ? 0 : options.maxQuestions ?? 3;
    const step = options.onStep ?? (() => {});

    // Reuse a prior analysis (two-phase UI flow: analyze, show questions, then improve) to save a model call.
    let analysis: Analysis;
    if (options.analysis) {
      analysis = normalizeAnalysis(options.analysis, maxQuestions);
    } else {
      step("analyze");
      analysis = await this.analyze(trimmed, maxQuestions, options.context);
    }

    // Answer sources, in priority order: answers passed in, an interactive callback, then defaults.
    // Blank answers always fall back to the question's default so every question has an answer.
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

    // Few-shot examples may be a fixed list or picked per task type once the analysis is known.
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
      // An empty critique result means the reply was unusable: keep the composed draft rather than blanking it.
      if (revised.prompt) {
        prompt = revised.prompt;
        notes.push(...revised.notes);
      }
    }

    let selfCheck: ImproveResult["selfCheck"];
    if (options.selfCheck) {
      step("self-check");
      const sc = typeof options.selfCheck === "object" ? options.selfCheck : {};
      // Undefined limits fall back to runSelfCheck's defaults (6 steps, 3 revisions).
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
      // Only mention the self-check when it actually changed the prompt.
      if (selfCheck.revisions && !selfCheck.rolledBack) {
        notes.push(`Self-check: ${selfCheck.revisions} revision(s), quality score ${selfCheck.before} → ${selfCheck.after}.`);
      }
    }

    step("adapt");
    // Adapt is offline: warn (not truncate) when the prompt is well over the target's length,
    // with 50% slack so borderline prompts don't get a noisy note.
    if (target.maxWords) {
      const words = prompt.split(/\s+/).filter(Boolean).length;
      if (words > target.maxWords * 1.5) {
        notes.push(`This prompt is ${words} words; ${target.label} works best under about ${target.maxWords}.`);
      }
    }
    // Remind the person about {{PLACEHOLDERS}} they still have to fill in.
    const unfilled = prompt.match(/\{\{[A-Z0-9_ ]+\}\}/g);
    if (unfilled) notes.push(`Fill in before sending: ${[...new Set(unfilled)].join(", ")}`);

    step("done");
    // Notes are de-duplicated because compose and critique often repeat the same point.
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
