import { headLine, type Line } from './head-lines.mjs';

type Issue = { title: string; body: string };

export function bodyOf(gh: (args: string[]) => string, n: number): Issue {
  return JSON.parse(gh(['issue', 'view', String(n), '--json', 'title,body']));
}

export const head = (issue: Issue): Line => headLine(issue.body, 'Version');
