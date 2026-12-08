import { isObject } from './context.mjs';

/** No line in it: a function that only moved is the same one (#1430). */
export const functionKey = (/** @type {{ namespace: string, name: string }} */ f) => `${f.namespace}/${f.name}`;

/** @param {any} fns @returns {{ run: string, commit: string | null, list: string[] } | null} */
export function functionList(fns) {
  if (fns === undefined) return null;
  const ok = isObject(fns) && typeof fns.run === 'string' && fns.run && (fns.commit === null || typeof fns.commit === 'string') && Array.isArray(fns.list) && fns.list.every((k) => typeof k === 'string');
  if (!ok) throw new Error('"functions" is not { run, commit, list } (the coverage run its list of functions over the bar came from)');
  return fns;
}

/** @param {any} from @returns {{ functions?: any[] }} */
export const withFunctions = (from) => (Array.isArray(from?.functions) ? { functions: from.functions } : {});

/**
 * Never from a run whose count was refused: a new function would enter the list it is named against.
 * @param {any} tool @param {{ run?: string | null, refused: any[], commitOf: (run: string) => { commit: string } | null }} o
 */
export function listFrom(tool, { run, refused, commitOf }) {
  const scored = withFunctions(tool).functions;
  return scored && run && !refused.length ? { functions: { run, commit: commitOf(run)?.commit ?? null, list: scored.map(functionKey).sort() } } : {};
}
