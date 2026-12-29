import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from '../ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import { runAnonymization } from '../ForgeAnonymizer.js';
import {
  notLinkedNote,
  personalFieldsWithKeys,
  unnamedRefusalNote,
} from '../uniquePersonalFields.js';
import { PIIDetector, personalFieldsByApiName } from '../../../core/precheck/PIIDetector.js';
import {
  canonicalRecordId,
  toSaveOutcome,
  toSaveOutcomes,
} from '../../../core/common/existingRecordMatch.js';
import { writeAsTheOrg } from '../../../test/realDescribes.js';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import { callsInFlight } from '../ForgeInFlight.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An asset whose account the clone never reached, copied from the source by
 * the run (`expandOrphanParents`), the run anonymizing: the account's social
 * security number, a text of one character the target holds unique, gets a
 * pseudonym of the run's own key. A second clone drew, for such an account,
 * a value the first had given another person: the target refused the copy as
 * a duplicate of that person's account, and the asset went in under it.
 */

type Row = Record<string, unknown>;

/** An 18-character id of the object `prefix` stands for, numbered `n` in an org. */
function idOf(prefix: string, org: 'SR' | 'TG', n: number): string {
  const id = canonicalRecordId(`${prefix}${org}${String(n).padStart(10, '0')}`);
  if (!id) throw new Error('no id');
  return id;
}

const ASSET = idOf('02i', 'SR', 1);
const ACCOUNT = idOf('001', 'SR', 1);
const SSN = 'Customer_SSN__c';
const BADGE = 'Badge__c';
/** A text the target holds unique whose name gives it to a phone: the run neutralizes it by default. */
const MOBILE = 'Mobile_Number__c';
/** A personal number the target does not hold unique, which a duplicate rule matches on. */
const NATIONAL = 'National_SSN__c';
/** A date of birth the anonymization empties, which a rule may match blank. */
const BIRTH = 'Date_of_Birth__c';
/** A text of twenty characters whose name gives it to an address: no unreachable form of one fits. */
const LOGIN = 'Login_Email__c';
/** What a field of one character takes a pseudonym from. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  type: 'string',
  nillable: name !== 'Id' && name !== 'Name',
  ...more,
});
/** What tells the ways out of an account a duplicate rule refused: the target requires its name alone. */
const RULED = { byRule: true, mayBeLeftOut: (name: string) => name !== 'Name' };

/** Both orgs' fields: the account's number held unique, and a badge number no rule names. */
const FIELDS: Record<string, FieldInfo[]> = {
  Asset: [
    field('Id', { type: 'id' }),
    field('Name'),
    field('AccountId', {
      type: 'reference',
      isReference: true,
      referenceTo: ['Account'],
      nillable: false,
    }),
  ],
  Account: [
    field('Id', { type: 'id' }),
    field('Name'),
    field(SSN, { length: 1, unique: true }),
    field(BADGE, { length: 10, unique: true }),
    field(MOBILE, { length: 20, unique: true }),
    field(NATIONAL, { length: 11 }),
    field(BIRTH, { type: 'date', nillable: true }),
    field('Phone', { type: 'phone', length: 40 }),
    field(LOGIN, { length: 20 }),
    field('Description', { type: 'textarea', length: 32000 }),
  ],
};

const PREFIX: Record<string, string> = { Account: '001', Asset: '02i' };

function asset(): ForgeGraphNode {
  return {
    objectApiName: 'Asset',
    recordCount: 1,
    fieldCount: FIELDS.Asset.length,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: FIELDS.Asset.length - 1,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [asset()],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/**
 * The run's anonymization as the command line builds it: an account, which
 * no node knows the fields of, has what the detector names once told which
 * fields are keys — its social security number, never its badge.
 */
function options(): ExecuteOptions {
  const detect = (fields: Parameters<typeof personalFieldsByApiName>[1]): string[] =>
    personalFieldsByApiName(new PIIDetector(), fields);
  return {
    expandOrphanParents: true,
    anonymization: runAnonymization(true, GRAPH, {}, (fields) =>
      personalFieldsWithKeys(detect, fields),
    ),
  };
}

/** The duplicate refusal of a unique index, in the words a real target refused a copy with in each language. */
function duplicateOf(language: 'en' | 'fr', name: string, holder: string): string {
  return language === 'en'
    ? `duplicate value found: ${name} duplicates value on record with id: ${holder}`
    : `valeur en double trouvée : ${name} duplique une valeur dans l'enregistrement ID : ${holder}`;
}

/** A blocking duplicate rule's refusal in a call of records: the code and the message, nothing it matched. */
const RULED_IN_A_CALL = {
  success: false,
  errors: [{ statusCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?', fields: [] }],
};

/**
 * The same refusal of a record created on its own: the record the rule
 * matched in its `duplicateResult`, no field named.
 */
function ruleRefusal(matched: string) {
  return {
    success: false,
    errors: [
      {
        statusCode: 'DUPLICATES_DETECTED',
        message: 'Use one of these records?',
        fields: [],
        duplicateResult: {
          allowSave: false,
          duplicateRule: 'Account_Number_Rule',
          duplicateRuleEntityType: 'Account',
          errorMessage: 'Use one of these records?',
          matchResults: [
            {
              entityType: 'Account',
              errors: [],
              matchEngine: 'ExactMatchEngine',
              matchRecords: [
                {
                  additionalInformation: [],
                  fieldDiffs: [],
                  matchConfidence: 100,
                  record: { attributes: { type: 'Account' }, Id: matched },
                },
              ],
              rule: 'Account_Number_Match',
              size: 1,
              success: true,
            },
          ],
        },
      },
    ],
  };
}

/** The fields of an object the target requires at an insert, as `FIELDS` describes them. */
function requiredOf(object: string): string[] {
  return (FIELDS[object] ?? [])
    .filter((f) => f.createable && f.nillable === false)
    .map((f) => f.name);
}

/**
 * The source, holding the asset and its account, and a target holding
 * `held` accounts of other people, that refuses as the org does: a field the
 * catalogue of real describes says no user sets; a row without a field it
 * requires, `REQUIRED_FIELD_MISSING` — an asset without its account; and a
 * value of a unique field one of its records holds, case aside,
 * `DUPLICATE_VALUE` naming that record in the language of the user the run
 * writes as — of those `held` holds, and of those `heldBy` names the holder
 * of. With `ruleOn`, a blocking duplicate rule matches an account on those
 * fields, each equal or, for one `blanksMatch` names, empty on both sides:
 * `DUPLICATES_DETECTED`, naming the one account it matched only to a record
 * created on its own (`alone`), never the field. Its answers go through
 * `toSaveOutcomes`, as the run's writers read the platform's.
 */
function orgs(
  account: Row,
  held: Row[],
  language: 'en' | 'fr',
  {
    heldBy,
    ruleOn,
    blanksMatch = [],
  }: {
    heldBy?: (field: string, value: string) => string | undefined;
    ruleOn?: string | readonly string[];
    blanksMatch?: readonly string[];
  } = {},
) {
  const ruled = ruleOn === undefined ? [] : typeof ruleOn === 'string' ? [ruleOn] : ruleOn;
  const blank = (value: unknown): boolean => value === undefined || value === null || value === '';
  const ruleMatches = (row: Row, record: Row): boolean =>
    ruled.every((name) =>
      blank(row[name]) || blank(record[name])
        ? blanksMatch.includes(name) && blank(row[name]) && blank(record[name])
        : row[name] === record[name],
    );
  const records = new Map<string, Row>(
    held.map((row, i) => [idOf('001', 'TG', i + 1), { ...row }]),
  );
  const inserted: Array<{ object: string; rows: Row[] }> = [];
  const alone: Array<{ object: string; row: Row }> = [];
  let next = 100;
  const matchedBy = (object: string, row: Row): string | undefined =>
    ruled.length > 0 && object === 'Account'
      ? [...records].find(([, record]) => ruleMatches(row, record))?.[0]
      : undefined;
  const holderOf = (object: string, row: Row): { name: string; id: string } | undefined => {
    for (const unique of (FIELDS[object] ?? []).filter((f) => f.unique === true)) {
      const value = row[unique.name];
      if (typeof value !== 'string' || value === '') continue;
      const holder = heldBy?.(unique.name, value);
      if (holder !== undefined) return { name: unique.name, id: holder };
      for (const [id, record] of records) {
        if (String(record[unique.name] ?? '').toLowerCase() === value.toLowerCase()) {
          return { name: unique.name, id };
        }
      }
    }
    return undefined;
  };
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
    describeObject: vi.fn(async (_org: string, object: string) => ({
      keyPrefix: PREFIX[object] ?? '',
      recordTypes: [],
    })),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org !== 'src') return [];
      if (/FROM Asset\b/.test(soql)) return [{ Id: ASSET, Name: 'Van', AccountId: ACCOUNT }];
      if (/FROM Account\b/.test(soql)) return [{ ...account }];
      return [];
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Row[]) => {
      inserted.push({ object, rows: rows.map((row) => ({ ...row })) });
      return toSaveOutcomes(
        rows.map((row) => {
          const refused = writeAsTheOrg(
            object,
            'create',
            row,
            { mode: 'refuse' },
            { fake: 'orgs' },
          );
          if (refused) return { success: false, errors: [refused] };
          const missing = requiredOf(object).filter((name) => row[name] == null);
          if (missing.length > 0) {
            return {
              success: false,
              errors: [
                {
                  statusCode: 'REQUIRED_FIELD_MISSING',
                  message: `Required fields are missing: [${missing.join(', ')}]`,
                  fields: missing,
                },
              ],
            };
          }
          if (matchedBy(object, row) !== undefined) return RULED_IN_A_CALL;
          const holder = holderOf(object, row);
          if (holder) {
            return {
              success: false,
              errors: [
                {
                  statusCode: 'DUPLICATE_VALUE',
                  message: duplicateOf(language, holder.name, holder.id),
                  fields: [],
                },
              ],
            };
          }
          const id = idOf(PREFIX[object] ?? '02i', 'TG', ++next);
          records.set(id, { ...row });
          return { id, success: true, errors: [] };
        }),
        object,
      );
    }),
    insertAlone: vi.fn(async (_org: string, object: string, row: Row) => {
      alone.push({ object, row: { ...row } });
      const matched = matchedBy(object, row);
      if (matched !== undefined) return toSaveOutcome(ruleRefusal(matched), object);
      const id = idOf(PREFIX[object] ?? '02i', 'TG', ++next);
      records.set(id, { ...row });
      return { id, success: true, errors: [] };
    }),
  } satisfies ForgeExecutorDeps;
  return { deps, inserted, records, alone };
}

/** The accounts of other people a first clone wrote, one under each pseudonym a field of one character takes. */
const EVERY_PSEUDONYM: Row[] = [...ALPHABET].map((value, i) => ({
  Name: `Other ${i}`,
  [SSN]: value,
}));

describe('ForgeExecutor, a parent copied from outside the graph that the target refuses as a duplicate', () => {
  it.each(['en', 'fr'] as const)(
    'is refused on its anonymized number, and the asset goes under no other person’s account (%s)',
    async (language) => {
      const { deps, inserted } = orgs(
        { Id: ACCOUNT, Name: 'Acme', [SSN]: 'a', [BADGE]: null },
        EVERY_PSEUDONYM,
        language,
      );

      const summary = await new ForgeExecutor(deps).execute(
        GRAPH,
        'src',
        'tgt',
        () => undefined,
        options(),
      );

      // Sent under a pseudonym of its own, never its number as read.
      const sent = inserted.filter(({ object }) => object === 'Account').flatMap((c) => c.rows);
      expect(sent).toHaveLength(1);
      expect(sent[0][SSN]).toMatch(/^[a-z0-9]$/);
      expect(sent[0][SSN]).not.toBe('a');
      expect(summary.remapTable[ACCOUNT]).toBeUndefined();
      const others = new Set(EVERY_PSEUDONYM.map((_, i) => idOf('001', 'TG', i + 1)));
      const assets = inserted.filter(({ object }) => object === 'Asset').flatMap((c) => c.rows);
      expect(assets.filter((row) => others.has(String(row['AccountId'])))).toEqual([]);
      const expansion = summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__');
      expect(expansion).toMatchObject({ failedCount: 1, attemptedCount: 1 });
      expect(expansion?.samples[0].messages).toEqual([
        expect.stringMatching(
          language === 'en'
            ? new RegExp(`^DUPLICATE_VALUE: duplicate value found: ${SSN} duplicates value`)
            : new RegExp(`^DUPLICATE_VALUE: valeur en double trouvée : ${SSN} duplique une valeur`),
        ),
        notLinkedNote(SSN),
      ]);
      // The asset cannot go without its account, as under any parent refused:
      // never sent, and counted failed under its own object, with why.
      expect(assets).toEqual([]);
      expect(summary.failedCount).toBe(1);
      expect(summary.errors.find((e) => e.objectApiName === 'Asset')).toMatchObject({
        stage: 'scope',
        failedCount: 1,
        samples: [
          {
            messages: [
              'Not written: AccountId may not be left empty, and the Account it points at was ' +
                'not written by this run.',
              `Account ${ACCOUNT}: ${expansion?.samples[0].messages[0] ?? ''}`,
            ],
          },
        ],
      });
    },
  );

  it('leaves in the run’s journal no record of the account’s, and no call open', async () => {
    const { deps } = orgs(
      { Id: ACCOUNT, Name: 'Acme', [SSN]: 'a', [BADGE]: null },
      EVERY_PSEUDONYM,
      'en',
    );
    const disk = memoryRunFile();
    const store = ForgeRunStore.open(disk);

    await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...options(),
      stream: { store },
    });
    store.close();

    // What a run taken up, or a removal, reads of it.
    const read = ForgeRunStore.open(memoryRunFile(disk.text()));
    expect(read.mapping(ACCOUNT)).toBeUndefined();
    expect(callsInFlight(memoryRunFile(disk.text()))).toBe(0);
  });

  it('is linked as before to the account the target holds under its badge, a number written as read', async () => {
    // The record the target holds under the badge read is the copy of the
    // same account: the asset goes under it, and nothing is written to it.
    const { deps, inserted, records } = orgs(
      { Id: ACCOUNT, Name: 'Acme', [SSN]: 'a', [BADGE]: 'B-1' },
      [{ Name: 'Acme', [BADGE]: 'B-1' }],
      'fr',
    );
    const copy = idOf('001', 'TG', 1);

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      options(),
    );

    expect(summary.remapTable[ACCOUNT]).toBe(copy);
    expect(inserted.find(({ object }) => object === 'Asset')?.rows).toEqual([
      { Name: 'Van', AccountId: copy },
    ]);
    expect(records.get(copy)).toEqual({ Name: 'Acme', [BADGE]: 'B-1' });
    expect(
      summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__'),
    ).toBeUndefined();
  });
});

describe('ForgeExecutor, a parent whose contact point the run drew, refused as a duplicate', () => {
  /** The account of another person a clone before gave the same fictional number. */
  const ANOTHERS = idOf('001', 'TG', 900);

  it('is refused, never linked, on the fictional number of a text key, no anonymization asked', async () => {
    // By default the clone neutralizes contact points, anonymizing or not:
    // the number became one of the range kept for fiction, which the target
    // held under the account of another person.
    const { deps, inserted } = orgs(
      { Id: ACCOUNT, Name: 'Acme', [SSN]: null, [BADGE]: null, [MOBILE]: '0611111111' },
      [],
      'en',
      {
        heldBy: (field, value) =>
          field === MOBILE && /^063998\d{4}$/.test(value) ? ANOTHERS : undefined,
      },
    );

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      expandOrphanParents: true,
    });

    expect(inserted.filter(({ object }) => object === 'Account').flatMap((c) => c.rows)).toEqual([
      { Name: 'Acme', [MOBILE]: expect.stringMatching(/^063998\d{4}$/) },
    ]);
    expect(summary.remapTable[ACCOUNT]).toBeUndefined();
    const assets = inserted.filter(({ object }) => object === 'Asset').flatMap((c) => c.rows);
    expect(assets.filter((row) => row['AccountId'] === ANOTHERS)).toEqual([]);
    expect(
      summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__')?.samples[0]
        .messages,
    ).toEqual([
      expect.stringMatching(new RegExp(`^DUPLICATE_VALUE: duplicate value found: ${MOBILE}`)),
      notLinkedNote(MOBILE, 'contact-point'),
    ]);
  });
});

describe('ForgeExecutor, a parent a blocking duplicate rule refuses', () => {
  it('is refused, never linked, matched on a value the run redacted, as a clone before redacted another person’s', async () => {
    const { deps, inserted } = orgs(
      { Id: ACCOUNT, Name: 'Acme', [NATIONAL]: '900-00-0002' },
      [{ Name: 'Another person', [NATIONAL]: '[REDACTED]' }],
      'en',
      { ruleOn: NATIONAL },
    );
    const anothers = idOf('001', 'TG', 1);

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      options(),
    );

    expect(inserted.filter(({ object }) => object === 'Account').flatMap((c) => c.rows)).toEqual([
      { Name: 'Acme', [NATIONAL]: '[REDACTED]' },
    ]);
    expect(summary.remapTable[ACCOUNT]).toBeUndefined();
    const assets = inserted.filter(({ object }) => object === 'Asset').flatMap((c) => c.rows);
    expect(assets.filter((row) => row['AccountId'] === anothers)).toEqual([]);
    expect(
      summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__')?.samples[0]
        .messages,
    ).toEqual([
      'DUPLICATES_DETECTED: Use one of these records?',
      unnamedRefusalNote('Account', [NATIONAL], RULED),
    ]);
  });

  it('is linked as before when the run wrote none of its values', async () => {
    // Read and sent as read, the parent the rule matches is its own copy.
    const { deps, inserted, alone } = orgs(
      { Id: ACCOUNT, Name: 'Acme', [NATIONAL]: '900-00-0002' },
      [{ Name: 'Acme', [NATIONAL]: '900-00-0002' }],
      'en',
      { ruleOn: NATIONAL },
    );
    const copy = idOf('001', 'TG', 1);

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      expandOrphanParents: true,
    });

    expect(alone).toEqual([
      { object: 'Account', row: { Name: 'Acme', [NATIONAL]: '900-00-0002' } },
    ]);
    expect(summary.remapTable[ACCOUNT]).toBe(copy);
    expect(inserted.find(({ object }) => object === 'Asset')?.rows).toEqual([
      { Name: 'Van', AccountId: copy },
    ]);
  });
});

describe('ForgeExecutor, a parent a rule matching blank fields refuses, a value of it emptied by the run', () => {
  it('is refused, never linked, its date of birth emptied by the anonymization', async () => {
    // The rule matches the name and the date of birth, two blank dates
    // matching: the account of another person of the same name, who has none.
    const { deps, inserted } = orgs(
      { Id: ACCOUNT, Name: 'Acme', [BIRTH]: '1970-01-01' },
      [{ Name: 'Acme' }],
      'en',
      { ruleOn: ['Name', BIRTH], blanksMatch: [BIRTH] },
    );
    const anothers = idOf('001', 'TG', 1);

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      options(),
    );

    const sent = inserted.filter(({ object }) => object === 'Account').flatMap((c) => c.rows);
    expect(sent).toHaveLength(1);
    expect(sent[0][BIRTH] ?? null).toBeNull();
    expect(summary.remapTable[ACCOUNT]).toBeUndefined();
    const assets = inserted.filter(({ object }) => object === 'Asset').flatMap((c) => c.rows);
    expect(assets.filter((row) => row['AccountId'] === anothers)).toEqual([]);
    expect(
      summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__')?.samples[0]
        .messages,
    ).toEqual([
      'DUPLICATES_DETECTED: Use one of these records?',
      unnamedRefusalNote('Account', [BIRTH], RULED),
    ]);
  });
});

describe('ForgeExecutor, a parent copied from outside the graph whose text names its phone', () => {
  it('goes without that number, though the clone makes the phone fictional first', async () => {
    const { deps, inserted } = orgs(
      {
        Id: ACCOUNT,
        Name: 'Acme',
        Phone: '0171/3920012',
        Description: 'Rufen Sie 0171/3920012 an, tel01713920012',
      },
      [],
      'en',
    );
    const detect = (fields: Parameters<typeof personalFieldsByApiName>[1]): string[] =>
      personalFieldsByApiName(new PIIDetector(), fields);

    await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      expandOrphanParents: true,
      anonymization: runAnonymization(true, GRAPH, {}, detect, 'everything'),
    });

    const [account] = inserted
      .filter(({ object }) => object === 'Account')
      .flatMap((call) => call.rows);
    expect(account?.Phone).toMatch(/3998/);
    expect(account?.Description).toMatch(/^Rufen Sie \S/);
    expect(account?.Description).not.toMatch(/3920012/);
  });
});

describe('ForgeExecutor, a parent with a phone a blocking rule matches by its name, nothing anonymized', () => {
  /** The account as the source holds it, and the copy of it the target holds, without its phone. */
  const READ = { Id: ACCOUNT, Name: 'Acme', Phone: '01 23 45 67 89' };
  const copy = idOf('001', 'TG', 1);
  const clone = async (more: Partial<ExecuteOptions>) => {
    const { deps, inserted } = orgs(READ, [{ Name: 'Acme' }], 'en', { ruleOn: 'Name' });
    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      expandOrphanParents: true,
      ...more,
    });
    return { summary, inserted };
  };

  it('is refused by default, its number one the run drew, the refusal naming how to have it linked', async () => {
    const { summary, inserted } = await clone({});

    expect(inserted.filter(({ object }) => object === 'Account').flatMap((c) => c.rows)).toEqual([
      { Name: 'Acme', Phone: expect.stringMatching(/^06 39 98 \d{2} \d{2}$/) },
    ]);
    expect(summary.remapTable[ACCOUNT]).toBeUndefined();
    expect(
      summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__')?.samples[0]
        .messages,
    ).toEqual([
      'DUPLICATES_DETECTED: Use one of these records?',
      unnamedRefusalNote('Account', ['Phone'], { ...RULED, drawn: new Set(['Phone']) }),
    ]);
    expect(summary.failedCount).toBe(1);
  });

  it('is linked to its copy once the phone is left out of the account, as the refusal says', async () => {
    const { summary, inserted } = await clone({ fieldExclusions: { Account: ['Phone'] } });

    expect(inserted.filter(({ object }) => object === 'Account').flatMap((c) => c.rows)).toEqual([
      { Name: 'Acme' },
    ]);
    expect(summary.remapTable[ACCOUNT]).toBe(copy);
    expect(inserted.find(({ object }) => object === 'Asset')?.rows).toEqual([
      { Name: 'Van', AccountId: copy },
    ]);
  });

  it('is linked to its copy with its contact points kept as read, as the refusal says', async () => {
    const { summary } = await clone({ keepContactPoints: true });

    expect(summary.remapTable[ACCOUNT]).toBe(copy);
  });
});

describe('ForgeExecutor, a parent the contact point stage left a value out of, a rule matching blank fields', () => {
  /** The account as the source holds it, an address in a text too short for any unreachable form. */
  const READ = { Id: ACCOUNT, Name: 'Acme', [LOGIN]: 'jane.doe@acme.com' };
  const anothers = idOf('001', 'TG', 1);
  const clone = async (more: Partial<ExecuteOptions>) => {
    const { deps, inserted } = orgs(READ, [{ Name: 'Acme' }], 'en', {
      ruleOn: ['Name', LOGIN],
      blanksMatch: [LOGIN],
    });
    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      expandOrphanParents: true,
      ...more,
    });
    return {
      summary,
      sent: inserted.filter(({ object }) => object === 'Account').flatMap((c) => c.rows),
      assets: inserted.filter(({ object }) => object === 'Asset').flatMap((c) => c.rows),
    };
  };

  it('is refused, never linked, the address left out by default, no anonymization asked', async () => {
    const { summary, sent, assets } = await clone({});

    expect(sent).toEqual([{ Name: 'Acme' }]);
    expect(summary.remapTable[ACCOUNT]).toBeUndefined();
    expect(assets.filter((row) => row['AccountId'] === anothers)).toEqual([]);
    expect(
      summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__')?.samples[0]
        .messages,
    ).toEqual([
      'DUPLICATES_DETECTED: Use one of these records?',
      unnamedRefusalNote('Account', [LOGIN], { ...RULED, drawn: new Set([LOGIN]) }),
    ]);
  });

  it('is written with its address as read once the contact points are kept, which the rule does not match', async () => {
    const { summary, sent } = await clone({ keepContactPoints: true });

    expect(sent).toEqual([{ Name: 'Acme', [LOGIN]: 'jane.doe@acme.com' }]);
    expect(summary.remapTable[ACCOUNT]).toBeDefined();
    expect(summary.remapTable[ACCOUNT]).not.toBe(anothers);
  });
});
