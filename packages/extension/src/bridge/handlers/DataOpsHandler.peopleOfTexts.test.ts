import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { AUTOMATION_READ_ABOUT } from '../../modules/dataops/slices/slicePlan.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { SlicedOrg, asOneOrg, type SlicedRow } from '../../test/slicedOrg.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking of cases and of the contacts they are about: what reads the
 * people of the cases, between the read of a page and its first update, does
 * to the run. The org answers each object as Salesforce does (`SlicedOrg`).
 */

const caseId = (n: number): string => `500${String(n).padStart(12, '0')}AAA`;
const contactId = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const accountId = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;

/** The template whose rules a run draws from the org: it anonymizes everything it recognizes. */
const AUTOMATIC = 'tpl-auto-personal';

/** `count` contacts, each of a name no other holds. */
const contactsOf = (count: number): SlicedRow[] =>
  Array.from({ length: count }, (_, i) => ({
    Id: contactId(i + 1),
    FirstName: `Ottoline${lettersOf(i)}`,
    LastName: `Quenneville${lettersOf(i)}`,
    CreatedDate: '2020-01-01T00:00:00.000Z',
  }));

/** A number in letters: a name holds no digit. */
const lettersOf = (n: number): string =>
  [...String(n)].map((digit) => 'abcdefghij'[Number(digit)]).join('');

/** The rows a page of a sandbox holds. */
const PAGE = 2_000;

/**
 * Cases whose subject names their contact by the first name: one of each
 * contact, or, with `pages`, that many full pages of cases about the first
 * contact before those of the others.
 */
const casesOf = (contacts: readonly SlicedRow[], pages = 0): SlicedRow[] =>
  [...Array.from({ length: pages * PAGE }, () => contacts[0]!), ...contacts.slice(pages && 1)].map(
    (contact, i) => ({
      Id: caseId(i + 1),
      Subject: `${String(contact.FirstName)} called back about the invoice`,
      ContactId: contact.Id,
      CreatedDate: '2020-01-01T00:00:00.000Z',
    }),
  );

/** The connection dropped, as jsforce throws it. */
const dropped = (): Error => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

type Posted = BaseMessage & { payload: Record<string, unknown> };
type Usage = { apiUsage: { used: number; limit: number } };

/** The two objects as one org, and every statement it was sent. */
class CasesAndContacts {
  readonly cases: SlicedOrg;
  readonly contacts: SlicedOrg;
  readonly accounts: SlicedOrg;
  /** The contact roles of the cases: none. */
  readonly roles = new SlicedOrg([], {
    objectApiName: 'CaseContactRole',
    fields: ['Id', 'CasesId', 'ContactId'],
  });
  readonly soql: string[] = [];
  /** Called with each statement before the org answers it. */
  before: (soql: string) => void = () => undefined;
  /** What the org last said of its API requests of the day. */
  usage: Usage | undefined;

  constructor(
    contacts: readonly SlicedRow[],
    cases: readonly SlicedRow[],
    accounts: readonly SlicedRow[] = [],
  ) {
    this.cases = new SlicedOrg(cases, {
      objectApiName: 'Case',
      types: { Description: 'textarea' },
    });
    this.contacts = new SlicedOrg(contacts, { objectApiName: 'Contact' });
    this.accounts = new SlicedOrg(accounts, {
      objectApiName: 'Account',
      fields: ['Id', 'Name', 'CreatedDate'],
    });
  }

  /** The requests the org received: every one but those of the login host. */
  get requests(): number {
    return this.cases.received.filter((url) => !url.startsWith('https://test.')).length;
  }

  get subjects(): string[] {
    return this.cases.rows.map((row) => String(row.Subject));
  }

  get connection(): Record<string, unknown> {
    type Calls = Record<string, (...args: unknown[]) => unknown>;
    const connection = asOneOrg([this.cases, this.contacts, this.roles, this.accounts]);
    const { query, describe } = connection as Calls;
    connection.query = async (soql: string, options?: unknown) => {
      this.soql.push(soql);
      this.before(soql);
      return query(soql, options);
    };
    connection.describe = async (name: string) => {
      const described = (await describe(name)) as { fields: Array<{ name: string }> };
      return {
        ...described,
        keyPrefix: { Case: '500', Account: '001' }[name] ?? '003',
        fields: described.fields.map((field) => {
          const [, to] = /^(Contact|Met|Account)(?:Id|__c)$/.exec(field.name) ?? [];
          if (to === undefined) return field;
          return { ...field, type: 'reference', referenceTo: [to === 'Met' ? 'Contact' : to] };
        }),
      };
    };
    // An org whose Setup classifies no field.
    connection.tooling = { query: async (soql: string) => noFieldClassified(soql) };
    Object.defineProperty(connection, 'limitInfo', { get: () => this.usage });
    return connection;
  }
}

describe('DataOpsHandler — the people of the texts it masks', () => {
  let folder: string;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let registry: BackgroundOperationRegistry;
  let settings: Record<string, unknown>;
  let templateId: string;

  /** A window over the same store, as another command line opens one. */
  function newHandler(config: ConfigStore, keys: Map<string, string>): DataOpsHandler {
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: {
        getSandforgeSetting: (key: string, fallback: unknown) => settings[key] ?? fallback,
      },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: registry,
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    const made = new DataOpsHandler(deps);
    made.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(folder)));
    made.setRunKeyStore({
      save: async (id, key) => void keys.set(id, key),
      load: async (id) => keys.get(id),
      delete: async (id) => void keys.delete(id),
    });
    made.setDuplicatesSettle(0);
    made.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    } as never);
    return made;
  }

  let config: ConfigStore;
  let keys: Map<string, string>;

  beforeEach(async () => {
    vi.clearAllMocks();
    folder = mkdtempSync(path.join(tmpdir(), 'sandforge-people-of-texts-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    keys = new Map();
    registry = new BackgroundOperationRegistry();
    settings = {};
    handler = newHandler(config, keys);
    await send('dataops:anonymization-template:save', {
      name: 'mine',
      rules: [
        { fieldPattern: 'Case.Subject', ruleType: 'redact', config: {} },
        { fieldPattern: 'Contact.FirstName', ruleType: 'fake', config: {} },
        { fieldPattern: 'Contact.LastName', ruleType: 'fake', config: {} },
      ],
    });
    const saved = last('dataops:anonymization-template:save:response')?.template;
    templateId = (saved as { id: string }).id;
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  function orgOf(count: number, pages = 0): CasesAndContacts {
    const contacts = contactsOf(count);
    const org = new CasesAndContacts(contacts, casesOf(contacts, pages));
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    return org;
  }

  async function send(type: string, payload: Record<string, unknown>, id = 'run-1') {
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
  }

  function last(type: string): Record<string, unknown> | undefined {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((c) => c[0] as unknown as Posted)
      .filter((m) => m.type === type)
      .at(-1)?.payload;
  }

  const OBJECTS = ['Case', 'Contact'];

  /** Mask the cases and the contacts, and give what the run answers. */
  async function mask(more: Record<string, unknown> = {}, id = 'run-1') {
    await send('dataops:anonymize', { orgId: 'org-1', templateId, objects: OBJECTS, ...more }, id);
    return last('dataops:anonymize:response');
  }

  /** The checkpoint a resume names. */
  async function checkpoint(): Promise<string> {
    await send('dataops:anonymize:coverage', { orgId: 'org-1', templateId, objects: OBJECTS });
    const { checkpoint: kept } = last('dataops:anonymize:coverage:response') ?? {};
    return (kept as { id: string }).id;
  }

  /** What the cases say, their contacts under the first names the org now holds. */
  const subjectsOf = (org: CasesAndContacts): string[] => {
    const names = new Map(org.contacts.rows.map(({ Id, FirstName }) => [Id, String(FirstName)]));
    return org.cases.rows.map(
      ({ ContactId }) => `${names.get(String(ContactId))} called back about the invoice`,
    );
  };

  describe('it could not read', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('asks again for those a dropped connection did not give, and leaves no name of theirs', async () => {
      const org = orgOf(3);
      let drops = 1;
      org.before = (soql) => {
        if (/FROM Contact WHERE Id IN/.test(soql) && drops-- > 0) throw dropped();
      };

      expect(await mask()).toMatchObject({ status: 'success', recordsProcessed: 6 });
      expect(org.subjects).toEqual(subjectsOf(org));
      expect(org.subjects[0]).not.toContain('Ottoline');
    });

    it('fails on a connection that stays down, the page it was at not counted, and its resume masks it', async () => {
      // The waits between two tries, passed over.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vi.setTimerTickMode('nextTimerAsync');
      const org = orgOf(3, 1);
      const before = org.subjects;
      org.before = (soql) => {
        if (soql.includes(`FROM Contact WHERE Id IN ('${contactId(2)}'`)) throw dropped();
      };

      expect(await mask()).toBeUndefined();

      expect(last('dataops:error')).toMatchObject({ message: expect.stringMatching(/hang up/) });
      expect(org.subjects.slice(PAGE)).toEqual(before.slice(PAGE));

      org.before = () => undefined;
      const resumed = await mask({ resumeFrom: await checkpoint() }, 'run-2');

      expect(resumed).toMatchObject({ status: 'success', recordsProcessed: 5 });
      expect(org.subjects.slice(PAGE)).toEqual(subjectsOf(org).slice(PAGE));
    });

    it('ends partial where the org refuses them, naming the object, though every record was masked', async () => {
      const org = orgOf(3);
      const before = org.subjects;
      org.before = (soql) => {
        if (/ContactId FROM Case/.test(soql)) throw new Error('INSUFFICIENT_ACCESS: no access');
      };

      const answer = await mask({ snapshot: true });

      expect(answer).toMatchObject({
        status: 'partial',
        recordsNotMasked: 0,
        namesNotRead: ['Case'],
      });
      expect(answer?.message).toContain('in Case, whom the texts of this masking are about');
      expect(answer?.message).toContain('restore run-1-snapshot');
      expect(answer).not.toHaveProperty('stoppedAtApiLimit');
      expect(org.subjects).toEqual(before);
      expect(new AuditTrailStore(config).list().entries[0]).toMatchObject({
        outcome: 'partial',
        details: { namesNotRead: 'Case' },
      });
    });
  });

  describe('named in a text before their own record is masked', () => {
    it('in slices: takes on their record the name the texts were given', async () => {
      settings = { 'backup.maxRecordsPerObject': 100 };
      const org = orgOf(250);

      const answer = await mask({ snapshot: true, slices: true });

      expect(answer).toMatchObject({ status: 'success', recordsProcessed: 500 });
      const { objects } = answer?.slices as { objects: Array<{ slices: unknown[] }> };
      expect(objects.map(({ slices }) => slices.length)).toEqual([3, 3]);
      expect(org.subjects).toEqual(subjectsOf(org));
    });

    it.each([
      ['a run in slices', { snapshot: true, slices: true }],
      ['a run of whole objects', {}],
    ])(
      'by %s stopped before the contacts: its resume, in another window, gives them those names',
      async (_what, how) => {
        settings = { 'backup.maxRecordsPerObject': 100 };
        const org = orgOf(250);
        org.before = (soql) => {
          // The last read of the cases: every subject is written, and no contact.
          if (/FROM Contact WHERE .*ORDER BY Id|FROM Contact ORDER BY Id/.test(soql)) {
            registry.abort('run-1');
          }
        };

        expect(await mask(how)).toMatchObject({ cancelled: true });

        const written = org.subjects;
        expect(written[0]).not.toContain('Ottoline');
        org.before = () => undefined;
        handler = newHandler(config, keys);
        const resumed = await mask({ resumeFrom: await checkpoint(), ...how }, 'run-2');

        expect(resumed).toMatchObject({ status: 'success' });
        expect(org.subjects).toEqual(written);
        expect(written).toEqual(subjectsOf(org));
      },
    );
  });

  describe('written to by an address and a number their own record holds too', () => {
    let reached: string;

    beforeEach(async () => {
      settings = { 'backup.maxRecordsPerObject': 100 };
      await send('dataops:anonymization-template:save', {
        name: 'reached',
        rules: [
          { fieldPattern: 'Case.Subject', ruleType: 'redact', config: {} },
          { fieldPattern: 'Case.SuppliedEmail', ruleType: 'fake', config: {} },
          { fieldPattern: 'Case.SuppliedPhone', ruleType: 'fake', config: {} },
          { fieldPattern: 'Contact.FirstName', ruleType: 'fake', config: {} },
          { fieldPattern: 'Contact.LastName', ruleType: 'fake', config: {} },
          { fieldPattern: 'Contact.Email', ruleType: 'fake', config: {} },
          { fieldPattern: 'Contact.Work_Phone__c', ruleType: 'fake', config: {} },
        ],
      });
      const { template } = last('dataops:anonymization-template:save:response') ?? {};
      reached = (template as { id: string }).id;
    });

    /** A number of four digits as a phone writes it. */
    const twoPairs = (four: number): string => String(four).replace(/(..)(..)/, '$1 $2');

    /** Contacts, and a case written by each: every other one names no contact, as a web form leaves it. */
    function orgOfForms(count: number): CasesAndContacts {
      const contacts = contactsOf(count).map((contact, i) => ({
        ...contact,
        Email: `ottoline.${lettersOf(i)}@acme.example`,
        Work_Phone__c: `+33 1 42 68 ${twoPairs(1000 + i)}; +33 6 42 68 ${twoPairs(5000 + i)}`,
      }));
      const cases = casesOf(contacts).map((row, i) => ({
        ...row,
        SuppliedEmail: contacts[i]!.Email,
        SuppliedPhone: contacts[i]!.Work_Phone__c,
        ContactId: i % 2 === 0 ? contacts[i]!.Id : null,
      }));
      const org = new CasesAndContacts(contacts, cases);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      return org;
    }

    /** Where each case and the contact who wrote it say another address, or another number. */
    const apart = (org: CasesAndContacts): string[] =>
      org.cases.rows.flatMap((row, i) => {
        const contact = org.contacts.rows[i]!;
        const said = `${String(row.SuppliedEmail)} ${String(row.SuppliedPhone)}`;
        const own = `${String(contact.Email)} ${String(contact.Work_Phone__c)}`;
        return said === own && !/acme|42 68/.test(own) ? [] : [`${said} <> ${own}`];
      });

    const stopBeforeTheContacts = (org: CasesAndContacts): void => {
      org.before = (soql) => {
        if (/FROM Contact WHERE .*ORDER BY Id|FROM Contact ORDER BY Id/.test(soql)) {
          registry.abort('run-1');
        }
      };
    };

    /** What is kept of what the maskings made values up with. */
    const drawnKept = (): string[] => {
      const journals = path.join(folder, 'masking-journal');
      const files = existsSync(journals) ? readdirSync(journals) : [];
      return [...keys.keys(), ...files.filter((name) => name.endsWith('.addresses'))];
    };

    it.each([
      ['in slices', { snapshot: true, slices: true }],
      ['of whole objects', {}],
      ['of whole objects whose values are kept first', { snapshot: true }],
    ])(
      '%s: a resume in another window gives a contact the address and the number their case was given',
      async (_what, how) => {
        const org = orgOfForms(90);
        const what = { templateId: reached, ...how };
        stopBeforeTheContacts(org);
        expect(await mask(what)).toMatchObject({ cancelled: true });
        expect(org.contacts.rows[0]!.Email).toBe('ottoline.a@acme.example');
        expect(drawnKept()).toEqual(['run-1', 'run-1.addresses']);

        org.before = () => undefined;
        handler = newHandler(config, keys);
        await send('dataops:anonymize:coverage', {
          orgId: 'org-1',
          templateId: reached,
          objects: OBJECTS,
        });
        const { checkpoint: kept } = last('dataops:anonymize:coverage:response') ?? {};
        const { id } = kept as { id: string };
        const again = { ...what, ...('slices' in how ? {} : { snapshot: false }) };
        const resumed = await mask({ ...again, resumeFrom: id }, 'run-2');

        expect(resumed).toMatchObject({ status: 'success' });
        expect(apart(org)).toEqual([]);
        // Ended with nothing left, nothing of what it drew is kept.
        expect(drawnKept()).toEqual([]);
      },
    );

    it('anonymizing everything: a resume in another window gives each contact the number their case was given, met in another order', async () => {
      // Enough of them for some to be drawn again, another having their first draw.
      const contacts = contactsOf(400).map((contact, i) => ({
        ...contact,
        Work_Phone__c: `01 42 68 ${twoPairs(1000 + i)}`,
      }));
      const callers = [...contacts].reverse();
      const cases = casesOf(callers).map((row, i) => ({
        ...row,
        SuppliedPhone: callers[i]!.Work_Phone__c.replace(/^0/, '+33 '),
        ContactId: null,
      }));
      const org = new CasesAndContacts(contacts, cases);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      stopBeforeTheContacts(org);
      const what = { templateId: AUTOMATIC };
      expect(await mask(what)).toMatchObject({ cancelled: true });
      expect(org.contacts.rows[0]!.Work_Phone__c).toBe(contacts[0]!.Work_Phone__c);

      org.before = () => undefined;
      handler = newHandler(config, keys);
      const { checkpoint: kept } =
        (await send('dataops:anonymize:coverage', {
          orgId: 'org-1',
          templateId: AUTOMATIC,
          objects: OBJECTS,
        }),
        last('dataops:anonymize:coverage:response')) ?? {};
      const resumeFrom = (kept as { id: string }).id;
      expect(await mask({ ...what, resumeFrom }, 'run-2')).toMatchObject({ status: 'success' });

      const numbers = org.contacts.rows.map((row) => String(row.Work_Phone__c));
      expect(new Set(numbers).size).toBe(contacts.length);
      expect(numbers[0]).toMatch(/^06 39 98 \d\d \d\d$/);
      expect(
        [...org.cases.rows].reverse().map((row) => String(row.SuppliedPhone).replace('+33 ', '0')),
      ).toEqual(numbers);
    });

    it('keeps no key of a masking that ends, and drops that of one another run takes the place of', async () => {
      const org = orgOfForms(20);
      stopBeforeTheContacts(org);
      await mask({ templateId: reached });
      expect(drawnKept()).toEqual(['run-1', 'run-1.addresses']);
      org.before = () => undefined;

      expect(await mask({ templateId: reached }, 'run-2')).toMatchObject({ status: 'success' });

      expect(drawnKept()).toEqual([]);
    });
  });

  describe('tied to an account a run masked before it stopped', () => {
    const COMPANIES = ['Account', 'Contact'];
    let companies: string;

    beforeEach(async () => {
      settings = { 'backup.maxRecordsPerObject': 100 };
      await send('dataops:anonymization-template:save', {
        name: 'companies',
        rules: [
          { fieldPattern: 'Account.Name', ruleType: 'fake', config: {} },
          { fieldPattern: 'Contact.Title', ruleType: 'redact', config: {} },
          { fieldPattern: 'Contact.LastName', ruleType: 'fake', config: {} },
        ],
      });
      const { template } = last('dataops:anonymization-template:save:response') ?? {};
      companies = (template as { id: string }).id;
    });

    /** Accounts, and a contact of each whose title names it. */
    function orgOfCompanies(count: number): CasesAndContacts {
      const CreatedDate = '2020-01-01T00:00:00.000Z';
      const accounts = Array.from({ length: count }, (_, i) => ({
        Id: accountId(i + 1),
        Name: `Quorvath${lettersOf(i)} Reliures SARL`,
        CreatedDate,
      }));
      const contacts = accounts.map(({ Id, Name }, i) => ({
        Id: contactId(i + 1),
        LastName: `Quenneville${lettersOf(i)}`,
        Title: `Buyer of ${Name.replace(' SARL', '')}`,
        AccountId: Id,
        CreatedDate,
      }));
      const org = new CasesAndContacts(contacts, [], accounts);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      return org;
    }
    const titlesOf = (org: CasesAndContacts): string[] =>
      org.contacts.rows.map(({ Title }) => String(Title));

    /** A run stopped once its accounts are masked and no contact is, then its resume, in another window. */
    async function resumed(
      org: CasesAndContacts,
      how: Record<string, unknown>,
      between?: () => void,
    ) {
      const what = { templateId: companies, objects: COMPANIES, ...how };
      org.before = (soql) => {
        if (/FROM Contact WHERE .*ORDER BY Id|FROM Contact ORDER BY Id/.test(soql)) {
          registry.abort('run-1');
        }
      };
      expect(await mask(what)).toMatchObject({ cancelled: true });
      const { refuse, rows } = org.accounts;
      const inClear = rows.filter(({ Name }) => /Quorvath/.test(String(Name)));
      expect(inClear.map(({ Id }) => Id)).toEqual([...refuse.keys()]);
      expect(titlesOf(org).filter((title) => !/Quorvath/.test(title))).toEqual([]);
      org.before = () => undefined;
      between?.();
      handler = newHandler(config, keys);
      await send('dataops:anonymize:coverage', {
        orgId: 'org-1',
        templateId: companies,
        objects: COMPANIES,
      });
      const { checkpoint: kept } = last('dataops:anonymize:coverage:response') ?? {};
      // A resume of whole objects takes no snapshot: it holds to the one of the run before.
      const again = { ...what, snapshot: how.slices, resumeFrom: (kept as { id: string }).id };
      return mask(again, 'run-2');
    }

    it.each([
      ['in slices', 250, { snapshot: true, slices: true }],
      ['of whole objects whose values were kept first', 80, { snapshot: true }],
    ])('%s: its resume writes the name now on the account', async (_what, count, how) => {
      const org = orgOfCompanies(count);

      const answer = await resumed(org, how);

      expect(answer).toMatchObject({ status: 'success' });
      expect(answer).not.toHaveProperty('namesNotRead');
      const names = org.accounts.rows.map(({ Name }) => `Buyer of ${String(Name)}`);
      expect(titlesOf(org)).toEqual(names);
    });

    it.each([
      ['in slices', 250, { snapshot: true, slices: true }],
      ['of whole objects', 80, { snapshot: true }],
    ])(
      '%s: an account given another name before its resume leaves neither name in the titles',
      async (_what, count, how) => {
        const org = orgOfCompanies(count);
        // Locked as the run reaches it: the resume tries it again.
        org.accounts.refuse.set(accountId(1), 'This account is locked.');
        const renamed = (): void => {
          org.accounts.refuse.clear();
          const [account] = org.accounts.rows;
          expect(account.Name).toBe('Quorvatha Reliures SARL');
          account.Name = 'Brouvelin Papiers SARL';
          org.contacts.rows[0].Title = 'Buyer of Brouvelin Papiers, once Quorvatha Reliures';
        };

        const answer = await resumed(org, how, renamed);

        expect(answer).toMatchObject({ status: 'success' });
        const [{ Name }] = org.accounts.rows;
        expect(Name).not.toMatch(/Brouvelin|Quorvath/);
        expect(titlesOf(org)[0]).toBe(`Buyer of ${String(Name)}, once ${String(Name)}`);
      },
    );

    it.each([
      ['in slices', 250, { snapshot: true, slices: true }],
      ['of whole objects', 80, { snapshot: true }],
    ])(
      '%s, never stopped: an account renamed once its values were kept leaves neither name',
      async (_what, count, how) => {
        const org = orgOfCompanies(count);
        const [account] = org.accounts.rows;
        // Read as its slice, or its object, is about to be masked: its values are kept.
        let reads = 0;
        org.before = (soql) => {
          if (!/SELECT Id, Name\b.* FROM Account\b/.test(soql) || (reads += 1) !== 2) return;
          expect(account.Name).toBe('Quorvatha Reliures SARL');
          account.Name = 'Brouvelin Papiers SARL';
          account.LastModifiedDate = new Date().toISOString();
        };

        const answer = await mask({ templateId: companies, objects: COMPANIES, ...how });

        expect(answer).toMatchObject({ status: 'success' });
        expect(reads).toBeGreaterThan(1);
        expect(account.Name).not.toMatch(/Brouvelin|Quorvath/);
        expect(titlesOf(org)[0]).toBe(`Buyer of ${String(account.Name)}`);
      },
    );

    it('that kept no value: its resume ends partial, and says the names it does not know', async () => {
      const org = orgOfCompanies(3);

      const answer = await resumed(org, {});

      expect(answer).toMatchObject({ status: 'partial', namesNotRead: ['Account'] });
      expect(answer?.message).toContain(
        'which this run does not know: the run this one carries on kept no copy of them. Read ' +
          'those texts, or mask their fields with a method that replaces them whole',
      );
      expect(answer?.message).not.toContain('refused to give');
    });
  });

  describe('reworked by someone once the run has read them', () => {
    /** Someone's words over the subject of the first case, dated now. */
    const reworked = (org: CasesAndContacts): void => {
      Object.assign(org.cases.rows[0]!, {
        Subject: `${contactsOf(1)[0]!.FirstName} paid, see the letter of Tuesday`,
        LastModifiedDate: new Date().toISOString(),
      });
    };
    /** Contacts and their cases, dated long ago as the org dates a record. */
    function datedOrg(count: number): CasesAndContacts {
      const dated = (row: SlicedRow): SlicedRow => ({
        ...row,
        LastModifiedDate: '2020-01-01T00:00:00.000Z',
      });
      const contacts = contactsOf(count);
      const org = new CasesAndContacts(contacts.map(dated), casesOf(contacts).map(dated));
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      return org;
    }

    it('masks what they wrote, and never writes over it a text read before', async () => {
      const org = datedOrg(3);
      let theirs = false;
      // The names of the people of the texts are read between the page and its update.
      org.before = (soql) => {
        if (theirs || !/FROM Contact WHERE Id IN/.test(soql)) return;
        theirs = true;
        reworked(org);
      };

      const answer = await mask();

      expect(theirs).toBe(true);
      expect(answer).toMatchObject({ status: 'success', recordsProcessed: 6, recordsFailed: 0 });
      expect(org.subjects[0]).toMatch(/ paid, see the letter of Tuesday$/);
      expect(org.subjects[0]).not.toContain('Ottoline');
      expect(org.subjects.slice(1)).toEqual(subjectsOf(org).slice(1));
    });

    it('does so of a run in slices stopped once a slice was read, and resumed', async () => {
      settings = { 'backup.maxRecordsPerObject': 100 };
      const org = datedOrg(150);
      let stopped = false;
      org.before = (soql) => {
        if (stopped || !/FROM Contact WHERE Id IN/.test(soql)) return;
        stopped = true;
        registry.abort('run-1');
      };
      const how = { snapshot: true, slices: true };
      expect(await mask(how)).toMatchObject({ cancelled: true });
      expect(org.subjects[0]).toContain('Ottoline');
      reworked(org);

      const resumed = await mask({ resumeFrom: await checkpoint(), ...how }, 'run-2');

      expect(resumed).toMatchObject({ status: 'success' });
      expect(org.subjects[0]).toMatch(/ paid, see the letter of Tuesday$/);
      expect(org.subjects[0]).not.toContain('Ottoline');
      expect(org.subjects.slice(1)).toEqual(subjectsOf(org).slice(1));
    });

    it('writes a made-up value over a name typed since, as over any it masks: no date holds that update', async () => {
      const org = datedOrg(3);
      let theirs = false;
      org.before = (soql) => {
        if (theirs || !/FROM Contact .*ORDER BY Id/.test(soql)) return;
        theirs = true;
        // Once the page of contacts is answered.
        queueMicrotask(() => {
          Object.assign(org.contacts.rows[0]!, {
            LastName: 'Typed since',
            LastModifiedDate: new Date(Date.now() + 1_000).toISOString(),
          });
        });
      };

      expect(await mask()).toMatchObject({ status: 'success', recordsProcessed: 6 });

      expect(theirs).toBe(true);
      expect(org.contacts.rows[0]!.LastName).not.toBe('Typed since');
      expect(org.contacts.journal.filter(({ kind }) => kind === 'update')).toHaveLength(1);
    });
  });

  describe('counted among the requests of a run in slices', () => {
    /** Cases of two people each, whose slices of a hundred read two hundred of them. */
    function orgOfTwo(count: number): CasesAndContacts {
      const contacts = contactsOf(count);
      const cases = casesOf(contacts).map((each, i) => ({
        ...each,
        Met__c: contacts[(i + 100) % count]!.Id,
      }));
      const org = new CasesAndContacts(contacts, cases);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      return org;
    }
    const IN_SLICES = { snapshot: true, slices: true };

    beforeEach(() => {
      settings = { 'backup.maxRecordsPerObject': 200 };
    });

    it('plans them all: the run sends no request more than its dry run says', async () => {
      const org = orgOfTwo(450);
      await send('dataops:anonymize:coverage', {
        orgId: 'org-1',
        templateId,
        objects: OBJECTS,
        slices: true,
      });
      const { plan } = last('dataops:anonymize:coverage:response') as {
        plan: { requests: number };
      };
      const planned = org.requests;

      expect(await mask(IN_SLICES)).toMatchObject({ status: 'success' });

      const sent = org.requests - planned;
      expect(sent).toBeLessThanOrEqual(plan.requests);
      // Nor does it frighten: what it adds is the people a slice before had read, the org's
      // limits, and of each object the page of its records created lately, none of them here,
      // beside what the org runs, which this org answers without a request.
      const created = OBJECTS.length;
      expect(plan.requests - sent).toBeLessThanOrEqual(3 + 1 + created + AUTOMATION_READ_ABOUT);
    });

    it('never sends more than --max-requests, wherever that stops it, and its resumes end the run', async () => {
      const whole = orgOfTwo(450);
      await mask(IN_SLICES, 'whole');
      // The least a run takes, as one refused for its bound says it: nothing written before.
      const refused = orgOfTwo(450);
      const kept = refused.subjects;
      await mask({ ...IN_SLICES, maxRequests: 5 }, 'refused');
      const told = last('dataops:error') as { code: string; requestsNeeded: number };
      expect(told.code).toBe('MAX_REQUESTS_TOO_LOW');
      expect(refused.requests).toBeLessThanOrEqual(5);
      expect(refused.subjects).toEqual(kept);
      for (let maxRequests = told.requestsNeeded; maxRequests <= whole.requests; maxRequests += 3) {
        const org = orgOfTwo(450);
        let answer = await mask({ ...IN_SLICES, maxRequests }, `run-${maxRequests}`);
        expect(org.requests).toBeLessThanOrEqual(maxRequests);
        for (let n = 1; answer?.status !== 'success'; n++) {
          expect(n).toBeLessThan(20);
          const before = org.requests;
          const resumeFrom = await checkpoint();
          const read = org.requests;
          answer = await mask({ slices: true, resumeFrom, maxRequests }, `run-${maxRequests}-${n}`);
          expect(org.requests - read).toBeLessThanOrEqual(maxRequests);
          expect(before).toBeLessThan(org.requests);
        }
        expect(org.subjects).toEqual(subjectsOf(org));
      }
    });
  });

  describe('in a run that masks the recognized personal fields', () => {
    const EVERYTHING = { templateId: 'tpl-auto-personal', objects: ['Case'] };

    /** Cases whose description names in full the contact they point at. */
    function orgOfCases(count: number): CasesAndContacts {
      const contacts = contactsOf(count);
      const cases = contacts.map(({ Id, FirstName, LastName, CreatedDate }, i) => ({
        Id: caseId(i + 1),
        Description: `Parcel of ${String(FirstName)} ${String(LastName)} for the invoice`,
        ContactId: Id,
        CreatedDate,
      }));
      const org = new CasesAndContacts(contacts, cases);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      return org;
    }
    const descriptionsOf = (org: CasesAndContacts): string[] =>
      org.cases.rows.map((row) => String(row.Description));

    it.each([
      ['a run of whole objects', {}],
      ['a run in slices', { snapshot: true, slices: true }],
    ])(
      'by %s of the cases alone: no text keeps the name of their contact, whose record it leaves',
      async (_what, how) => {
        settings = { 'backup.maxRecordsPerObject': 100 };
        const org = orgOfCases(150);
        const contacts = org.contacts.rows.map((row) => ({ ...row }));

        const answer = await mask({ ...EVERYTHING, ...how });

        expect(answer).toMatchObject({ status: 'success', recordsProcessed: 150 });
        const written = descriptionsOf(org);
        expect(written.filter((text) => /Ottoline|Quenneville/.test(text))).toEqual([]);
        expect(written[0]).toMatch(/^Parcel of \p{Lu}[\p{L} '-]+ for the invoice$/u);
        expect(org.contacts.rows).toEqual(contacts);
      },
    );

    it('says the object of those the org refuses, and ends partial', async () => {
      const org = orgOfCases(3);
      org.before = (soql) => {
        if (/ FROM Contact WHERE Id IN/.test(soql)) throw new Error('INSUFFICIENT_ACCESS: no');
      };

      expect(await mask(EVERYTHING)).toMatchObject({
        status: 'partial',
        recordsNotMasked: 0,
        namesNotRead: ['Contact'],
      });
    });

    it('counts their reads in the requests its dry run says', async () => {
      settings = { 'backup.maxRecordsPerObject': 200 };
      const org = orgOfCases(450);
      await send('dataops:anonymize:coverage', { orgId: 'org-1', ...EVERYTHING, slices: true });
      const { plan } = last('dataops:anonymize:coverage:response') as {
        plan: { requests: number };
      };
      const planned = org.requests;

      expect(await mask({ ...EVERYTHING, snapshot: true, slices: true })).toMatchObject({
        status: 'success',
      });
      expect(org.soql.filter((soql) => / FROM Contact /.test(soql))).toHaveLength(3);
      expect(org.requests - planned).toBeLessThanOrEqual(plan.requests);
    });
  });

  it('holds a resume to --max-requests in the slice the run before stopped in', async () => {
    const org = orgOf(450);
    let reads = 0;
    org.before = (soql) => {
      if (!/ FROM Contact WHERE Id IN /.test(soql) || ++reads < 2) return;
      registry.abort('run-1');
    };
    await mask({ snapshot: true, slices: true });
    org.before = () => undefined;
    const before = [...org.subjects];
    // A batch of its slice masked, and the rest not.
    const kept = before.filter((subject) => subject.includes('Ottoline')).length;
    expect([kept > 0, kept < before.length]).toEqual([true, true]);

    const resumeFrom = await checkpoint();
    const read = org.requests;
    await mask({ slices: true, resumeFrom, maxRequests: 9 }, 'run-2');

    const told = last('dataops:error') as { message: string; requestsNeeded: number };
    expect(told.message).toContain(
      '--max-requests 9 would not reach the end of the next step of its set',
    );
    expect(org.requests - read).toBeLessThanOrEqual(9);
    expect(org.subjects).toEqual(before);

    // The number it names does: the rest of that slice masked, within it.
    const { requestsNeeded: maxRequests } = told;
    const named = { slices: true, resumeFrom: await checkpoint(), maxRequests };
    const from = org.requests;
    await mask(named, 'run-3');
    expect(org.requests - from).toBeLessThanOrEqual(maxRequests);
    expect(org.subjects.some((subject) => subject.includes('Ottoline'))).toBe(false);

    const ended = await mask({ slices: true, resumeFrom: await checkpoint() }, 'run-4');
    expect(ended).toMatchObject({ status: 'success' });
    expect(org.subjects).toEqual(subjectsOf(org));
  });

  describe('stopped while it reads them', () => {
    // Of the second page: the first one is masked.
    const LOOKUPS = new RegExp(`ContactId FROM Case WHERE Id IN \\('${caseId(PAGE + 1)}'`);
    const PEOPLE = new RegExp(`FROM Contact WHERE Id IN \\('${contactId(2)}'`);
    const lineReached = (org: CasesAndContacts): void => {
      org.usage = { apiUsage: { used: 14_900, limit: 15_000 } };
    };
    const cancel = (): void => {
      registry.abort('run-1');
    };

    it.each([
      ['the line of the org’s API requests', 'the lookups of the cases', LOOKUPS, lineReached],
      ['the line of the org’s API requests', 'the contacts', PEOPLE, lineReached],
      ['a cancel', 'the lookups of the cases', LOOKUPS, cancel],
      ['a cancel', 'the contacts', PEOPLE, cancel],
    ])(
      'by %s, on %s: counts no row it did not read them for, and its resume masks those',
      async (_why, _what, statement, stop) => {
        const org = orgOf(3, 1);
        const before = org.subjects;
        org.before = (soql) => {
          if (statement.test(soql)) stop(org);
        };

        const stopped = await mask();

        expect(stopped).toMatchObject({
          status: 'partial',
          recordsProcessed: PAGE,
          // The two cases of the second page, and the three contacts.
          recordsNotMasked: 5,
        });
        expect(org.subjects.slice(PAGE)).toEqual(before.slice(PAGE));

        org.usage = undefined;
        org.before = () => undefined;
        const resumed = await mask({ resumeFrom: await checkpoint() }, 'run-2');

        expect(resumed).toMatchObject({ status: 'success', recordsProcessed: 5 });
        expect(org.subjects).toEqual(subjectsOf(org));
        expect(org.subjects.at(-1)).not.toBe(before.at(-1));
      },
    );
  });
});
