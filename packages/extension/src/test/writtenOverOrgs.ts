/**
 * Two orgs of a sync that writes over the records its target holds: three
 * contacts of the source, and the same three in the target under the same Ids
 * and the same keys, holding real values of their own. The target follows
 * the last name of a contact in its feed ({@link followInFeed}), and keeps a
 * line of field history of each change of it.
 *
 * The statements and the rows it takes it asks of the real org's describes
 * (`realDescribes.ts`), as the other fake orgs do.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { followInFeed, type Followed } from './followedOrg.js';
import { writeAsTheOrg, type RealDescribesOptions } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';
import { noFieldClassified } from './noFieldClassified.js';

/** Who asks the real describes, as their survey names it. */
const ASKED_BY = { fake: 'writtenOver' };

type Row = Record<string, unknown>;

/** A fake id: the object's prefix and a counter, the length of a real one. */
export const contactId = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

const FIELDS = [
  { name: 'Id', type: 'id', createable: false, updateable: false, queryable: true },
  { name: 'LastName', type: 'string', createable: true, updateable: true, length: 80 },
  { name: 'Email', type: 'email', createable: true, updateable: true, length: 80 },
  {
    ...{ name: 'Key__c', type: 'string', createable: true, updateable: true, length: 20 },
    ...{ externalId: true, unique: true, idLookup: true },
  },
];

/** What the two orgs hold and were asked. */
export interface WrittenOverOrgs {
  source: Row;
  target: Row;
  /** The contacts of the target, by Id. */
  held: Map<string, Row>;
  /** Its feed. */
  followed: Followed;
  /** The lines of field history a change of a last name left, by the Id of the contact. */
  lines: string[];
  /** The statements the target answered. */
  asked: string[];
}

/**
 * See the module's comment.
 *
 * @param describes - What it does with a field the real org would refuse:
 *   refuses it when absent.
 */
export function writtenOverOrgs(count = 3, describes: RealDescribesOptions = {}): WrittenOverOrgs {
  const numbers = Array.from({ length: count }, (_, n) => n + 1);
  const rows = numbers.map((n) => ({
    ...{ attributes: { type: 'Contact' }, Id: contactId(n), Key__c: `K-${n}` },
    ...{ LastName: `Doe ${n}`, Email: `doe${n}@acme.com` },
  }));
  const held = new Map<string, Row>(
    numbers.map((n) => [
      contactId(n),
      {
        ...{ Id: contactId(n), Key__c: `K-${n}` },
        ...{ LastName: `Quillhaven ${n}`, Email: `h${n}@home.example` },
      },
    ]),
  );
  const lines: string[] = [];
  const asked: string[] = [];
  const page = (records: Row[]): Row => ({ done: true, totalSize: records.length, records });
  const common = {
    queryMore: async () => page([]),
    request: async () => ({ DataStorageMB: { Max: 500, Remaining: 400 } }),
    tooling: {
      query: async (soql: string) => noFieldClassified(soql),
      queryMore: async () => page([]),
    },
    limitInfo: undefined,
  };
  const byKey = (row: Row): string | undefined =>
    [...held.values()].find((contact) => contact.Key__c === row.Key__c)?.Id as string | undefined;
  const saved = (id: string, sent: Row): void => {
    const contact = held.get(id) ?? { Id: id };
    if (sent.LastName !== undefined && contact.LastName !== sent.LastName) lines.push(id);
    held.set(id, { ...contact, ...sent, Id: id });
  };
  const describeTarget = async (name: string): Promise<Row> => ({
    name,
    fields: name === 'Contact' ? FIELDS : [],
    childRelationships:
      name === 'Contact'
        ? [{ childSObject: 'ContactHistory', field: 'ContactId', relationshipName: 'Histories' }]
        : [],
  });
  const describeSource = async (name: string): Promise<Row> => ({
    name,
    fields: name === 'Contact' ? FIELDS : [],
  });
  const target: Row = {
    ...common,
    query: async (soql: string) => {
      asked.push(soql);
      const refused = readAsTheOrg(soql, describes, ASKED_BY);
      if (refused) throw refused;
      const named = /IN \(([^)]*)\)/.exec(soql)?.[1] ?? '';
      if (/COUNT\(\) FROM ContactHistory/.test(soql)) {
        const of = lines.filter((id) => soql.includes(id));
        return { done: true, totalSize: of.length, records: [] };
      }
      if (/FROM Contact\b/.test(soql)) {
        const found = [...held.values()].filter(
          (contact) => named.includes(String(contact.Id)) || named.includes(`'${contact.Key__c}'`),
        );
        return page(found.map((contact) => ({ ...contact })));
      }
      return page([]);
    },
    describe: describeTarget,
    destroy: async () => [],
    sobject: (name: string) => ({
      describe: () => describeTarget(name),
      update: async (sent: Row[]) =>
        sent.map((row) => {
          const refused = writeAsTheOrg('Contact', 'update', row, describes, ASKED_BY);
          if (refused) return { id: null, success: false, errors: [refused] };
          saved(String(row.Id), row);
          return { id: row.Id, success: true, errors: [] };
        }),
      upsert: async (sent: Row[]) =>
        sent.map((row) => {
          const id = byKey(row) ?? contactId(900 + held.size);
          const created = !held.has(id);
          const kind = created ? 'create' : 'update';
          const refused = writeAsTheOrg('Contact', kind, row, describes, ASKED_BY);
          if (refused) return { id: null, success: false, errors: [refused] };
          saved(id, row);
          return { id, success: true, created, errors: [] };
        }),
    }),
  };
  const followed = followInFeed(target, {
    ...{ objectApiName: 'Contact', fields: ['LastName'] },
    ...{ recordOf: (id) => held.get(id), idByKey: byKey, describes },
  });
  const source: Row = {
    ...common,
    query: async (soql: string) => {
      if (soql.startsWith('SELECT COUNT()')) {
        const of = soql.includes('IsPersonAccount') ? 0 : rows.length;
        return { done: true, totalSize: of, records: [] };
      }
      return page(/FROM Contact\b/.test(soql) ? rows : []);
    },
    describe: describeSource,
    sobject: (name: string) => ({ describe: () => describeSource(name) }),
  };
  return { source, target, held, followed, lines, asked };
}
