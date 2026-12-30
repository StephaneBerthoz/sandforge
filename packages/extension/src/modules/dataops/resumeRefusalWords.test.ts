import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resumeRefusalKeys, resumeRefusalWords } from '@sandforge/shared';

import { resumeRefusals, type MaskedRun } from './maskingResume.js';
import { SliceRows } from './slices/sliceRows.js';

const RUN: MaskedRun = { orgId: 'org-1', templateId: 'tpl-1', apply: 'Apply' };
const FILE = '/home/me/journals/org-1 tpl-1.jsonl';
const AT = '2026-10-05T10:20:30.000Z';
const MARK = { runId: 'run-2', orgId: 'org-1', templateId: 'tpl-1', startedAt: AT } as const;
const WRITER = { pid: 4242, hostStartedAt: AT };

const REFRESHED = {
  id: 'm1',
  was: '00D000000000001AAA',
  now: '00D000000000002AAA',
  orgName: 'UAT',
  abandon: 'Abandon',
};

/** Each refusal as the extension writes it, with the key the panel words its reason by. */
const REFUSED: Record<keyof typeof resumeRefusals, ReadonlyArray<readonly [string, string]>> = {
  journalUnread: [
    [
      resumeRefusals.journalUnread(RUN, FILE, 'it is the journal of another org or template'),
      'journalOther',
    ],
    [resumeRefusals.journalUnread(RUN, FILE, 'its first line is no head'), 'journalFirstLine'],
    [resumeRefusals.journalUnread(RUN, FILE, 'line 3 is not JSON'), 'journalLine'],
    [resumeRefusals.journalUnread(RUN, FILE, 'line 3 is no call of a masking run'), 'journalLine'],
  ],
  journalUnopened: [
    [
      resumeRefusals.journalUnopened(RUN, FILE, `EACCES: permission denied, open '${FILE}'`),
      'journalUnopened',
    ],
  ],
  journalNotRead: [[resumeRefusals.journalNotRead(RUN, 'EIO: i/o error'), 'journalNotRead']],
  journalCut: [[resumeRefusals.journalCut(RUN, FILE, 'run-2'), 'journalCut']],
  settledUnread: [[resumeRefusals.settledUnread(RUN, FILE), 'settledUnread']],
  journalOverlapped: [
    [resumeRefusals.journalOverlapped(RUN, FILE, 'run-2', 'run-3'), 'journalOverlapped'],
  ],
  writtenHere: [[resumeRefusals.writtenHere(RUN), 'writtenHere']],
  writtenElsewhere: [[resumeRefusals.writtenElsewhere(RUN, 'run-2', 4242), 'writtenElsewhere']],
  notKept: [[resumeRefusals.notKept(RUN, 'run-2', 'disk full'), 'notKept']],
  markUnread: [
    [resumeRefusals.markUnread(RUN), 'markUnread'],
    [resumeRefusals.markUnread(RUN, 'disk full'), 'markUnreadWhy'],
  ],
  markAlive: [[resumeRefusals.markAlive(RUN, { ...MARK, pid: 4242 }), 'markAlive']],
  markStopped: [
    [
      resumeRefusals.markStopped(RUN, { ...MARK, writer: WRITER, journal: 'none' }),
      'markStoppedNoJournal',
    ],
    [resumeRefusals.markStopped(RUN, { ...MARK, writer: WRITER, journal: 'kept' }), 'markStopped'],
  ],
  snapshotGone: [[resumeRefusals.snapshotGone(RUN, 'm1-snapshot'), 'snapshotGone']],
  snapshotUnsaid: [[resumeRefusals.snapshotUnsaid(RUN, 'm1-snapshot'), 'snapshotUnsaid']],
  snapshotDamaged: [
    [
      resumeRefusals.snapshotDamaged(
        RUN,
        'm1-snapshot',
        'its file holds none of the 3 Contact record(s) it kept',
      ),
      'snapshotEmpty',
    ],
    [
      resumeRefusals.snapshotDamaged(
        RUN,
        'm1-snapshot',
        'its file holds 2 of the 3 Contact record(s) it kept',
      ),
      'snapshotShort',
    ],
    [resumeRefusals.snapshotDamaged(RUN, 'm1-snapshot', 'bad decrypt'), 'snapshotDamaged'],
  ],
  personAccountsUnseen: [[resumeRefusals.personAccountsUnseen(RUN), 'personAccountsUnseen']],
  otherOrg: [
    [resumeRefusals.otherOrg(RUN, REFRESHED), 'otherOrg'],
    [resumeRefusals.otherOrg(RUN, { ...REFRESHED, setId: 'set-1' }), 'otherOrgSet'],
  ],
};

/** The reason of a refusal, the way that is left after it aside. */
const reasonOf = (text: string): string | undefined => resumeRefusalWords(text)?.[0]?.key;

/** What a slice whose backup gives back so many of its three rows is refused with, on the page. */
async function sliceRefused(came: number, fails?: string): Promise<string> {
  const rows = new SliceRows(
    'Contact',
    async () =>
      (async function* () {
        if (came > 0) yield Array.from({ length: came }, (_, i) => ({ Id: `003${i}` }));
        if (fails !== undefined) throw new Error(fails);
      })(),
    'Abandon',
  );
  try {
    const read = rows.of({ index: 2, rows: 3, snapshotId: 'set-1-s0002' });
    while (!(await read.next()).done);
  } catch (err: unknown) {
    return (err as Error).message;
  }
  return '';
}

describe('why no resume carries a masking on, as the page is told it', () => {
  it.each(Object.entries(REFUSED).flatMap(([name, said]) => said.map((one) => [name, ...one])))(
    'recognizes %s: %s',
    (_name, text, key) => {
      expect(reasonOf(text)).toBe(`dataops.noResume.${key}`);
    },
  );

  it('recognizes a slice whose backup no longer gives back its rows', async () => {
    expect(reasonOf(await sliceRefused(0))).toBe('dataops.noResume.sliceEmpty');
    expect(reasonOf(await sliceRefused(2))).toBe('dataops.noResume.sliceShort');
    expect(reasonOf(await sliceRefused(1, 'bad decrypt'))).toBe('dataops.noResume.sliceDamaged');
  });

  it('knows no reason nothing writes', () => {
    const written = Object.values(REFUSED).flatMap((said) =>
      said.map(([, key]) => `dataops.noResume.${key}`),
    );
    const elsewhere = ['applyAgain', 'over', 'sliceDamaged', 'sliceEmpty', 'sliceKeyLost'];
    expect(resumeRefusalKeys()).toEqual(
      [
        ...new Set([
          ...written,
          ...[...elsewhere, 'sliceShort'].map((key) => `dataops.noResume.${key}`),
        ]),
      ].sort(),
    );
    // The two written elsewhere: played in `DataOpsHandler.slices.test.ts`.
    const source = (file: string): string => readFileSync(path.join(__dirname, file), 'utf8');
    expect(source('../../bridge/handlers/DataOpsHandler.ts')).toContain(
      "'There is nothing to resume: the run has finished since",
    );
    expect(source('slices/sliceWords.ts')).toContain(
      'was masked with is not kept where this run reads it',
    );
  });
});
