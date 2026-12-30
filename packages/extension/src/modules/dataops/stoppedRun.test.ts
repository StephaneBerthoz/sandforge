import { describe, expect, it } from 'vitest';

import { givenUpMessage, goesOnMessage, stoppedWhen, unseenFieldWay } from './stoppedRun.js';

const SAID = {
  orgName: 'DEV',
  restore: (id: string) => `the same command with --restore ${id} puts its values back`,
  isKept: () => true,
};

describe('what a run given up says', () => {
  it('names the run, how its values come back, and what is left', () => {
    expect(givenUpMessage({ runId: 'run-1', at: '2026-12-01T10:00:00.000Z' }, SAID)).toBe(
      'Masking run run-1 on DEV, stopped at 2026-12-01T10:00:00.000Z, is given up: no resume ' +
        'carries it on. What it masked stays masked. The same command with --restore ' +
        'run-1-snapshot puts its values back until the retention deletes it. The records it ' +
        'left keep their values until a run masks them.',
    );
  });

  it('says that a run which read every record ended, and never that it stopped', () => {
    const given = { runId: 'run-1', at: '2026-12-01T10:00:00.000Z', ended: true };
    expect(givenUpMessage(given, SAID)).toContain(
      'Masking run run-1 on DEV, ended at 2026-12-01T10:00:00.000Z, is given up',
    );
  });

  it('says of a run whose end nothing kept that it stopped after the last time it is known to have run', () => {
    expect(stoppedWhen({ after: '2026-12-01T10:00:00.000Z' })).toBe(
      'after 2026-12-01T10:00:00.000Z',
    );
    expect(stoppedWhen({})).toBeUndefined();
    expect(givenUpMessage({ runId: 'run-1', after: '2026-12-01T10:00:00.000Z' }, SAID)).toContain(
      'Masking run run-1 on DEV, stopped after 2026-12-01T10:00:00.000Z, is given up',
    );
    expect(givenUpMessage({ runId: 'run-1' }, SAID)).toContain('Masking run run-1 on DEV is given');
  });

  it('offers no restore of a snapshot that is not kept', () => {
    expect(givenUpMessage({ runId: 'run-1' }, { ...SAID, isKept: () => false })).not.toContain(
      'puts its values back',
    );
  });

  it('says which of the records it left the org may mask all the same', () => {
    const unanswered = { records: 200, inBackup: true as const };
    expect(givenUpMessage({ runId: 'run-1' }, SAID, unanswered)).toMatch(
      /The records it left keep their values until a run masks them\. But the call it stopped during got no answer: the org may have masked the 200 record\(s\) it was sent\. A restore of its backup puts their values back\.$/,
    );
  });

  it('says what was kept of a run that does not read is gone', () => {
    const said = givenUpMessage({}, SAID);
    expect(said).toContain('What was kept of the last masking run of this template on DEV');
    expect(said).not.toContain('undefined');
  });

  it('says a run that goes on is not given up', () => {
    expect(goesOnMessage('run-1')).toContain('Masking run run-1 is still going on: stop it first');
  });
});

describe('the way out of a field the org hides', () => {
  const ways = { apply: 'the same line without --resume', abandon: '--abandon' };

  it('sends to the template whose rules can be edited', () => {
    expect(unseenFieldWay({ automatic: false, ...ways })).toBe(
      'or take the field out of the template',
    );
    expect(unseenFieldWay({ automatic: false, carriesOn: 'run', ...ways })).toBe(
      'or take the field out of the template',
    );
  });

  it('sends to a run that draws the rules again when SandForge drew them', () => {
    expect(unseenFieldWay({ automatic: true, carriesOn: 'run', ...ways })).toContain(
      '(the same line without --resume)',
    );
    expect(unseenFieldWay({ automatic: true, carriesOn: 'set', ...ways })).toContain(
      'or give the set up (--abandon)',
    );
    expect(unseenFieldWay({ automatic: true, ...ways })).toContain('or run again');
  });
});
