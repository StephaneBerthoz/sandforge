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
    expect(note).toContain(
      'What it left keeps its values, unless another masking has gone over it since: carry it on, or give it up',
    );
    expect(note).toContain('--resume or --abandon <its id>');
    expect(note).not.toContain('Example');

    expect(maskingsLeftNotes({ waiting: [waits('run-1'), waits('run-2')] })[0]).toMatch(
      /^2 maskings of its store stopped before their end.*run-1.*run-2/,
    );
  });

  it('says apart one that read every record and was refused some, and never that it stopped', () => {
    const notes = maskingsLeftNotes({
      waiting: [waits('run-1'), waits('run-2', { wentToEnd: true })],
    });
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/^a masking of its store stopped before its end.*run-1/);
    expect(notes[1]).toMatch(/^a masking of its store ended with something left, .*run-2/);
    expect(notes[1]).toContain('--resume or --abandon <its id>');
  });

  it('leaves out the one a run of the resource starts over, and the set its plan is refused for', () => {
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
    // Beside its own, the others are still named.
    expect(
      maskingsLeftNotes({
        waiting: [waits('run-1'), waits('run-2', { setId: 'set-2' })],
        checkpoint: { id: 'run-1' },
      })[0],
    ).toContain('set-2');
  });

  it('says apart those that go on in another process, its own among them, and never that they stopped', () => {
    const on = waits('run-1', { goesOn: true });
    const [note, ...more] = maskingsLeftNotes({ waiting: [on], checkpoint: { id: 'run-1' } });
    expect(more).toEqual([]);
    expect(note).toBe(
      'a masking of its store goes on in another process: run run-1 (Contact, held to a filter, ' +
        'with GDPR, 5 record(s) left, still going on). What it has not masked yet keeps its ' +
        'values: plan again once it has ended',
    );
    expect(note).not.toContain('Example');

    const both = maskingsLeftNotes({
      waiting: [on, waits('run-2'), waits('run-3', { setId: 'set-3', goesOn: true })],
    });
    expect(both).toHaveLength(2);
    expect(both[0]).toMatch(/^a masking of its store stopped before its end.*run-2/);
    expect(both[0]).not.toMatch(/run-1|set-3/);
    expect(both[1]).toMatch(/^2 maskings of its store go on in another process.*run-1.*set-3/);
    // The refusal of the plan says that one.
    const sliceSet = { setId: 'set-3' };
    expect(
      maskingsLeftNotes({
        waiting: [waits('run-3', { setId: 'set-3', goesOn: true })],
        sliceSet,
      }),
    ).toEqual([]);
  });

  it('reads a masking as the dry run lists it, and nothing else', () => {
    expect(isMaskingWaiting(waits('run-1'))).toBe(true);
    for (const other of [undefined, null, 'run-1', {}, { id: 'run-1' }, { id: 1, objects: [] }]) {
      expect(isMaskingWaiting(other)).toBe(false);
    }
    expect(isMaskingWaiting({ id: 'run-1', objects: [1] })).toBe(false);
  });
});
