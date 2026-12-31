import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatusCategories } from '../../../core/common/platformRecords.js';
import { logger } from '../../../logger.js';
import { refuseBareIntegers } from '../../../test/memorySoql.js';
import {
  asksWhatIsHeld,
  explainRefusedUnread,
  fitToTheRecordsHeld,
  heldReadsOf,
  sayHeldUnread,
  type UpsertedOverInput,
} from './UpsertedOver.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Row = Record<string, unknown>;

const KEY = { name: 'Ext__c', type: 'string', updateable: true };
const NAME = { name: 'Name', type: 'string', updateable: true };
const STATUS = { name: 'Status', type: 'picklist', updateable: true };
/** The master of a detail record, which only its insert names. */
const MASTER = { name: 'Site__c', type: 'reference', updateable: false };

const STATUSES: StatusCategories = {
  categoryOf: new Map([
    ['Draft', 'Draft'],
    ['Activated', 'Activated'],
    ['Expired', 'Expired'],
  ]),
  draft: 'Draft',
};

/** Fit `rows` to a target that holds `held`, and the statements it was asked. */
async function fit(rows: Row[], held: Row[], more: Partial<UpsertedOverInput> = {}) {
  const asked: string[] = [];
  const statuses = vi.fn(async (): Promise<StatusCategories | undefined> => STATUSES);
  const { statusAsSent, unread } = await fitToTheRecordsHeld({
    objectApiName: 'Lot__c',
    key: 'Ext__c',
    rows,
    fields: [KEY, NAME, STATUS, MASTER],
    statuses,
    query: async (soql) => {
      asked.push(soql);
      refuseBareIntegers(soql);
      return held;
    },
    ...more,
  });
  return { rows, asked, statuses, statusAsSent: [...statusAsSent], unread };
}

beforeEach(() => vi.clearAllMocks());

describe('fitToTheRecordsHeld', () => {
  it('takes what only an insert sets out of the rows the target holds, and of no other', async () => {
    const { rows, asked, statuses } = await fit(
      [
        { Ext__c: 'L-1', Name: 'one', Site__c: 'a01T' },
        { Ext__c: "L'2", Name: 'two', Site__c: 'a01T' },
      ],
      [{ Id: 'a02T1', Ext__c: 'L-1' }],
    );

    expect(rows).toEqual([
      { Ext__c: 'L-1', Name: 'one' },
      { Ext__c: "L'2", Name: 'two', Site__c: 'a01T' },
    ]);
    expect(asked).toEqual(["SELECT Id, Ext__c FROM Lot__c WHERE Ext__c IN ('L-1', 'L\\'2')"]);
    expect(statuses).not.toHaveBeenCalled();
  });

  it('tells keys apart by letter case only where the target does', async () => {
    const row = () => [{ Ext__c: 'l-1', Site__c: 'a01T' }];
    const held = [{ Id: 'a02T1', Ext__c: 'L-1' }];

    expect((await fit(row(), held)).rows).toEqual([{ Ext__c: 'l-1' }]);
    const fields = [{ ...KEY, caseSensitive: true }, MASTER];
    expect((await fit(row(), held, { fields })).rows).toEqual(row());
  });

  it('asks a number key bare, however the source gave it', async () => {
    const fields = [{ ...KEY, type: 'double' }, MASTER];
    const { rows, asked } = await fit(
      [
        { Ext__c: 1001, Site__c: 'a01T' },
        { Ext__c: '1002.0', Site__c: 'a01T' },
      ],
      [
        { Id: 'a02T1', Ext__c: 1001 },
        { Id: 'a02T2', Ext__c: 1002 },
      ],
      { fields },
    );

    expect(asked).toEqual(['SELECT Id, Ext__c FROM Lot__c WHERE Ext__c IN (1001, 1002)']);
    expect(rows).toEqual([{ Ext__c: 1001 }, { Ext__c: '1002.0' }]);
  });

  it('finds a number key past 2,147,483,647, which the org refuses written bare', async () => {
    const fields = [{ ...KEY, type: 'double' }, MASTER];
    const { rows, asked, unread } = await fit(
      [
        { Ext__c: 900000000001, Site__c: 'a01T' },
        { Ext__c: '9007199254740993', Site__c: 'a01T' },
      ],
      [{ Id: 'a02T1', Ext__c: 900000000001 }],
      { fields },
    );

    expect(unread).toBeUndefined();
    expect(asked).toEqual([
      'SELECT Id, Ext__c FROM Lot__c WHERE Ext__c IN (900000000001.0, 9007199254740993.0)',
    ]);
    expect(rows).toEqual([
      { Ext__c: 900000000001 },
      { Ext__c: '9007199254740993', Site__c: 'a01T' },
    ]);
  });

  it('never takes the key itself out, though only an insert set it', async () => {
    const fields = [{ ...KEY, updateable: false }, NAME];

    const { rows, asked } = await fit([{ Ext__c: 'L-1', Name: 'one' }], [], { fields });

    expect(rows).toEqual([{ Ext__c: 'L-1', Name: 'one' }]);
    expect(asked).toEqual([]);
  });

  it('asks nothing when the rows are inserted, or the target would not describe its fields', async () => {
    const row = () => [{ Ext__c: 'L-1', Site__c: 'a01T' }];

    for (const more of [{ key: undefined }, { fields: undefined }]) {
      const { rows, asked } = await fit(row(), [], more);
      expect(rows).toEqual(row());
      expect(asked).toEqual([]);
    }
  });

  it('leaves the rows as they are, and says so, when the target refuses the read', async () => {
    const { rows, statusAsSent, unread } = await fit([{ Ext__c: 'L-1', Site__c: 'a01T' }], [], {
      query: async () => {
        throw new Error('QUERY_TIMEOUT');
      },
    });

    expect(rows).toEqual([{ Ext__c: 'L-1', Site__c: 'a01T' }]);
    expect(statusAsSent).toEqual([]);
    expect(unread).toBe('QUERY_TIMEOUT');
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      [
        expect.stringMatching(
          /which records of Lot__c the target holds could not be read.*QUERY_TIMEOUT/,
        ),
      ],
    ]);
  });

  it('asks in several statements for more keys than one holds', async () => {
    const rows = Array.from({ length: 450 }, (_, i) => ({ Ext__c: `L-${i}`, Site__c: 'a01T' }));

    const { asked } = await fit(rows, []);

    expect(asked).toHaveLength(3);
  });

  it.each([1, 200, 450, 2_000])(
    'asks no more statements for %i rows keyed by a legacy id than its price says',
    async (count) => {
      const rows = Array.from({ length: count }, (_, i) => ({
        Ext__c: `a0B${String(i).padStart(15, '0')}`,
        Site__c: 'a01T',
      }));

      const { asked } = await fit(rows, []);

      expect(asked.length).toBeLessThanOrEqual(heldReadsOf(count));
      expect(heldReadsOf(count) - asked.length).toBeLessThanOrEqual(1);
    },
  );

  it('is said of an object a field of which only an insert sets, or whose status it reads', async () => {
    const more = { createable: true };
    expect(
      asksWhatIsHeld('Lot__c', [
        { ...KEY, ...more },
        { ...MASTER, ...more },
      ]),
    ).toBe(true);
    expect(asksWhatIsHeld('Contract', [{ ...KEY, ...more }])).toBe(true);
    // A field no write sets, the id or a formula, is in no row; nor is asked an object all of whose fields an update sets.
    expect(
      asksWhatIsHeld('Lot__c', [
        { ...KEY, ...more },
        { ...MASTER, createable: false },
      ]),
    ).toBe(false);
  });

  describe('of contracts, which the platform never sets back to Draft', () => {
    const contracts = { objectApiName: 'Contract', fields: [KEY, NAME, STATUS] };
    const sent = (Status: string) => [{ Ext__c: 'C-1', Name: 'one', Status }];
    const held = (Status: string) => [{ Id: '800T1', Ext__c: 'C-1', Status }];

    it('sends no status over one the target holds under the same', async () => {
      const { rows, asked, statusAsSent } = await fit(
        sent('Activated'),
        held('Activated'),
        contracts,
      );

      expect(asked).toEqual(["SELECT Id, Ext__c, Status FROM Contract WHERE Ext__c IN ('C-1')"]);
      expect(rows).toEqual([{ Ext__c: 'C-1', Name: 'one' }]);
      expect(statusAsSent).toEqual([0]);
    });

    it('sends the status the source moved it to, past Draft in both', async () => {
      const { rows, statusAsSent } = await fit(sent('Expired'), held('Activated'), contracts);

      expect(rows).toEqual(sent('Expired'));
      expect(statusAsSent).toEqual([0]);
    });

    it('leaves the start as a draft to one the target holds as a draft, or does not hold', async () => {
      for (const records of [held('Draft'), []]) {
        const { rows, statusAsSent } = await fit(sent('Activated'), records, contracts);
        expect(rows).toEqual(sent('Activated'));
        expect(statusAsSent).toEqual([]);
      }
    });

    it('asks nothing of drafts, nor of a target that will not say its statuses', async () => {
      expect((await fit(sent('Draft'), [], contracts)).asked).toEqual([]);
      const unread = { ...contracts, statuses: async () => undefined };
      expect((await fit(sent('Activated'), [], unread)).asked).toEqual([]);
    });
  });
});

describe('what a run says when the target would not say what it holds', () => {
  it('names the object and the refusal before its rows go, and nothing when it was read', () => {
    const said: string[] = [];
    sayHeldUnread((event) => said.push(event.message ?? ''), 'Lot__c', undefined);
    sayHeldUnread((event) => said.push(event.message ?? ''), 'Lot__c', 'QUERY_TIMEOUT');
    sayHeldUnread(
      (event) => said.push(event.message ?? ''),
      'Lot__c',
      'QUERY_TIMEOUT',
      'without-values-given',
    );

    expect(said).toEqual([
      'Which Lot__c records the target already holds could not be read (QUERY_TIMEOUT): its rows ' +
        'go as read, and the target may refuse those it holds',
      'Which Lot__c records the target already holds could not be read (QUERY_TIMEOUT): its rows ' +
        'go without the values given in place of theirs, so as to write over none, and the target ' +
        'may refuse those it creates',
    ]);
  });

  it('explains a row refused for a value only a new record takes, and leaves any other refusal alone', () => {
    const samples = [
      { recordSummary: 'a', messages: ['INVALID_FIELD_FOR_INSERT_UPDATE: Site__c'] },
      { recordSummary: 'b', messages: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'] },
      { recordSummary: 'c', messages: ['REQUIRED_FIELD_MISSING: [StageName]'] },
    ];

    explainRefusedUnread(samples, 'Lot__c', {});
    expect(samples[0].messages).toHaveLength(1);

    explainRefusedUnread(samples, 'Lot__c', { 'as-read': 'QUERY_TIMEOUT' });
    expect(samples[0].messages[1]).toMatch(
      /could not read which Lot__c records .*\(QUERY_TIMEOUT\).*Run the clone again/,
    );
    expect(samples[1].messages).toHaveLength(1);
    expect(samples[2].messages).toHaveLength(1);

    explainRefusedUnread(samples, 'Lot__c', { 'without-values-given': 'QUERY_TIMEOUT' });
    expect(samples[2].messages[1]).toMatch(/so it sent this one without the value a new record/);
    expect(samples.map(({ messages }) => messages.length)).toEqual([2, 1, 2]);
  });
});
