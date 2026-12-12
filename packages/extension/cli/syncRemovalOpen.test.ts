import { describe, expect, it } from 'vitest';
import { removalLeavesRunOpen } from './syncRemovalOpen.js';

const call = { objectApiName: 'Contact', rows: 20, at: '2026-12-05T13:42:11.598Z' };
const job = { ...call, rows: 250, job: '750000000000001AAA' };

describe('removalLeavesRunOpen', () => {
  it('leaves the run open while a call it stopped during is not settled', () => {
    expect(removalLeavesRunOpen(call, {}, true)).toBe(true);
    expect(removalLeavesRunOpen({ ...call, settled: true, by: 'sweep' }, {}, true)).toBe(false);
  });

  it('leaves the run open while a Bulk API job of it is not answered', () => {
    expect(removalLeavesRunOpen(undefined, { jobs: [job] }, true)).toBe(true);
    expect(removalLeavesRunOpen(undefined, { jobs: [] }, true)).toBe(false);
  });

  it('reads no job of a run taken back from its summary, which names none', () => {
    expect(removalLeavesRunOpen(undefined, { jobs: [job] }, false)).toBe(false);
  });
});
