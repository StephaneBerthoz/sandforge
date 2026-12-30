import { describe, expect, it } from 'vitest';
import { actionOfRun, openWritesOf } from './openWrites.js';
import { readRunFile } from './SyncRunCreations.js';

const AT = '2026-09-20T10:02:05.000Z';
const from = Date.parse(AT);
const MINUTE = 60_000;
const ID = '001000000000001AAA';
const JOB = '750000000000001AAA';

/** A run's file as it is read, its first line then `lines`. */
const kept = (...lines: unknown[]) => {
  const head = {
    run: {
      runId: 'r',
      configId: 'c',
      configName: 'c',
      sourceOrgId: 's',
      targetOrgId: 't',
      startedAt: AT,
      answersNameJobs: true,
    },
  };
  const run = readRunFile([head, ...lines].map((line) => JSON.stringify(line)).join('\n'));
  if (!run) throw new Error('the file does not read');
  return run;
};

describe('openWritesOf', () => {
  it('says nothing of a run whose every call was answered', () => {
    expect(
      openWritesOf(
        kept(
          { sending: { object: 'Account', rows: 1, at: AT } },
          { object: 'Account', created: [ID], at: AT },
        ),
      ),
    ).toEqual([]);
  });

  it('names the call it was killed in for ten minutes, and one that broke, until each is settled', () => {
    const sending = { sending: { object: 'Account', rows: 30, at: AT } };
    const call = { objectApiName: 'Account', from, to: from + 10 * MINUTE };

    expect(openWritesOf(kept(sending))).toEqual([call]);
    const broken = { broken: { object: 'Account', rows: 30, at: AT, brokeAt: AT } };
    const ended = { end: { at: AT, status: 'partial' } };
    expect(openWritesOf(kept(sending, broken, ended))).toEqual([call]);
    const settled = (by: string) => ({
      callSettled: { object: 'Account', at: AT, settledAt: AT, by },
    });
    expect(openWritesOf(kept(sending, broken, ended, settled('sweep')))).toEqual([]);
    // Settled at a word, it left its records in the org, which nothing names.
    expect(openWritesOf(kept(sending, broken, ended, settled('accepted')))).toEqual([call]);
  });

  it('names an upsert that went on with one more send from its first on, settled at a word too', () => {
    const last = new Date(from + 8 * MINUTE).toISOString();
    const sends = [AT, last].map((at) => ({
      sending: { object: 'Account', rows: 30, at, upsert: true },
    }));
    const call = { objectApiName: 'Account', from, to: from + 18 * MINUTE };
    const settled = {
      callSettled: { object: 'Account', at: last, settledAt: last, by: 'accepted' },
    };

    expect(openWritesOf(kept(...sends))).toEqual([call]);
    expect(openWritesOf(kept(...sends, settled))).toEqual([call]);
    const broken = { broken: { object: 'Account', rows: 30, at: last, brokeAt: last } };
    expect(openWritesOf(kept(...sends, broken, settled))).toEqual([call]);
  });

  it('names a Bulk API job for a day, answered at a word too, and not once the org told its records', () => {
    const sending = { sending: { object: 'Lead', rows: 300, at: AT, job: JOB } };
    const job = { objectApiName: 'Lead', from, to: from + 24 * 60 * MINUTE };
    const answer = { object: 'Lead', created: [], at: AT, job: JOB, readBack: true };

    expect(openWritesOf(kept(sending))).toEqual([job]);
    expect(openWritesOf(kept(sending, answer))).toEqual([]);
    expect(
      openWritesOf(kept(sending, { ...answer, settledBy: 'accepted', settledAt: AT })),
    ).toEqual([job]);
  });
});

describe('actionOfRun', () => {
  it.each([
    [{ configId: 'cfg-1' }, 'sync_execute'],
    [{ configId: 'cfg-1', realtime: true }, 'realtime_sync'],
    [{ configId: 'sandforge-seed' }, 'seed_execute'],
    [{ configId: 'sandforge-seed', origin: 'csv' }, 'seed_csv_import'],
    [{ configId: 'sandforge-seed', origin: 'clone' }, 'seed_clone'],
  ] as const)('names %j by what it does: %s', (run, action) => {
    expect(actionOfRun(run)).toBe(action);
  });
});
