import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { keepStagingMark } from '../../src/modules/checkpoint/stagingMarks.js';
import { onTerminal } from '../testing/onTerminal.js';
import {
  QuestionInterrupted,
  stagedCloneQuestion,
  withStagingRefusal,
  type StagedClone,
} from './stagingAsk.js';

const ORG_ID = '00D000000000002AAA';

const clone = (over: Partial<StagedClone['args']> = {}, rows = 10_001): StagedClone => ({
  args: { target: 'UAT', json: false, yes: false, dryRun: false, rehearse: false, ...over },
  organizationId: ORG_ID,
  rows,
});

const UNCONFIRMED = {
  code: 'STAGING_UNCONFIRMED',
  message:
    'UAT is a sandbox marked Staging, which may hold real data. SandForge asks before a clone ' +
    'writes more than 10,000 records there. Clone refused; give --accept-staging to run it all ' +
    'the same. No record was written.',
};

const OVER_TOTAL = { code: 'MAX_TOTAL_EXCEEDED' as const, message: 'More than --max-total.' };

const going = (): AbortSignal => new AbortController().signal;

describe('what a clone asks of a sandbox marked Staging', () => {
  beforeEach(async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await keepStagingMark(ORG_ID, true);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await keepStagingMark(ORG_ID, false);
  });

  it('is refused past 10,000 records where nobody answers, after what else refuses it', async () => {
    await expect(withStagingRefusal([], clone({ json: true }), going())).resolves.toEqual([
      UNCONFIRMED,
    ]);
    await expect(
      withStagingRefusal([OVER_TOTAL], clone({ dryRun: true }), going()),
    ).resolves.toEqual([OVER_TOTAL, UNCONFIRMED]);
    // --yes answers for the clone's own question, never for this one, whatever the terminal.
    await expect(
      onTerminal('UAT', () => withStagingRefusal([], clone({ yes: true }), going())),
    ).resolves.toEqual([UNCONFIRMED]);
  });

  it('is asked nothing at 10,000 records, once the line accepts it, nor of a rehearsal, which keeps nothing', async () => {
    const json = { json: true };
    await expect(withStagingRefusal([], clone(json, 10_000), going())).resolves.toEqual([]);
    await expect(
      withStagingRefusal([], clone({ ...json, acceptStaging: true }), going()),
    ).resolves.toEqual([]);
    await expect(
      withStagingRefusal([OVER_TOTAL], clone({ ...json, rehearse: true }), going()),
    ).resolves.toEqual([OVER_TOTAL]);
  });

  it('asks for the alias at a terminal, and stops on anything else', async () => {
    await expect(
      onTerminal('UAT', () => withStagingRefusal([], clone(), going())),
    ).resolves.toEqual([]);
    await expect(onTerminal('y', () => withStagingRefusal([], clone(), going()))).resolves.toEqual([
      { code: 'DECLINED', message: 'Nothing was written.' },
    ]);
  });

  it('says it in the question of a clone that puts one of its own, and asks once', async () => {
    await expect(
      onTerminal('n', () => withStagingRefusal([], clone(), going(), true)),
    ).resolves.toEqual([]);
    await expect(stagedCloneQuestion(clone(), 'Write it?')).resolves.toBe(
      'UAT is a sandbox marked Staging, which may hold real data. Write it?',
    );
    await expect(stagedCloneQuestion(clone({}, 10_000), 'Write it?')).resolves.toBe('Write it?');
  });

  it('ends as a clone interrupted at its question when a Ctrl-C comes as it waits', async () => {
    const stop = new AbortController();
    const asked = onTerminal('', async () => {
      stop.abort();
      return withStagingRefusal([], clone(), stop.signal);
    });
    await expect(asked).rejects.toBeInstanceOf(QuestionInterrupted);
  });
});
