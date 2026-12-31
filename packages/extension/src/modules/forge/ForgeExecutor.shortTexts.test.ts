import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  ExecutionSummary,
  FieldInfo,
  ForgeExecutorDeps,
} from './ForgeExecutor.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import { canonicalRecordId } from '../../core/common/existingRecordMatch.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone in the mode everything reads the short texts no rule names for the
 * personal data they hold: a contact's IBAN and name typed in a reference
 * field went to the target as read. Its keys go as read: an External ID, a
 * field the org holds unique.
 */

type Row = Record<string, unknown>;

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
  type: 'string',
  ...more,
});

const FIELDS: FieldInfo[] = [
  field('Id', { createable: false, updateable: false, type: 'id' }),
  field('LastName', { length: 80 }),
  field('Reference__c', { length: 255 }),
  field('Order_Number__c', { length: 20 }),
  field('Legacy_Key__c', { length: 80, externalId: true }),
  field('Badge__c', { length: 40, unique: true }),
];

const SOURCE_ID = canonicalRecordId('003S00000000001')!;

/** A contact of the source: his IBAN and his name in a reference field, his keys beside. */
const SOURCE: Row[] = [
  {
    Id: SOURCE_ID,
    LastName: 'Quenneville',
    Reference__c: 'FR76 3000 6000 0112 3456 7890 189 Quenneville',
    Order_Number__c: '0123456789',
    Legacy_Key__c: 'jo@corp-sample.test',
    Badge__c: 'FR7630006000011234567890189',
  },
];

const NODE: ForgeGraphNode = {
  objectApiName: 'Contact',
  recordCount: 1,
  fieldCount: FIELDS.length,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: ['LastName'],
  anonymizeFields: ['LastName'],
  level: 0,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: FIELDS.length - 1,
  estimatedSizeMB: 0,
  estimatedApiCalls: 0,
  batchStrategy: 'rest',
};

const GRAPH: ForgeGraph = {
  nodes: [NODE],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** A run of `graph` in `mode`: the rows the target was sent, and what the run said. */
async function runOf(
  graph: ForgeGraph,
  mode: 'standard' | 'everything',
  inTarget: FieldInfo[] = FIELDS,
  {
    fields = FIELDS,
    rows = SOURCE,
    map,
  }: { fields?: FieldInfo[]; rows?: Row[]; map?: Record<string, string> } = {},
): Promise<{ sent: Row[]; summary: ExecutionSummary }> {
  const sent: Row[] = [];
  const deps: ForgeExecutorDeps = {
    describeFields: vi.fn(async (org: string) => (org === 'tgt' ? inTarget : fields)),
    queryRecords: vi.fn(async (org: string) =>
      org === 'src' ? rows.map((row) => ({ ...row })) : [],
    ),
    insertRecords: vi.fn(async (_org: string, _object: string, rows: Row[]) =>
      rows.map((row, at) => {
        sent.push(row);
        return {
          id: canonicalRecordId(`003T0000000000${at + 1}`)!,
          success: true,
          errors: [],
        };
      }),
    ),
  };
  const options: ExecuteOptions = {
    anonymization: runAnonymization(true, graph, {}, () => [], mode),
    ...(map ? { fieldMappings: { Contact: map } } : {}),
  };
  const summary = await new ForgeExecutor(deps).execute(
    graph,
    'src',
    'tgt',
    () => undefined,
    options,
  );
  return { sent, summary };
}

/** A run of `GRAPH` in `mode`, and the rows the target was sent. */
async function run(mode: 'standard' | 'everything'): Promise<Row[]> {
  return (await runOf(GRAPH, mode)).sent;
}

describe('a clone in the mode everything', () => {
  it('takes the IBAN and the name out of a reference field, and sends its codes and keys as read', async () => {
    const [row] = await run('everything');

    expect(row.LastName).not.toBe('Quenneville');
    expect(row.Reference__c).toBe(`[IBAN] ${String(row.LastName)}`);
    expect(row.Order_Number__c).toBe('0123456789');
    expect(row.Legacy_Key__c).toBe('jo@corp-sample.test');
    expect(row.Badge__c).toBe('FR7630006000011234567890189');
  });

  it('names a key that holds personal data on an object it has nothing else to anonymize of', async () => {
    const fields = FIELDS.filter(({ name }) => ['Id', 'Legacy_Key__c'].includes(name));
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [{ ...NODE, piiFields: [], anonymizeFields: [] }],
    };
    const { sent, summary } = await runOf(graph, 'everything', fields, {
      fields,
      rows: [{ Id: SOURCE_ID, Legacy_Key__c: 'jo@corp-sample.test' }],
    });

    expect(sent[0]!.Legacy_Key__c).toBe('jo@corp-sample.test');
    expect(summary.heldInKeys).toEqual({ Contact: { Legacy_Key__c: 1 } });
  });

  it('names apart in its result the short texts it read, by object, under their source names', async () => {
    const { summary } = await runOf(GRAPH, 'everything');

    expect(summary.shortTexts).toEqual([
      { objectApiName: 'Contact', fields: ['Order_Number__c', 'Reference__c'] },
    ]);
    expect(summary.anonymizedAsWritten).toEqual([
      { objectApiName: 'Contact', fields: ['LastName'] },
    ]);
    expect((await runOf(GRAPH, 'standard')).summary).not.toHaveProperty('shortTexts');
  });

  it('keeps no empty entry of an object it anonymized no field of, whose short texts it read', async () => {
    const graph: ForgeGraph = {
      ...GRAPH,
      // The last name, named personal, was taken out of the selection.
      nodes: [{ ...NODE, anonymizeFields: [] }],
    };
    const { sent, summary } = await runOf(graph, 'everything');

    expect(sent[0]?.Reference__c).toBe('[IBAN] Quenneville');
    expect(summary.anonymizedAsWritten).toEqual([]);
    expect(summary.shortTexts).toEqual([
      { objectApiName: 'Contact', fields: ['Order_Number__c', 'Reference__c'] },
    ]);
  });

  it('names apart what the target has no field for, which no row carried: neither anonymized nor read', async () => {
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [{ ...NODE, anonymizeFields: ['LastName', 'Badge__c'] }],
    };
    const inTarget = FIELDS.filter(({ name }) => name !== 'Badge__c' && name !== 'Reference__c');

    const { sent, summary } = await runOf(graph, 'everything', inTarget);

    expect(Object.keys(sent[0]!).sort()).toEqual(['LastName', 'Legacy_Key__c', 'Order_Number__c']);
    expect(summary.anonymizedAsWritten).toEqual([
      { objectApiName: 'Contact', fields: ['LastName'], notInTarget: ['Badge__c'] },
    ]);
    expect(summary.shortTexts).toEqual([{ objectApiName: 'Contact', fields: ['Order_Number__c'] }]);
  });

  it('takes the phone of the record out of its texts as the source holds it, though the clone makes it fictional first', async () => {
    // Live, the clone wrote a fictional number over the phone, looked for that
    // one in the description, and left the contact's own in it: a clone without
    // `--keep-contact-points` writes its contact points before it anonymizes.
    const fields = [
      ...FIELDS,
      field('Phone', { type: 'phone', length: 40 }),
      field('MobilePhone', { type: 'phone', length: 40 }),
      field('Fax', { type: 'phone', length: 40 }),
      field('Description', { type: 'textarea', length: 32000 }),
    ];
    const personal = ['LastName', 'Phone', 'MobilePhone', 'Fax', 'Description'];
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [{ ...NODE, piiFields: personal, anonymizeFields: personal }],
    };
    const rows = [
      {
        ...SOURCE[0],
        Reference__c: 'tel01713920012',
        Phone: '0171/3920012',
        MobilePhone: '(555) 010-4477 x12',
        // Left out of the copy, it is still the number of the person.
        Fax: '0171/3920099',
        Description:
          'Rufen Sie 0171/3920012 an, tel01713920012, (555) 010-4477 x12, Fax 0171/3920099.',
      },
    ];
    const inTarget = fields.filter(({ name }) => name !== 'Fax');

    const { sent } = await runOf(graph, 'everything', inTarget, { fields, rows });

    const [row] = sent;
    expect(row?.Phone).toMatch(/3998/);
    const written = `${String(row?.Description)} ${String(row?.Reference__c)}`;
    for (const left of ['0171/3920012', '01713920012', '010-4477', 'x12', '3920099']) {
      expect(written).not.toContain(left);
    }
    expect(row?.Description).toMatch(/^Rufen Sie \S.* an, tel/);
  });

  it.each([
    [
      'onto a field the source holds empty',
      { FirstName: 'Preferred_Name__c' },
      { FirstName: 'Zebulon', Preferred_Name__c: null },
      ['Zebulon'],
    ],
    [
      'from a field the source holds empty',
      { Nickname__c: 'FirstName', Old_Phone__c: 'Phone' },
      { FirstName: 'Zebulon', Phone: '0171/3920012', Nickname__c: null, Old_Phone__c: null },
      ['Zebulon', '3920012'],
    ],
    [
      'onto a field the source holds filled',
      { Nickname__c: 'FirstName', Old_Phone__c: 'Phone' },
      {
        FirstName: 'Zebulon',
        Phone: '0171/3920012',
        Nickname__c: 'Bartholomew',
        Old_Phone__c: '0171/3920099',
      },
      ['Zebulon', 'Bartholomew', '3920012', '3920099'],
    ],
  ])(
    'takes a name and a phone out of the texts of a record whose mapping puts one personal field %s, whichever of the two they name',
    async (_which, map, held: Row, left) => {
      const names = ['Nickname__c', 'FirstName', 'Preferred_Name__c'];
      const phones = ['Old_Phone__c', 'Phone'];
      const personal = [...names, 'LastName', ...phones, 'Description'];
      const fields = [
        ...FIELDS,
        ...names.map((name) => field(name, { length: 40 })),
        ...phones.map((name) => field(name, { type: 'phone', length: 40 })),
        field('Description', { type: 'textarea', length: 32000 }),
      ];
      const said = left.map((value) => (/^\d/.test(value) ? `0171/${value}` : value)).join(' or ');
      const rows = [{ ...SOURCE[0], ...held, Description: `Ask for ${said} at the desk.` }];

      // Whichever of the two the graph lists last: the last one alone was looked for.
      for (const listed of [personal, [...personal].reverse()]) {
        const graph: ForgeGraph = {
          ...GRAPH,
          nodes: [{ ...NODE, piiFields: listed, anonymizeFields: listed }],
        };
        const { sent } = await runOf(graph, 'everything', fields, { fields, rows, map });

        const description = String(sent[0]?.Description);
        expect(description).toMatch(/^Ask for .* at the desk\.$/);
        for (const value of left) expect(description).not.toContain(value);
      }
    },
  );

  it('takes the address and the number out of the subject of a task, and sends it as read in the mode standard', async () => {
    // The org describes it a combobox: a text beside the values it offers.
    const fields = [
      field('Id', { createable: false, updateable: false, type: 'id' }),
      field('Subject', { type: 'combobox', length: 255 }),
    ];
    const rows = [
      {
        Id: canonicalRecordId('00TS00000000001')!,
        Subject: 'Call Ottoline on +33 1 98 76 74 01, jo@corp-sample.test',
      },
    ];
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [{ ...NODE, objectApiName: 'Task', piiFields: [], anonymizeFields: [] }],
    };

    const all = await runOf(graph, 'everything', fields, { fields, rows });
    expect(all.sent[0]?.Subject).toMatch(
      /^Call Ottoline on \+33 ?6 ?39 ?98[ \d]+, [^\s@]+@example\.invalid$/,
    );
    expect(all.sent[0]?.Subject).not.toContain('76 74 01');
    expect(all.summary.shortTexts).toEqual([{ objectApiName: 'Task', fields: ['Subject'] }]);

    const standard = await runOf(graph, 'standard', fields, { fields, rows });
    expect(standard.sent[0]?.Subject).toBe(rows[0]?.Subject);
  });

  it('names the keys it wrote as read that hold personal data, with their records, and none that holds a code alone', async () => {
    const rows = [
      SOURCE[0]!,
      {
        Id: canonicalRecordId('003S00000000002')!,
        LastName: 'Ashworth',
        Reference__c: '2026-077',
        Order_Number__c: '0123456790',
        // The reference made of the record's own name, and a badge that is a code.
        Legacy_Key__c: 'CRM-Ashworth-0042',
        Badge__c: 'B-000123',
      },
    ];
    const { sent, summary } = await runOf(GRAPH, 'everything', FIELDS, { rows });

    expect(sent.map((row) => [row.Legacy_Key__c, row.Badge__c])).toEqual([
      ['jo@corp-sample.test', 'FR7630006000011234567890189'],
      ['CRM-Ashworth-0042', 'B-000123'],
    ]);
    expect(summary.heldInKeys).toEqual({ Contact: { Badge__c: 1, Legacy_Key__c: 2 } });
    expect(JSON.stringify(summary.heldInKeys)).not.toMatch(/Ashworth|corp-sample|FR76/);
    // The names of the run: a run that reads them no more says nothing of them.
    expect((await runOf(GRAPH, 'standard')).summary).not.toHaveProperty('heldInKeys');
  });

  it('counts a key the target alone holds unique, under its source name, and says none where none holds any', async () => {
    const inTarget = FIELDS.map((each) =>
      each.name === 'Reference__c' ? { ...each, name: 'Ref__c', unique: true as const } : each,
    );
    const map = { Reference__c: 'Ref__c' };
    const { sent, summary } = await runOf(GRAPH, 'everything', inTarget, { map });

    expect(sent[0]?.['Ref__c']).toBe('FR76 3000 6000 0112 3456 7890 189 Quenneville');
    expect(summary.heldInKeys?.['Contact']).toMatchObject({ Reference__c: 1 });

    const rows = [{ ...SOURCE[0], Legacy_Key__c: 'CUST-000123', Badge__c: null }];
    expect((await runOf(GRAPH, 'everything', FIELDS, { rows })).summary).not.toHaveProperty(
      'heldInKeys',
    );
  });

  it('names the texts it cut to the length of their field, under their source names, and none that fitted', async () => {
    const fields = [...FIELDS, field('Description', { type: 'textarea', length: 60 })];
    const personal = ['LastName', 'Description'];
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [{ ...NODE, piiFields: personal, anonymizeFields: personal }],
    };
    const row = SOURCE[0]!;
    const rows = [
      {
        ...row,
        Order_Number__c: 'a@b.test c@d.test',
        Description: 'Wrote from jo@corp.test, then al@corp.test. Refund of 45 EUR.',
      },
      { ...row, Id: canonicalRecordId('003S00000000002')!, Description: 'Paid 45 EUR.' },
    ];
    const inTarget = fields.map((each) =>
      each.name === 'Order_Number__c' ? { ...each, name: 'Order_No__c' } : each,
    );
    const map = { Order_Number__c: 'Order_No__c' };

    const { sent, summary } = await runOf(graph, 'everything', inTarget, { fields, rows, map });

    expect(String(sent[0]?.Description)).toMatch(/^Wrote from [^\s@]+@example\.invalid, then$/);
    expect(summary.textsCut).toEqual({ Contact: { Description: 1, Order_Number__c: 1 } });
    expect(JSON.stringify(summary.textsCut)).not.toMatch(/corp|refund/i);
    expect((await runOf(GRAPH, 'everything')).summary).not.toHaveProperty('textsCut');
  });

  it('leaves a short text as read in the mode standard', async () => {
    const [row] = await run('standard');

    expect(row.LastName).not.toBe('Quenneville');
    expect(row.Reference__c).toBe('FR76 3000 6000 0112 3456 7890 189 Quenneville');
  });
});
