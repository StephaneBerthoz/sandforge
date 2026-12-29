import { describe, expect, it, vi } from 'vitest';

import type { FieldDescribe } from './GraphDiscoveryService.js';
import {
  readTextsLikeNames,
  readsAsAFullName,
  TEXTS_LIKE_NAMES_OBJECTS,
  type TextsLikeNamesDeps,
} from './textsLikeNames.js';

const field = (
  name: string,
  type = 'string',
  more: Partial<FieldDescribe> = {},
): FieldDescribe => ({
  name,
  type,
  referenceTo: [],
  relationshipName: null,
  isMasterDetail: false,
  createable: true,
  updateable: true,
  ...more,
});

type Row = Record<string, unknown>;

/** An org of these objects: their fields, and the rows a query of each answers. */
function org(
  objects: Record<string, { fields: FieldDescribe[]; rows?: Row[]; refused?: string }>,
): TextsLikeNamesDeps & { queries: string[] } {
  const queries: string[] = [];
  return {
    queries,
    describeObject: async (_orgId, name) => ({ fields: objects[name]?.fields ?? [] }),
    queryRows: async (_orgId, soql) => {
      queries.push(soql);
      const object = objects[/ FROM (\w+)/.exec(soql)?.[1] ?? ''];
      if (object?.refused !== undefined) throw new Error(object.refused);
      const asked = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
      const records = (object?.rows ?? []).map((row, at) =>
        Object.fromEntries(
          asked.map((name) => [
            name,
            name === 'Id' ? `500${String(at).padStart(12, '0')}` : row[name],
          ]),
        ),
      );
      return { totalSize: records.length, records };
    },
  };
}

describe('readsAsAFullName', () => {
  it.each([
    'Marie Dupont',
    'DUPONT Marie',
    'Dupont, Marie',
    'Marie-Claude Lefèvre',
    "Sinéad O'Brien",
    'J. Dupont',
    'Ana de la Cruz',
    'Ludwig van Beethoven',
    'Bill Martin',
    'Mark Rose',
    'Иван Петров',
    '田中 美咲',
    '  Marie Dupont  ',
    // A first name that is a verb, whatever the last name.
    'Will Müller',
    'Will Price',
    'POWER Will',
    'Mark Best',
    'Hope de la Tour',
    'HOPE DE LA TOUR',
    'de la Tour Hope',
    'van Dyke, Mark',
    'VAN DYKE Mark',
  ])('reads a first and a last name: %s', (value) => {
    expect(readsAsAFullName(value)).toBe(true);
  });

  it.each([
    'Marie',
    'marie dupont',
    'Customer Service',
    'New Order',
    'Service Client',
    'Lumiere Fictive SAS',
    'Not Provided',
    'Order 12',
    'REF-2024 A',
    'Call Marie Dupont back',
    // Of work, beside a word that is a first name too.
    'Grant Request',
    'Bill Payment',
    'May Sales',
    'Summer Sale',
    'Le Petit Marché',
    'CHEF DE PROJET',
    'de Paris à Lyon',
    'de la part',
    'de Gaulle',
    'marie@example.com',
    'J. D.',
    'The printer on the second floor does not start any more',
    '',
    null,
    42,
  ])('reads none in %s', (value) => {
    expect(readsAsAFullName(value)).toBe(false);
  });

  it('counts a town or a product of two words too, which nothing tells from a person', () => {
    expect(readsAsAFullName('San Francisco')).toBe(true);
  });
});

describe('readTextsLikeNames', () => {
  it('counts, by field, the values of the last records that read as a full name, and says none of them', async () => {
    const deps = org({
      Case: {
        fields: [
          field('Subject', 'combobox'),
          field('Referred_By__c'),
          field('Note__c', 'textarea', { length: 255 }),
          field('Code__c'),
          // Told otherwise, computed, too long, or no text.
          field('Home_City__c'),
          field('Full__c', 'string', { createable: false, updateable: false }),
          field('Description', 'textarea', { length: 32_000 }),
          field('Status', 'picklist'),
        ],
        rows: [
          {
            Subject: 'Printer',
            Referred_By__c: 'Odile Marchal',
            Note__c: 'Paul Durand',
            Code__c: 'A1',
          },
          {
            Subject: 'Odile Marchal',
            Referred_By__c: 'MARCHAL Odile',
            Note__c: null,
            Code__c: 'B2',
          },
          { Subject: 'Broken', Referred_By__c: 'none', Note__c: 'Called twice', Code__c: 'C3' },
        ],
      },
    });

    const read = await readTextsLikeNames(deps, 'src', ['Case']);

    expect(read).toEqual({
      rowsMost: 200,
      objects: [
        {
          objectApiName: 'Case',
          rows: 3,
          fields: [
            { fieldApiName: 'Subject', count: 1 },
            { fieldApiName: 'Referred_By__c', count: 2 },
            { fieldApiName: 'Note__c', count: 1 },
          ],
        },
      ],
      requests: 1,
      refused: [],
      notRead: [],
    });
    expect(deps.queries).toEqual([
      'SELECT Id, Subject, Referred_By__c, Note__c, Code__c FROM Case ORDER BY Id DESC LIMIT 200',
    ]);
    expect(JSON.stringify(read)).not.toMatch(/Marchal|Durand/i);
  });

  it('says the object the org refuses, asks nothing of one with no such text, and reads the others', async () => {
    const deps = org({
      Task: { fields: [field('Subject', 'combobox')], refused: 'MALFORMED_QUERY: no filter' },
      Pin__c: { fields: [field('Amount__c', 'currency')] },
      Case: { fields: [field('Subject', 'combobox')], rows: [{ Subject: 'Odile Marchal' }] },
    });

    const read = await readTextsLikeNames(deps, 'src', ['Task', 'Pin__c', 'Case', 'Case']);

    expect(read.refused).toEqual([
      { objectApiName: 'Task', message: 'MALFORMED_QUERY: no filter' },
    ]);
    expect(read.objects.map(({ objectApiName, rows }) => [objectApiName, rows])).toEqual([
      ['Pin__c', 0],
      ['Case', 1],
    ]);
    expect(read.requests).toBe(2);
  });

  it('names the objects past the most a read takes, or past its time, and reads none of them', async () => {
    const names = Array.from({ length: TEXTS_LIKE_NAMES_OBJECTS + 2 }, (_, at) => `O${at}__c`);
    const deps = org(Object.fromEntries(names.map((name) => [name, { fields: [field('A__c')] }])));

    const read = await readTextsLikeNames(deps, 'src', names);
    expect(read.requests).toBe(TEXTS_LIKE_NAMES_OBJECTS);
    expect(read.notRead).toEqual(names.slice(-2));

    const late = await readTextsLikeNames(deps, 'src', names, undefined, 0);
    expect(late.objects).toEqual([]);
    expect(late.notRead).toEqual(names);

    const stopped = await readTextsLikeNames(deps, 'src', ['O1__c'], AbortSignal.abort());
    expect(stopped.notRead).toEqual(['O1__c']);
  });

  it('reads a wide object in several queries, and counts each', async () => {
    const fields = Array.from({ length: 130 }, (_, at) => field(`T${at}__c`));
    const deps = org({
      Wide__c: { fields, rows: [{ T0__c: 'Odile Marchal', T129__c: 'Paul Durand' }] },
    });
    const query = vi.spyOn(deps, 'queryRows');
    const read = await readTextsLikeNames(deps, 'src', ['Wide__c']);
    expect(query).toHaveBeenCalledTimes(2);
    expect(read.requests).toBe(2);
    expect(read.objects[0].rows).toBe(1);
    expect(read.objects[0].fields.map(({ fieldApiName }) => fieldApiName)).toEqual([
      'T0__c',
      'T129__c',
    ]);
  });
});
