/**
 * An org of contacts whose validation rule refuses each one saved with an
 * email address, whatever its form unless told otherwise, its error at the top of the page: a save
 * answers the rule's words on no field, and the Tooling API alone says which
 * rule they are of and that its formula reads `Email`
 * (`validationRulesOrg.ts`). What a write into it comes to is then told by how
 * the write reads that refusal: a contact goes in without its address, or
 * stays out.
 *
 * Every row sent is kept in `sent`, in order, and the contacts it took in
 * `contacts`. What it lets through it asks of the real org's describes
 * (`realDescribes.ts`), and refuses as the org does.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { answeringDeliverability } from './deliverabilityOrg.js';
import { parseSoql, selectFrom } from './memorySoql.js';
import { writeAsTheOrg } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';
import { ValidationRulesOrg } from './validationRulesOrg.js';

type Row = Record<string, unknown>;

/** Who asks the real describes, as their survey names it. */
const ASKED_BY = { fake: 'ruledContacts' };

/** What the rule says, which names no field and no value. */
const RULE_MESSAGE = 'This contact cannot be saved as it is';

const field = (name: string, type: string, more: Row = {}): Row => ({
  name,
  label: name,
  type,
  createable: true,
  updateable: true,
  nillable: true,
  filterable: true,
  defaultedOnCreate: false,
  referenceTo: [],
  picklistValues: [],
  ...more,
});

const CONTACT = {
  name: 'Contact',
  label: 'Contact',
  keyPrefix: '003',
  createable: true,
  updateable: true,
  deletable: true,
  queryable: true,
  recordTypeInfos: [],
  childRelationships: [],
  fields: [
    field('Id', 'id', { createable: false, updateable: false, nillable: false, idLookup: true }),
    field('Key__c', 'string', { length: 40, externalId: true, idLookup: true }),
    field('LastName', 'string', { length: 80, nillable: false }),
    field('Email', 'email', { length: 80 }),
  ],
};

export class RuledContactsOrg {
  /** Its rule, and every query of its rules it was asked. */
  readonly rules = new ValidationRulesOrg([
    {
      object: 'Contact',
      name: 'No_Address',
      message: RULE_MESSAGE,
      formula: 'NOT(ISBLANK(Email))',
    },
  ]);

  /** The rows sent, in order, as each was. */
  readonly sent: Row[] = [];

  /** The contacts it holds: those it was made with, then those it took. */
  readonly contacts: Row[];

  /**
   * @param contacts - Those it holds before anything is sent.
   * @param refuses - The addresses its rule refuses: every one when absent.
   */
  constructor(
    contacts: readonly Row[] = [],
    private readonly refuses: (email: string) => boolean = () => true,
  ) {
    this.contacts = contacts.map((row) => ({ ...row }));
  }

  /** The connection a run reads and writes through. */
  get connection() {
    const page = (records: readonly unknown[], totalSize = records.length) => ({
      done: true,
      totalSize,
      records,
    });
    const describe = async (name: string): Promise<Row> =>
      name === 'Contact'
        ? CONTACT
        : { name, fields: [], recordTypeInfos: [], childRelationships: [] };
    return {
      describe,
      describeGlobal: async () => ({ sobjects: [{ ...CONTACT, fields: undefined }] }),
      query: async (soql: string) => {
        const refused = readAsTheOrg(soql, {}, ASKED_BY);
        if (refused) throw refused;
        if (soql.includes('FROM Organization')) {
          return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
        }
        if (!/\bFROM Contact\b/.test(soql) || soql.includes('IsPersonAccount')) return page([]);
        const statement = parseSoql(soql);
        const rows = selectFrom(this.contacts, statement);
        return statement.columns === null
          ? page([], this.contacts.filter(statement.where).length)
          : page(rows);
      },
      queryMore: async () => page([]),
      tooling: { query: async (soql: string) => page(await this.rules.tooling(soql)) },
      sobject: (name: string) => ({
        describe: () => describe(name),
        create: async (rows: Row | Row[]) => {
          const save = (row: Row): Row =>
            this.save(row, undefined, writeAsTheOrg(name, 'create', row, {}, ASKED_BY));
          return Array.isArray(rows) ? rows.map(save) : save(rows);
        },
        update: async (rows: Row[]) =>
          rows.map((row) => this.save(row, 'Id', writeAsTheOrg(name, 'update', row, {}, ASKED_BY))),
        upsert: async (rows: Row[], key: string) =>
          rows.map((row) => this.save(row, key, writeAsTheOrg(name, 'create', row, {}, ASKED_BY))),
      }),
      request: answeringDeliverability('withheld', async () => ({
        DataStorageMB: { Max: 500, Remaining: 400 },
        DailyApiRequests: { Max: 15_000, Remaining: 15_000 },
      })).request,
      identity: async () => ({ user_id: '005000000000001AAA' }),
      limitInfo: undefined,
    };
  }

  /** Take a row, or answer what refuses it: its rule, else what the real org would. */
  private save(
    row: Row,
    key: string | undefined,
    unwritable: ReturnType<typeof writeAsTheOrg>,
  ): Row {
    this.sent.push({ ...row });
    const held = key === undefined ? undefined : this.contacts.find((c) => c[key] === row[key]);
    const email = String(row['Email'] ?? '');
    if (email !== '' && this.refuses(email)) {
      return { success: false, errors: [ValidationRulesOrg.refusal(RULE_MESSAGE)] };
    }
    if (unwritable) return { success: false, errors: [unwritable] };
    if (held) {
      Object.assign(held, row);
      return { success: true, created: false, id: held['Id'], errors: [] };
    }
    const id = `003${String(this.contacts.length + 900).padStart(12, '0')}AAA`;
    this.contacts.push({ ...row, Id: id });
    return { success: true, created: true, id, errors: [] };
  }
}
