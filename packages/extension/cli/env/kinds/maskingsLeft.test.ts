import { describe, expect, it } from 'vitest';
import type { MaskingWaiting } from '@sandforge/shared';

import { isMaskingWaiting, maskingsLeftNotes } from './maskingsLeft.js';

const waits = (id: string, over: Partial<MaskingWaiting> = {}): MaskingWaiting => ({
  id,
  templateId: 'tpl-1',
  templateName: 'GDPR',
  objects: ['Contact'],
  where: "LastName = 'Example'",
  stoppedAt: '2026-01-05T09:00:00.000Z',
  left: 5,
  ...over,
});

describe('the maskings left stopped that the plan of a mask resource names', () => {
  it('names each by its id, its objects and what it left, how to end it, and never its filter', () => {
    const [note, ...more] = maskingsLeftNotes({ waiting: [waits('run-1')] });

    expect(more).toEqual([]);
    expect(note).toContain('a masking of its store stopped before its end');
    expect(note).toContain('run-1');
    expect(note).toContain('Contact');
    expect(note).toContain('5 record(s)');
    expect(note).toContain('--resume or --abandon <its id>');
    expect(note).not.toContain('Example');

    expect(maskingsLeftNotes({ waiting: [waits('run-1'), waits('run-2')] })[0]).toMatch(
      /^2 maskings of its store stopped before their end.*run-1.*run-2/,
    );
  });

  it('leaves out the one a run of the resource starts over, the set its plan is refused for, and one that goes on', () => {
    expect(maskingsLeftNotes({})).toEqual([]);
    expect(maskingsLeftNotes({ waiting: [] })).toEqual([]);
    expect(maskingsLeftNotes({ waiting: [waits('run-1')], checkpoint: { id: 'run-1' } })).toEqual(
      [],
    );
    expect(maskingsLeftNotes({ waiting: [waits('run-1')], resumeRefusedRun: 'run-1' })).toEqual([]);
    expect(
      maskingsLeftNotes({
        waiting: [waits('run-1', { setId: 'set-1' })],
        sliceSet: { setId: 'set-1' },
      }),
    ).toEqual([]);
    expect(maskingsLeftNotes({ waiting: [waits('run-1', { goesOn: true })] })).toEqual([]);
    // Beside its own, the others are still named.
    expect(
      maskingsLeftNotes({
        waiting: [waits('run-1'), waits('run-2', { setId: 'set-2' })],
        checkpoint: { id: 'run-1' },
      })[0],
    ).toContain('set-2');
  });

  it('reads a masking as the dry run lists it, and nothing else', () => {
    expect(isMaskingWaiting(waits('run-1'))).toBe(true);
    for (const other of [undefined, null, 'run-1', {}, { id: 'run-1' }, { id: 1, objects: [] }]) {
      expect(isMaskingWaiting(other)).toBe(false);
    }
    expect(isMaskingWaiting({ id: 'run-1', objects: [1] })).toBe(false);
  });
});
