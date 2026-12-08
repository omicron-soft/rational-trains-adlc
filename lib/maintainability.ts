// Halstead volume and the Maintainability Index per file: telemetry, never a gate. The counting rules are in
// docs/designs/static-analysis/eslint.md; a change to them changes every figure.

/** Under the plugin name `eslint.mjs` registers. */
export const HALSTEAD_ID = 'rt-maintainability/halstead';
/** Total operators, total operands, distinct operators, distinct operands. */
const HALSTEAD = /^halstead (\d+) (\d+) (\d+) (\d+)$/;

const quoted = (text: string) => (text ? JSON.stringify(text) : '');

// A string operand is keyed by its value, so `'a'`, `"a"` and a template's `a` are one; '' is nothing written.
const OPERAND = new Map<string, (node: any) => string>([
  ['Identifier', (n) => n.name],
  ['PrivateIdentifier', (n) => `#${n.name}`],
  ['JSXIdentifier', (n) => n.name],
  ['Literal', (n) => (typeof n.value === 'string' ? JSON.stringify(n.value) : n.raw)],
  ['TemplateElement', (n) => quoted(n.value.cooked ?? n.value.raw)],
  ['JSXText', (n) => quoted(n.value.trim())],
  ['ThisExpression', () => 'this'],
  ['Super', () => 'super'],
]);

// Counted as operators, these would make the figure follow the parser's tree shape rather than the code.
const SILENT = new Set(['Program', 'ExpressionStatement', 'ChainExpression', 'ClassBody', 'JSXOpeningElement', 'JSXOpeningFragment', 'JSXClosingFragment', 'JSXEmptyExpression', 'ImportSpecifier', 'ImportDefaultSpecifier', 'ExportSpecifier']);
const FLAGS = ['computed', 'optional', 'async', 'generator', 'delegate', 'static', 'await'];

type Node = { type: string; range: [number, number] } & Record<string, unknown>;

const silent = (node: Node) => SILENT.has(node.type) || node.shorthand === true || (node.type === 'VariableDeclarator' && !node.init);
const operatorOf = (node: Node) => [node.type, node.operator, node.kind, ...FLAGS.filter((flag) => node[flag] === true)].filter(Boolean).join(' ');
const add = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
const total = (map: Map<string, number>) => [...map.values()].reduce((a, b) => a + b, 0);

// Two nodes at one place (a shorthand key and value) are one operand; a JSX closing tag counts nothing.
export const HALSTEAD_RULE = {
  meta: { type: 'suggestion', schema: [] },
  create(context: { report: (descriptor: { node: Node; message: string }) => void }) {
    const operators = new Map<string, number>();
    const operands = new Map<string, number>();
    const places = new Set<number>();
    let closing = 0;
    return {
      '*'(node: Node) {
        if (node.type === 'JSXClosingElement') closing += 1;
        if (closing) return;
        const read = OPERAND.get(node.type);
        const operand = read ? read(node) : undefined;
        if (operand === undefined) {
          if (!silent(node)) add(operators, operatorOf(node));
        } else if (operand && !places.has(node.range[0])) {
          places.add(node.range[0]);
          add(operands, operand);
        }
      },
      'JSXClosingElement:exit'() {
        closing -= 1;
      },
      'Program:exit'(node: Node) {
        context.report({ node, message: `halstead ${total(operators)} ${total(operands)} ${operators.size} ${operands.size}` });
      },
    };
  },
};

type Message = { ruleId?: string | null; message?: string };

/** Each file's Halstead volume, N × log2(n); a file ESLint could not parse has none. */
export function volumesOf(results: Array<{ filePath: string; messages: Message[]; suppressedMessages?: Message[] }>): Map<string, number> {
  const volumes = new Map<string, number>();
  for (const file of results) {
    const message = [...file.messages, ...(file.suppressedMessages ?? [])].find((m) => m.ruleId === HALSTEAD_ID);
    if (!message) continue;
    const counts = HALSTEAD.exec(String(message.message))?.slice(1).map(Number);
    if (!counts) throw new Error(`${HALSTEAD_ID} reported a file with no counts`);
    const [N1, N2, n1, n2] = counts;
    volumes.set(file.filePath, n1 + n2 > 0 ? (N1 + N2) * Math.log2(n1 + n2) : 0);
  }
  return volumes;
}

/**
 * Microsoft's adapted index, 0 to 100; null where a logarithm has nothing to take.
 * @param volume Halstead volume @param cc summed over the file's functions
 * @param loc code lines without comments and blanks
 */
export function maintainability(volume: number, cc: number, loc: number): number | null {
  if (!(volume > 0 && loc > 0)) return null;
  return Math.max(0, ((171 - 5.2 * Math.log(volume) - 0.23 * cc - 16.2 * Math.log(loc)) * 100) / 171);
}
