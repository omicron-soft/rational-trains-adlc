export function add(a, b) {
  return a + b;
}

export function pick(flag) {
  if (flag) return 'yes';
  return 'no';
}

export function grade(n) {
  if (n > 90) return 'A';
  if (n > 80) return 'B';
  if (n > 70) return 'C';
  if (n > 60) return 'D';
  if (n > 50) return 'E';
  if (n > 40) return 'F';
  if (n > 30) return 'G';
  return 'H';
}

export function route(kind) {
  switch (kind) {
    case 'a': return 1;
    case 'b': return 2;
    case 'c': return 3;
    case 'd': return 4;
    case 'e': return 5;
    case 'f': return 6;
    default: return 0;
  }
}

export class Ledger {
  total(items) {
    return items?.length ?? 0;
  }
}
