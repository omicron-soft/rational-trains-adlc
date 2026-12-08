export function isPositive(n) {
  return n > 0;
}

export function double(n) {
  return n * 2;
}

export function label(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  if (score >= 50) return 'E';
  if (score >= 40) return 'F';
  if (score >= 30) return 'G';
  return 'U';
}
