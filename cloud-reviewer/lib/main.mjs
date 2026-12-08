import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Realpath on both sides: argv through a symlink, or with a space or %, never equals import.meta.url. */
export function isMain(url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

// A caller piping through `tail` sees exit 0: the last line, not the status, says no review ran.
export const refusedLine = (name, what = 'no review ran') => `${name}: ${what} (exit 1)`;

export function runMain(name, main, { what = 'no review ran', exit = (code) => process.exit(code), write = (s) => process.stderr.write(s) } = {}) {
  return Promise.resolve()
    .then(main)
    .catch((error) => {
      write(`${name}: ${error?.message ?? error}\n${refusedLine(name, what)}\n`);
      exit(1);
    });
}
