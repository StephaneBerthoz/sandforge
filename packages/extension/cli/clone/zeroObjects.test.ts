import { describe, expect, it } from 'vitest';
import { zeroObjectsFold } from './zeroObjects.js';

describe('the objects a clone’s dry run would write nothing of', () => {
  const lines = [
    '  [dry-run] Contact: 1 record(s) would be inserted',
    '  [dry-run] Account: 0 record(s) would be inserted',
    '  Skipped Product2 (out of scope: no parent in cache and not the root)',
    '  [dry-run] Case: 0 record(s) would be inserted',
    '  [dry-run] Lead: 0 record(s) would be inserted, 2 would be written by the platform',
  ];

  it('are held back and said in one line where their list ends', () => {
    const fold = zeroObjectsFold(true);

    const said = lines.filter((line) => !fold.holds(line));

    expect(said).toEqual([
      '  [dry-run] Contact: 1 record(s) would be inserted',
      '  Skipped Product2 (out of scope: no parent in cache and not the root)',
      '  [dry-run] Lead: 0 record(s) would be inserted, 2 would be written by the platform',
    ]);
    expect(fold.flush()).toEqual([
      '  [dry-run] 2 more objects: no record to write (--json names each)',
    ]);
    expect(fold.flush()).toEqual([]);
  });

  it('keeps an object that failed, and counts the simulated writes of nothing apart', () => {
    const fold = zeroObjectsFold(true);

    expect(fold.holds('  Simulated Lead: 0 would be inserted, 0 failed')).toBe(true);
    expect(fold.holds('  Simulated Case: 0 would be inserted, 3 failed')).toBe(false);
    expect(fold.holds('  Simulated Contact: 1 would be inserted, 0 failed')).toBe(false);
    expect(fold.flush()).toEqual([
      '  Simulated 1 more object: no record to write (--json names each)',
    ]);
  });

  it('holds back nothing of a real run', () => {
    const fold = zeroObjectsFold(false);

    expect(lines.some((line) => fold.holds(line))).toBe(false);
    expect(fold.flush()).toEqual([]);
  });
});
