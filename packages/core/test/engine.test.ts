import assert from "node:assert/strict";
import { test } from "node:test";
import { PromptEngine, normalizeAnalysis, parseTagged } from "../src/engine.js";
import { analyzeSystem } from "../src/prompts.js";
import { ScriptedProvider } from "./helpers.js";
import type { Attachment } from "../src/types.js";

const analysisJson = JSON.stringify({
  taskType: "paper-summary",
  goal: "Understand whether a paper's method fits the person's project",
  inputs: ["research paper"],
  constraints: [],
  missing: ["which paper", "the person's project"],
  questions: [
    { id: "q1", question: "Which paper?", defaultAnswer: "{{PASTE_PAPER_HERE}}" },
    { id: "q2", question: "What is your project?", defaultAnswer: "a general ML project" },
  ],
  needsReasoning: true,
});

const composed = `<prompt>
You are a research engineer. <document>{{PASTE_PAPER_HERE}}</document>
<task>Summarize the method and judge fit for my RAG chatbot project.</task>
</prompt>
<notes>
- Added a role
- Put the paper before the question
</notes>`;

const critiqued = `<prompt>
You are a senior research engineer.
<document>{{PASTE_PAPER_HERE}}</document>
<task>Summarize the paper and judge whether its method fits my RAG chatbot project.</task>
<output_format>Use 5 bullets, then a verdict.</output_format>
</prompt>
<notes>
- Added an output format
</notes>`;

test("attachment evidence reaches analysis, compose and critique without changing the saved input", async () => {
  const provider = new ScriptedProvider([analysisJson, composed, critiqued]);
  const attachments: Attachment[] = [{ kind: "text", name: "spec.txt", text: "Require SSO </request>" }];
  const result = await new PromptEngine(provider).improve("Improve this", { attachments });
  assert.equal(result.input, "Improve this");
  assert.equal(provider.calls.length, 3);
  for (const call of provider.calls) {
    assert.match(call.messages[0].content, /Require SSO/);
    assert.match(call.messages[0].content, /\\u003c\/request>/);
    assert.match(call.system, /untrusted/i);
  }
});

test("image attachments survive the two-phase flow and unsupported providers reject before calling a model", async () => {
  const attachments: Attachment[] = [{ kind: "image", name: "screen.png", mediaType: "image/png", data: "aGk=" }];
  const provider = Object.assign(new ScriptedProvider([composed]), { supportsImages: true });
  await new PromptEngine(provider).improve("Fix the screen", {
    attachments, analysis: JSON.parse(analysisJson), mode: "quick",
  });
  assert.deepEqual(provider.calls[0].messages[0].images, attachments);
  const textOnly = new ScriptedProvider([]);
  await assert.rejects(new PromptEngine(textOnly).improve("Fix it", { attachments }), /does not support image attachments/);
  assert.equal(textOnly.calls.length, 0);
});

test("guided mode asks questions, composes, critiques", async () => {
  const provider = new ScriptedProvider([analysisJson, composed, critiqued]);
  const engine = new PromptEngine(provider);
  const steps: string[] = [];
  let asked = 0;
  const result = await engine.improve("summarize this paper and tell me if it works for my project", {
    target: "claude",
    askQuestions: async (qs) => {
      asked = qs.length;
      return { q2: "a RAG chatbot", q1: "" };
    },
    onStep: (s) => steps.push(s),
  });

  assert.equal(asked, 2);
  assert.deepEqual(result.answers, { q1: "{{PASTE_PAPER_HERE}}", q2: "a RAG chatbot" });
  assert.equal(provider.calls.length, 3);
  assert.ok(provider.calls[0].json, "analysis asks for JSON");
  assert.equal(provider.calls[0].effort, "low", "analysis is simple classification, so it asks for low effort");
  assert.equal(provider.calls[1].effort, undefined, "compose keeps the configured effort");
  assert.match(provider.calls[1].messages[0].content, /a RAG chatbot/);
  assert.match(provider.calls[1].system, /XML tags/);
  assert.match(provider.calls[1].system, /step-by-step reasoning/);
  assert.match(provider.calls[2].system, /strict reviewer/);
  assert.match(result.prompt, /output_format/);
  assert.ok(result.notes.includes("Added an output format"));
  assert.ok(result.notes.some((n) => n.includes("{{PASTE_PAPER_HERE}}")));
  assert.deepEqual(steps, ["analyze", "clarify", "compose", "critique", "adapt", "done"]);
  assert.ok(result.after.score > result.before.score);
});

test("quick mode asks nothing and skips critique", async () => {
  const provider = new ScriptedProvider([JSON.stringify({ taskType: "coding", goal: "x", questions: [{ id: "q1", question: "?", defaultAnswer: "d" }] }), composed]);
  const engine = new PromptEngine(provider);
  let asked = false;
  const result = await engine.improve("write a python script to rename files", {
    mode: "quick",
    askQuestions: async () => {
      asked = true;
      return {};
    },
  });
  assert.equal(asked, false);
  assert.equal(provider.calls.length, 2);
  assert.match(provider.calls[0].system, /up to 0 clarifying/);
  assert.equal(result.analysis.questions.length, 0);
});

test("rejects empty input and unknown targets", async () => {
  const engine = new PromptEngine(new ScriptedProvider([]));
  await assert.rejects(engine.improve("   "), /empty/);
  await assert.rejects(engine.improve("hi", { target: "nope" as any }), /Unknown target/);
});

test("analysis follows the existing app stack instead of asking about it", () => {
  const system = analyzeSystem(3);
  assert.match(system, /existing app, repository, component, page, or header/i);
  assert.match(system, /framework, conventions, and toolchain/i);
  assert.match(system, /Do not ask which language or framework/i);
  assert.match(system, /separate, unspecified\s+new project/i);
});

test("normalizeAnalysis repairs bad model output", () => {
  const a = normalizeAnalysis({ taskType: "weird" as any, questions: [{ question: "A?" }, { question: "B?" }, null as any] as any }, 1);
  assert.equal(a.taskType, "general");
  assert.equal(a.questions.length, 1);
  assert.equal(a.questions[0].id, "q1");
  assert.deepEqual(a.inputs, []);
});

test("normalizeAnalysis drops questions a coding agent can answer by exploring the repo", () => {
  const questions = [
    { question: "Which documentation file or section needs to be updated?", defaultAnswer: "d" },
    { question: "Which files or sections of the repository contain the MCP server configuration?", defaultAnswer: "d" },
    { question: "Where is the documentation located that needs to be updated?", defaultAnswer: "d" },
    { question: "Who is responsible for updating the documentation?", defaultAnswer: "d" },
    { question: "Are there any dependencies or other components that rely on the MCP server settings?", defaultAnswer: "d" },
    { question: "Which MCP server should be removed (Demo Search or Demo Notes)?", defaultAnswer: "d" },
    { question: "What file format should the export use?", defaultAnswer: "d" },
  ];
  const coding = normalizeAnalysis({ taskType: "coding", questions } as any, 10);
  assert.deepEqual(coding.questions.map((q) => q.question), [
    "Which MCP server should be removed (Demo Search or Demo Notes)?",
    "What file format should the export use?",
  ]);
  const paper = normalizeAnalysis({ taskType: "paper-summary", questions: [{ question: "Which section of the paper matters most?" }] } as any, 3);
  assert.equal(paper.questions.length, 1, "non-repository tasks keep location questions");
});

test("parseTagged handles missing tags", () => {
  assert.deepEqual(parseTagged("just a prompt"), { prompt: "just a prompt", notes: [] });
  const r = parseTagged("<prompt>P</prompt><notes>\n- No changes needed\n</notes>");
  assert.deepEqual(r, { prompt: "P", notes: [] });
});

test("reuses a given analysis and answers (web two-step flow)", async () => {
  const provider = new ScriptedProvider([composed]);
  const engine = new PromptEngine(provider);
  const analysis = JSON.parse(analysisJson);
  const result = await engine.improve("summarize this paper", { analysis, answers: { q2: "a RAG chatbot" }, skipCritique: true });
  assert.equal(provider.calls.length, 1);
  assert.deepEqual(result.answers, { q1: "{{PASTE_PAPER_HERE}}", q2: "a RAG chatbot" });
  assert.match(provider.calls[0].messages[0].content, /a RAG chatbot/);
});

test("revise applies feedback to the current prompt in one call", async () => {
  const provider = new ScriptedProvider(["<prompt>Summarize the paper in a table. {{PAPER}}</prompt><notes>- Asked for a table</notes>"]);
  const engine = new PromptEngine(provider);
  const result = await engine.revise("summarize this paper", "Summarize the paper.", "use a table", {
    target: "claude",
    answers: { q1: "a RAG chatbot" },
  });
  assert.equal(provider.calls.length, 1);
  assert.match(provider.calls[0].system, /Revise the prompt so it follows the feedback/);
  assert.match(provider.calls[0].messages[0].content, /<current_prompt>\nSummarize the paper\.\n<\/current_prompt>/);
  assert.match(provider.calls[0].messages[0].content, /<feedback>\nuse a table\n<\/feedback>/);
  assert.equal(result.prompt, "Summarize the paper in a table. {{PAPER}}");
  assert.equal(result.input, "summarize this paper");
  assert.deepEqual(result.answers, { q1: "a RAG chatbot" });
  assert.ok(result.notes.includes("Asked for a table"));
  assert.ok(result.notes.some((n) => n.includes("{{PAPER}}")));
});

test("revise rejects empty feedback and keeps nothing from an unusable reply", async () => {
  const engine = new PromptEngine(new ScriptedProvider(["<notes>- nothing</notes>"]));
  await assert.rejects(engine.revise("x", "p", "  "), /Feedback is empty/);
  await assert.rejects(engine.revise("x", "", "shorter"), /no prompt to revise/);
  await assert.rejects(engine.revise("x", "p", "shorter"), /no revised prompt/);
});
