/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'import-cycle',
      comment: 'No import cycles. One finding is one import that is part of a cycle, so a cycle of three files is three.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'import-from-test',
      comment: 'Nothing outside a test/ folder imports from one. Test code is never what a command runs.',
      severity: 'error',
      from: { pathNot: '(^|/)test/' },
      to: { path: '(^|/)test/' },
    },
  ],
  options: {
    parser: 'tsc',
    doNotFollow: { path: 'node_modules' },
    // #881: a tree under a test's fixtures/ is another product's, read as data; above the root, the first product's files
    // a test reads only where the system is its rational-trains/.
    exclude: { path: ['(^|/)test/fixtures/[^/]+/', '^[.][.]/'] },
    enhancedResolveOptions: {
      extensions: ['.mjs', '.js', '.ts', '.mts', '.json'],
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
  },
};
