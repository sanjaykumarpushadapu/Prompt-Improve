/** Weights of the overall rephrase score; they add up to 1. */
export const REPHRASE_SCORE_WEIGHTS = { semantic: 0.4, fidelity: 0.4, clarity: 0.2 } as const;

/** Offline quality report comparing a rephrased text with its original (no model calls). */
export interface RephraseQuality {
  /** Weighted overall score, 0–100. */
  score: number;
  /** Cosine similarity of word-frequency vectors, 0–100. Lexical, not embedding based. */
  semanticSimilarity: number;
  /** Share of protected technical terms kept exactly, 0–100 (exact match ratio). */
  technicalFidelity: number;
  /** Number of distinct technical terms found in the original. */
  termsChecked: number;
  /** Technical terms from the original that are missing or altered in the rephrased text. */
  missingTerms: string[];
  /** Flesch Reading Ease mapped to 1–5 (60+ reading ease = 5). */
  clarity: { before: number; after: number };
  /** Raw Flesch Reading Ease scores (higher is easier to read). */
  readingEase: { before: number; after: number };
}

/** Round to one decimal place for display. */
const round1 = (n: number) => Math.round(n * 10) / 10;
/** Limit `n` to the range [lo, hi]. */
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Cosine similarity (0–1) of the lowercase word-frequency vectors of two texts.
 * Two empty texts count as identical (1); one empty text as completely different (0).
 */
export function cosineSimilarity(a: string, b: string): number {
  // Unicode-aware word tokens; a trailing apostrophe part keeps contractions like "don't" as one word.
  const counts = (t: string) => {
    const m = new Map<string, number>();
    for (const w of t.toLowerCase().match(/[\p{L}\p{N}_]+(?:['’][\p{L}]+)?/gu) ?? []) m.set(w, (m.get(w) ?? 0) + 1);
    return m;
  };
  const va = counts(a);
  const vb = counts(b);
  // Guard the zero-norm cases before dividing.
  if (!va.size && !vb.size) return 1;
  if (!va.size || !vb.size) return 0;
  let dot = 0;
  for (const [w, n] of va) dot += n * (vb.get(w) ?? 0);
  const norm = (v: Map<string, number>) => Math.sqrt([...v.values()].reduce((s, n) => s + n * n, 0));
  return dot / (norm(va) * norm(vb));
}

/**
 * Terms a rephrase must keep verbatim: fenced and inline code, URLs, paths, identifiers
 * (camelCase, snake_case, dotted names), numbers and versions, CLI flags and acronyms.
 * Mirrors the "never change technical terminology" rule in the rephrase system prompt.
 */
export function technicalTerms(text: string): string[] {
  const terms = new Set<string>();
  // Extract code blocks, inline code and URLs whole, then blank them out so their pieces
  // are not counted again as separate words in the word scan below.
  let rest = text.replace(/```[\s\S]*?```/g, (block) => {
    terms.add(block);
    return " ";
  });
  rest = rest.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    terms.add(code);
    return " ";
  });
  rest = rest.replace(/\bhttps?:\/\/[^\s<>()\]]+[^\s<>()\].,;:!?'"]/g, (url) => {
    terms.add(url);
    return " ";
  });
  for (const raw of rest.split(/\s+/)) {
    // Strip sentence punctuation around the word, but keep inner dots, slashes and dashes.
    const w = raw.replace(/^[("'“‘[{<]+/, "").replace(/[)"'”’\]}>.,;:!?]+$/, "");
    if (!w) continue;
    const isTechnical =
      /\d/.test(w) || // numbers, versions, ports
      /[\\/]/.test(w) || // paths
      /[a-z][A-Z]/.test(w) || // camelCase
      /\w_\w/.test(w) || // snake_case
      /\w\.\w/.test(w) || // file.ts, obj.method
      /^--?[a-z]/i.test(w) || // CLI flags
      /^[A-Z]{2,}[0-9]*s?$/.test(w); // acronyms like API, JSON, URLs
    if (isTechnical) terms.add(w);
  }
  return [...terms];
}

/** Rough English syllable count used by the Flesch formula; always at least 1. */
function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (w.length <= 3) return 1;
  // Drop a silent final e/es/ed and a leading y, then count vowel groups as syllables.
  const groups = w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, "").replace(/^y/, "").match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups?.length ?? 1);
}

/** Flesch Reading Ease: 206.835 − 1.015 × words/sentence − 84.6 × syllables/word. Text without words counts as easy (100). */
export function fleschReadingEase(text: string): number {
  // Code is not prose; leave it out so snippets don't distort readability.
  const prose = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]+`/g, "code");
  const words = prose.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) ?? [];
  if (!words.length) return 100;
  // Sentences end at ., ! or ?, a blank line, or a list item; at least one avoids division by zero.
  const sentences = Math.max(1, prose.split(/[.!?]+(?=\s|$)|\n\s*\n|\n\s*[-*\d]/).filter((s) => /[A-Za-z]/.test(s)).length);
  const syl = words.reduce((s, w) => s + syllables(w), 0);
  return round1(206.835 - 1.015 * (words.length / sentences) - 84.6 * (syl / words.length));
}

/** Map Flesch Reading Ease to a 1–5 clarity rating; 60 ("plain English") and above is 5. */
export function clarityRating(readingEase: number): number {
  return round1(1 + (4 * clamp(readingEase, 0, 60)) / 60);
}

/**
 * Score how well a rephrased text keeps the original's meaning and technical terms, and how readable it is.
 * Offline and linear in text length. Terms count as kept only on an exact substring match.
 * Overall score weights: see `REPHRASE_SCORE_WEIGHTS`; clarity uses the rephrased text's rating only.
 */
export function scoreRephrase(original: string, rephrased: string): RephraseQuality {
  const semanticSimilarity = Math.round(cosineSimilarity(original, rephrased) * 100);
  const terms = technicalTerms(original);
  const missingTerms = terms.filter((t) => !rephrased.includes(t));
  // With nothing technical to protect, there is nothing the rephrase could have broken.
  const technicalFidelity = terms.length ? Math.round(((terms.length - missingTerms.length) / terms.length) * 100) : 100;
  const readingEase = { before: fleschReadingEase(original), after: fleschReadingEase(rephrased) };
  const clarity = { before: clarityRating(readingEase.before), after: clarityRating(readingEase.after) };
  const w = REPHRASE_SCORE_WEIGHTS;
  const score = Math.round(w.semantic * semanticSimilarity + w.fidelity * technicalFidelity + w.clarity * (clarity.after / 5) * 100);
  return { score, semanticSimilarity, technicalFidelity, termsChecked: terms.length, missingTerms, clarity, readingEase };
}
