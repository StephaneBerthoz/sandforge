import { describe, expect, it } from 'vitest';
import { removalLeavesRunOpen, removalStatusLeavingRunOpen } from './syncRemovalOpen.js';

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

describe('removalStatusLeavingRunOpen', () => {
  it('says partial a removal that took all it set out to while the run stays open', () => {
    expect(removalStatusLeavingRunOpen('success', call, {}, true)).toBe('partial');
    expect(removalStatusLeavingRunOpen('success', undefined, { jobs: [job] }, true)).toBe(
      'partial',
    );
    expect(removalStatusLeavingRunOpen('success', undefined, {}, true)).toBe('success');
  });

  it('keeps any other ending as it is', () => {
    expect(removalStatusLeavingRunOpen('failure', call, {}, true)).toBe('failure');
    expect(removalStatusLeavingRunOpen('cancelled', call, {}, true)).toBe('cancelled');
  });
});
