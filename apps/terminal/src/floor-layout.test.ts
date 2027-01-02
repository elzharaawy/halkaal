import { describe, expect, it } from 'vitest';
import { layoutTables } from './floor-layout';

const plan = { width: 900, height: 400 };
const table = (id: string, posX: number, posY: number, width = 126, height = 112) => ({
  id,
  posX,
  posY,
  width,
  height,
});

describe('layoutTables', () => {
  it('draws every table where HQ put it while there is room', () => {
    const { tables, height } = layoutTables([table('a', 20, 10), table('b', 60, 50)], plan);
    expect(tables).toEqual([
      { id: 'a', x: 117, y: 40, width: 126, height: 112 },
      { id: 'b', x: 477, y: 200, width: 126, height: 112 },
    ]);
    expect(height).toBe(400);
  });

  it('keeps a table inside the walls', () => {
    const at = (posX: number, posY: number) =>
      layoutTables([table('a', posX, posY)], plan).tables[0];
    expect(at(0, 0)).toMatchObject({ x: 0, y: 0 });
    expect(at(100, 100)).toMatchObject({ x: 774, y: 288 });
  });

  it('moves the second of two tables on one spot to the nearest free place', () => {
    const { tables } = layoutTables([table('a', 50, 20), table('b', 50, 20)], plan);
    expect(tables[0]).toMatchObject({ id: 'a', x: 387, y: 80 });
    expect(tables[1]).toMatchObject({ id: 'b', x: 387, y: 200 }); // below: nearer than beside it
  });

  it('never draws two tables on each other, nor one outside, however many and wherever they are', () => {
    // The same 300 floors on every run.
    let seed = 7;
    const upTo = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const sizes = [
      [126, 112],
      [142, 116],
      [152, 124],
      [264, 116],
    ] as const;
    for (let floor = 0; floor < 300; floor++) {
      const width = [440, 560, 922, 1400][upTo(4)]!;
      const wanted = Array.from({ length: upTo(31) }, (_, i) =>
        table(`t${i}`, upTo(101), upTo(101), ...sizes[upTo(4)]!),
      );
      const { tables, height } = layoutTables(wanted, { width, height: 360 });
      expect(tables).toHaveLength(wanted.length);
      for (const [i, a] of tables.entries()) {
        expect(a.x).toBeGreaterThanOrEqual(0);
        expect(a.y).toBeGreaterThanOrEqual(0);
        expect(a.x + a.width).toBeLessThanOrEqual(width);
        expect(a.y + a.height).toBeLessThanOrEqual(height);
        for (const b of tables.slice(i + 1)) {
          const apart =
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y;
          expect(apart, `floor ${floor}: ${a.id} and ${b.id}`).toBe(true);
        }
      }
      // The same plan whatever order the tables are in.
      expect(layoutTables([...wanted].reverse(), { width, height: 360 }).tables).toEqual(tables);
    }
  });
});
