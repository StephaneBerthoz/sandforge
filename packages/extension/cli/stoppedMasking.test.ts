import { describe, expect, it } from 'vitest';

import {
  giveUpQuestion,
  recognizedSinceLines,
  resumedStoppedWhen,
  resumeRefusal,
} from './stoppedMasking.js';

const OF = { org: 'ORG', storeDir: '/store' };
const SAVED = '2026-12-01T10:00:00.000Z';

describe('why a resume finds nothing to carry on', () => {
  it('says what the handler read of the last run first, under its code', () => {
    expect(
      resumeRefusal(
        {
          resumeRefused: 'Its slice 2 is gone.',
          resumeRefusedCode: 'SNAPSHOT_DAMAGED',
          sliceSet: { setId: 'set-1' } as never,
        },
        OF,
      ),
    ).toEqual({ code: 'SNAPSHOT_DAMAGED', message: 'Its slice 2 is gone.' });
    expect(resumeRefusal({ resumeRefused: 'Its journal does not read.' }, OF).code).toBe(
      'NOTHING_TO_RESUME',
    );
  });

  it('names the set of slices open for another request, or the run that was given others', () => {
    expect(resumeRefusal({ sliceSet: { setId: 'set-1' } as never }, OF).message).toContain(
      'set set-1 of this template is open on ORG',
    );
    const { message } = resumeRefusal({ stoppedRun: { id: 'run-1', savedAt: SAVED } }, OF);
    expect(message).toContain(`run run-1 of this template, which stopped at ${SAVED}`);
    expect(message).toContain('--abandon gives it up');
    expect(message).toContain('this line without --resume masks every record it selects');
  });

  it('says there is none, and where it looked', () => {
    expect(resumeRefusal({}, OF)).toEqual({
      code: 'NOTHING_TO_RESUME',
      message:
        'There is nothing to resume: no run of this template, object and filter stopped short ' +
        'in /store.',
    });
  });
});

describe('what a resume of the automatic template leaves', () => {
  const run = { id: 'run-1', savedAt: SAVED };

  it('names the fields and the line that masks them', () => {
    expect(recognizedSinceLines({ ...run, recognizedSince: ['Contact.Title'] })).toEqual([
      '    left as they are by a resume, personal in the org since that run began: ' +
        'Contact.Title. The same line without --resume masks them, on every record',
    ]);
  });

  it('says a read refused is not known, and nothing when there is nothing to say', () => {
    expect(recognizedSinceLines({ ...run, recognizedSinceUnread: 'Contact: refused' })).toEqual([
      '    whether the org has personal fields that run did not mask is not known: ' +
        'Contact: refused',
    ]);
    expect(recognizedSinceLines(run)).toEqual([]);
    expect(recognizedSinceLines(undefined)).toEqual([]);
  });
});

describe('when a run a resume carries on stopped', () => {
  it('is a time it is known by, or one it stopped after when its place was made again', () => {
    const savedAt = '2026-12-12T10:00:00.000Z';
    expect(resumedStoppedWhen({ savedAt })).toBe(`at ${savedAt}`);
    expect(resumedStoppedWhen({ savedAt, rebuilt: true })).toBe(`after ${savedAt}`);
  });
});

describe('the question before a run is given up', () => {
  it('names the run and when it stopped, or what was kept that does not read', () => {
    expect(giveUpQuestion({ stopped: { runId: 'run-1', at: SAVED } }, 'GDPR', 'ORG')).toMatch(
      /^Give up run run-1 of GDPR on ORG, stopped at 2026-12-01T10:00:00\.000Z\? No resume/,
    );
    expect(giveUpQuestion({ stopped: {} }, 'GDPR', 'ORG')).toMatch(
      /^Give up what was kept of the last masking run of GDPR on ORG, which does not read\?/,
    );
  });

  it('asks nothing when no run stopped, or one goes on', () => {
    expect(giveUpQuestion({}, 'GDPR', 'ORG')).toBeUndefined();
    expect(giveUpQuestion({ goesOn: 'run-1' }, 'GDPR', 'ORG')).toBeUndefined();
  });
});
