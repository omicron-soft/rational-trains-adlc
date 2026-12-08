import { isAllowed } from './allowlist.js';
import { BANNED_TERMS, matchesTerm } from './blockedWords.js';

/** Every use of a banned term in `text` the allowlist does not let go, as { term, sentence, why }. @param {string} text */
export function check(text) {
  const hits = [];
  for (const line of String(text ?? '').split('\n')) {
    for (const { term, why } of BANNED_TERMS) {
      if (!matchesTerm(line, term) || isAllowed(term, line.trim(), 'apps/web/src/content/release-notes.md')) continue;
      const sentence = line.trim().split(/(?<=[.!?])\s+/).find((s) => matchesTerm(s, term)) ?? line.trim();
      hits.push({ term, sentence, why });
    }
  }
  return hits;
}
