import { describe, expect, it } from 'vitest';
import { removalLeavesRunOpen, statusLeavingRunOpen } from './removalLeftOpen.js';

const call = { objectApiName: 'Contact', rows: 20, at: '2026-12-05T13:42:11.598Z' };

describe('removalLeavesRunOpen', () => {
  it('leaves the run open while a call it stopped during is not settled', () => {
    expect(removalLeavesRunOpen(call, 0)).toBe(true);
    expect(removalLeavesRunOpen({ ...call, settled: false }, 0)).toBe(true);
    expect(removalLeavesRunOpen({ ...call, settled: true }, 0)).toBe(false);
  });

  it('leaves the run open while a Bulk API job of it is not answered', () => {
    expect(removalLeavesRunOpen(undefined, 1)).toBe(true);
    expect(removalLeavesRunOpen({ ...call, settled: true }, 2)).toBe(true);
    expect(removalLeavesRunOpen(undefined, 0)).toBe(false);
  });
});

describe('statusLeavingRunOpen', () => {
  it('says partial a removal that took all it set out to while the run stays open', () => {
    expect(statusLeavingRunOpen('success', call, 0)).toBe('partial');
    expect(statusLeavingRunOpen('success', undefined, 1)).toBe('partial');
    expect(statusLeavingRunOpen('success', { ...call, settled: true }, 0)).toBe('success');
    expect(statusLeavingRunOpen('success', undefined, 0)).toBe('success');
  });

  it('keeps any other ending as it is', () => {
    expect(statusLeavingRunOpen('failure', call, 1)).toBe('failure');
    expect(statusLeavingRunOpen('cancelled', call, 1)).toBe('cancelled');
    expect(statusLeavingRunOpen('partial', undefined, 0)).toBe('partial');
  });
});
