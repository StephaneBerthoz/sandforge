import { describe, expect, it, vi } from 'vitest';

import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  keptTargetOrg,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import type { FakeRow } from '../../test/fakeSoql.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { personalFieldsOfMode } from '../dataops/everyPersonalField.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import {
  ForgeExecutor,
  type ExecuteOptions,
  type ExecutionSummary,
  type ForgeWriteBoundary,
} from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone in the mode everything, stopped once its contacts were in and taken
 * up for its cases: the case named "Emery Ashcombe" where the contact copied
 * before the stop was "Logan Ashford". The two no longer answered each other.
 */

type Row = Record<string, unknown>;

const id = (prefix: string, at: number): string => `${prefix}${String(at).padStart(12, '0')}AAA`;
const ACME = id('001', 1);
const OBJECTS = ['Account', 'Contact', 'Case'] as const;

const FIELDS = {
  Account: [
    idField,
    textField('Name', { type: 'string', length: 255 }),
    textField('Description', { type: 'textarea', length: 32_000 }),
  ],
  Contact: [
    idField,
    textField('FirstName', { type: 'string', length: 40 }),
    textField('LastName', { type: 'string', length: 80 }),
    textField('Email', { type: 'email', length: 80 }),
    lookupField('AccountId', 'Account'),
  ],
  Case: [
    idField,
    textField('Subject', { type: 'string', length: 255 }),
    textField('Description', { type: 'textarea', length: 32_000 }),
    textField('SuppliedEmail', { type: 'email', length: 80 }),
    lookupField('ContactId', 'Contact'),
    lookupField('AccountId', 'Account'),
  ],
};

/** Contacts of one account, and a case about each, which names them. */
function tables(people: number): Record<string, FakeRow[]> {
  const named = (at: number): { first: string; last: string; email: string } => ({
    first: `Aurélien${at}x`.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)]),
    last: `Lindqvist${at}x`.replace(/\d/g, (digit) => 'klmnopqrst'[Number(digit)]),
    email: `person${at}@acme.example`,
  });
  const each = <T>(make: (at: number) => T): T[] =>
    Array.from({ length: people }, (_, at) => make(at + 1));
  return {
    Account: [
      {
        Id: ACME,
        Name: 'Brulgant Freres',
        Description: `Billing: ${each((at) => named(at).email).join(', ')}.`,
      },
    ],
    Contact: each((at) => {
      const { first, last, email } = named(at);
      return { Id: id('003', at), FirstName: first, LastName: last, Email: email, AccountId: ACME };
    }),
    Case: each((at) => {
      const { first, last, email } = named(at);
      return {
        Id: id('500', at),
        Subject: `${first} ${last} called`,
        Description: `Call ${first} ${last} back, or write to ${email}, for Brulgant Freres.`,
        SuppliedEmail: email,
        ContactId: id('003', at),
        AccountId: ACME,
      };
    }),
  };
}

function graph() {
  const personal = (name: (typeof OBJECTS)[number]): string[] =>
    personalFieldsOfMode(
      (described) =>
        described
          .map((field) => field.name)
          .filter((field) => /^(?:(?:First|Last)Name|(?:Supplied)?Email)$/.test(field)),
      name,
      FIELDS[name].map((field) => ({ ...field, type: field.type ?? '' })),
      'everything',
    );
  return graphOf(
    OBJECTS.map((name, at) => ({
      ...graphNode(name, at),
      piiFields: personal(name),
      anonymizeFields: personal(name),
    })),
    [graphEdge('Account', 'Contact'), graphEdge('Account', 'Case'), graphEdge('Contact', 'Case')],
  );
}

type Orgs = ReturnType<typeof keptTargetOrg> & {
  /** The statements asked of the source and the target, in turn. */
  statements: string[];
  /** Whether the target refuses a statement. */
  refuses?: (soql: string) => boolean;
};

function orgsOf(people: number): Orgs {
  return { ...keptTargetOrg(FIELDS, tables(people)), statements: [] };
}

/** Clone the source into the target, up to the first write of `stopAt`. */
async function clone(
  orgs: Orgs,
  people: number,
  options: ExecuteOptions,
  stopAt?: string,
): Promise<ExecutionSummary | undefined> {
  const { deps, statements } = orgs;
  const source = tables(people);
  const plan = graph();
  const queryRecords = async (org: string, soql: string): Promise<Row[]> => {
    statements.push(`${org}: ${soql}`);
    if (org === 'tgt') {
      if (orgs.refuses?.(soql)) {
        throw Object.assign(new Error('INVALID_FIELD: no such column'), {
          errorCode: 'INVALID_FIELD',
        });
      }
      return deps.queryRecords(org, soql);
    }
    const statement = parseSoql(soql);
    return selectFrom(source[statement.object] ?? [], statement);
  };
  const executor: ForgeExecutor = new ForgeExecutor({
    ...deps,
    queryRecords,
    queryPages: async function* (org, soql) {
      yield await queryRecords(org, soql);
    },
    countRecords: async (_org, soql) => {
      const statement = parseSoql(soql.replace('COUNT()', 'Id'));
      return selectFrom(source[statement.object] ?? [], statement).length;
    },
    insertRecords: async (org, object, rows) => {
      if (object === stopAt) {
        executor.abort();
        return rows.map(() => ({ id: '', success: false, errors: ['UNABLE_TO_LOCK_ROW: busy'] }));
      }
      return deps.insertRecords(org, object, rows);
    },
  });
  const run = executor.execute(plan, 'src', 'tgt', () => undefined, {
    anonymization: runAnonymization(true, plan, {}, () => [], 'everything'),
    ...options,
  });
  return stopAt === undefined ? run : run.catch(() => undefined);
}

/** Per case of the target, what it says and who its contact is there. */
function casesAndTheirContacts({ rowsOf }: Orgs): Array<{ about: Row; contact: Row }> {
  const contacts = new Map(rowsOf('Contact').map((row) => [row['Id'], row]));
  return rowsOf('Case').map((about) => ({ about, contact: contacts.get(about['ContactId'])! }));
}

function expectTheSameNames(orgs: Orgs, people: number): void {
  const read = casesAndTheirContacts(orgs);
  expect(read).toHaveLength(people);
  const account = String(orgs.rowsOf('Account')[0]['Name']);
  for (const { about, contact } of read) {
    const name = `${String(contact['FirstName'])} ${String(contact['LastName'])}`;
    expect(about['Subject']).toBe(`${name} called`);
    expect(about['Description']).toBe(
      `Call ${name} back, or write to ${String(contact['Email'])}, for ${account}.`,
    );
    expect(about['SuppliedEmail']).toBe(contact['Email']);
  }
}

/** The ways a clone is read. */
const WAYS: Array<[string, Omit<ExecuteOptions, 'stream'>]> = [
  ['of whole tables', {}],
  ['from a record', { rootObjectApiName: 'Account', rootRecordId: ACME }],
];

/** The addresses the account's description gives, then those its contacts were written with. */
function addressesOfTheAccount(orgs: Orgs): [said: string[], own: string[]] {
  const [{ Description: said }] = orgs.rowsOf('Account');
  return [
    String(said).match(/[^\s,]+@[^\s,]+(?=[,.](?:\s|$))/g) ?? [],
    orgs.rowsOf('Contact').map((row) => String(row['Email'])),
  ];
}

/** A clone stopped as its cases go in, its contacts written, and its journal. */
async function stoppedAtTheCases(orgs: Orgs, people: number, how: ExecuteOptions) {
  const journal = memoryRunFile();
  await clone(orgs, people, { ...how, stream: { store: ForgeRunStore.open(journal) } }, 'Case');
  expect(orgs.rowsOf('Contact')).toHaveLength(people);
  expect(orgs.rowsOf('Case')).toHaveLength(0);
  orgs.statements.length = 0;
  return journal;
}

describe('a clone in the mode everything taken up after its contacts', () => {
  it.each(WAYS)('answers itself when nothing stops it, %s', async (_way, how) => {
    const orgs = orgsOf(5);
    await clone(orgs, 5, { ...how, stream: { store: ForgeRunStore.open(memoryRunFile()) } });
    expectTheSameNames(orgs, 5);
  });

  it.each(WAYS)('names in its cases the contacts it copied before, %s', async (_way, how) => {
    const orgs = orgsOf(5);
    const journal = await stoppedAtTheCases(orgs, 5, how);

    await clone(orgs, 5, { ...how, stream: { store: ForgeRunStore.open(journal) } });

    expect(orgs.rowsOf('Contact')).toHaveLength(5);
    expectTheSameNames(orgs, 5);
  });

  it.each(WAYS)(
    'does so from a journal an earlier version kept, with no key beside it, %s',
    async (_way, how) => {
      const orgs = orgsOf(250);
      const journal = await stoppedAtTheCases(orgs, 250, how);
      const without = memoryRunFile(journal.text());

      await clone(orgs, 250, { ...how, stream: { store: ForgeRunStore.open(without) } });

      expectTheSameNames(orgs, 250);
      // Two hundred copies a request, and no value of the target in the journal.
      const asked = orgs.statements.filter((soql) => /^tgt: SELECT Id, FirstName/.test(soql));
      expect(asked).toHaveLength(2);
      const [{ LastName: last }] = orgs.rowsOf('Contact');
      expect(without.text()).not.toContain(String(last));
    },
  );

  it.each(WAYS)('does so when its failures are run again, %s', async (_way, how) => {
    const orgs = orgsOf(5);
    orgs.rules.insert = (object) => (object === 'Case' ? 'FIELD_CUSTOM_VALIDATION: no' : undefined);
    const first = await clone(orgs, 5, how);
    delete orgs.rules.insert;

    await clone(orgs, 5, { ...how, writtenBefore: first!.remapTable });

    expect(orgs.rowsOf('Contact')).toHaveLength(5);
    expectTheSameNames(orgs, 5);
  });

  it.each(WAYS)(
    'gives the contacts it had left the addresses its account gives them, %s',
    async (_way, how) => {
      const orgs = orgsOf(5);
      const journal = memoryRunFile();
      await clone(orgs, 5, { ...how, stream: { store: ForgeRunStore.open(journal) } }, 'Contact');
      expect(orgs.rowsOf('Account')).toHaveLength(1);
      expect(orgs.rowsOf('Contact')).toHaveLength(0);

      await clone(orgs, 5, { ...how, stream: { store: ForgeRunStore.open(journal) } });

      const [said, own] = addressesOfTheAccount(orgs);
      expect(own).toHaveLength(5);
      expect(said).toEqual(own);
      expectTheSameNames(orgs, 5);
    },
  );

  it('writes in no text a name someone typed on a copy since, nor one a copy holds as read', async () => {
    const orgs = orgsOf(2);
    const journal = await stoppedAtTheCases(orgs, 2, {});
    Object.assign(orgs.rowsOf('Contact')[0], { FirstName: 'Zoé', LastName: 'Quarantelli' });

    await clone(orgs, 2, { stream: { store: ForgeRunStore.open(journal) } });

    const [{ about }] = casesAndTheirContacts(orgs);
    expect(String(about['Subject'])).toMatch(/^\w+ \w+ called$/);
    expect(JSON.stringify(orgs.rowsOf('Case'))).not.toMatch(/Quarantelli|Zoé|Lindqvist|Aurélien/);
  });

  it('goes on with its own key when the target refuses the read of its copies', async () => {
    const orgs = orgsOf(5);
    const journal = await stoppedAtTheCases(orgs, 5, {});
    orgs.refuses = (soql) => soql.startsWith('SELECT Id, FirstName');

    await clone(orgs, 5, { stream: { store: ForgeRunStore.open(journal) } });

    for (const { about, contact } of casesAndTheirContacts(orgs)) {
      const name = `${String(contact['FirstName'])} ${String(contact['LastName'])}`;
      expect(about['Subject']).toBe(`${name} called`);
    }
    expect(orgs.statements.filter((soql) => /^tgt: SELECT Id, FirstName/.test(soql))).toHaveLength(
      1,
    );
  });

  it('counts at its gate the requests that read the names of its copies', async () => {
    const orgs = orgsOf(450);
    const journal = await stoppedAtTheCases(orgs, 450, {});
    const boundaries: ForgeWriteBoundary[] = [];
    const sentBefore: number[] = [];

    await clone(orgs, 450, {
      stream: { store: ForgeRunStore.open(journal) },
      beforeWrite: async (told) => {
        boundaries.push(told);
        sentBefore.push(orgs.statements.length);
      },
    });

    const reads = orgs.statements
      .slice(sentBefore[0])
      .filter((soql) => /^tgt: SELECT Id, (?:FirstName|Name)/.test(soql));
    expect(reads).toHaveLength(3 + 1);
    expect(boundaries[0].writeReads).toBeGreaterThanOrEqual(reads.length);
  });
});
