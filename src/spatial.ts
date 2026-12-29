import type { Bounds } from './types.ts';

/**
 * Uniform 2D spatial hash grid for O(1) amortized radius and viewport-bounds queries.
 */
export class SpatialGrid<T> {
  readonly cellSize: number;
  private readonly cells = new Map<number, { x: number; y: number; item: T }[]>();

  constructor(cellSize = 256) {
    this.cellSize = cellSize;
  }

  private key(cx: number, cy: number): number {
    // Supports coordinates well beyond 6600x6600 without collisions
    return ((cx + 4096) << 15) | (cy + 4096);
  }

  insert(x: number, y: number, item: T): void {
    const cx = Math.floor(x / this.cellSize);
    const cy = Math.floor(y / this.cellSize);
    const k = this.key(cx, cy);
    let bucket = this.cells.get(k);
    if (!bucket) {
      bucket = [];
      this.cells.set(k, bucket);
    }
    bucket.push({ x, y, item });
  }

  queryRadius(x: number, y: number, r: number, out: T[] = []): T[] {
    const minCx = Math.floor((x - r) / this.cellSize);
    const maxCx = Math.floor((x + r) / this.cellSize);
    const minCy = Math.floor((y - r) / this.cellSize);
    const maxCy = Math.floor((y + r) / this.cellSize);
    const r2 = r * r;
    out.length = 0;

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this.cells.get(this.key(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const e = bucket[i];
          const dx = e.x - x;
          const dy = e.y - y;
          if (dx * dx + dy * dy <= r2) {
            out.push(e.item);
          }
        }
      }
    }
    return out;
  }

  queryBounds(bounds: Bounds, pad = 0, out: T[] = []): T[] {
    const minCx = Math.floor((bounds.left - pad) / this.cellSize);
    const maxCx = Math.floor((bounds.right + pad) / this.cellSize);
    const minCy = Math.floor((bounds.top - pad) / this.cellSize);
    const maxCy = Math.floor((bounds.bottom + pad) / this.cellSize);
    out.length = 0;

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this.cells.get(this.key(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const e = bucket[i];
          if (
            e.x >= bounds.left - pad &&
            e.x <= bounds.right + pad &&
            e.y >= bounds.top - pad &&
            e.y <= bounds.bottom + pad
          ) {
            out.push(e.item);
          }
        }
      }
    }
    return out;
  }
}
