// @ts-check
// RT_OWNERS's GitHub side (#2001): the registry holds identities of any code host; the shape and the lookup are GitHub's.

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** GitHub's logins are case-blind, so RT_OWNERS keeps each in lower case, without an `@`. @param {unknown} raw @returns {string | null} */
export function identity(raw) {
  const login = String(raw ?? '').trim().replace(/^@/, '');
  return LOGIN.test(login) ? login.toLowerCase() : null;
}

/** RT_OWNERS as the wizard writes it: each login once, as identity() keeps it, anything else as typed. @param {unknown} raw */
export const ownersLine = (raw) => [...new Set(String(raw ?? '').split(',').map((o) => identity(o) ?? o.trim()).filter(Boolean))].join(',');

/** RT_OWNERS as the go's check compares it, in lower case; null where it is unset (#1979). @param {string | null | undefined} value */
export const ownersOf = (value) => (value ? value.split(',').map((o) => o.trim().toLowerCase()) : null);

/**
 * #1979: who ticked a go that RT_OWNERS does not list, `@login`, or `unknown` where no author was read; null where the
 * author is listed, or RT_OWNERS is unset. @param {string | null | undefined} author @param {string[] | null} owners
 */
export function notOwner(author, owners) {
  if (!owners) return null;
  const login = author === 'unknown' ? '' : String(author ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!login) return 'unknown';
  return owners.includes(login) ? null : `@${login}`;
}

/**
 * null for an organisation, an answer not read, or a login of no shape: never a guess.
 * @param {string} repo owner/name @param {(cmd: string, args: string[]) => { status: number | null, stdout: string }} run
 * @returns {string | null}
 */
export function userOwner(repo, run) {
  const r = run('gh', ['api', `repos/${repo}`, '--jq', '.owner.type + " " + .owner.login']);
  const [type, login] = r.status === 0 ? String(r.stdout).trim().split(' ') : [];
  return type === 'User' ? identity(login) : null;
}
