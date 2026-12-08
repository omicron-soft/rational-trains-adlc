// @ts-check
/** `*` and `?` within a folder, `**` across folders, dot names included, unlike path.matchesGlob. @param {string} glob */
export const globRe = (glob) =>
  new RegExp(`^${glob.replace(/\*\*\/|\/\*\*$|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (m) => ({ '**/': '(?:.*/)?', '/**': '(?:/.*)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m] ?? `\\${m}`)}$`); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- a glob of the operator's own files, every RegExp metacharacter escaped but its own * and ?
