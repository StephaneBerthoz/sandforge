import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForgeWrittenBetween } from '@sandforge/shared';

import { COLLEAGUE, datedTargetOrg, RUN_USER } from '../../test/datedTargetOrg.js';
import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import { MemoryRemovalOrg, type MemoryRow } from '../../test/memoryRemovalOrg.js';
import { ForgeExecutor, type ExecuteOptions, type ExecutionSummary } from './ForgeExecutor.js';
import { removeRunRecords, spanDatedOf, type RunRecords } from './ForgeRunRemoval.js';
import { ForgeRunStore, journalLines, memoryRunFile, type RunFile } from './ForgeRunStore.js';
import { JournalPart } from './journalRecords.js';
import { runPartsSaid } from './runParts.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone writes contacts that report to one another, then gives each its
 * manager. A colleague corrects the title of one in between: the clone leaves
 * the title, and the org then names its user as the last to have modified the
 * contact. A removal of the clone deleted it with the rest.
 */

const ACCOUNT = '001000000000001AAA';
/** Another user of the target: one an integration works as. */
const INTEGRATION = '005000000000003AAA';
const contact = (n: number): string => `003000000000${String(100 + n)}AAA`;

const FIELDS = {
  Account: [idField, textField('Name')],
  Contact: [
    idField,
    lookupField('AccountId', 'Account'),
    textField('LastName'),
    textField('Title'),
    lookupField('ReportsToId', 'Contact'),
  ],
};

const orgOf = (contacts: number) =>
  datedTargetOrg([
    FIELDS,
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme' }],
      Contact: Array.from({ length: contacts }, (_, n) => ({
        Id: contact(n + 1),
        AccountId: ACCOUNT,
        LastName: `Contact ${String(n + 1)}`,
        Title: null,
        ReportsToId: contact(((n + 1) % contacts) + 1),
      })),
    },
  ]);
type Org = ReturnType<typeof orgOf>;

/** Of the contacts of `org`, once they are in and `seconds` later: `by` writes to those `which` takes. */
function editedLater(org: Org, seconds: number, by: string, which = (_: number) => true): void {
  org.meanwhile.inserted = (objectApiName, ids) => {
    vi.advanceTimersByTime(seconds * 1_000);
    if (objectApiName !== 'Contact') return;
    ids.forEach((id, at) => {
      if (which(at)) org.edit('Contact', id, { Title: 'Head of sales' }, by);
    });
    vi.advanceTimersByTime(60_000);
  };
}

async function clone(org: Org, options: ExecuteOptions, stream: ExecuteOptions['stream'] = {}) {
  const file = memoryRunFile();
  file.append('{"run":{}}\n');
  const store = ForgeRunStore.open(file);
  const summary = await new ForgeExecutor(org.deps).execute(
    graphOf(
      [graphNode('Account', 0), graphNode('Contact', 1)],
      [graphEdge('Account', 'Contact'), graphEdge('Contact', 'Contact')],
    ),
    'src',
    'tgt',
    () => undefined,
    { ...options, stream: { ...stream, store } },
  );
  vi.advanceTimersByTime(60_000);
  return { summary, file };
}

/** What a removal of the run leaves of the contacts, of `records` and as `span` tells it. */
async function removed(
  org: Org,
  span: ForgeWrittenBetween,
  records?: RunRecords,
): Promise<{ left: string[]; contacts: object | undefined }> {
  const memory = new MemoryRemovalOrg({
    Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }],
  });
  for (const objectApiName of ['Account', 'Contact']) {
    for (const row of org.rowsOf(objectApiName)) {
      const { Id } = row as MemoryRow;
      memory.add(objectApiName, { ...row, ...org.stampsOf(Id), Id });
    }
  }
  const plan = ['Contact', 'Account'].map((objectApiName) => ({
    objectApiName,
    ids: org.rowsOf(objectApiName).map(({ Id }) => String(Id)),
  }));
  const { objects } = await removeRunRecords(memory, records ?? plan, {
    ...spanDatedOf(span),
    runUserId: RUN_USER,
    readWhoChanged: true,
    includeChanged: false,
  });
  return {
    left: memory.all('Contact').map(({ Id }) => Id),
    contacts: objects.find(({ objectApiName }) => objectApiName === 'Contact'),
  };
}

const idAt = (org: Org, at: number): string => String(org.rowsOf('Contact')[at]?.['Id']);
const spanOf = ({ writtenBetween }: ExecutionSummary): ForgeWrittenBetween =>
  writtenBetween ?? { first: '', last: '' };
const linesOf = (file: RunFile): string[] => [...journalLines(file)].map(({ text }) => text);

const READS: ReadonlyArray<readonly [string, ExecuteOptions]> = [
  ['from a record', { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' }],
  ['of whole tables', {}],
];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['Date', 'performance'],
    now: Date.parse('2026-12-30T10:00:00.000Z'),
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each(READS)('A clone %s that gives its contacts their managers', (_, how) => {
  it('has its removal keep the one a colleague had corrected, and name who had', async () => {
    const org = orgOf(4);
    editedLater(org, 30, COLLEAGUE, (at) => at === 1);

    const { summary } = await clone(org, how);

    expect(org.rowOf('Contact', idAt(org, 1))).toMatchObject({
      Title: 'Head of sales',
      ReportsToId: idAt(org, 2),
    });
    expect(org.stampsOf(idAt(org, 1))).toMatchObject({ LastModifiedById: RUN_USER });
    expect(spanOf(summary).lastModified?.flatMap(({ before = [] }) => before)).toEqual([
      { id: idAt(org, 1), at: '2026-12-30T10:01:00.000+0000', by: COLLEAGUE },
    ]);
    expect(await removed(org, spanOf(summary))).toMatchObject({
      left: [idAt(org, 1)],
      contacts: { deleted: 3, keptChanged: 1, keptChangedDuring: 1 },
    });
  });

  it('has the removal of one that was killed keep it too, by its journal', async () => {
    const org = orgOf(4);
    editedLater(org, 30, COLLEAGUE, (at) => at === 1);
    const { summary, file } = await clone(org, how);
    const { first, last } = spanOf(summary);
    // Killed before it counted who had last modified its records.
    const lines = linesOf(file).filter((line) => !/^\["y",\[\{.*"by":\[\{/.test(line));

    const [{ lastModified }] = await runPartsSaid(
      (async function* () {
        yield* lines;
      })(),
    );

    expect(await removed(org, { first, last, lastModified })).toMatchObject({
      left: [idAt(org, 1)],
      contacts: { deleted: 3, keptChanged: 1 },
    });
  });

  it("has it take those the target's automation dates anew one after the other, the run writing over it", async () => {
    const org = orgOf(24);
    editedLater(org, 30, INTEGRATION);

    const { summary, file } = await clone(org, how);

    expect(org.stampsOf(idAt(org, 1))).toMatchObject({ LastModifiedById: RUN_USER });
    // Kept in the journal for the removal of a run that never came to count them.
    expect(linesOf(file).join('\n')).toContain('"before"');
    expect(JSON.stringify(spanOf(summary))).not.toContain('before');
    expect(await removed(org, spanOf(summary))).toMatchObject({
      left: [],
      contacts: { deleted: 24, keptChanged: 0 },
    });
  });

  it('keeps no line of those it dates anew within seconds of their creation', async () => {
    const org = orgOf(24);
    editedLater(org, 5, INTEGRATION);

    const { summary, file } = await clone(org, how);

    expect(linesOf(file).join('\n')).not.toContain('"before"');
    expect((await removed(org, spanOf(summary))).left).toEqual([]);
  });
});

describe('A clone of the whole org', () => {
  const whole = { everything: true } as const;
  /** `org`, which sums the dates of an object's records as well. */
  const summing = (org: Org): Org => {
    const { queryRecords } = org.deps;
    org.deps.queryRecords = async (at, soql) => {
      const object = /^SELECT MIN\(.* FROM (\w+) /.exec(soql)?.[1];
      if (object === undefined) return queryRecords(at, soql);
      const stamps = org.rowsOf(object).flatMap(({ Id }) => org.stampsOf(String(Id)) ?? []);
      return [
        {
          f: stamps.map(({ CreatedDate }) => CreatedDate).sort()[0],
          l: stamps
            .map(({ LastModifiedDate }) => LastModifiedDate)
            .sort()
            .at(-1),
        },
      ];
    };
    return org;
  };

  it('has its removal keep the contact a colleague had corrected before it gave it its manager', async () => {
    const org = summing(orgOf(4));
    editedLater(org, 30, COLLEAGUE, (at) => at === 1);
    const { summary } = await clone(org, {}, whole);

    expect((await removed(org, spanOf(summary))).left).toEqual([idAt(org, 1)]);
  });

  it('does so of one whose ids are in its journal alone, which holds it with them', async () => {
    const org = summing(orgOf(4));
    editedLater(org, 30, COLLEAGUE, (at) => at === 1);
    const { summary, file } = await clone(org, {}, { ...whole, summaryBound: 0 });

    expect(summary.remapInJournal).toBe(true);
    expect(JSON.stringify(summary)).not.toContain('before');
    const records = JournalPart.read(file, 0)?.runRecords();
    expect((await removed(org, spanOf(summary), records)).left).toEqual([idAt(org, 1)]);
  });
});
