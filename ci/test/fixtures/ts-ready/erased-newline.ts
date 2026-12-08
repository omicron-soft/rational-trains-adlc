interface Point {
  /** across */
  readonly /* note */ value: number;
}
export const get = (p: Point): number => /* read */ p.value;
