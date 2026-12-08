import { headLine } from './head-lines.mjs';

export function bodyOf(gh, n) {
  return JSON.parse(gh(['issue', 'view', String(n), '--json', 'title,body']));
}

export const head = (issue) => headLine(issue.body, 'Version');
