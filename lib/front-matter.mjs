/** A SKILL.md's front matter, or null. @param {string} text @returns {{ name: string, description: string } | null} */
export function frontMatter(text) {
  const m = String(text).match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!m) return null;
  const lines = m[1].split('\n');
  const field = (/** @type {string} */ key) => lines.find((l) => l.startsWith(`${key}:`))?.slice(key.length + 1).trim() ?? '';
  return { name: field('name'), description: field('description') };
}
