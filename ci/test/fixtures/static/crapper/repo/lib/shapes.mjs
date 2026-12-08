export const area = (shape) => {
  if (shape.kind === 'square') return shape.side ** 2;
  if (shape.kind === 'circle') return Math.PI * shape.r ** 2;
  return 0;
};
