import { describe, expect, it, vi } from 'vitest';

import type { MaskingWaiting } from '@sandforge/shared';

import { typedWord } from './invocation.js';
import {
  giveUpQuestion,
  leftBesideLines,
  othersWaitingLines,
  recognizedSinceLines,
  resumedEndedWhen,
  resumeRefusal,
  waitingLines,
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
    expect(message).toContain('--abandon run-1 gives it up');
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

describe('when a run a resume carries on stopped, or ended', () => {
  const savedAt = '2026-12-12T10:00:00.000Z';

  it('is a time it is known by, or one it stopped after when its place was made again', () => {
    expect(resumedEndedWhen({ savedAt })).toBe(`stopped at ${savedAt}`);
    expect(resumedEndedWhen({ savedAt, rebuilt: true })).toBe(`stopped after ${savedAt}`);
  });

  it('is an end of one that read every record, and a stop of any other', () => {
    const contact = { objectApiName: 'Contact', done: true, toReadBack: 0, toRetry: 3 };
    const of = (over: Partial<typeof contact> & { putBack?: number }) =>
      resumedEndedWhen({ savedAt, objects: [contact, { ...contact, ...over }] });
    expect(of({})).toBe(`ended at ${savedAt}`);
    for (const over of [{ done: false }, { toReadBack: 2 }, { putBack: 1 }]) {
      expect(of(over)).toBe(`stopped at ${savedAt}`);
    }
    // Stopped as it deleted the field history of what it masked.
    expect(resumedEndedWhen({ savedAt, historyStopped: true, objects: [contact] })).toBe(
      `stopped at ${savedAt}`,
    );
  });
});

describe('the question before a run is given up', () => {
  const KEPT = {
    id: 'run-1',
    named: true,
    orgId: 'ORG',
    templateId: 'tpl-1',
    objects: ['Contact'],
  };

  it('says of one that read every record that it ended', () => {
    const checkpoint = {
      id: 'run-1',
      objects: [{ objectApiName: 'Contact', done: true, refused: ['003000000000001AAA'] }],
    } as unknown as NonNullable<Parameters<typeof giveUpQuestion>[0]['checkpoint']>;
    expect(giveUpQuestion({ ...KEPT, at: SAVED, checkpoint }, 'GDPR', 'ORG')).toContain(
      `Give up run run-1 of GDPR on ORG, ended at ${SAVED}?`,
    );
  });

  it('names the run and when it stopped, or what was kept that does not read', () => {
    expect(giveUpQuestion({ ...KEPT, at: SAVED }, 'GDPR', 'ORG')).toMatch(
      /^Give up run run-1 of GDPR on ORG, stopped at 2026-12-01T10:00:00\.000Z\? No resume/,
    );
    expect(giveUpQuestion({ ...KEPT, after: SAVED }, 'GDPR', 'ORG')).toContain(
      `Give up run run-1 of GDPR on ORG, stopped after ${SAVED}?`,
    );
    expect(giveUpQuestion({ ...KEPT, named: false }, 'GDPR', 'ORG')).toMatch(
      /^Give up what was kept of a masking run of GDPR on ORG, which does not read\?/,
    );
  });

  it('says, before it is given up, which records the org may still mask, a set as a run', () => {
    const unanswered = { records: 200, until: '2026-12-01T10:10:00Z', inBackup: true as const };
    const said =
      'But the call it stopped during got no answer: until 2026-12-01T10:10:00Z, the org may ' +
      'still mask the 200 record(s) it was sent. A restore of its backup, asked from then on, ' +
      'puts their values back.';
    expect(giveUpQuestion({ ...KEPT, at: SAVED }, 'GDPR', 'ORG', unanswered)).toContain(
      `until a run masks them. ${said} Nothing is written to the org.`,
    );
    const set = {
      setId: 'set-1',
      lastActivityAt: SAVED,
      size: 500,
      objects: [],
    } as unknown as NonNullable<Parameters<typeof giveUpQuestion>[0]['set']>;
    expect(giveUpQuestion({ ...KEPT, set }, 'GDPR', 'ORG', unanswered)).toContain(
      `puts back until the retention deletes them. ${said}`,
    );
  });

  it('asks nothing while it goes on', () => {
    expect(giveUpQuestion({ ...KEPT, goesOn: 'run-1' }, 'GDPR', 'ORG')).toBeUndefined();
  });
});

describe('the maskings that wait, each with its lines', () => {
  const FILTER = "LastName = 'A'";
  const WAITS: MaskingWaiting = {
    id: 'run-1',
    templateId: 'tpl-1',
    templateName: 'GDPR',
    objects: ['Contact'],
    where: FILTER,
    stoppedAt: SAVED,
    left: 5,
    resume: { objects: ['Contact'], where: FILTER },
  };

  it('says of those one left which the org may mask, still or already', () => {
    const until = '2026-12-01T10:10:00Z';
    const firstOf = (unanswered: MaskingWaiting['unanswered']) =>
      waitingLines([{ ...WAITS, unanswered }], { org: 'ORG' })[0];
    expect(firstOf({ records: 2, until })).toMatch(
      /, 5 record\(s\) left, 2 of a call without an answer, which the org may still mask until 2026-12-01T10:10:00Z$/,
    );
    expect(firstOf({ records: 2 })).toMatch(
      /, 5 record\(s\) left, 2 of a call without an answer, which the org may have masked$/,
    );
  });

  it('gives the whole line that carries one on, and the one that gives it up', () => {
    const [named, rest, giveUp] = waitingLines([WAITS], { org: 'ORG', store: '/my store' });
    expect(named).toBe(
      `  run run-1, stopped at ${SAVED}: Contact where LastName = '…', with GDPR, 5 record(s) left`,
    );
    expect(rest).toContain(
      ` anonymize --org ORG --template tpl-1 --object Contact --where ${typedWord(FILTER)} ` +
        `--store ${typedWord('/my store')} --resume`,
    );
    expect(giveUp).toContain(
      ` anonymize --org ORG --abandon run-1 --store ${typedWord('/my store')}`,
    );
  });

  it('gives that line without whom its filter names, relayed into the log of a job', () => {
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply');
    try {
      const [, rest] = waitingLines([WAITS], { org: 'ORG' });
      expect(rest).toContain(
        ` --object Contact --where ${typedWord("LastName = '…'")} --resume, with its own values ` +
          'in the place of …',
      );
      const [, whole] = waitingLines([{ ...WAITS, resume: { objects: ['Contact'] } }], {
        org: 'ORG',
      });
      expect(whole).toMatch(/ --object Contact --resume$/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('says of one that masked every record what its resume deletes, and no rest to mask', () => {
    const [named, rest] = waitingLines([{ ...WAITS, left: 0, historyOf: 240 }], { org: 'ORG' });
    expect(named).toMatch(
      /, 0 record\(s\) left, the field history and the feed of 240 it masked to delete$/,
    );
    expect(rest).toMatch(/^ {4}to delete them: .*--resume$/);
    const [both, more] = waitingLines([{ ...WAITS, historyOf: 240 }], { org: 'ORG' });
    expect(both).toContain('5 record(s) left, the field history and the feed of 240');
    expect(more).toMatch(/^ {4}to mask the rest: /);
  });

  it('says one killed stopped after it was last seen, not at a time nothing kept says', () => {
    const [named] = waitingLines([{ ...WAITS, stoppedAt: undefined, stoppedAfter: SAVED }], {
      org: 'ORG',
    });
    expect(named).toContain(`  run run-1, stopped after ${SAVED}: Contact`);
  });

  it('names a set by its own id, and the automatic template by its flag, of a line that names no object', () => {
    const [named, rest, giveUp] = waitingLines(
      [
        {
          ...WAITS,
          setId: 'set-1',
          templateId: 'tpl-auto-personal',
          objects: ['Contact', 'Lead'],
          where: undefined,
          left: undefined,
          resume: {},
        },
      ],
      { org: 'ORG' },
    );
    expect(named).toBe(`  set set-1, stopped at ${SAVED}: Contact, Lead, with GDPR`);
    expect(rest).toMatch(/--org ORG --anonymize-everything --resume$/);
    expect(giveUp).toMatch(/--org ORG --abandon set-1$/);
  });

  it('says why no line carries one on, and what one that goes on is', () => {
    const of = (over: Partial<MaskingWaiting>): string[] =>
      waitingLines([{ ...WAITS, resume: undefined, ...over }], { org: 'ORG' });
    expect(of({ notResumed: 'rulesChanged' })[1]).toContain(
      'the rules of its template changed since',
    );
    expect(of({ notResumed: 'templateGone', templateName: undefined }).join('\n')).toMatch(
      /a template deleted since[^]*only a new run masks what it left/,
    );
    expect(of({ notResumed: 'noPlace' })[1]).toContain('nothing kept of it says where it stopped');
    const [, gone, giveUp] = of({ notResumed: 'snapshotGone' });
    expect(gone).toContain(
      'the snapshot its resume reads is not kept: the same line without --resume masks every record again',
    );
    expect(giveUp).toContain('--abandon run-1');
    expect(of({ notResumed: 'otherOrg' })[1]).toContain(
      'it masked another org, a sandbox refreshed since: once it is given up, the same line',
    );
    expect(of({ where: undefined, filterUnknown: true }).join('\n')).toMatch(
      /its filter not kept[^]*its own line, with --resume/,
    );
    expect(of({ goesOn: true })).toEqual([
      "  run run-1 goes on: Contact where LastName = '…', with GDPR, 5 record(s) left",
    ]);
  });

  it('says how many wait, and nothing when none does', () => {
    expect(othersWaitingLines([], { org: 'ORG' })).toEqual([]);
    expect(othersWaitingLines(undefined, { org: 'ORG' })).toEqual([]);
    expect(othersWaitingLines([WAITS], { org: 'ORG' })[0]).toBe(
      'Another masking of ORG stopped before its end, and waits:',
    );
    expect(othersWaitingLines([WAITS, { ...WAITS, id: 'run-2' }], { org: 'ORG' })[0]).toBe(
      '2 other maskings of ORG stopped before their end, and wait:',
    );
  });

  it('says apart one that read every record and was refused some, and never that it stopped', () => {
    const ended: MaskingWaiting = { ...WAITS, id: 'run-3', wentToEnd: true };
    expect(othersWaitingLines([ended, WAITS], { org: 'ORG' })).toEqual([
      'Another masking of ORG stopped before its end, and waits:',
      ...waitingLines([WAITS], { org: 'ORG' }),
      'Another masking of ORG ended with something left, and waits:',
      ...waitingLines([ended], { org: 'ORG' }),
    ]);
    expect(waitingLines([ended], { org: 'ORG' })[0]).toContain(`  run run-3, ended at ${SAVED}: `);
    expect(leftBesideLines([ended], { org: 'ORG' })[0]).toBe(
      'A masking of ORG ended with something left, and what it left keeps its values, whatever ' +
        'is found here, unless another masking has gone over it since:',
    );
  });

  const GOES_ON: MaskingWaiting = { ...WAITS, id: 'run-2', setId: 'set-2', goesOn: true };

  it('says one another process still writes apart from those that wait, and never as stopped', () => {
    expect(othersWaitingLines([GOES_ON, WAITS], { org: 'ORG' })).toEqual([
      'Another masking of ORG stopped before its end, and waits:',
      ...waitingLines([WAITS], { org: 'ORG' }),
      'A masking of ORG goes on in another process:',
      ...waitingLines([GOES_ON], { org: 'ORG' }),
    ]);
    const several = [GOES_ON, { ...GOES_ON, id: 'run-3', setId: 'set-3' }];
    expect(othersWaitingLines(several, { org: 'ORG' })[0]).toBe(
      '2 maskings of ORG go on in another process:',
    );
  });

  it('leaves out the one its refusal said goes on, by its run or by its set, and calls no other what it named', () => {
    expect(othersWaitingLines([GOES_ON], { org: 'ORG' }, ['run-2'])).toEqual([]);
    expect(othersWaitingLines([GOES_ON], { org: 'ORG' }, ['set-2'])).toEqual([]);
    expect(othersWaitingLines([WAITS], { org: 'ORG' }, ['run-1'])).toEqual([
      'A masking of ORG stopped before its end, and waits:',
      ...waitingLines([WAITS], { org: 'ORG' }),
    ]);
    const both = [WAITS, { ...WAITS, id: 'run-3' }];
    expect(othersWaitingLines(both, { org: 'ORG' }, ['run-1', 'run-3'])[0]).toBe(
      '2 maskings of ORG stopped before their end, and wait:',
    );
  });

  it('says, after a verification, what those that stopped, and those that go on, leave with its values', () => {
    expect(leftBesideLines([], { org: 'ORG' })).toEqual([]);
    expect(leftBesideLines([WAITS, GOES_ON], { org: 'ORG' })).toEqual([
      'A masking of ORG stopped before its end, and what it left keeps its values, ' +
        'whatever is found here, unless another masking has gone over it since:',
      ...waitingLines([WAITS], { org: 'ORG' }),
      'A masking of ORG goes on in another process, and what it has not masked yet keeps its ' +
        'values, whatever is found here:',
      ...waitingLines([GOES_ON], { org: 'ORG' }),
    ]);
    expect(leftBesideLines([WAITS, { ...WAITS, id: 'run-2' }], { org: 'ORG' })[0]).toMatch(
      /^2 maskings of ORG stopped before their end, and what they left keeps its values/,
    );
  });
});
