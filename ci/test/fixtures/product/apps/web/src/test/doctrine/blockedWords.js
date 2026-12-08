export const BANNED_TERMS = [
  { term: 'top', why: "Ranks instruments. Allowed only about the reader's own holdings, never as a suggestion." },
  { term: 'best', why: 'A superlative about instruments.' },
  { term: 'advice', why: 'The product gives no advice.' },
];

/** `top` is banned as a ranking only: "the top of the page" and "on top of that" are places. */
export function matchesTerm(text, term) {
  const word = new RegExp(`(?<![\\p{L}\\p{N}])${term}(?![\\p{L}\\p{N}])`, 'iu');
  return term === 'top' ? new RegExp(`(?<![\\p{L}\\p{N}])top(?![\\p{L}\\p{N}])(?!\\s+of\\b)`, 'iu').test(text) : word.test(text);
}
