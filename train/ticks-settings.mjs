// @ts-check
import { loadSettings, REPO_ROOT } from '../lib/settings.mjs';

/**
 * #1147: the settings cron's ticks load, --root's on the HOME they run on, read once and only when an item asks.
 * @param {import('../lib/settings.mjs').Settings} settings the check's own HOME's
 * @param {import('./deployment.mjs').Io} io the check's own
 * @param {import('./deployment.mjs').Io} ticks `io` itself when the ticks run on the check's HOME
 * @returns {() => import('../lib/settings.mjs').Settings}
 */
export function ticksSettings(settings, io, ticks) {
  /** @type {import('../lib/settings.mjs').Settings | undefined} */
  let theirs;
  const load = () => {
    const loaded = loadSettings({ env: ticks.env, root: io.root, repoRoot: io.root ?? REPO_ROOT, probes: io.probes });
    loaded.check();
    return loaded;
  };
  return () => (ticks === io ? settings : (theirs ??= load()));
}
