import { parseJsonObject } from "./utils/json.js";
import { assertImageSupport, withAttachments } from "./attachments.js";
import { analyzeSystem, composeSystem, composeUser, critiqueSystem, critiqueUser, reviseSystem, reviseUser } from "./prompts.js";
import { DISCOVERABLE_QUESTIONS, REPO_TASK_TYPES, TEMPLATES } from "./rules/templates.js";
import { scorePrompt } from "./score.js";
import { TARGETS } from "./targets/profiles.js";
import type { Analysis, Attachment, ImproveOptions, ImproveResult, Provider, ReviseOptions, TaskType } from "./types.js";
import type { TargetProfile } from "./targets/profiles.js";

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
 * For repository tasks, questions the coding agent can answer by exploring the code are dropped first.
 */
export function normalizeAnalysis(raw: Partial<Analysis>, maxQuestions: number): Analysis {
  const taskType = (raw.taskType && raw.taskType in TEMPLATES ? raw.taskType : "general") as TaskType;
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  const repoTask = REPO_TASK_TYPES.includes(taskType);
  const questions = (Array.isArray(raw.questions) ? raw.questions : [])
    .filter((q: any) => q && typeof q.question === "string")
    .filter((q: any) => !repoTask || !DISCOVERABLE_QUESTIONS.some((pattern) => pattern.test(q.question)))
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
 * Offline adapt step: warn (not truncate) when the prompt is well over the target's length, with 50% slack
 * so borderline prompts don't get a noisy note, and remind the person about {{PLACEHOLDERS}} to fill in.
 */
function adaptNotes(prompt: string, target: TargetProfile): string[] {
  const notes: string[] = [];
  if (target.maxWords) {
    const words = prompt.split(/\s+/).filter(Boolean).length;
    if (words > target.maxWords * 1.5) {
      notes.push(`This prompt is ${words} words; ${target.label} works best under about ${target.maxWords}.`);
    }
  }
  const unfilled = prompt.match(/\{\{[A-Z0-9_ ]+\}\}/g);
  if (unfilled) notes.push(`Fill in before sending: ${[...new Set(unfilled)].join(", ")}`);
  return notes;
}

/**
 * The prompt-improvement pipeline: analyze -> clarify -> compose -> critique -> adapt.
 * Stateless apart from the provider, so one instance can serve concurrent requests.
 */
export class PromptEngine {
  constructor(private provider: Provider) {}

  /**
   * Classify the request and pick up to `maxQuestions` clarifying questions (one model call, JSON mode).
   * Extra context is truncated to 4000 characters to keep this cheap call small.
   * @throws Error when the model reply contains no parseable JSON object.
   */
  async analyze(input: string, maxQuestions = 3, context?: string, attachments: Attachment[] = []): Promise<Analysis> {
    assertImageSupport(this.provider, attachments.some((attachment) => attachment.kind === "image"));
    const text = await this.provider.complete({
      ...withAttachments(
        analyzeSystem(maxQuestions),
        `<request>\n${input}\n</request>${context ? `\n<extra_context>\n${context.slice(0, 4000)}\n</extra_context>` : ""}`,
        attachments,
      ),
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
   * or with `skipCritique`). Usually 2–3 calls in total.
   * @throws Error for empty input or an unknown target, and propagates provider/parse errors.
   */
  async improve(input: string, options: ImproveOptions = {}): Promise<ImproveResult> {
    const trimmed = input.trim();
    if (!trimmed) throw new Error("Input is empty: type what you want the AI to do.");
    assertImageSupport(this.provider, Boolean(options.attachments?.some((attachment) => attachment.kind === "image")));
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
      analysis = await this.analyze(trimmed, maxQuestions, options.context, options.attachments);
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
        ...withAttachments(
          composeSystem(analysis, target, options.guidance),
          composeUser(trimmed, analysis, answers, options.context, examples),
          options.attachments,
        ),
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
          ...withAttachments(critiqueSystem(target), critiqueUser(trimmed, prompt), options.attachments),
        }),
      );
      // An empty critique result means the reply was unusable: keep the composed draft rather than blanking it.
      if (revised.prompt) {
        prompt = revised.prompt;
        notes.push(...revised.notes);
      }
    }

    step("adapt");
    notes.push(...adaptNotes(prompt, target));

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
    };
  }
  /**
   * Revise an already generated prompt using the person's feedback (one model call, then the offline adapt step).
   * `before` scores the original request and `after` the revised prompt, as in `improve`.
   * @throws Error for empty input, prompt or feedback, an unknown target, and propagates provider errors.
   */
  async revise(input: string, prompt: string, feedback: string, options: ReviseOptions = {}): Promise<ImproveResult> {
    const trimmed = input.trim();
    const current = prompt.trim();
    const wanted = feedback.trim();
    if (!trimmed) throw new Error("Input is empty: type what you want the AI to do.");
    if (!current) throw new Error("There is no prompt to revise yet.");
    if (!wanted) throw new Error("Feedback is empty: describe what to change in the prompt.");
    assertImageSupport(this.provider, Boolean(options.attachments?.some((attachment) => attachment.kind === "image")));
    const targetId = options.target ?? "generic";
    const target = TARGETS[targetId];
    if (!target) throw new Error(`Unknown target "${targetId}".`);
    const analysis = normalizeAnalysis(options.analysis ?? {}, 3);
    const revised = parseTagged(
      await this.provider.complete({
        ...withAttachments(reviseSystem(target, options.guidance), reviseUser(trimmed, current, wanted, options.context), options.attachments),
      }),
    );
    // An unusable reply must not blank the prompt the person already has.
    if (!revised.prompt) throw new Error("The model returned no revised prompt. Try again or rephrase your feedback.");
    const notes = [...revised.notes, ...adaptNotes(revised.prompt, target)];
    return {
      input: trimmed,
      target: targetId,
      analysis,
      answers: options.answers ?? {},
      prompt: revised.prompt,
      notes: [...new Set(notes)],
      before: scorePrompt(trimmed),
      after: scorePrompt(revised.prompt),
    };
  }
}
