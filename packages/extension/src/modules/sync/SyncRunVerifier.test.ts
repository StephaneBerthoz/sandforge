import { describe, expect, it, vi } from 'vitest';
import type { SyncLookupsLeftOut, SyncObjectConfig, SyncRunVerification } from '@sandforge/shared';
import { lookup, readBackOrg } from '../../test/readBackOrg.js';
import type { SourceOrg, VerifiedOrg } from '../forge/RunVerifier.js';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import type { SyncRunKept } from './SyncRunCreations.js';
import {
  SyncRunVerifier,
  heldAsWritten,
  lookupsLeftOutByObject,
  syncRemapTable,
  syncRunWrites,
  syncVerificationTotals,
  writtenWithoutOf,
} from './SyncRunVerifier.js';

/** A fake target id: the object's prefix, then a counter. */
const tid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
/** A fake source id, of the same shape. */
const sid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}SRC`;

const RUN_USER = '005000000000001AAA';
const OTHER_USER = '005000000000002AAA';
/** The run, on this machine's clock, which the fake orgs share. */
const STARTED = '2026-10-01T09:59:00.000Z';
const FIRST_WRITE = '2026-10-01T09:59:30.000Z';
const LAST_WRITE = '2026-10-01T10:00:00.000Z';
const DURING = '2026-10-01T09:59:40.000+0000';
const BEFORE = '2026-09-01T08:00:00.000+0000';
const AFTER = '2026-10-01T10:30:00.000+0000';

const NO_WAIT = { sleep: async () => undefined, now: () => new Date('2026-10-01T11:00:00.000Z') };

interface FakeField {
  name: string;
  type: string;
  createable?: boolean;
  updateable?: boolean;
  referenceTo?: string[];
  scale?: number;
  length?: number;
}

const audit: FakeField[] = [
  { name: 'Id', type: 'id' },
  { name: 'CreatedById', type: 'reference', referenceTo: ['User'] },
  { name: 'CreatedDate', type: 'datetime' },
  { name: 'LastModifiedDate', type: 'datetime' },
  { name: 'LastModifiedById', type: 'reference', referenceTo: ['User'] },
  { name: 'SystemModstamp', type: 'datetime' },
];
const writable = (name: string, type: string, extra: Partial<FakeField> = {}): FakeField => ({
  name,
  type,
  createable: true,
  updateable: true,
  ...extra,
});
const FIELDS: Record<string, FakeField[]> = {
  Account: [
    ...audit,
    writable('Name', 'string'),
    writable('AnnualRevenue', 'currency', { scale: 2 }),
  ],
  Contact: [
    ...audit,
    writable('LastName', 'string'),
    writable('Title', 'string'),
    writable('Email', 'email'),
    writable('MobilePhone', 'phone'),
    writable('Department', 'string'),
    writable('Ext__c', 'string'),
    writable('AccountId', 'reference', { referenceTo: ['Account'] }),
  ],
  Task: [
    ...audit,
    writable('Subject', 'string'),
    writable('Direct_Line__c', 'phone'),
    writable('WhatId', 'reference', { referenceTo: ['Account'] }),
  ],
};

type Table = Map<string, Record<string, unknown>>;
const table = (...rows: Array<Record<string, unknown>>): Table =>
  new Map(rows.map((row) => [String(row.Id), row]));

/**
 * An org answering what a verification asks: rows by id with the columns
 * asked, those it archived (`IsArchived`) to `queryAll` alone, the recycle bin, a count of what a user created between two dates,
 * its objects' describes, and its clock, which is this machine's.
 */
function fakeOrg(
  rows: Record<string, Table>,
  deleted = new Set<string>(),
): VerifiedOrg & SourceOrg & { asked: string[] } {
  const asked: string[] = [];
  const answer = (statement: string, all: boolean) => {
    asked.push(statement);
    const soql = statement.replace(/ AND IsDeleted = false$/, '');
    const live = soql !== statement;
    const count =
      /^SELECT COUNT\(\) FROM (\w+) WHERE CreatedById = '(\w+)' AND CreatedDate >= (\S+) AND CreatedDate <= (\S+)$/.exec(
        soql,
      );
    if (count) {
      const [, object, user, from, to] = count;
      const created = [...(rows[object]?.values() ?? [])].filter(
        (row) =>
          !deleted.has(String(row.Id)) &&
          (all || row.IsArchived !== true) &&
          row.CreatedById === user &&
          Date.parse(String(row.CreatedDate)) >= Date.parse(from) &&
          Date.parse(String(row.CreatedDate)) <= Date.parse(to),
      );
      return { totalSize: created.length, records: [] };
    }
    const match = /^SELECT (.+) FROM (\w+) WHERE Id IN \((.*)\)$/.exec(soql);
    if (!match) throw new Error(`unexpected query: ${soql}`);
    const [, cols, object, list] = match;
    const of = rows[object];
    if (!of) throw new Error(`INVALID_TYPE: sObject type '${object}' is not supported.`);
    const ids = list.split(', ').map((quoted) => quoted.slice(1, -1));
    const records = ids.flatMap((id) => {
      const row = of.get(id);
      const inBin = deleted.has(id);
      if (!row || (inBin && (!all || live)) || (row.IsArchived === true && !all)) return [];
      const picked: Record<string, unknown> = { attributes: { type: object } };
      for (const c of cols.split(', ')) picked[c] = c === 'IsDeleted' ? inBin : (row[c] ?? null);
      return [picked];
    });
    return { totalSize: records.length, records };
  };
  return {
    asked,
    query: vi.fn(async (soql: string) => answer(soql, false)),
    queryAll: vi.fn(async (soql: string) => answer(soql, true)),
    describe: vi.fn(async (name: string) => {
      const fields = FIELDS[name];
      if (!fields) throw new Error(`INVALID_TYPE: ${name}`);
      return { name, label: name, fields: fields.map((f) => ({ label: f.name, ...f })) };
    }),
    describeGlobal: vi.fn(async () => ({ sobjects: [] })),
    serverTime: vi.fn(async () => new Date().toISOString()),
  };
}

/** What the run wrote a record with, as the org dates it: by its user, during the run. */
const byTheRun = {
  CreatedById: RUN_USER,
  CreatedDate: DURING,
  LastModifiedDate: DURING,
  LastModifiedById: RUN_USER,
  SystemModstamp: DURING,
};
/** A record the target held before the run, which the run wrote over. */
const heldThenWritten = {
  CreatedById: OTHER_USER,
  CreatedDate: BEFORE,
  LastModifiedDate: DURING,
  LastModifiedById: RUN_USER,
  SystemModstamp: DURING,
};
/** A source record, unchanged since long before the run. */
const unchanged = { LastModifiedDate: BEFORE };

const A1 = { s: sid('001', 1), t: tid('001', 1) };
const C1 = { s: sid('003', 1), t: tid('003', 1) };
const C2 = { s: sid('003', 2), t: tid('003', 2) };
/** A contact the target held, which an update by its id wrote over. */
const C3 = tid('003', 3);

/** The run's file: an account and two contacts created, a contact written over. */
function runKept(overrides: Partial<SyncRunKept> = {}): SyncRunKept {
  return {
    runId: 'sandforge-sync-1',
    configId: 'sandforge-sync',
    configName: 'sandforge-sync',
    sourceOrgId: 'SRC',
    targetOrgId: 'TGT',
    startedAt: STARTED,
    firstWrittenAt: FIRST_WRITE,
    lastWriteAt: LAST_WRITE,
    runUserId: RUN_USER,
    end: { at: LAST_WRITE, status: 'success' },
    created: [
      { objectApiName: 'Account', ids: [A1.t] },
      { objectApiName: 'Contact', ids: [C1.t, C2.t] },
    ],
    overwritten: [{ objectApiName: 'Contact', backup: 'bk-1', ids: [C3] }],
    copies: { [A1.s]: A1.t, [C1.s]: C1.t, [C2.s]: C2.t },
    ...overrides,
  };
}

/** The source as the run read it, and the target as the run left it. */
function orgs(target: Partial<Record<string, Record<string, unknown>>> = {}) {
  const source = fakeOrg({
    Account: table({ Id: A1.s, Name: 'Acme', AnnualRevenue: 1000.5, ...unchanged }),
    Contact: table(
      {
        Id: C1.s,
        LastName: 'Doe',
        Title: 'Engineer',
        Email: 'jane@acme.com',
        AccountId: A1.s,
        ...unchanged,
      },
      {
        Id: C2.s,
        LastName: 'Roe',
        Title: 'Buyer',
        MobilePhone: '+33 1 23 45 67 89',
        AccountId: A1.s,
        ...unchanged,
      },
      { Id: C3, LastName: 'Poe', Title: 'Manager', AccountId: null, ...unchanged },
    ),
  });
  const targetRows: Record<string, Table> = {
    Account: table({ Id: A1.t, Name: 'Acme', AnnualRevenue: 1000.5, ...byTheRun, ...target[A1.t] }),
    Contact: table(
      {
        Id: C1.t,
        LastName: 'Doe',
        Title: 'Engineer',
        Email: 'jane@acme.com.invalid',
        AccountId: A1.t,
        ...byTheRun,
        ...target[C1.t],
      },
      {
        Id: C2.t,
        LastName: 'Roe',
        Title: 'Buyer',
        MobilePhone: '+33 6 39 98 12 34',
        AccountId: A1.t,
        ...byTheRun,
        ...target[C2.t],
      },
      { Id: C3, LastName: 'Poe', Title: 'Manager', ...heldThenWritten, ...target[C3] },
    ),
  };
  return { source, target: fakeOrg(targetRows), targetRows };
}

async function verify(
  overrides: { run?: Partial<SyncRunKept>; target?: Parameters<typeof orgs>[0] } = {},
  input: Partial<Parameters<SyncRunVerifier['verify']>[0]> = {},
): Promise<SyncRunVerification> {
  const { source, target } = orgs(overrides.target);
  return new SyncRunVerifier({ target, source }).verify(
    { run: runKept(overrides.run), ...input },
    NO_WAIT,
  );
}

describe('SyncRunVerifier — what a Sync run wrote, read back from its target', () => {
  it('reads back what the run created and what it wrote over, and checks its contacts’ lookups against the source records its file names', async () => {
    const verification = await verify();

    expect(verification.verdict).toBe('verified');
    expect(verification.writes).toEqual([
      { objectApiName: 'Account', created: 1, updated: 0 },
      { objectApiName: 'Contact', created: 2, updated: 1 },
    ]);
    const contact = verification.objects.find((o) => o.objectApiName === 'Contact');
    expect(contact).toMatchObject({ expected: 3, present: 3, linksChecked: 2, linksBroken: 0 });
    expect(verification.rewritten.every((o) => o.fields.length === 0)).toBe(true);
    expect(verification.rewritten.find((o) => o.objectApiName === 'Contact')?.compared).toBe(3);
    expect(verification.contactPoints).toEqual({ records: 3, reachable: 0, fields: [] });
  });

  it('dates the run by the clocks as it wrote: a machine five minutes behind then and right since takes none of its records for changed', async () => {
    const behind = (at: string): string => new Date(Date.parse(at) - 5 * 60_000).toISOString();
    const file: Partial<SyncRunKept> = {
      startedAt: behind(STARTED),
      firstWrittenAt: behind(FIRST_WRITE),
      lastWriteAt: behind(LAST_WRITE),
      end: { at: behind(LAST_WRITE), status: 'success' },
    };
    const changedOf = (verification: SyncRunVerification): number[] =>
      verification.objects.map((object) => object.changed);

    const kept = await verify({
      run: { ...file, clock: [{ at: behind(FIRST_WRITE), ahead: 5 * 60_000 }] },
    });
    expect(kept.verdict).toBe('verified');
    expect(changedOf(kept)).toEqual([0, 0]);
    expect(kept.rewritten.map((object) => object.compared)).toEqual([1, 3]);

    // A file that says none is dated by the two clocks as they stand now.
    expect(changedOf(await verify({ run: file }))).toEqual([1, 3]);
  });

  it('says a record the run wrote is in the recycle bin, and is partial', async () => {
    const { source, targetRows } = orgs();
    const target = fakeOrg(targetRows, new Set([C2.t]));

    const verification = await new SyncRunVerifier({ target, source }).verify(
      { run: runKept() },
      NO_WAIT,
    );

    expect(verification.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      present: 2,
      deleted: 1,
    });
    expect(verification.verdict).toBe('partial');
    // Of its sample, the record no longer in the target is counted apart, as
    // why it was not compared: a sample none of whose records were there
    // read "0 compared, every field as the run wrote it".
    expect(verification.rewritten.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      compared: 2,
      notInTarget: 1,
    });
    expect(verification.rewritten.find((o) => o.objectApiName === 'Account')).not.toHaveProperty(
      'notInTarget',
    );
  });

  it('names a field the target rewrote as the run wrote it, on the records compared, without its value, and keeps the verdict', async () => {
    const verification = await verify({ target: { [C1.t]: { Title: 'Set by a flow' } } });

    expect(verification.rewritten.find((o) => o.objectApiName === 'Contact')?.fields).toEqual([
      { field: 'Title', records: 1 },
    ]);
    expect(verification.verdict).toBe('verified');
    const said = JSON.stringify(verification);
    expect(said).not.toContain('Set by a flow');
    expect(said).not.toContain('Engineer');
  });

  it('compares records the run wrote over beside those it created, from the first to the last of each', async () => {
    // The first twenty were compared, every one of them created: no record a
    // run had written over was read, whatever the target had made of it.
    const numbers = Array.from({ length: 20 }, (_, n) => n + 1);
    const created = numbers.map((n) => ({ s: sid('003', n), t: tid('003', n) }));
    const updated = numbers.map((n) => ({ s: sid('003', 100 + n), t: tid('003', 100 + n) }));
    const asRead = ({ s }: { s: string }) => ({ Id: s, LastName: s, Title: 'Buyer', ...unchanged });
    const held = ({ s, t }: { s: string; t: string }) => ({ Id: t, LastName: s, Title: 'Buyer' });
    const source = fakeOrg({ Contact: table(...[...created, ...updated].map(asRead)) });
    const last = updated[updated.length - 1];
    const target = fakeOrg({
      Contact: table(
        ...created.map((pair) => ({ ...held(pair), ...byTheRun })),
        ...updated.map((pair) => ({
          ...held(pair),
          ...heldThenWritten,
          ...(pair === last ? { Title: 'Set by a flow' } : {}),
        })),
      ),
    });

    const verification = await new SyncRunVerifier({ target, source }).verify(
      {
        run: runKept({
          created: [{ objectApiName: 'Contact', ids: created.map(({ t }) => t) }],
          overwritten: [
            { objectApiName: 'Contact', backup: 'bk-1', ids: updated.map(({ t }) => t) },
          ],
          copies: Object.fromEntries([...created, ...updated].map(({ s, t }) => [s, t])),
        }),
      },
      NO_WAIT,
    );

    expect(verification.rewritten).toMatchObject([
      { objectApiName: 'Contact', compared: 20, fields: [{ field: 'Title', records: 1 }] },
    ]);
    // Ten of each: those it wrote over took none of the room of the others.
    const [compared] = source.asked.filter((soql) => soql.includes('LastName'));
    const read = (compared ?? '').match(/003\w{15}/g) ?? [];
    expect(read.filter((id) => created.some(({ s }) => s === id))).toHaveLength(10);
    expect(read.filter((id) => updated.some(({ s }) => s === id))).toHaveLength(10);
  });

  it('gives the room those written over leave to those created, and the other way round', async () => {
    const numbers = Array.from({ length: 30 }, (_, n) => n + 1);
    const pairs = numbers.map((n) => ({ s: sid('003', n), t: tid('003', n) }));
    const rows = (of: 's' | 't', extra: Record<string, unknown>) =>
      pairs.map((pair) => ({ Id: pair[of], LastName: pair.s, ...extra }));
    const source = fakeOrg({ Contact: table(...rows('s', unchanged)) });
    const target = fakeOrg({ Contact: table(...rows('t', byTheRun)) });
    const compared = async (created: number): Promise<number | undefined> => {
      const ids = pairs.map(({ t }) => t);
      const verification = await new SyncRunVerifier({ target, source }).verify(
        {
          run: runKept({
            created: [{ objectApiName: 'Contact', ids: ids.slice(0, created) }],
            overwritten: [{ objectApiName: 'Contact', backup: 'bk-1', ids: ids.slice(created) }],
            copies: Object.fromEntries(pairs.map(({ s, t }) => [s, t])),
          }),
        },
        NO_WAIT,
      );
      return verification.rewritten[0]?.compared;
    };

    expect(await compared(27)).toBe(20);
    expect(await compared(3)).toBe(20);
  });

  it('leaves out the fields the run anonymized, which hold its pseudonyms, and names them apart', async () => {
    // Compared with the source, every personal field the run anonymized was
    // said rewritten by the target, on every record.
    const verification = await verify(
      {
        target: {
          [C1.t]: { LastName: 'Fontaine', Title: 'Set by a flow' },
          [C2.t]: { LastName: 'Perrin' },
          [C3]: { LastName: 'Seguin' },
        },
      },
      { anonymized: { Contact: ['LastName'] } },
    );

    const contact = verification.rewritten.find((o) => o.objectApiName === 'Contact');
    expect(contact?.fields).toEqual([{ field: 'Title', records: 1 }]);
    expect(contact?.anonymized).toEqual(['LastName']);
    expect(verification.rewritten.find((o) => o.objectApiName === 'Account')).not.toHaveProperty(
      'anonymized',
    );
  });

  /** The verification of a run that wrote `now` over the title of a contact its source names. */
  async function verifiedText(now: string, whoIsNotGiven?: Error) {
    const { source, target, targetRows } = orgs({
      [C1.t]: { FirstName: 'Xavier', LastName: 'Perrin', Title: now },
    });
    const { describe: describedAs } = source;
    const withFirstName = async (name: string) => {
      // The user who created the contact is one its text may name.
      if (name === 'User' && whoIsNotGiven) throw whoIsNotGiven;
      const described = (await describedAs(name)) as { fields: unknown[] };
      const fields = [
        ...described.fields,
        { label: 'First Name', ...writable('FirstName', 'string') },
      ];
      return name === 'Contact' ? { ...described, fields } : described;
    };
    const of = {
      ...source,
      describe: withFirstName,
      query: async (soql: string) => {
        // Who a record points at is read by the platform's lookups, of which it has none here.
        if (!/ WHERE Id IN /.test(soql)) return { totalSize: 0, records: [] };
        const { records, totalSize } = await source.query(soql);
        return {
          totalSize,
          records: records.map((record) => {
            const row = record as Record<string, unknown>;
            if (row.Id !== C1.s) return row;
            const named = { ...row, FirstName: 'Isaure', Title: 'Assistante de Isaure Doe' };
            return whoIsNotGiven ? { ...named, CreatedById: '005000000000001AAA' } : named;
          }),
        };
      },
    };
    expect(targetRows.Contact!.get(C1.t)?.Title).toBe(now);
    return new SyncRunVerifier({
      target: { ...target, describe: withFirstName },
      source: of,
    }).verify(
      { run: runKept(), anonymized: { Contact: ['FirstName', 'LastName', 'Title'] } },
      NO_WAIT,
    );
  }

  it('is partial on a text the run anonymized that still holds a name of its source, half of it too', async () => {
    const half = await verifiedText('Assistante de Isaure Perrin');
    expect(half.rewritten.find((o) => o.objectApiName === 'Contact')?.namesLeft).toEqual([
      { field: 'Title', records: 1 },
    ]);
    expect([half.recordsVerdict, half.verdict]).toEqual(['verified', 'partial']);
    expect(syncVerificationTotals(half)).toMatchObject({ textsWithNamesLeft: 1 });
    expect(JSON.stringify(half)).not.toMatch(/Isaure|Doe|Perrin/);

    const clean = await verifiedText('Assistante de Xavier Perrin');
    expect(clean.verdict).toBe('verified');
    expect(clean.rewritten.some((o) => o.namesLeft ?? o.namesToRead)).toBe(false);
    expect(syncVerificationTotals(clean)).not.toHaveProperty('textsWithNamesLeft');
  });

  it.each([
    [
      'is partial when the source did not answer who its texts may name',
      Object.assign(new Error('request failed, reason: socket hang up'), { code: 'ECONNRESET' }),
      { code: 'ECONNRESET', mayPass: true },
      'partial',
    ],
    [
      'keeps the verdict when the source does not give who its texts may name',
      Object.assign(new Error('no'), { errorCode: 'INSUFFICIENT_ACCESS' }),
      { code: 'INSUFFICIENT_ACCESS' },
      'verified',
    ],
  ])('%s, and says so', async (_, refusal, said, verdict) => {
    const verification = await verifiedText('Assistante de Xavier Perrin', refusal);
    expect(verification).toMatchObject({ verdict, recordsVerdict: 'verified' });
    expect(verification.peopleNotRead).toEqual([expect.objectContaining(said)]);
    expect(verification.peopleNotRead?.[0]?.mayPass).toBe(verdict === 'partial' ? true : undefined);
  });

  it('says of a field held otherwise that the run may have anonymized it, when nothing names those it did', async () => {
    // Of a file kept before files named them: the target was said to have
    // rewritten every field the run had anonymized itself.
    const verification = await verify(
      { target: { [C1.t]: { LastName: 'Fontaine' } } },
      { anonymizationUnknown: true },
    );

    const contact = verification.rewritten.find((o) => o.objectApiName === 'Contact');
    expect(contact?.fields).toEqual([{ field: 'LastName', records: 1 }]);
    expect(contact?.anonymizationUnknown).toBe(true);
    // Every field as the run wrote it: nothing is left to tell apart.
    expect(verification.rewritten.find((o) => o.objectApiName === 'Account')).not.toHaveProperty(
      'anonymizationUnknown',
    );
    expect(verification.verdict).toBe('verified');
  });

  it('compares a record as the run wrote it, through its configuration’s mappings, transformations and add-ons', async () => {
    const contact: SyncObjectConfig = {
      objectApiName: 'Contact',
      operation: 'insert',
      fieldMappings: [{ sourceField: 'Title', targetField: 'Department', type: 'rename' }],
      transformRules: [{ type: 'uppercase', field: 'LastName', config: {} }],
      excludedFields: [],
      addOnFields: [{ fieldApiName: 'Ext__c', value: 'from-sync', overwriteExisting: true }],
      batchSize: 200,
      insertOrder: 1,
    };

    const verification = await verify(
      {
        target: {
          [C1.t]: { LastName: 'DOE', Title: null, Department: 'Engineer', Ext__c: 'from-sync' },
          [C2.t]: { LastName: 'ROE', Title: null, Department: 'Buyer', Ext__c: 'from-sync' },
          // An add-on the target's automation wrote over.
          [C3]: {
            LastName: 'POE',
            Title: 'Manager',
            Department: 'Manager',
            Ext__c: 'by a trigger',
          },
        },
      },
      { objects: [contact] },
    );

    expect(verification.rewritten.find((o) => o.objectApiName === 'Contact')?.fields).toEqual([
      { field: 'Ext__c', records: 1 },
    ]);
  });

  it('compares no field the run fills from an encrypted one, which a user may read masked and the run then leaves out', async () => {
    const contact: SyncObjectConfig = {
      objectApiName: 'Contact',
      operation: 'insert',
      fieldMappings: [{ sourceField: 'Title', targetField: 'Department', type: 'rename' }],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 1,
    };
    const { source, target } = orgs({ [C1.t]: { Department: null, LastName: 'Set by a flow' } });
    source.describe = async (name) => ({
      name,
      fields: FIELDS[name].map((field) => ({
        ...field,
        type: field.name === 'Title' ? 'encryptedstring' : field.type,
      })),
    });

    const { rewritten } = await new SyncRunVerifier({ target, source }).verify(
      { run: runKept(), objects: [contact] },
      NO_WAIT,
    );

    // It was said rewritten by the target, on every record the run left it out of.
    expect(rewritten.find((o) => o.objectApiName === 'Contact')?.fields).toEqual([
      { field: 'LastName', records: 1 },
    ]);
  });

  it('compares the fields an imported export names alone, and expects no lookup it leaves out', async () => {
    // Every other field was said rewritten by the target, and the account of
    // each contact a lookup that did not hold: the run had written neither.
    const contact: SyncObjectConfig = {
      objectApiName: 'Contact',
      operation: 'insert',
      query: 'SELECT Id, LastName FROM Contact',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 1,
    };
    const without = { Title: null, Email: null, MobilePhone: null, AccountId: null };

    const verification = await verify(
      { target: { [C1.t]: without, [C2.t]: without } },
      { objects: [contact] },
    );

    expect(verification.verdict).toBe('verified');
    const read = verification.rewritten.find((o) => o.objectApiName === 'Contact');
    expect(read).toMatchObject({ compared: 3, fields: [] });
    expect(verification.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      linksBroken: 0,
    });
  });

  describe('of a lookup the run was told to write otherwise than the source holds it', () => {
    /** The configuration of the contacts, with what it says of their account. */
    const contacts = (of: Partial<SyncObjectConfig>): SyncObjectConfig => ({
      objectApiName: 'Contact',
      operation: 'insert',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 1,
      ...of,
    });
    const empty = { [C1.t]: { AccountId: null }, [C2.t]: { AccountId: null } };

    it('expects none of a lookup a fixed value empties', async () => {
      const verification = await verify(
        { target: empty },
        {
          lookupsLeftOut: {},
          objects: [
            contacts({
              addOnFields: [{ fieldApiName: 'AccountId', value: '', overwriteExisting: true }],
            }),
          ],
        },
      );

      expect(verification.verdict).toBe('verified');
      expect(verification.objects.find((o) => o.objectApiName === 'Contact')?.linksBroken).toBe(0);
    });

    /** What the run's results say of the contacts it wrote without a lookup. */
    const saidWithout = (...entries: Array<[number, SyncLookupsLeftOut['reason'], string[]?]>) =>
      lookupsLeftOutByObject([
        {
          objectApiName: 'Contact',
          lookupsLeftOut: entries.map(([records, reason, fields = ['AccountId']]) => ({
            records,
            fields,
            reason,
          })),
        },
      ]);
    const contactOf = (v: SyncRunVerification) =>
      v.objects.find((o) => o.objectApiName === 'Contact');

    it('counts apart the empty lookups of an object read whole, as many as the run said it could not set', async () => {
      const verification = await verify(
        { target: empty },
        { objects: [contacts({})], lookupsLeftOut: saidWithout([1, 'notSet'], [1, 'notReached']) },
      );

      expect(verification.verdict).toBe('verified');
      expect(contactOf(verification)).toMatchObject({
        linksBroken: 0,
        linksLeftEmptyByTheRun: 2,
      });
      expect(contactOf(verification)).not.toHaveProperty('emptyPerhapsByTheRun');
    });

    it.each(['notInTarget', 'ownerRefusedEarlier', 'parentRefused', 'whoseNotKnown'] as const)(
      'does not take lookups emptied since for those of other records the run wrote without theirs (%s)',
      async (reason) => {
        // Of those records, the parent was not copied: their lookup is none it checks.
        const verification = await verify(
          { target: empty },
          { objects: [contacts({})], lookupsLeftOut: saidWithout([2, reason]) },
        );

        expect(verification.verdict).toBe('partial');
        expect(contactOf(verification)).toMatchObject({ linksBroken: 2 });
        expect(contactOf(verification)).not.toHaveProperty('linksLeftEmptyByTheRun');
      },
    );

    it.each<[string, Parameters<typeof saidWithout>]>([
      ['fewer than are empty', [[1, 'notSet']]],
      ['more than are empty', [[3, 'notReached']]],
      ['as many, counted with another field', [[2, 'notSet', ['AccountId', 'ReportsToId']]]],
    ])(
      'is partial where the run said %s, and names the field as one it may have left',
      async (_, entries) => {
        const verification = await verify(
          { target: empty },
          { objects: [contacts({})], lookupsLeftOut: saidWithout(...entries) },
        );

        expect(verification.verdict).toBe('partial');
        expect(contactOf(verification)).toMatchObject({
          linksBroken: 2,
          emptyPerhapsByTheRun: ['AccountId'],
        });
        expect(contactOf(verification)).not.toHaveProperty('linksLeftEmptyByTheRun');
      },
    );

    it('is partial where one of them was changed since the run, set by a later one and emptied perhaps', async () => {
      const verification = await verify(
        { target: { ...empty, [C2.t]: { AccountId: null, LastModifiedDate: AFTER } } },
        { objects: [contacts({})], lookupsLeftOut: saidWithout([2, 'notReached']) },
      );

      expect(verification.verdict).toBe('partial');
      expect(contactOf(verification)).toMatchObject({
        linksBroken: 2,
        emptyPerhapsByTheRun: ['AccountId'],
      });
    });

    it('is partial once a removal took records of the run, those it counted perhaps among them', async () => {
      const verification = await verify(
        { target: empty, run: { removal: { removalStamps: {} } } },
        { objects: [contacts({})], lookupsLeftOut: saidWithout([2, 'notSet']) },
      );

      expect(verification.verdict).toBe('partial');
      expect(contactOf(verification)).toMatchObject({
        linksBroken: 2,
        emptyPerhapsByTheRun: ['AccountId'],
      });
    });

    it.each([20, 25, 60])(
      'is partial on an object larger than its sample whose lookups were all emptied, %i of them said by the run',
      async (said) => {
        const pairs = Array.from({ length: 60 }, (_, n) => ({
          s: sid('003', n + 1),
          t: tid('003', n + 1),
        }));
        const source = fakeOrg({
          Account: table({ Id: A1.s, Name: 'Acme', ...unchanged }),
          Contact: table(
            ...pairs.map(({ s }) => ({ Id: s, LastName: 'Doe', AccountId: A1.s, ...unchanged })),
          ),
        });
        const target = fakeOrg({
          Account: table({ Id: A1.t, Name: 'Acme', ...byTheRun }),
          Contact: table(
            ...pairs.map(({ t }) => ({ Id: t, LastName: 'Doe', AccountId: null, ...byTheRun })),
          ),
        });

        const verification = await new SyncRunVerifier({ target, source }).verify(
          {
            run: runKept({
              created: [
                { objectApiName: 'Account', ids: [A1.t] },
                { objectApiName: 'Contact', ids: pairs.map(({ t }) => t) },
              ],
              overwritten: [],
              copies: Object.fromEntries([A1, ...pairs].map(({ s, t }) => [s, t])),
            }),
            objects: [contacts({})],
            lookupsLeftOut: saidWithout([said, 'notSet']),
          },
          NO_WAIT,
        );

        expect(verification.verdict).toBe('partial');
        expect(contactOf(verification)).toMatchObject({
          linksChecked: 20,
          linksBroken: 20,
          emptyPerhapsByTheRun: ['AccountId'],
        });
      },
    );

    it('counts a lookup emptied since on a record the target had taken with it, beside one it had refused it on', async () => {
      const refusedOn = (rows: number) =>
        writtenWithoutOf([
          {
            objectApiName: 'Contact',
            success: 3,
            writtenWithoutFields: { fields: [{ field: 'AccountId', rows }] },
          },
        ]);
      const emptiedSince = {
        target: { ...empty, [C2.t]: { AccountId: null, LastModifiedDate: AFTER } },
      };
      const told = { objects: [contacts({})], lookupsLeftOut: {} };

      const some = await verify(emptiedSince, { ...told, writtenWithout: refusedOn(1) });
      expect(some.verdict).toBe('partial');
      expect(contactOf(some)).toMatchObject({
        linksBroken: 1,
        emptyPerhapsByTheRun: ['AccountId'],
      });

      // Every record was written without it: nobody emptied any.
      const every = await verify(emptiedSince, { ...told, writtenWithout: refusedOn(3) });
      expect(every.recordsVerdict).toBe('verified');
      expect(contactOf(every)).toMatchObject({ linksBroken: 0 });
    });

    describe('left unset on some records and refused on others of the same object', () => {
      /** Two contacts of one account and a third: `emptied` without it, `changed` modified since. */
      async function verified(
        emptied: readonly string[],
        { notSet, refused }: { notSet: number; refused: number },
        changed: readonly string[] = [],
      ): Promise<SyncRunVerification> {
        const pairs = [C1, C2, { s: sid('003', 3), t: C3 }];
        const source = fakeOrg({
          Account: table({ Id: A1.s, Name: 'Acme', ...unchanged }),
          Contact: table(
            ...pairs.map(({ s }) => ({ Id: s, LastName: 'Doe', AccountId: A1.s, ...unchanged })),
          ),
        });
        const target = fakeOrg({
          Account: table({ Id: A1.t, Name: 'Acme', ...byTheRun }),
          Contact: table(
            ...pairs.map(({ t }) => ({
              Id: t,
              LastName: 'Doe',
              AccountId: emptied.includes(t) ? null : A1.t,
              ...byTheRun,
              ...(changed.includes(t) ? { LastModifiedDate: AFTER } : {}),
            })),
          ),
        });
        return new SyncRunVerifier({ target, source }).verify(
          {
            run: runKept({
              created: [
                { objectApiName: 'Account', ids: [A1.t] },
                { objectApiName: 'Contact', ids: pairs.map(({ t }) => t) },
              ],
              overwritten: [],
              copies: Object.fromEntries([A1, ...pairs].map(({ s, t }) => [s, t])),
            }),
            objects: [contacts({})],
            lookupsLeftOut: saidWithout([notSet, 'notSet']),
            writtenWithout: writtenWithoutOf([
              {
                objectApiName: 'Contact',
                success: 3,
                writtenWithoutFields: { fields: [{ field: 'AccountId', rows: refused }] },
              },
            ]),
          },
          NO_WAIT,
        );
      }

      it('is verified where as many are empty as the run said in all, or fewer, none changed since', async () => {
        const untouched = await verified([C1.t, C2.t], { notSet: 1, refused: 1 });
        const oneSetSince = await verified([C1.t, C2.t], { notSet: 2, refused: 1 });

        for (const verification of [untouched, oneSetSince]) {
          expect(verification.verdict).toBe('verified');
          expect(contactOf(verification)).toMatchObject({
            linksChecked: 2,
            linksBroken: 0,
            linksLeftEmptyByTheRun: 1,
          });
          expect(contactOf(verification)).not.toHaveProperty('emptyPerhapsByTheRun');
        }
      });

      it('is partial where more are empty than it said in all, the field named', async () => {
        const verification = await verified([C1.t, C2.t, C3], { notSet: 1, refused: 1 });

        expect(verification.verdict).toBe('partial');
        expect(contactOf(verification)).toMatchObject({
          linksBroken: 3,
          emptyPerhapsByTheRun: ['AccountId'],
        });
      });

      it('counts alone the one emptied on a record changed since', async () => {
        const verification = await verified([C1.t, C2.t, C3], { notSet: 1, refused: 1 }, [C3]);

        expect(verification.verdict).toBe('partial');
        expect(contactOf(verification)).toMatchObject({
          linksBroken: 1,
          brokenLinks: [{ recordId: C3 }],
          emptyPerhapsByTheRun: ['AccountId'],
        });
      });
    });

    it('names the lookups found empty of a run whose configuration is not known, and of none that says it', async () => {
      const unknown = await verify(
        { target: empty },
        { lookupsLeftOut: {}, configurationUnknown: 'it is not kept' },
      );
      const known = await verify(
        { target: empty },
        { lookupsLeftOut: {}, objects: [contacts({})] },
      );

      expect(contactOf(unknown)).toMatchObject({
        linksBroken: 2,
        emptyPerhapsByTheRun: ['AccountId'],
      });
      expect(contactOf(known)?.linksBroken).toBe(2);
      expect(contactOf(known)).not.toHaveProperty('emptyPerhapsByTheRun');
    });
  });

  it('compares neither a record changed since the run in the target nor one the source changed since it began, and counts each apart', async () => {
    const { targetRows } = orgs({
      [C1.t]: { Title: 'Typed by hand', LastModifiedDate: AFTER, LastModifiedById: OTHER_USER },
    });
    const changedSource = fakeOrg({
      Account: table({ Id: A1.s, Name: 'Acme', AnnualRevenue: 1000.5, ...unchanged }),
      Contact: table(
        { Id: C1.s, LastName: 'Doe', Title: 'Engineer', AccountId: A1.s, ...unchanged },
        {
          Id: C2.s,
          LastName: 'Roe',
          Title: 'Lead buyer',
          AccountId: A1.s,
          LastModifiedDate: AFTER,
        },
        { Id: C3, LastName: 'Poe', Title: 'Manager', ...unchanged },
      ),
    });

    const verification = await new SyncRunVerifier({
      target: fakeOrg(targetRows),
      source: changedSource,
    }).verify({ run: runKept() }, NO_WAIT);

    expect(verification.rewritten.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      compared: 1,
      targetChanged: 1,
      sourceChanged: 1,
      fields: [],
    });
  });

  describe('of an update no answer came of, which the org wrote after the run', () => {
    const LATE = '2026-10-01T10:05:00.000+0000';
    const run = {
      overwritesOpen: [{ objectApiName: 'Contact', ids: [C3], at: LAST_WRITE }],
      updatesOpen: [{ objectApiName: 'Contact', ids: [C1.t, C2.t], at: LAST_WRITE }],
    };
    const late = { LastModifiedDate: LATE, LastModifiedById: RUN_USER };
    /** A record the run created, as the org saves it moments after the call that wrote it again. */
    const soon = { LastModifiedDate: '2026-10-01T10:00:15.000+0000', LastModifiedById: RUN_USER };

    it('takes for the run’s own what its user changed last while the org could run it, and compares it', async () => {
      const verification = await verify({
        run,
        target: { [C1.t]: soon, [C2.t]: { ...soon, LastModifiedById: OTHER_USER }, [C3]: late },
      });

      const contact = verification.objects.find((o) => o.objectApiName === 'Contact');
      expect(contact?.changedRecords.map(({ recordId }) => recordId)).toEqual([C2.t]);
      expect(verification.rewritten.find((o) => o.objectApiName === 'Contact')).toMatchObject({
        compared: 2,
        targetChanged: 1,
        fields: [],
      });
    });

    it('reads as changed since what came once that call was over, and all of it where the org says no time', async () => {
      const after = await verify({
        run,
        target: { [C3]: { LastModifiedDate: AFTER, LastModifiedById: RUN_USER } },
      });
      expect(after.rewritten.find((o) => o.objectApiName === 'Contact')?.targetChanged).toBe(1);

      const { source, target } = orgs({ [C3]: late });
      const untold = await new SyncRunVerifier({
        target: { ...target, serverTime: undefined },
        source,
      }).verify({ run: runKept(run) }, NO_WAIT);
      expect(untold.rewritten.find((o) => o.objectApiName === 'Contact')?.targetChanged).toBe(1);
    });

    it('dates the run by the end of a Bulk API job that wrote on after it, and ends no job left open', async () => {
      const { source, target } = orgs({ [C3]: late });
      const abort = vi.fn();
      const job = '750000000000001AAA';
      const ingestJobs: NonNullable<VerifiedOrg['ingestJobs']> = {
        bulk2: {
          job: () => ({
            check: async () => ({
              id: job,
              state: 'JobComplete',
              createdDate: LAST_WRITE,
              systemModstamp: '2026-10-01T10:06:00.000+0000',
            }),
            getSuccessfulResults: async () => [{ sf__Id: C3 }],
            abort,
          }),
        },
      };

      const verification = await new SyncRunVerifier({
        target: { ...target, ingestJobs },
        source,
      }).verify(
        {
          run: runKept({
            overwritesOpen: [{ objectApiName: 'Contact', ids: [C3], at: LAST_WRITE, job }],
          }),
        },
        NO_WAIT,
      );

      const contact = verification.rewritten.find((o) => o.objectApiName === 'Contact');
      expect(contact).toMatchObject({ compared: 3, targetChanged: 0 });
      expect(abort).not.toHaveBeenCalled();
    });

    it.each([
      ['could not be read back', async () => Promise.reject(new Error('connect ETIMEDOUT'))],
      ['is open, and wrote nothing', async () => ({ state: 'Open', createdDate: LAST_WRITE })],
    ])('lists what its user changed since while the job of the update %s', async (_, check) => {
      const { source, target } = orgs({ [C1.t]: late });
      const job = '750000000000001AAA';
      const ingestJobs: NonNullable<VerifiedOrg['ingestJobs']> = {
        bulk2: {
          job: () => ({
            check,
            getSuccessfulResults: async () => [],
            abort: async () => undefined,
          }),
        },
      };

      const verification = await new SyncRunVerifier({
        target: { ...target, ingestJobs },
        source,
      }).verify(
        {
          run: runKept({
            updatesOpen: [{ objectApiName: 'Contact', ids: [C1.t], at: LAST_WRITE, job }],
          }),
        },
        NO_WAIT,
      );

      const contact = verification.objects.find((o) => o.objectApiName === 'Contact');
      expect(contact?.changedRecords.map(({ recordId }) => recordId)).toEqual([C1.t]);
      expect(verification.rewritten.find((o) => o.objectApiName === 'Contact')).toMatchObject({
        compared: 2,
        targetChanged: 1,
      });
    });
  });

  it('takes neither a field the run left empty nor an amount it wrote in another currency for one the target rewrote', async () => {
    const { targetRows } = orgs({
      // A default value the target gave the record the run created without one.
      [C1.t]: { Department: 'General' },
      [A1.t]: { CurrencyIsoCode: 'USD', AnnualRevenue: 1100.55 },
    });
    FIELDS.Account.push(writable('CurrencyIsoCode', 'picklist'));
    try {
      const source = fakeOrg({
        Account: table({
          Id: A1.s,
          Name: 'Acme',
          AnnualRevenue: 1000.5,
          CurrencyIsoCode: 'EUR',
          ...unchanged,
        }),
        Contact: table(
          { Id: C1.s, LastName: 'Doe', Title: 'Engineer', AccountId: A1.s, ...unchanged },
          { Id: C2.s, LastName: 'Roe', Title: 'Buyer', AccountId: A1.s, ...unchanged },
          { Id: C3, LastName: 'Poe', Title: 'Manager', ...unchanged },
        ),
      });

      const verification = await new SyncRunVerifier({
        target: fakeOrg(targetRows),
        source,
      }).verify({ run: runKept() }, NO_WAIT);

      expect(verification.rewritten.flatMap((o) => o.fields)).toEqual([]);
    } finally {
      FIELDS.Account.pop();
    }
  });

  it('counts the email addresses and phone numbers someone can be reached at, none of those the run made unreachable, and is partial', async () => {
    const neutralizer = new ContactPointNeutralizer();
    const email = neutralizer.email('jane@acme.com');
    expect(email).toBe('jane@acme.com.invalid');

    const verification = await verify({
      target: {
        [C1.t]: { Email: email },
        [C3]: { Email: 'poe@acme.com', MobilePhone: '+33 1 98 76 54 32' },
      },
    });

    expect(verification.contactPoints).toEqual({
      records: 3,
      reachable: 2,
      fields: [
        { objectApiName: 'Contact', field: 'Email', values: 1 },
        { objectApiName: 'Contact', field: 'MobilePhone', values: 1 },
      ],
    });
    expect(verification.verdict).toBe('partial');
    // The records themselves are all there, their lookups holding.
    expect(verification.recordsVerdict).toBe('verified');
    expect(JSON.stringify(verification)).not.toContain('poe@acme.com');
  });

  it('reads the tasks the target archived with the others: their dates, their lookups, their fields and their phone numbers', async () => {
    // Left out of a plain query, an archived task was counted there, and
    // nothing of it was read: a phone number in it was said by no one.
    const [task, live] = [1, 2].map((n) => ({ s: sid('00T', n), t: tid('00T', n) }));
    const { source, target, targetRows } = orgs();
    const sourceRows = fakeOrg({
      Task: table(
        { Id: task.s, Subject: 'Call back', WhatId: A1.s, IsArchived: true, ...unchanged },
        { Id: live.s, Subject: 'Visit', WhatId: A1.s, ...unchanged },
      ),
    });
    targetRows.Task = table(
      {
        Id: task.t,
        Subject: 'Set by a flow',
        Direct_Line__c: '+33 6 12 34 56 78',
        WhatId: null,
        IsArchived: true,
        ...byTheRun,
      },
      { Id: live.t, Subject: 'Visit', WhatId: A1.t, ...byTheRun },
    );

    const verification = await new SyncRunVerifier({
      target,
      source: {
        describe: source.describe,
        query: sourceRows.query,
        queryAll: sourceRows.queryAll,
      },
    }).verify(
      {
        run: runKept({
          created: [{ objectApiName: 'Task', ids: [task.t, live.t] }],
          overwritten: [],
          copies: { [A1.s]: A1.t, [task.s]: task.t, [live.s]: live.t },
        }),
      },
      NO_WAIT,
    );

    expect(verification.objects).toMatchObject([
      {
        objectApiName: 'Task',
        present: 2,
        linksChecked: 2,
        brokenLinks: [{ recordId: task.t, field: 'WhatId', expected: A1.t, found: null }],
      },
    ]);
    // Counted in the window with the run's own, which it names: none past them.
    expect(verification.objects[0]?.moreInTheWindow).toBeUndefined();
    expect(verification.rewritten).toMatchObject([
      {
        objectApiName: 'Task',
        compared: 2,
        notInSource: 0,
        fields: [{ field: 'Subject', records: 1 }],
      },
    ]);
    expect(verification.rewritten[0]).not.toHaveProperty('notInTarget');
    expect(verification.contactPoints).toMatchObject({
      records: 2,
      reachable: 1,
      fields: [{ objectApiName: 'Task', field: 'Direct_Line__c', values: 1 }],
    });
  });

  it('expects them of a run that kept them as the source holds them, and keeps the verdict', async () => {
    const verification = await verify(
      { target: { [C3]: { Email: 'poe@acme.com' } } },
      { keepContactPoints: true },
    );

    expect(verification.contactPoints).toMatchObject({ kept: true, reachable: 1 });
    expect(verification.verdict).toBe('verified');
  });

  it('leaves out the field an upsert matched on, which the run writes as read', async () => {
    FIELDS.Contact.push(writable('Key_Email__c', 'email'));
    try {
      const contact: SyncObjectConfig = {
        objectApiName: 'Contact',
        operation: 'upsert',
        externalIdField: 'Key_Email__c',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 1,
      };

      const verification = await verify(
        { target: { [C1.t]: { Key_Email__c: 'jane@acme.com' } } },
        { objects: [contact] },
      );

      expect(verification.contactPoints.reachable).toBe(0);
    } finally {
      FIELDS.Contact.pop();
    }
  });

  it('leaves out the field the run’s file says it matched on, for a run of objects named on a command line, whose configuration it is not given', async () => {
    // `--object Contact:Key_Email__c`: an upsert on that key, which the run
    // writes as read; no configuration is kept of a run of the line.
    FIELDS.Contact.push(writable('Key_Email__c', 'email'));
    try {
      const verification = await verify({
        run: { matchFields: { Contact: 'Key_Email__c' } },
        target: { [C1.t]: { Key_Email__c: 'jane@acme.com' } },
      });

      expect(verification.contactPoints).toEqual({ records: 3, reachable: 0, fields: [] });
      expect(verification.verdict).toBe('verified');
    } finally {
      FIELDS.Contact.pop();
    }
  });

  it('counts no field of the key of an object matched on fields reachable, its file naming them all', async () => {
    // `--match Contact=Email,LastName`: the key's email is written as read,
    // and a verification that read one field per object counted it reachable.
    const verification = await verify({
      run: { matchFields: { Contact: ['Email', 'LastName'] } },
      target: { [C1.t]: { Email: 'jane@acme.com' } },
    });

    expect(verification.contactPoints).toEqual({ records: 3, reachable: 0, fields: [] });
    expect(verification.verdict).toBe('verified');
  });

  it('counts an email the key of fields does not hold reachable', async () => {
    const verification = await verify({
      run: { matchFields: { Contact: ['LastName', 'Title'] } },
      target: { [C1.t]: { Email: 'jane@acme.com' } },
    });

    expect(verification.contactPoints.fields).toEqual([
      { objectApiName: 'Contact', field: 'Email', values: 1 },
    ]);
    expect(verification.verdict).toBe('partial');
  });

  it('leaves out the fields a configuration matches on for a file kept before files named them', async () => {
    const contact: SyncObjectConfig = {
      objectApiName: 'Contact',
      operation: 'upsert',
      matchKey: ['Email', 'LastName'],
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 1,
    };

    const verification = await verify(
      { target: { [C1.t]: { Email: 'jane@acme.com' } } },
      { objects: [contact] },
    );

    expect(verification.contactPoints.reachable).toBe(0);
  });

  it('counts the field a configuration matches on now when the run’s file says the run matched on none of it', async () => {
    // Its file names what the run matched on: the configuration, edited
    // since, is not what the run wrote by.
    FIELDS.Contact.push(writable('Key_Email__c', 'email'));
    try {
      const contact: SyncObjectConfig = {
        objectApiName: 'Contact',
        operation: 'upsert',
        externalIdField: 'Key_Email__c',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 1,
      };

      const verification = await verify(
        { run: { matchFields: {} }, target: { [C1.t]: { Key_Email__c: 'jane@acme.com' } } },
        { objects: [contact] },
      );

      expect(verification.contactPoints.fields).toEqual([
        { objectApiName: 'Contact', field: 'Key_Email__c', values: 1 },
      ]);
      expect(verification.verdict).toBe('partial');
    } finally {
      FIELDS.Contact.pop();
    }
  });

  it('says why nothing was compared when the source cannot be read, and checks no lookup', async () => {
    const { target } = orgs();

    const verification = await new SyncRunVerifier({
      target,
      source: { unavailable: 'the org the run read from, SRC, could not be reached' },
    }).verify({ run: runKept() }, NO_WAIT);

    expect(verification.rewritten).toEqual([]);
    expect(verification.rewrittenUnchecked).toBe(
      'the org the run read from, SRC, could not be reached',
    );
    expect(verification.verdict).toBe('partial');
    // The contact points are the target's to read.
    expect(verification.contactPoints.records).toBe(3);
  });

  it.each([
    [
      'is partial when the source did not answer the read of a sample',
      Object.assign(new Error('request failed, reason: socket hang up'), { code: 'ECONNRESET' }),
      'partial',
    ],
    [
      'keeps the verdict when the source refuses it',
      new Error('INVALID_FIELD: not yours to read'),
      'verified',
    ],
  ])('%s, and says why it was not compared', async (_, refusal, verdict) => {
    const { source, target } = orgs();
    // The lookups are read before the samples, the names of the persons among the latter alone.
    const answered = source.query;
    source.query = vi.fn(async (soql: string) => {
      if (soql.includes('LastName')) throw refusal;
      return answered(soql);
    });

    const verification = await new SyncRunVerifier({ target, source }).verify(
      { run: runKept() },
      NO_WAIT,
    );

    expect(verification).toMatchObject({ verdict, recordsVerdict: 'verified' });
    const contact = verification.rewritten.find((o) => o.objectApiName === 'Contact');
    expect(contact).toMatchObject({
      compared: 0,
      unchecked: expect.stringContaining(refusal.message),
    });
    expect(contact?.mayPass).toBe(verdict === 'partial' ? true : undefined);
  });

  it('compares no field of a run whose configuration is not known, and says why, rather than take a renamed field for a rewritten one', async () => {
    const verification = await verify(
      { target: { [C1.t]: { Title: null, Department: 'Engineer' } } },
      { configurationUnknown: 'the configuration this run ran is neither kept nor saved' },
    );

    expect(verification.rewritten).toEqual([]);
    expect(verification.rewrittenUnchecked).toBe(
      'the configuration this run ran is neither kept nor saved',
    );
    // Its lookups and its contact points are read all the same.
    expect(verification.contactPoints.records).toBe(3);
    expect(verification.verdict).toBe('verified');
  });

  it('falls back on the configuration’s pairs for a file kept before files named their copies, and says when it has neither', async () => {
    const withPairs = await verify(
      { run: { copies: undefined } },
      { earlierCopies: { [A1.s]: A1.t, [C1.s]: C1.t, [C2.s]: C2.t } },
    );
    expect(withPairs.objects.find((o) => o.objectApiName === 'Contact')?.linksChecked).toBe(2);

    const without = await verify({ run: { copies: undefined, overwritten: [] } });
    expect(without.rewritten.find((o) => o.objectApiName === 'Account')?.unchecked).toBe(
      "the run's file names no source record its records were written from: it was kept before files named them",
    );
  });

  it('adds up a verification for the audit trail, counts only', async () => {
    const verification = await verify({ target: { [C1.t]: { Title: 'Set by a flow' } } });

    expect(syncVerificationTotals(verification)).toMatchObject({
      expected: 4,
      present: 4,
      created: 3,
      updated: 1,
      compared: 4,
      fieldsRewritten: 1,
      reachableContactPoints: 0,
    });
  });
});

describe('syncRunWrites and syncRemapTable — what a run wrote, and from what', () => {
  it('takes what its removals took out of what it created, and what a removal gave back out of what it wrote over', () => {
    const writes = syncRunWrites(
      runKept({
        removal: { removalLeft: [C2.t], restoreLeft: [] },
      }),
    );

    expect(writes).toEqual([{ objectApiName: 'Contact', created: [C2.t], updated: [] }]);
  });

  it('ties a record written over by its id to the source record of that id, and the run’s own copies over the configuration’s', () => {
    const writes = syncRunWrites(runKept());
    const remap = syncRemapTable(runKept(), writes, {
      [C1.s]: tid('003', 99),
      [sid('003', 98)]: tid('003', 98),
    });

    expect(remap[C1.s]).toBe(C1.t);
    expect(remap[C3]).toBe(C3);
    expect(remap[sid('003', 98)]).toBe(tid('003', 98));
  });
});

describe('heldAsWritten — a value as the org keeps it', () => {
  const field = (type: string, extra: Partial<FakeField> = {}) => ({ name: 'F', type, ...extra });

  it('takes a number to the field’s scale, a date to the day and a date-time to the second', () => {
    expect(heldAsWritten(field('currency', { scale: 2 }), 10.004, 10)).toBe(true);
    expect(heldAsWritten(field('currency', { scale: 2 }), 10.5, 11)).toBe(false);
    expect(heldAsWritten(field('date'), '2026-10-01', '2026-10-01')).toBe(true);
    expect(
      heldAsWritten(field('datetime'), '2026-10-01T10:00:00.400Z', '2026-10-01T10:00:00.000+0000'),
    ).toBe(true);
    expect(heldAsWritten(field('double'), 'not a number', 3)).toBeUndefined();
  });

  it('reads a multi-select in any order, a text without its spaces at either end, cut to the field’s length', () => {
    expect(heldAsWritten(field('multipicklist'), 'B;A', 'A;B')).toBe(true);
    expect(heldAsWritten(field('string', { length: 3 }), ' Acme ', 'Acm')).toBe(true);
    expect(heldAsWritten(field('textarea'), 'a\r\nb', 'a\nb')).toBe(true);
    expect(heldAsWritten(field('string'), 'Acme', 'Globex')).toBe(false);
    expect(heldAsWritten(field('boolean'), false, true)).toBe(false);
    expect(heldAsWritten(field('string'), 'Acme', null)).toBe(false);
  });
});

/**
 * What the platform writes with the records of a Sync: the direct relation of
 * a contact it created, beside the one it wrote with another account, and an
 * email's task and post on its case.
 */
describe('SyncRunVerifier, what the platform wrote with the records', () => {
  const both = (prefix: string, n: number) => ({ s: sid(prefix, n), t: tid(prefix, n) });
  const [HOME, OTHER_ACCOUNT, CONTACT] = [both('001', 1), both('001', 2), both('003', 1)];
  const [CASE, EMAIL, TASK, RELATION] = [
    both('500', 1),
    both('02s', 1),
    both('00T', 1),
    both('07k', 1),
  ];
  const TASK_OF_SALESFORCE = tid('00T', 2);
  const LOOKUPS = {
    Account: [],
    Contact: [lookup('AccountId', 'Account')],
    AccountContactRelation: [lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')],
    Case: [],
    EmailMessage: [lookup('ParentId', 'Case'), lookup('ActivityId', 'Task')],
    Task: [lookup('WhoId', 'Contact', 'Lead'), lookup('WhatId', 'Case')],
    FeedItem: [lookup('ParentId', 'Case')],
  };
  const rows = (side: 's' | 't', task: string): Record<string, Array<Record<string, unknown>>> => ({
    Account: [HOME, OTHER_ACCOUNT].map((account) => ({ Id: account[side], ...byTheRun })),
    Contact: [{ Id: CONTACT[side], AccountId: HOME[side], ...byTheRun }],
    AccountContactRelation: [
      {
        Id: RELATION[side],
        AccountId: OTHER_ACCOUNT[side],
        ContactId: CONTACT[side],
        IsDirect: false,
        ...byTheRun,
      },
    ],
    Case: [{ Id: CASE[side], ...byTheRun }],
    EmailMessage: [{ Id: EMAIL[side], ParentId: CASE[side], ActivityId: task, ...byTheRun }],
    EmailMessageRelation: [
      {
        Id: both('0CZ', 1)[side],
        EmailMessageId: EMAIL[side],
        RelationId: CONTACT[side],
        ...byTheRun,
      },
    ],
    Task: [
      {
        Id: TASK[side],
        WhoId: side === 's' ? CONTACT.s : null,
        WhatId: CASE[side],
        Subject: 'Email: hello',
        TaskSubtype: 'Email',
        ...byTheRun,
      },
    ],
    FeedItem: [],
  });

  it('counts them with the run’s own, and holds the email at the task of the person it is tied to', async () => {
    const target = rows('t', TASK_OF_SALESFORCE);
    target['AccountContactRelation'].push({
      Id: tid('07k', 9),
      AccountId: HOME.t,
      ContactId: CONTACT.t,
      IsDirect: true,
      ...byTheRun,
    });
    target['Task'].push({
      Id: TASK_OF_SALESFORCE,
      WhoId: CONTACT.t,
      WhatId: CASE.t,
      Subject: 'Email: hello',
      TaskSubtype: 'Email',
      ...byTheRun,
    });

    const verification = await new SyncRunVerifier({
      source: readBackOrg({ tables: rows('s', TASK.s), lookups: LOOKUPS }),
      target: readBackOrg({ tables: target, lookups: LOOKUPS }),
    }).verify(
      {
        run: runKept({
          created: [
            { objectApiName: 'Account', ids: [HOME.t, OTHER_ACCOUNT.t] },
            { objectApiName: 'Contact', ids: [CONTACT.t] },
            { objectApiName: 'AccountContactRelation', ids: [RELATION.t] },
            { objectApiName: 'Case', ids: [CASE.t] },
            { objectApiName: 'EmailMessage', ids: [EMAIL.t] },
            { objectApiName: 'Task', ids: [TASK.t] },
          ],
          overwritten: [],
          copies: Object.fromEntries(
            [HOME, OTHER_ACCOUNT, CONTACT, RELATION, CASE, EMAIL, TASK].map(({ s, t }) => [s, t]),
          ),
        }),
      },
      NO_WAIT,
    );

    const of = (name: string) => verification.objects.find((o) => o.objectApiName === name);
    expect(of('AccountContactRelation')).toMatchObject({ present: 1, withTheirRecord: 1 });
    expect(of('AccountContactRelation')?.moreInTheWindow).toBeUndefined();
    expect(of('Task')).toMatchObject({ present: 1, withTheirRecord: 1 });
    expect(of('Task')?.moreInTheWindow).toBeUndefined();
    expect(of('EmailMessage')).toMatchObject({ linksChecked: 2, linksBroken: 0 });
  });
});
