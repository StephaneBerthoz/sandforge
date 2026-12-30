import { describe, expect, it } from 'vitest';

import { EMPTY_FLAGS, EMPTY_RUN_NAMED, EMPTY_UNDO_FLAGS, emptyUndoHint } from './mcpEmptying.js';

describe('what the emptying tools say of the lines of their script', () => {
  it('offers the undo of a run that has one, by its call, and nothing of any other answer', () => {
    const offered = { result: { runId: 'em-20261113-101500-ab12', undo: { offered: true } } };
    expect(emptyUndoHint(offered)).toEqual([
      expect.stringContaining('empty_undo with run "em-20261113-101500-ab12" brings back'),
    ]);
    for (const answer of [
      undefined,
      null,
      'text',
      {},
      { result: { runId: '', undo: { offered: true } } },
      { result: { runId: 'em-1', undo: { offered: false } } },
    ]) {
      expect(emptyUndoHint(answer)).toEqual([]);
    }
  });

  it('names a parameter for each flag an undo takes, those of an emptying with them, and the call of the others', () => {
    expect(Object.keys(EMPTY_FLAGS)).toEqual(expect.arrayContaining(Object.keys(EMPTY_UNDO_FLAGS)));
    expect(Object.keys(EMPTY_RUN_NAMED)).toEqual(['--undo', '--resume', '--masking-store']);
  });
});
