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
    textField('Personal_Email__c', { type: 'email', length: 80 }),
    textField('Phone', { type: 'phone', length: 40 }),
    lookupField('AccountId', 'Account'),
  ],
  Case: [
    idField,
    textField('Subject', { type: 'string', length: 255 }),
    textField('Description', { type: 'textarea', length: 32_000 }),
    textField('SuppliedEmail', { type: 'email', length: 80 }),
    textField('SuppliedPhone', { type: 'phone', length: 40 }),
    lookupField('ContactId', 'Contact'),
    lookupField('AccountId', 'Account'),
  ],
};

/** The number of a person, `+33 1 42 50 …`. */
const phoneOf = (at: number): string => `+33 1 42 50 ${10 + Math.floor(at / 90)} ${10 + (at % 90)}`;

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
      return {
        Id: id('003', at),
        FirstName: first,
        LastName: last,
        Email: email,
        Personal_Email__c: `home${at}@acme.example`,
        Phone: phoneOf(at),
        AccountId: ACME,
      };
    }),
    Case: each((at) => {
      const { first, last, email } = named(at);
      return {
        Id: id('500', at),
        Subject: `${first} ${last} called`,
        Description: `Call ${first} ${last} back, or write to ${email} or home${at}@acme.example, for Brulgant Freres.`,
        SuppliedEmail: email,
        SuppliedPhone: phoneOf(at),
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
          .filter((field) =>
            /^(?:(?:First|Last)Name|(?:Supplied)?Email|Personal_Email__c|(?:Supplied)?Phone)$/.test(
              field,
            ),
          ),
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
  /** What is copied, when it is not the account, its contacts and their cases. */
  copied?: { source: Record<string, FakeRow[]>; plan: ReturnType<typeof graph> };
  /** The statements asked of the source and the target, in turn. */
  statements: string[];
  /** Whether the target refuses a statement. */
  refuses?: (soql: string) => boolean;
};

function orgsOf(people: number): Orgs {
  return { ...keptTargetOrg(FIELDS, tables(people)), statements: [] };
}

/** Clone the source into the target, up to a write of `stopAt`: its first, or the one after `past`. */
async function clone(
  orgs: Orgs,
  people: number,
  options: ExecuteOptions,
  stopAt?: string,
  past = 0,
): Promise<ExecutionSummary | undefined> {
  let wrote = 0;
  const { deps, statements } = orgs;
  const { source, plan } = orgs.copied ?? { source: tables(people), plan: graph() };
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
      if (object === stopAt && wrote++ >= past) {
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
      `Call ${name} back, or write to ${String(contact['Email'])} or ${String(contact['Personal_Email__c'])}, for ${account}.`,
    );
    expect(about['SuppliedEmail']).toBe(contact['Email']);
    expect(about['SuppliedPhone']).toBe(contact['Phone']);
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

  it('gives none of the people it had left the name of a copy, from a journal with no key', async () => {
    // Hundreds to name after hundreds of copies, of ten thousand names: were
    // those of the copies not told, some would be given twice.
    const people = 600;
    const orgs = orgsOf(people);
    const journal = memoryRunFile();
    const store = (file: typeof journal) => ({ stream: { store: ForgeRunStore.open(file) } });
    await clone(orgs, people, store(journal), 'Contact', 1);
    const copied = orgs.rowsOf('Contact').length;
    expect(copied).toBeGreaterThanOrEqual(200);
    expect(copied).toBeLessThan(people);

    await clone(orgs, people, store(memoryRunFile(journal.text())));

    const names = orgs
      .rowsOf('Contact')
      .map((row) => `${String(row['FirstName'])} ${String(row['LastName'])}`);
    expect(names).toHaveLength(people);
    expect(new Set(names).size).toBe(people);
  });

  it('gives a case the number of its contact in a run that keeps the contact points, from a journal with no key', async () => {
    // Nothing draws the numbers ahead of the anonymizer there: it is told the
    // ones the copies hold itself.
    const orgs = orgsOf(5);
    const journal = await stoppedAtTheCases(orgs, 5, { keepContactPoints: true });

    await clone(orgs, 5, {
      keepContactPoints: true,
      stream: { store: ForgeRunStore.open(memoryRunFile(journal.text())) },
    });

    expect(orgs.rowsOf('Contact')[0]['Phone']).not.toBe(phoneOf(1));
    expectTheSameNames(orgs, 5);
  });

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

/** The orgs of a clone of someone's record, then of one that names them and points at it. */
function copying(
  fields: Record<string, ReturnType<typeof textField>[]>,
  source: Record<string, FakeRow[]>,
): Orgs {
  const [person, text] = Object.keys(fields);
  const nodes = [person, text].map((name, at) => {
    const personal = personalFieldsOfMode(
      (described) =>
        described
          .map((field) => field.name)
          .filter((field) => /^(?:(?:First|Last)Name|(?:Login_)?Email(?:__c)?)$/.test(field)),
      name,
      fields[name].map((field) => ({ ...field, type: field.type ?? '' })),
      'everything',
    );
    return { ...graphNode(name, at), piiFields: personal, anonymizeFields: personal };
  });
  const plan = graphOf(nodes, [graphEdge(person, text)]);
  return { ...keptTargetOrg(fields, source), statements: [], copied: { source, plan } };
}

describe('a clone in the mode everything of an object of its own whose records are people', () => {
  const GUEST = id('a01', 1);
  const GUESTS = {
    Guest__c: [
      idField,
      textField('Name', { type: 'string', length: 80 }),
      textField('Birthdate__c', { type: 'date' }),
      textField('Email__c', { type: 'email', length: 80 }),
    ],
    Stay__c: [
      idField,
      textField('Notes__c', { type: 'textarea', length: 32_000 }),
      lookupField('Guest__c', 'Guest__c'),
    ],
  };

  function guests(): Orgs {
    const source = {
      Guest__c: [
        {
          Id: GUEST,
          Name: 'Aurélien Lindqvist',
          Birthdate__c: '1984-02-09',
          Email__c: 'aurelien@acme.example',
        },
      ],
      Stay__c: [
        {
          Id: id('a02', 1),
          Notes__c: 'Aurélien Lindqvist asked for a late arrival, aurelien@acme.example.',
          Guest__c: GUEST,
        },
      ],
    };
    return copying(GUESTS, source);
  }

  it.each([
    ['its journal and the key beside it', (journal: ReturnType<typeof memoryRunFile>) => journal],
    [
      'a journal an earlier version kept, with no key beside it',
      (journal: ReturnType<typeof memoryRunFile>) => memoryRunFile(journal.text()),
    ],
  ])('names in what it had left the person it copied before, from %s', async (_what, kept) => {
    const orgs = guests();
    const journal = memoryRunFile();
    await clone(orgs, 1, { stream: { store: ForgeRunStore.open(journal) } }, 'Stay__c');
    expect(orgs.rowsOf('Guest__c')).toHaveLength(1);
    expect(orgs.rowsOf('Stay__c')).toHaveLength(0);

    await clone(orgs, 1, { stream: { store: ForgeRunStore.open(kept(journal)) } });

    const [{ Name: name, Email__c: email }] = orgs.rowsOf('Guest__c');
    expect(name).not.toBe('Aurélien Lindqvist');
    expect(orgs.rowsOf('Stay__c')[0]['Notes__c']).toBe(
      `${String(name)} asked for a late arrival, ${String(email)}.`,
    );
  });
});

it('gives in a text the address of the person, not the one apart a field held unique took, from a journal with no key', async () => {
  const orgs = copying(
    {
      Contact: [
        idField,
        textField('FirstName', { type: 'string', length: 40 }),
        textField('LastName', { type: 'string', length: 80 }),
        textField('Login_Email__c', { type: 'email', length: 80, unique: true }),
        textField('Email', { type: 'email', length: 80 }),
      ],
      Note__c: [
        idField,
        textField('Body__c', { type: 'textarea', length: 32_000 }),
        lookupField('Contact__c', 'Contact'),
      ],
    },
    {
      Contact: [
        {
          Id: id('003', 1),
          FirstName: 'Aurélien',
          LastName: 'Lindqvist',
          Login_Email__c: 'aurelien@acme.example',
          Email: 'aurelien@acme.example',
        },
      ],
      Note__c: [
        {
          Id: id('a03', 1),
          Body__c: 'Write to aurelien@acme.example.',
          Contact__c: id('003', 1),
        },
      ],
    },
  );
  const journal = memoryRunFile();
  await clone(orgs, 1, { stream: { store: ForgeRunStore.open(journal) } }, 'Note__c');
  const [{ Login_Email__c: login, Email: email }] = orgs.rowsOf('Contact');
  expect(login).not.toBe(email);

  await clone(orgs, 1, { stream: { store: ForgeRunStore.open(memoryRunFile(journal.text())) } });

  expect(orgs.rowsOf('Note__c')[0]['Body__c']).toBe(`Write to ${String(email)}.`);
});
