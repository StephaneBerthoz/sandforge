import { describe, expect, it } from 'vitest';

import {
  HISTORY_COUNT_RECORDS,
  HistoryPurge,
  countHistoryLeft,
  countHistoryLines,
  historyFieldNames,
  historyNotDeletableMessage,
  historyOf,
  historyRunSentence,
  notDeletable,
  purgeHistoryLines,
  readMaskingHistory,
  type HistoryOrg,
} from './maskingHistory.js';
import { historyHoldsValues } from '@sandforge/shared';

/** A record id of the org, fake but shaped like one: `003` and a number. */
function idOf(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(15, '0')}`;
}

interface Line {
  Id: string;
  parent: string;
  Field: string;
}

interface FakeOrgOptions {
  /** Fields of Contact whose history is tracked, as FieldDefinition says. */
  tracked?: string[];
  /** Whether the user may delete lines of ContactHistory. */
  deletable?: boolean;
  /** FieldDefinition refused, in these words. */
  toolingRefused?: string;
  /** Lines of ContactHistory. */
  lines?: Line[];
  /** Contacts the org holds, by Id, with a flag a condition selects. */
  contacts?: Array<{ Id: string; Selected: boolean }>;
  /** Lines the org refuses to delete. */
  undeletable?: string[];
  /** Whether Contact has no history at all. */
  noHistory?: boolean;
}

/**
 * An org with Contact and its ContactHistory, answering the statements the
 * history read and its deletes send as Salesforce does: `SELECT COUNT()` and
 * `SELECT Id` with `Field IN (…)` and `ContactId IN (…)`; a `SELECT Id FROM
 * Contact WHERE Selected = true ORDER BY Id LIMIT n`; FieldDefinition on
 * Tooling; and a composite delete answering each line.
 */
function fakeOrg(options: FakeOrgOptions = {}): HistoryOrg & {
  statements: string[];
  lines: Line[];
  deletes: string[][];
} {
  const statements: string[] = [];
  const deletes: string[][] = [];
  const lines = [...(options.lines ?? [])];
  const contacts = options.contacts ?? [];
  const select = (soql: string): Line[] => {
    const fields = /Field IN \(([^)]*)\)/.exec(soql)?.[1] ?? '';
    const names = fields.split(',').map((f) => f.trim().replace(/'/g, ''));
    const parents = /ContactId IN \(([^)]*)\)/.exec(soql)?.[1];
    const ids = parents?.split(',').map((p) => p.trim().replace(/'/g, ''));
    return lines.filter(
      (line) => names.includes(line.Field) && (ids === undefined || ids.includes(line.parent)),
    );
  };
  return {
    statements,
    lines,
    deletes,
    describe: async (name) => {
      if (name === 'Contact') {
        return {
          name,
          fields: [
            { name: 'Email' },
            { name: 'Phone' },
            { name: 'FirstName', compoundFieldName: 'Name' },
            { name: 'MailingStreet', compoundFieldName: 'MailingAddress' },
            // A long text and a rich text, whose changes the org tracks without their value.
            {
              name: 'Description',
              type: 'textarea',
              length: 32000,
              extraTypeInfo: 'plaintextarea',
            },
            { name: 'Notes__c', type: 'textarea', length: 32768, extraTypeInfo: 'richtextarea' },
            { name: 'Short__c', type: 'textarea', length: 255, extraTypeInfo: 'plaintextarea' },
          ],
          childRelationships: options.noHistory
            ? []
            : [
                { childSObject: 'Task', field: 'WhoId', relationshipName: 'Tasks' },
                {
                  childSObject: 'ContactHistory',
                  field: 'ContactId',
                  relationshipName: 'Histories',
                },
              ],
        };
      }
      if (name === 'ContactHistory') return { name, deletable: options.deletable === true };
      throw new Error(`INVALID_TYPE: ${name}`);
    },
    count: async (soql) => {
      statements.push(soql);
      return select(soql).length;
    },
    ids: async (soql) => {
      statements.push(soql);
      if (soql.startsWith('SELECT Id FROM Contact ')) {
        const limit = Number(/LIMIT (\d+)/.exec(soql)?.[1] ?? '0');
        return contacts
          .filter((c) => c.Selected)
          .map((c) => c.Id)
          .slice(0, limit);
      }
      return select(soql).map((line) => line.Id);
    },
    destroy: async (objectApiName, ids) => {
      deletes.push([objectApiName, ...ids]);
      if (ids.length > 200) throw new Error('EXCEEDED_ID_LIMIT');
      return ids.map((id) => {
        if (options.undeletable?.includes(id)) {
          return { id, success: false, errors: [{ message: 'insufficient access rights' }] };
        }
        const at = lines.findIndex((line) => line.Id === id);
        if (at >= 0) lines.splice(at, 1);
        return { id, success: true, errors: [] };
      });
    },
    tooling: {
      query: async (soql) => {
        statements.push(soql);
        if (options.toolingRefused) throw new Error(options.toolingRefused);
        if (!soql.includes("'Contact'")) return { done: true, records: [] };
        return {
          done: true,
          records: [
            'Email',
            'Phone',
            'Name',
            'MailingAddress',
            'Department',
            'Description',
            'Notes__c',
            'Short__c',
          ].map((field) => ({
            QualifiedApiName: field,
            IsFieldHistoryTracked: options.tracked?.includes(field) === true,
          })),
        };
      },
    },
  };
}

const C1 = idOf('003', 1);
const C2 = idOf('003', 2);
const C3 = idOf('003', 3);

/** Two contacts whose Email and Phone were changed, and a third left alone. */
const LINES: Line[] = [
  { Id: idOf('017', 1), parent: C1, Field: 'created' },
  { Id: idOf('017', 2), parent: C1, Field: 'Email' },
  { Id: idOf('017', 3), parent: C1, Field: 'Phone' },
  { Id: idOf('017', 4), parent: C2, Field: 'created' },
  { Id: idOf('017', 5), parent: C2, Field: 'Email' },
  { Id: idOf('017', 6), parent: C3, Field: 'Email' },
  { Id: idOf('017', 7), parent: C1, Field: 'Department' },
];

describe('historyOf', () => {
  it('finds the history object and its field naming the record by the child relationship Histories', () => {
    expect(
      historyOf({
        childRelationships: [
          {
            childSObject: 'OpportunityHistory',
            field: 'OpportunityId',
            relationshipName: 'OpportunityHistories',
          },
          {
            childSObject: 'OpportunityFieldHistory',
            field: 'OpportunityId',
            relationshipName: 'Histories',
          },
        ],
      }),
    ).toEqual({ historyObject: 'OpportunityFieldHistory', parentField: 'OpportunityId' });
    expect(
      historyOf({
        childRelationships: [
          { childSObject: 'Box__History', field: 'ParentId', relationshipName: 'Histories' },
        ],
      }),
    ).toEqual({ historyObject: 'Box__History', parentField: 'ParentId' });
  });

  it('finds none on an object with no Histories relationship', () => {
    expect(historyOf({ childRelationships: [] })).toBeUndefined();
    expect(historyOf({})).toBeUndefined();
  });
});

describe('historyFieldNames', () => {
  it('names each field, the compound field it is part of, and Account’s name as TextName', () => {
    const described = {
      fields: [
        { name: 'MailingStreet', compoundFieldName: 'MailingAddress' },
        { name: 'FirstName', compoundFieldName: 'Name' },
        { name: 'Email' },
      ],
    };
    expect(
      historyFieldNames('Contact', ['MailingStreet', 'FirstName', 'Email'], described),
    ).toEqual(['MailingStreet', 'MailingAddress', 'FirstName', 'Name', 'Email']);
    expect(historyFieldNames('Account', ['Name'], { fields: [{ name: 'Name' }] })).toEqual([
      'Name',
      'TextName',
    ]);
  });

  it('leaves out a name a statement could not carry', () => {
    expect(historyFieldNames('Contact', ["Email') OR (Id != '"], {})).toEqual([]);
  });
});

describe('readMaskingHistory', () => {
  it('says the fields written that the history tracks, the lines holding their values, and whether they can be deleted', async () => {
    const org = fakeOrg({ tracked: ['Email', 'Phone'], lines: LINES, deletable: true });
    const read = await readMaskingHistory(
      org,
      [
        {
          objectApiName: 'Contact',
          fields: ['Email', 'Phone', 'FirstName'],
          records: { all: true },
        },
      ],
      { count: true },
    );
    expect(read).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email', 'Phone'],
        rows: 4,
        deletable: true,
      }),
    ]);
    // The created lines and the lines of a field the run does not write are not counted.
    expect(org.statements).toContain(
      "SELECT COUNT() FROM ContactHistory WHERE Field IN ('Email', 'Phone', 'FirstName', 'Name')",
    );
  });

  it('counts only the lines of the records a condition selects, by their ids, and says at least past the bound', async () => {
    const contacts = Array.from({ length: HISTORY_COUNT_RECORDS + 5 }, (_, i) => ({
      Id: idOf('003', i + 1),
      Selected: i !== 1,
    }));
    const org = fakeOrg({ tracked: ['Email'], lines: LINES, contacts });
    const [read] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { where: 'Selected = true' } }],
      { count: true },
    );
    // C2 is not selected; C1 and C3 are among the first records read.
    expect(read).toMatchObject({ rows: 2, atLeast: true });
    expect(org.statements).toContain(
      `SELECT Id FROM Contact WHERE Selected = true ORDER BY Id LIMIT ${HISTORY_COUNT_RECORDS + 1}`,
    );
  });

  it('leaves out an object whose history tracks none of the fields written, or that has none', async () => {
    const untracked = fakeOrg({ tracked: ['Department'], lines: LINES });
    expect(
      await readMaskingHistory(
        untracked,
        [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
        { count: true },
      ),
    ).toEqual([]);
    const none = fakeOrg({ tracked: ['Email'], noHistory: true });
    expect(
      await readMaskingHistory(
        none,
        [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
        { count: true },
      ),
    ).toEqual([]);
  });

  it('keeps an object whose tracking the org would not say, counts its lines, and says why', async () => {
    const org = fakeOrg({ toolingRefused: 'INSUFFICIENT_ACCESS: View Setup', lines: LINES });
    const [read] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { ids: [C1, C2] } }],
      { count: true },
    );
    expect(read).toMatchObject({
      trackedFields: [],
      rows: 2,
      deletable: false,
      unread: expect.stringContaining('View Setup'),
    });
  });

  it('takes the definitions it is given, and asks FieldDefinition only of the objects it was not', async () => {
    const org = fakeOrg({ lines: LINES, deletable: true });
    const given = new Map([
      [
        'contact',
        {
          fields: new Map([
            ['email', { name: 'Email', complianceGroups: [], historyTracked: true }],
          ]),
        },
      ],
    ]);
    const [read] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
      { count: true, definitions: given },
    );
    expect(read).toMatchObject({ trackedFields: ['Email'], rows: 3 });
    expect(org.statements.some((s) => s.includes('FieldDefinition'))).toBe(false);
    // A refusal given is the org's answer already: not asked again either.
    const refused = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
      { count: false, definitions: new Map([['Contact', { fields: new Map(), refused: 'no' }]]) },
    );
    expect(refused[0]?.unread).toContain('no');
    expect(org.statements.some((s) => s.includes('FieldDefinition'))).toBe(false);
  });

  it('reads no line when asked not to count', async () => {
    const org = fakeOrg({ tracked: ['Email'], lines: LINES, deletable: true });
    const [read] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
      { count: false },
    );
    expect(read?.rows).toBeUndefined();
    expect(org.statements.some((s) => s.includes('COUNT()'))).toBe(false);
  });
});

describe('a field tracked without its value', () => {
  // On a scratch org whose cases track Description, a change of it wrote
  // {"Field":"Description","DataType":"StringPlusClob","OldValue":null,"NewValue":null};
  // a rich text, HtmlStringPlusClob, the same. Such a line holds nothing to mask.
  const longLines: Line[] = [
    ...LINES,
    { Id: idOf('017', 20), parent: C1, Field: 'Description' },
    { Id: idOf('017', 21), parent: C2, Field: 'Notes__c' },
    { Id: idOf('017', 22), parent: C2, Field: 'Short__c' },
  ];

  it('is said tracked without its value, and its lines are not counted among those that hold one', async () => {
    const org = fakeOrg({
      tracked: ['Email', 'Description', 'Notes__c', 'Short__c'],
      lines: longLines,
    });
    const [read] = await readMaskingHistory(
      org,
      [
        {
          objectApiName: 'Contact',
          fields: ['Email', 'Description', 'Notes__c', 'Short__c'],
          records: { all: true },
        },
      ],
      { count: true },
    );
    expect(read).toMatchObject({
      trackedFields: ['Email', 'Short__c'],
      withoutValue: ['Description', 'Notes__c'],
      // Three Email lines and the 255-character text area's; not the long text's nor the rich text's.
      rows: 4,
    });
    expect(org.statements.at(-1)).toBe(
      "SELECT COUNT() FROM ContactHistory WHERE Field IN ('Email', 'Short__c')",
    );
  });

  it('keeps an object whose only tracked field is one, needing no delete, and refuses no run for it', async () => {
    const org = fakeOrg({ tracked: ['Description'], lines: longLines, deletable: false });
    const read = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Description', 'Phone'], records: { all: true } }],
      { count: true },
    );
    expect(read).toEqual([
      expect.objectContaining({ trackedFields: [], withoutValue: ['Description'], rows: 1 }),
    ]);
    expect(notDeletable(read)).toEqual([]);
    expect(historyHoldsValues(read[0]!)).toBe(false);
  });

  it('is left by the purge and by the count of what is left', async () => {
    const org = fakeOrg({ lines: longLines });
    const described = await org.describe('Contact');
    const names = historyFieldNames('Contact', ['Email', 'Description', 'Notes__c'], described);
    expect(names).toEqual(['Email']);
    await purgeHistoryLines(
      org,
      { historyObject: 'ContactHistory', parentField: 'ContactId', names },
      [C1, C2],
    );
    expect(
      org.lines.filter((l) => l.Field === 'Description' || l.Field === 'Notes__c'),
    ).toHaveLength(2);
    expect(await countHistoryLeft(org, 'Contact', ['Description', 'Notes__c'], [C1, C2])).toEqual({
      historyObject: 'ContactHistory',
      left: 0,
    });
  });
});

describe('purgeHistoryLines', () => {
  const of = {
    historyObject: 'ContactHistory',
    parentField: 'ContactId',
    names: ['Email', 'Phone'],
  };

  it('deletes the lines of the masked fields of the masked records only, and leaves the created lines', async () => {
    const org = fakeOrg({ lines: LINES });
    const purged = await purgeHistoryLines(org, of, [C1, C2]);
    expect(purged).toMatchObject({ deleted: 3, refused: 0, left: 0, notReached: [] });
    expect(org.lines.map((line) => line.Id)).toEqual([
      idOf('017', 1),
      idOf('017', 4),
      idOf('017', 6),
      idOf('017', 7),
    ]);
  });

  it('reads two hundred records at a time and deletes two hundred lines a call', async () => {
    const parents = Array.from({ length: 250 }, (_, i) => idOf('003', i + 1));
    const lines = parents.flatMap((parent, i) => [
      { Id: idOf('017', 2 * i + 1), parent, Field: 'Email' },
      { Id: idOf('017', 2 * i + 2), parent, Field: 'Phone' },
    ]);
    const org = fakeOrg({ lines });
    const purged = await purgeHistoryLines(org, of, parents);
    expect(purged).toMatchObject({ deleted: 500, refused: 0, left: 0 });
    expect(org.deletes.every((call) => call.length - 1 <= 200)).toBe(true);
    expect(org.deletes.map((call) => call.length - 1)).toEqual([200, 200, 100]);
    // Of the first two hundred records: their lines read, deleted in two calls, counted again.
    expect(purged.mostPerCall).toBe(4);
  });

  it('counts what the org refuses to delete, and the lines left after', async () => {
    const org = fakeOrg({ lines: LINES, undeletable: [idOf('017', 3)] });
    const purged = await purgeHistoryLines(org, of, [C1]);
    expect(purged).toMatchObject({ deleted: 1, refused: 1, left: 1 });
    expect(purged.errors).toEqual(['insufficient access rights']);
  });

  it('gives back the records a stop came before', async () => {
    const parents = Array.from({ length: 450 }, (_, i) => idOf('003', i + 1));
    const org = fakeOrg({ lines: [] });
    let reads = 0;
    const purged = await purgeHistoryLines(org, of, parents, () => reads++ >= 1);
    expect(purged.notReached).toEqual(parents.slice(200));
  });

  it('hears a stop before each call that deletes, and gives back the records whose lines it left', async () => {
    const parents = Array.from({ length: 250 }, (_, i) => idOf('003', i + 1));
    const lines = parents.flatMap((parent, i) => [
      { Id: idOf('017', 2 * i + 1), parent, Field: 'Email' },
      { Id: idOf('017', 2 * i + 2), parent, Field: 'Phone' },
    ]);
    const org = fakeOrg({ lines });

    // Of the four hundred lines of the first two hundred records, two hundred go.
    const purged = await purgeHistoryLines(org, of, parents, () => org.deletes.length >= 1);

    expect(org.deletes).toHaveLength(1);
    expect(purged).toMatchObject({ deleted: 200, notReached: parents });
    expect(org.lines).toHaveLength(300);
  });
});

describe('HistoryPurge', () => {
  it('deletes the lines of the records handed over at each flush, and keeps what a stop left for a resume', async () => {
    const org = fakeOrg({ lines: LINES, deletable: true, tracked: ['Email'] });
    const [contact] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email', 'Phone'], records: { all: true } }],
      { count: false },
    );
    const purge = new HistoryPurge(org, [contact!]);
    expect(purge.covers('contact')).toBe(true);
    expect(purge.covers('Lead')).toBe(false);
    purge.add('Contact', [C1]);
    purge.add('Lead', [idOf('00Q', 1)]);
    await purge.flush('Contact');
    purge.add('Contact', [C2]);
    await purge.flush('Contact', () => true);
    expect(purge.pending()).toEqual([{ objectApiName: 'Contact', ids: [C2] }]);
    expect(purge.result()).toEqual([
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email'],
        deleted: 2,
        refused: 0,
        left: 0,
        notReached: 1,
      },
    ]);
    await purge.flushAll();
    expect(purge.pending()).toEqual([]);
    expect(purge.result()[0]).toMatchObject({ deleted: 3 });
  });

  it('says about what the lines of more records take, as many as the most it saw, and nothing of an object it deletes none of', async () => {
    const parents = Array.from({ length: 200 }, (_, i) => idOf('003', i + 1));
    const lines = Array.from({ length: 450 }, (_, i) => ({
      Id: idOf('017', i + 1),
      parent: parents[i % 200]!,
      Field: 'Email',
    }));
    const org = fakeOrg({ lines, deletable: true, tracked: ['Email'] });
    const [contact] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
      { count: false },
    );
    const purge = new HistoryPurge(org, [contact!]);

    // Nothing deleted yet: the lines read, a delete, and the count of what is left.
    expect(purge.requestsFor('Contact', 2)).toBe(6);
    purge.add('Contact', parents);
    await purge.flushAll();
    expect(purge.requestsFor('Contact', 2)).toBe(10);
    expect(purge.requestsFor('Lead', 2)).toBe(0);
  });
});

describe('countHistoryLeft', () => {
  it('counts the lines still holding a value of the fields for the records given', async () => {
    const org = fakeOrg({ lines: LINES });
    expect(await countHistoryLeft(org, 'Contact', ['Email'], [C1, C3])).toEqual({
      historyObject: 'ContactHistory',
      left: 2,
    });
  });

  it('says none for an object with no history, and what the org said when it would not tell', async () => {
    expect(
      await countHistoryLeft(fakeOrg({ noHistory: true }), 'Contact', ['Email'], [C1]),
    ).toEqual({ none: true });
    expect(await countHistoryLeft(fakeOrg(), 'Widget__c', ['Email'], [C1])).toEqual({
      unread: 'INVALID_TYPE: Widget__c',
    });
  });
});

describe('countHistoryLines', () => {
  it('counts nothing for a field list a statement could not carry', async () => {
    const org = fakeOrg({ lines: LINES });
    expect(
      await countHistoryLines(
        org,
        'Contact',
        { historyObject: 'ContactHistory', parentField: 'ContactId', names: [] },
        { all: true },
      ),
    ).toEqual({ rows: 0 });
    expect(org.statements).toEqual([]);
  });
});

describe('the sentences', () => {
  it('names the history objects the user may not delete from and the two gestures in Setup', () => {
    const message = historyNotDeletableMessage([
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email'],
        deletable: false,
      },
    ]);
    expect(message).toContain('ContactHistory');
    expect(message).toContain('Enable Delete from Field History');
    expect(message).toContain('Delete From Field History');
    expect(message).toMatch(/^Nothing was written/);
  });

  it('says the lines deleted, refused, left and not reached, and nothing when none was asked', () => {
    expect(historyRunSentence([])).toBe('');
    expect(
      historyRunSentence([
        {
          objectApiName: 'Contact',
          historyObject: 'ContactHistory',
          trackedFields: ['Email'],
          deleted: 4,
          refused: 1,
          left: 1,
          notReached: 3,
        },
      ]),
    ).toBe(
      'Field history: 4 line(s) deleted for good (ContactHistory 4), 1 refused by the org, 1 left ' +
        'holding a value of a masked field. The history of 3 masked record(s) was not reached ' +
        'before the run stopped.',
    );
  });
});
