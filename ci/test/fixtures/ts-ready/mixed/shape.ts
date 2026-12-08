export type Shape = { width: number; height: number };

export const area = (s: Shape): number => s.width * s.height;
