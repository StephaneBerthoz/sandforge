import { describe, expect, it } from 'vitest';
import { keptNoValuesDetail, valuesKeptIn } from './valuesKept.js';

describe('where a masking run keeps the values it wrote over', () => {
  it('is its snapshot, its set of slices, or the snapshot of the run it carries on', () => {
    expect(valuesKeptIn({ own: 'run-1-snapshot', heldTo: 'run-1-snapshot' })).toBe(
      'run-1-snapshot',
    );
    expect(valuesKeptIn({ setId: 'run-1' })).toBe('run-1');
    expect(valuesKeptIn({ heldTo: 'run-1-snapshot' })).toBe('run-1-snapshot');
  });

  it('is nowhere for a run that kept none, which the audit trail keeps', () => {
    expect(valuesKeptIn({})).toBeNull();
    expect(keptNoValuesDetail(null)).toEqual({ keptNoValues: true });
    expect(keptNoValuesDetail('run-1-snapshot')).toEqual({});
  });
});
