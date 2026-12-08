import { noun } from './greet.mjs';

const n = Number(process.argv[2]);
console.log(`${n} ${noun(n)}`);
