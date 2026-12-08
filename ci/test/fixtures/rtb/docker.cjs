const fs = require('node:fs');

const args = process.argv.slice(2);
fs.appendFileSync(globalThis.cfg.log, `${JSON.stringify(args)}\n`);
if (args[0] === 'cp') fs.cpSync(globalThis.cfg.src, args[2], { recursive: true });
