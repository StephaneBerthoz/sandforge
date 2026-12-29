import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nodeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import type { RunSummary } from '../removal/sweepCli.js';
import { windowToVerify } from './windowToVerify.js';

const TARGET_ORG = '00D000000000002AAA';
const sid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}SRC`;
const tid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A clone of the whole org killed at 09:56, and resumed at 09:59: a contact of each part, by the org's dates. */
const CREATED: Record<string, string> = {
  [tid('001', 1)]: '2026-10-01T09:55:00.000Z',
  [tid('003', 1)]: '2026-10-01T09:55:30.000Z',
  [tid('003', 2)]: '2026-10-01T09:59:10.000Z',
  [tid('003', 3)]: '2026-10-01T10:04:00.000Z',
};

describe('windowToVerify', () => {
  let dir: string;
  let journal: string;
  let asked: string[];
  let conn: Connection;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-window-'));
    journal = join(dir, 'run.ndjson');
    writeFileSync(
      journal,
      [
        {
          run: { journalId: 'run', targetOrgId: TARGET_ORG, startedAt: '2026-10-01T09:54:00.000Z' },
        },
        { part: { n: 0, startedAt: '2026-10-01T09:54:00.000Z' } },
        ['c', sid('001', 1), tid('001', 1), 'Account'],
        ['c', sid('003', 1), tid('003', 1), 'Contact'],
        { part: { n: 1, startedAt: '2026-10-01T09:59:00.000Z' } },
        ['c', sid('003', 2), tid('003', 2), 'Contact'],
        ['c', sid('003', 3), tid('003', 3), 'Contact'],
        { at: '2026-10-01T10:04:01.000Z' },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(''),
    );
    asked = [];
    conn = {
      query: async (soql: string) => {
        asked.push(soql);
        const [, field, id] = /^SELECT (\w+) FROM \w+ WHERE Id = '(\w+)'$/.exec(soql) ?? [];
        const records = CREATED[id] ? [{ [field]: CREATED[id] }] : [];
        return { totalSize: records.length, done: true, records };
      },
    } as unknown as Connection;
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A run's summary, as `--verify` reads it. */
  const summary = (
    overrides: Partial<RunSummary> = {},
    writtenBetween?: { first: string; last: string },
  ): RunSummary =>
    ({
      target: 'TGT',
      targetOrgId: TARGET_ORG,
      journal,
      finishedAt: '2026-10-01T10:04:06.000Z',
      ...overrides,
      result: { remapTable: {}, ...(writtenBetween ? { writtenBetween } : {}) },
    }) as unknown as RunSummary;

  /** What the resume's summary said: its first write is the killed part's. */
  const RESUME = { first: '2026-10-01T09:55:00.000Z', last: '2026-10-01T10:04:03.000Z' };

  it('counts a resume from the first record its part of the journal says it created, never from what the killed part wrote', async () => {
    expect(await windowToVerify(conn, summary({ part: 1 }, RESUME), nodeRunJournal(dir))).toEqual({
      runStartedAt: new Date('2026-10-01T09:59:10.000Z'),
      runEndedAt: new Date(RESUME.last),
      takenUp: true,
    });
  });

  it('reads nothing more of a run that took up no other', async () => {
    const window = await windowToVerify(conn, summary({ part: 0 }, RESUME), nodeRunJournal(dir));

    expect(window).toEqual({
      runStartedAt: new Date(RESUME.first),
      runEndedAt: new Date(RESUME.last),
    });
    expect(asked).toEqual([]);
  });

  it('dates a resume that kept no dates by its own part of the journal, and not by the whole run', async () => {
    const window = await windowToVerify(conn, summary({ part: 1 }), nodeRunJournal(dir));

    expect(window).toMatchObject({
      runStartedAt: new Date('2026-10-01T09:59:10.000Z'),
      takenUp: true,
    });
  });

  it('keeps the dates of a resume whose journal is gone, and says when a run nothing dates was recorded', async () => {
    const gone = { journal: join(dir, 'gone.ndjson'), part: 1 };

    expect(await windowToVerify(conn, summary(gone, RESUME), nodeRunJournal(dir))).toEqual({
      runStartedAt: new Date(RESUME.first),
      runEndedAt: new Date(RESUME.last),
      takenUp: true,
    });
    expect(await windowToVerify(conn, summary(gone), nodeRunJournal(dir))).toEqual({
      runRecordedAt: new Date('2026-10-01T10:04:06.000Z'),
    });
  });
});
