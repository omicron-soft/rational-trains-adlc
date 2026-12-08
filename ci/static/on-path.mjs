import fs from 'node:fs';
import path from 'node:path';

/** Whether `bin` is an executable on PATH. @param {string} bin @param {Record<string, string | undefined>} [env] */
export const onPath = (bin, env = process.env) =>
  String(env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)
    .some((dir) => {
      try {
        fs.accessSync(path.join(dir, bin), fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
