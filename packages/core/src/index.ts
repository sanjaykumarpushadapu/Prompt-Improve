/**
 * Public API of `@prompt-improver/core`, consumed by the server and scripts from the built `dist/`.
 * Target profiles, templates and principles are exported selectively to keep internal helpers private.
 */
export * from "./types.js";
export * from "./engine.js";
export * from "./score.js";
export * from "./rephrase.js";
export * from "./rephraseScore.js";
export * from "./json.js";
export * from "./providers/index.js";
export { TARGETS, TARGET_IDS, isTargetId } from "./targets/profiles.js";
export type { TargetProfile } from "./targets/profiles.js";
export { TEMPLATES } from "./rules/templates.js";
export { PRINCIPLES } from "./rules/principles.js";
export * from "./env.js";
export * from "./events.js";
export * from "./eval.js";
export * from "./agent/index.js";
export * from "./learn/index.js";
