const ALLOWED = [{ term: 'advice', line: "Prices update automatically where available (* marks a price that isn't live yet). Not investment advice.", file: 'apps/web/src/pages/holdings/Holdings.js' }];

export const isAllowed = (term, line, file) => ALLOWED.some((a) => a.term === term && a.line === line && a.file === file);
