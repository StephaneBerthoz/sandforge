import type { MaskingWaiting } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { awaitedRefusal, backupsAwaited, leftForMasking } from './backupsAwaited.js';

/** A masking of contacts that stopped, and that a resume carries on. */
const stopped: MaskingWaiting = {
  id: 'mask-1',
  templateId: 'tpl-1',
  templateName: 'GDPR',
  objects: ['Contact'],
  left: 12,
  resume: { objects: ['Contact'] },
};
const inSlices: MaskingWaiting = { ...stopped, id: 'mask-2', setId: 'set-2' };

describe('the backups a masking that did not end reads to go on', () => {
  it('are the snapshot a run of whole objects took, and the set of a run in slices', () => {
    expect([...backupsAwaited([stopped, inSlices]).keys()]).toEqual(['mask-1-snapshot', 'set-2']);
  });

  it.each([
    { state: 'it still writes', more: { resume: undefined, goesOn: true as const }, read: true },
    { state: 'its filter was not kept', more: { resume: undefined }, read: true },
    // Its resume goes on once the template has its rules back.
    {
      state: 'its rules changed since',
      more: { resume: undefined, notResumed: 'rulesChanged' as const },
      read: true,
    },
    {
      state: 'its template is gone',
      more: { resume: undefined, notResumed: 'templateGone' as const },
      read: false,
    },
    {
      state: 'it masked an org refreshed since',
      more: { resume: undefined, notResumed: 'otherOrg' as const },
      read: false,
    },
  ])('are read by one when $state: $read', ({ more, read }) => {
    expect(backupsAwaited([{ ...stopped, ...more }]).size).toBe(read ? 1 : 0);
  });

  it('refuse their deletion with the masking named, what it costs, and what accepts it where it is asked', () => {
    const onLine = awaitedRefusal([stopped], true);
    expect(onLine).toEqual({
      code: 'BACKUP_AWAITED',
      message:
        'A masking stopped before its end reads this backup to go on: run mask-1 (Contact, with ' +
        'GDPR, 12 record(s) left). Once deleted, no resume carries this masking on, and what it ' +
        'left keeps its values until a run masks it. Nothing was deleted. Resume this masking or ' +
        'give it up first, or delete all the same with --accept-waiting-masking.',
    });
    const onPage = awaitedRefusal([stopped, inSlices], false).message;
    expect(onPage).toContain('2 maskings stopped before their end read these backups to go on');
    expect(onPage).toContain('with the box of the question ticked.');
    expect(onPage).not.toContain('--accept');
    expect(awaitedRefusal([inSlices], true).message).toContain(
      'reads this set to go on: set set-2',
    );
  });

  it('are not deleted at all while the masking still writes', () => {
    const { code, message } = awaitedRefusal([{ ...stopped, goesOn: true }, inSlices], true);
    expect(code).toBe('BACKUP_BUSY');
    expect(message).toContain('run mask-1 (Contact, with GDPR, 12 record(s) left, still going on)');
    expect(message).not.toContain('set-2');
    expect(message).not.toContain('--accept-waiting-masking');
  });

  it('are said in the log when the retention leaves them', () => {
    expect(leftForMasking('backup mask-1-snapshot', stopped)).toBe(
      'Left backup mask-1-snapshot although it is past its retention: a masking that did not end ' +
        'reads it to go on, run mask-1 (Contact, with GDPR, 12 record(s) left). It goes once that ' +
        'one has ended, or is given up',
    );
  });
});
