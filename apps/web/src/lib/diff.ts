/** One run of text in a diff side; `changed` marks removed (left) or added (right) words. */
export interface DiffPart { text: string; changed: boolean }

/** Above this many token pairs the LCS table gets too slow for the browser, so the texts are shown without highlights. */
const MAX_CELLS = 4_000_000;

/**
 * Word-level diff of two texts for side-by-side display.
 * Returns the original split into kept/removed parts and the corrected text split into kept/added parts.
 * Whitespace tokens are kept so each side re-joins to its exact text.
 * Runs in O(n·m) time and memory (LCS table); very large inputs fall back to an unhighlighted result.
 */
export function wordDiff(before: string, after: string): { before: DiffPart[]; after: DiffPart[] } {
  // The capturing group keeps whitespace runs as their own tokens; filter drops empty strings.
  const a = before.split(/(\s+)/).filter(Boolean);
  const b = after.split(/(\s+)/).filter(Boolean);
  // Size guard: skip highlighting rather than freeze the tab on huge texts.
  if (a.length * b.length > MAX_CELLS) {
    return { before: [{ text: before, changed: false }], after: [{ text: after, changed: false }] };
  }
  // lcs[i][j] = length of the longest common subsequence of a[i..] and b[j..].
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const left: DiffPart[] = [];
  const right: DiffPart[] = [];
  // Merge neighbouring tokens with the same state so highlights cover whole phrases.
  const push = (parts: DiffPart[], text: string, changed: boolean) => {
    const last = parts[parts.length - 1];
    if (last && last.changed === changed) last.text += text;
    else parts.push({ text, changed });
  };
  let i = 0;
  let j = 0;
  // Walk the table from the start: equal tokens are kept on both sides; otherwise follow the
  // branch with the longer remaining LCS, preferring insertions (right) on ties.
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push(left, a[i++], false);
      push(right, b[j++], false);
    } else if (j < b.length && (i === a.length || lcs[i][j + 1] >= lcs[i + 1][j])) {
      push(right, b[j++], true);
    } else {
      push(left, a[i++], true);
    }
  }
  return { before: left, after: right };
}
