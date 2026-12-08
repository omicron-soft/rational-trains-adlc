// The fixture's small suite (#1757), a stand-in for Vitest: it writes the json-summary its coverage flags ask for,
// 30 of 40 lines, 33 of 44 statements, 5 of 10 branches and 8 of 10 functions; none without the cloud run's scope.
import fs from 'node:fs';
import path from 'node:path';

const flag = '--coverage.reportsDirectory=';
const dir = process.argv.find((arg) => arg.startsWith(flag))?.slice(flag.length);
if (!dir || !process.argv.includes('--coverage.exclude=src/test/**')) process.exit(1);
const metric = (covered, total) => ({ total, covered, skipped: 0, pct: Math.round((covered / total) * 10000) / 100 });
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'coverage-summary.json'), JSON.stringify({ total: { lines: metric(30, 40), statements: metric(33, 44), branches: metric(5, 10), functions: metric(8, 10) } }));
