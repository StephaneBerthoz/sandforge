import { describe, expect, it } from 'vitest';
import { heapMeter, heldWhile } from './liveMemory.js';

const MB = 1024 * 1024;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('heapMeter', () => {
  it('measures what the heap holds, not what was let go', () => {
    const heapNow = heapMeter();
    const before = heapNow();
    const held = new Float64Array(4 * MB);
    const during = heapNow();

    // 32 MB of numbers held, less the little the measure itself may free.
    expect(during - before).toBeGreaterThan(held.byteLength * 0.9);
  });
});

describe('heldWhile', () => {
  it('says the most a run held at a time, whatever it let go meanwhile', async () => {
    const { result, most } = await heldWhile(async () => {
      let pages = 0;
      for (let page = 0; page < 40; page++) {
        // 8 MB of strings a page, 320 in all, each page let go for the next.
        const rows = Array.from({ length: 100_000 }, (_, n) => `${page}-${n}`.padEnd(64, '.'));
        await wait(10);
        pages += rows.length > 0 ? 1 : 0;
      }
      return pages;
    });

    expect(result).toBe(40);
    expect(most).toBeLessThan(60 * MB);
  });

  it('sees what a run keeps to its end', async () => {
    const kept: string[][] = [];
    const { most } = await heldWhile(async () => {
      for (let page = 0; page < 10; page++) {
        kept.push(Array.from({ length: 100_000 }, (_, n) => `${page}-${n}`.padEnd(64, '.')));
        await wait(10);
      }
    });

    expect(kept).toHaveLength(10);
    expect(most).toBeGreaterThan(60 * MB);
  });
});
