interface Box {
  width: number;
}
// the area of a strip
export const area = (b: Box, scale: number = 1): number => b.width * scale;
