// A Playwright that is no browser, for sweep() itself (#1166): enough of the
// page for tools/qa/sweep.mjs to sign in and walk its pages on every profile,
// the unfold and the landscape pass. Every page renders, scrolls nowhere and
// has 44 px targets; what the page's checks find is `found(fn.name, viewport)`,
// so a test decides which profile sees what by the viewport it was opened at.
// `contexts` keeps each context's browser and options, in the order they were
// opened.
//
// apps/web/src/test/scripts/qaTools.test.js keeps a fake of its own (its
// harness runs in a node of its own, outside Vite); this one is the system
// side's, for the profiles and the checks.

export function fakePlaywright({ devices, found = () => null }) {
  const contexts = [];
  const launch = (browser) => async () => ({
    close: async () => {},
    newContext: async (options) => {
      contexts.push({ browser, options });
      const viewport = options.viewport;
      return {
        addInitScript: async () => {},
        route: async () => {},
        newPage: async () => {
          let at = 'about:blank';
          const main = { parentFrame: () => null };
          return {
            on: () => {},
            mainFrame: () => main,
            url: () => at,
            goto: async (url) => {
              at = url;
            },
            waitForLoadState: async () => {},
            waitForTimeout: async () => {},
            waitForURL: async () => {},
            setViewportSize: async () => {},
            screenshot: async () => {},
            getByPlaceholder: () => ({ fill: async () => {} }),
            getByRole: () => ({ click: async () => (at = new URL('/app/dashboard', at).href), count: async () => 0 }),
            evaluate: async (fn) => {
              const own = found(fn.name, viewport);
              if (own !== null && own !== undefined) return own;
              const src = String(fn);
              if (fn.name === 'tapTargetsInPage' || fn.name === 'hitAreasInPage' || fn.name === 'cutTextInPage') return [];
              if (fn.name === 'overflowInPage') return null;
              if (src.includes('innerText')) return 'A page of the app, with enough words on it to be one.';
              if (src.includes('__sweepMark =')) return { mark: 'm', path: new URL(at).pathname, y: 0, tab: null };
              if (src.includes('scrolls:')) return { mark: 'm', path: new URL(at).pathname, y: 0, scrolls: false, tab: null };
              if (src.includes('step:')) return { height: 100, step: 800 };
              return undefined;
            },
          };
        },
      };
    },
  });
  return { pw: { devices, webkit: { launch: launch('webkit') }, chromium: { launch: launch('chromium') } }, contexts };
}
