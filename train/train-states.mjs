// @ts-check
// #1517: no imports, so the Factory Center's browser-side core can load it.

/** `arrived` still owes its close-out or a manual step; `closed` owes nothing. */
export const FINISHED = Object.freeze(['arrived', 'closed']);

/** @param {unknown} state */
export const isFinished = (state) => FINISHED.includes(String(state));
