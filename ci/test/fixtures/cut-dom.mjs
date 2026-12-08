// A page laid out by hand, for the sweep's in-page cut check (#1166): enough of
// the DOM for tools/qa/sweep.mjs's cutTextInPage to walk its text, measure it
// and read the boxes it sits in. No layout engine runs here: each element says
// where its box is and what its computed style is, and each text where its
// lines are, so a fixture is the geometry a browser would have measured.
//
//   el({ tag, cls, style, box, client, attrs }, ...children)  an element
//   text('words', ...lines)                                    a text node, one rect per line
//
// `box` is the border box ({ left, top, right, bottom }, viewport px); `client`
// the padding box as clientLeft/clientTop/clientWidth/clientHeight read it
// (default: the border box with no border). `style` is merged over the
// computed defaults below.

const DEFAULT_STYLE = Object.freeze({
  overflowX: 'visible',
  textOverflow: 'clip',
  display: 'block',
  clip: 'auto',
  clipPath: 'none',
  boxShadow: 'none',
  borderLeftWidth: '0px',
  borderLeftStyle: 'none',
  borderLeftColor: 'rgb(0, 0, 0)',
  borderRightWidth: '0px',
  borderRightStyle: 'none',
  borderRightColor: 'rgb(0, 0, 0)',
});

/** A side border a reader sees: 1 px, solid, a colour. */
export const BORDER = Object.freeze({ borderLeftWidth: '1px', borderLeftStyle: 'solid', borderLeftColor: 'rgb(60, 60, 60)', borderRightWidth: '1px', borderRightStyle: 'solid', borderRightColor: 'rgb(60, 60, 60)' });

/** A card's shadow, which draws its edge as plainly as a border. */
export const SHADOW = Object.freeze({ boxShadow: 'rgba(0, 0, 0, 0.2) 0px 1px 3px 0px' });

export function el({ tag = 'div', cls = '', style = {}, box, client, attrs = {} } = {}, ...children) {
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    className: cls,
    parentElement: null,
    children,
    attrs,
    style: { ...DEFAULT_STYLE, ...style },
    getBoundingClientRect: () => ({ ...box, width: box.right - box.left, height: box.bottom - box.top }),
    get clientLeft() {
      return client?.left ?? 0;
    },
    get clientTop() {
      return client?.top ?? 0;
    },
    get clientWidth() {
      return client?.width ?? box.right - box.left;
    },
    get clientHeight() {
      return client?.height ?? box.bottom - box.top;
    },
    get textContent() {
      return children.map((c) => c.textContent).join('');
    },
    closest(selector) {
      const wants = selector.split(',').map((s) => s.trim());
      const hit = (e) =>
        wants.some((w) => {
          const attr = /^\[([\w-]+)="([^"]*)"\]$/.exec(w);
          return attr ? e.attrs[attr[1]] === attr[2] : e.tagName === w.toUpperCase();
        });
      for (let e = node; e && e.nodeType === 1; e = e.parentElement) if (hit(e)) return e;
      return null;
    },
  };
  for (const c of children) c.parentElement = node;
  return node;
}

export function text(words, ...lines) {
  return { nodeType: 3, textContent: words, parentElement: null, lines: lines.map((l) => ({ ...l, width: l.right - l.left, height: l.bottom - l.top })) };
}

/**
 * Runs `fn` (cutTextInPage) with `body` as the page: document, NodeFilter and
 * getComputedStyle put in place for the call and taken away after it.
 */
export function inPage(body, fn) {
  const html = el({ tag: 'html', box: { left: 0, top: 0, right: 1040, bottom: 932 } }, body);
  const texts = [];
  const walk = (n) => (n.nodeType === 3 ? texts.push(n) : n.children.forEach(walk));
  walk(body);
  const page = {
    document: {
      documentElement: html,
      body,
      createTreeWalker: () => {
        let i = 0;
        return { nextNode: () => texts[i++] ?? null };
      },
      createRange: () => {
        let of = null;
        return {
          selectNodeContents: (n) => {
            of = n;
          },
          getClientRects: () => of.lines,
        };
      },
    },
    NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: (e) => e.style,
  };
  const before = Object.fromEntries(Object.keys(page).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(page)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    for (const [k, d] of Object.entries(before)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
}
