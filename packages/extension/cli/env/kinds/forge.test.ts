import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import {
  forgeTemplateSchema,
  type EnvForgeFit,
  type EnvForgeResource,
  type EnvForgeRun,
  type ForgeTemplateInput,
} from '@sandforge/shared';

vi.mock('../../../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../sfSession.js', async (original) => ({
  ...(await original<typeof import('../../sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('../../sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('../../sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../../../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../../../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../../../src/modules/forge/RunVerifier.js', async (original) => ({
  ...(await original<typeof import('../../../src/modules/forge/RunVerifier.js')>()),
  verifiedOrg: vi.fn(),
}));

import {
  parseArgs as parseCloneArgs,
  parseRemoveArgs,
  parseVerifyArgs,
} from '../../sandforge-clone.js';
import { EnvWorld } from '../../testing/envWorld.js';
import { anonymizationWords } from '../../anonymizationWords.js';
import { EVERYTHING_KEY } from '../envEverything.js';
import { PARTIAL_REASONS } from '../../../src/modules/forge/partialReasons.js';
import { rootsSha256 } from '../../../src/modules/forge/stages/QueryRoots.js';
import { StepAnswerError } from './common.js';
import {
  FORGE_SCRIPT,
  forgeAnonymizeOf,
  forgeAnonymizes,
  forgeApplyLine,
  forgeDryRunCount,
  forgeDryRunLine,
  forgeObjectsOf,
  forgePreviewLine,
  forgeRecordsQueryOf,
  forgeRootsPlanFileOf,
  forgeRemoveLine,
  forgeRunCount,
  forgeRunOfResource,
  forgeTargetRefusal,
  forgeVerifyLine,
  forgeWritten,
  readForgeDryRun,
  readForgePreview,
  readForgeRemoval,
  readForgeRun,
  readForgeSource,
  readForgeVerify,
  realDataNotes,
  realDataRefusal,
  tablesQueryOf,
  verificationBesidesOf,
  verificationShortOf,
  type ForgeDryRunAnswer,
  type ForgeVerifyAnswer,
} from './forge.js';

/*
 * A forge resource's conversion, its source read at the plan, its lines —
 * read by the clone's own parsers — and the readers of its answers, fed what
 * `sandforge-clone`'s own `main` prints, run in this process from a memory
 * source org to a memory target org: a field the clone renames or drops
 * fails here first.
 */

const NOW = new Date('2026-10-25T09:00:00.000Z');
const MARK = 'SFENV forge';

let dir: string;
let journalBefore: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-forge-kind-'));
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'journal');
});
afterEach(() => {
  process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const tables: EnvForgeResource = {
  kind: 'forge',
  source: 'uat',
  tables: [{ object: 'Account', where: `Name = '${MARK}'` }, { object: 'Contact' }],
};

/** What a resource converts into, or the refusals' messages. */
/** The run a resource of a record or of tables converts into, with its template. */
function converted(resource: EnvForgeResource): EnvForgeRun & { template: ForgeTemplateInput } {
  const read = forgeRunOfResource('demo', 'cloned', resource, dir, NOW);
  if ('refusals' in read) throw new Error(read.refusals.map((r) => r.message).join('\n'));
  const { template } = read.run;
  if (template === undefined) throw new Error('A walk converts into a template.');
  return { ...read.run, template };
}

function refusedWith(resource: EnvForgeResource): string[] {
  const read = forgeRunOfResource('demo', 'cloned', resource, dir, NOW);
  return 'refusals' in read ? read.refusals.map((r) => r.message) : [];
}

/** A templates file of the project holding `entries`. */
function templates(entries: unknown): string {
  mkdirSync(join(dir, '.sandforge'), { recursive: true });
  writeFileSync(join(dir, '.sandforge', 'forge-templates.json'), JSON.stringify(entries));
  return '.sandforge/forge-templates.json';
}

/** A template as the Template tab saves one, of a record. */
const ENTRY = {
  id: 'case-with-history',
  name: 'Case with its history',
  description: '',
  config: {
    inputMode: 'record',
    recordId: '500000000000001AAA',
    depth: 'full',
    anonymizePII: false,
    skipEmpty: true,
    batchSize: 'auto',
    excludedObjects: ['Task'],
    picklistValueMappings: [{ object: 'Case', field: 'Origin', from: 'Fax', to: 'Phone' }],
  },
  anonymization: { rules: { email: 'mask' } },
  objectCount: 4,
  recordCount: 12,
  createdAt: '2026-10-01T09:00:00.000Z',
  lastUsedAt: '2026-10-01T09:00:00.000Z',
};

describe('a forge resource, converted', () => {
  it('converts tables into an exported template the template schema reads, the tables on the line', () => {
    const run = converted({ ...tables, depth: 'custom', customDepth: 2, maxTotal: 40 });

    expect(forgeTemplateSchema.safeParse(run.template).success).toBe(true);
    expect(run.template.config).toMatchObject({
      inputMode: 'soql',
      soqlQuery: `SELECT Id FROM Account WHERE Name = '${MARK}'`,
      depth: 'custom',
      customDepth: 2,
      anonymizePII: false,
      skipEmpty: true,
      batchSize: 'auto',
    });
    expect(run).toMatchObject({ source: 'uat', tables: tables.tables, maxTotal: 40 });
    expect(run.acceptAutomation).toBe(false);
    expect(tablesQueryOf([{ object: 'Case' }])).toBe('SELECT Id FROM Case');
  });

  it('takes a template entry of the project, the file’s depth and anonymization over it, its record aside', () => {
    const run = converted({
      kind: 'forge',
      source: 'uat',
      record: { object: 'Case', where: "CaseNumber = '00001026'" },
      template: { file: templates([{ id: 'other' }, ENTRY]), id: 'case-with-history' },
      depth: 'direct',
      anonymize: { rules: { email: 'fake', phone: 'mask' } },
      accept: { automation: true },
    });

    expect(run.template.config).toMatchObject({
      inputMode: 'record',
      depth: 'direct',
      anonymizePII: true,
      excludedObjects: ['Task'],
      picklistValueMappings: ENTRY.config.picklistValueMappings,
    });
    // The record is the resource's, read at the plan: the entry's is not cloned.
    expect(run.template.config).not.toHaveProperty('recordId');
    expect(run.template.anonymization).toEqual({ rules: { email: 'fake', phone: 'mask' } });
    expect(run.acceptAutomation).toBe(true);
  });

  it('refuses a templates file it cannot read, one that is no JSON, and an id it does not hold', () => {
    const named = (file: string, id = 't'): EnvForgeResource => ({
      ...tables,
      template: { file, id },
    });

    expect(refusedWith(named('none.json'))[0]).toMatch(/^none\.json cannot be read: /);
    writeFileSync(join(dir, 'junk.json'), 'not json');
    expect(refusedWith(named('junk.json'))).toEqual(['junk.json is not JSON']);
    expect(refusedWith(named(templates([ENTRY]), 'none'))).toEqual([
      '.sandforge/forge-templates.json holds no template "none": it holds case-with-history',
    ]);
    expect(
      refusedWith(
        named(templates([{ ...ENTRY, config: { ...ENTRY.config, depth: 'deep' } }]), ENTRY.id),
      ),
    ).toEqual([
      expect.stringMatching(
        /^the template "case-with-history" of \.sandforge\/forge-templates\.json is refused by Forge's template schema at config\.depth: /,
      ),
    ]);
  });

  it('refuses an entry a key of which no clone reads, naming the one that was meant', () => {
    const file = templates([{ ...ENTRY, config: { ...ENTRY.config, excludeObjects: ['Event'] } }]);

    expect(refusedWith({ ...tables, template: { file, id: ENTRY.id } })).toEqual([
      expect.stringMatching(
        /^the template "case-with-history" of \.sandforge\/forge-templates\.json is refused by Forge's template schema at config\.excludeObjects: "excludeObjects" is not a key .*Write excludedObjects in its place\.$/,
      ),
    ]);
  });

  it('refuses a template that brings orphan parents to a clone of tables, which reads its parents named', () => {
    const file = templates([{ ...ENTRY, config: { ...ENTRY.config, expandOrphanParents: true } }]);

    expect(refusedWith({ ...tables, template: { file, id: ENTRY.id } })).toEqual([
      'the template brings orphan parents (expandOrphanParents), which go with a clone of one record: a clone of tables reads the parents its tables point at, named with them',
    ]);
    expect(
      converted({
        kind: 'forge',
        source: 'uat',
        record: { id: '001000000000001AAA' },
        template: { file, id: ENTRY.id },
      }).template.config.expandOrphanParents,
    ).toBe(true);
  });

  it('warns that a template’s file copy is not made, and copies none', () => {
    const file = templates([{ ...ENTRY, files: { maxFileSizeMB: 10 } }]);
    const read = forgeRunOfResource(
      'demo',
      'cloned',
      { ...tables, template: { file, id: ENTRY.id } },
      dir,
      NOW,
    );

    if ('refusals' in read) throw new Error('refused');
    expect(read.run.template).not.toHaveProperty('files');
    expect(read.warnings.map((w) => w.message)).toEqual([
      'the template copies the files of the cloned records: an environment copies none, and the clone writes the records alone',
    ]);
  });
});

describe('what a forge resource’s fingerprint is of', () => {
  const read = { organizationId: '00D000000000008AAA' };

  it('writes the same of the same resource, whatever the order of its keys, its name, dates and ceiling', () => {
    const one = converted(tables);
    const later = forgeRunOfResource(
      'demo',
      'cloned',
      {
        maxTotal: 3,
        accept: { automation: true },
        tables: tables.tables,
        source: 'uat',
        kind: 'forge',
      },
      dir,
      new Date('2027-01-01T00:00:00.000Z'),
    );
    if ('refusals' in later) throw new Error('refused');

    expect(forgeWritten(later.run, read)).toEqual(forgeWritten(one, read));
  });

  it('writes the source by its Organization Id, and a record of a query by the id it resolved to', () => {
    const run = converted({
      ...tables,
      tables: undefined,
      record: { object: 'Case', where: 'x = 1' },
    });

    expect(forgeWritten(run, read)).toMatchObject({ source: '00D000000000008' });
    expect(forgeWritten(run, { ...read, recordId: '500000000000001AAA' })).toMatchObject({
      record: '500000000000001',
    });
    expect(forgeWritten(run, { ...read, recordId: '500000000000001AAA' })).not.toEqual(
      forgeWritten(run, { ...read, recordId: '500000000000002AAA' }),
    );
    expect(forgeWritten(run, { organizationId: '00D000000000007AAA' })).not.toEqual(
      forgeWritten(run, read),
    );
  });
});

describe('the source of a forge resource, read at the plan', () => {
  /** A source answering its Organization record, and `rows` to a query of a record. */
  function sourceOf(rows: unknown[], count = rows.length) {
    const queries: string[] = [];
    const conn = {
      query: vi.fn(async (soql: string) => {
        queries.push(soql);
        if (soql.includes('FROM Organization')) {
          return {
            totalSize: 1,
            done: true,
            records: [{ Id: '00D000000000008AAA', IsSandbox: true }],
          };
        }
        if (soql.startsWith('SELECT COUNT()')) return { totalSize: count, done: true, records: [] };
        return { totalSize: rows.length, done: true, records: rows };
      }),
    } as unknown as Pick<Connection, 'query'>;
    return { conn, queries };
  }
  const byQuery = (): EnvForgeRun =>
    converted({
      kind: 'forge',
      source: 'uat',
      record: { object: 'Case', where: "CaseNumber = '1'" },
    });

  it('reads the Organization Id of a source, and the one row a record’s query answers', async () => {
    const { conn, queries } = sourceOf([{ Id: '500000000000001AAA' }]);

    expect(await readForgeSource(conn, byQuery(), 'uat', 'SRC')).toEqual({
      organizationId: '00D000000000008AAA',
      recordId: '500000000000001AAA',
    });
    expect(queries).toContain("SELECT Id FROM Case WHERE CaseNumber = '1' LIMIT 2");
    expect(await readForgeSource(sourceOf([]).conn, converted(tables), 'uat', 'SRC')).toEqual({
      organizationId: '00D000000000008AAA',
    });
  });

  it('refuses a query that answers no row, or more than one, with the count', async () => {
    expect(await readForgeSource(sourceOf([]).conn, byQuery(), 'uat', 'SRC')).toEqual({
      refusal:
        "its record query finds no Case in the uat org (SRC) (WHERE CaseNumber = '…'): a record named by a query is one its source answers with exactly one row",
    });
    expect(
      await readForgeSource(sourceOf([{ Id: 'a' }, { Id: 'b' }], 7).conn, byQuery(), 'uat', 'SRC'),
    ).toEqual({
      refusal:
        "its record query finds 7 Case records in the uat org (SRC) (WHERE CaseNumber = '…'), not one: narrow the where to one row, or name the record by its id",
    });
  });

  it('names View Setup and Configuration for a source whose user may not read its Organization record', async () => {
    const refused = {
      query: vi.fn(async () => {
        throw Object.assign(new Error("sObject type 'Organization' is not supported."), {
          errorCode: 'INVALID_TYPE',
        });
      }),
    } as unknown as Pick<Connection, 'query'>;

    expect(await readForgeSource(refused, byQuery(), 'uat', 'SRC')).toEqual({
      refusal: expect.stringMatching(
        /^the uat org \(SRC\) could not be read: SRC would not show its Organization record .* View Setup and Configuration permission/,
      ),
    });
  });

  it('says a source that would not say what it is, or would not answer the query', async () => {
    const silent = { query: vi.fn(async () => ({ records: [] })) } as unknown as Pick<
      Connection,
      'query'
    >;
    const failing = {
      query: vi.fn(async (soql: string) => {
        if (soql.includes('FROM Organization')) {
          return { records: [{ Id: '00D000000000008AAA', IsSandbox: true }] };
        }
        throw new Error('INVALID_FIELD: No such column');
      }),
    } as unknown as Pick<Connection, 'query'>;

    expect(await readForgeSource(silent, byQuery(), 'uat', 'SRC')).toEqual({
      refusal: expect.stringMatching(/^the uat org \(SRC\) could not be read: /),
    });
    expect(await readForgeSource(failing, byQuery(), 'uat', 'SRC')).toEqual({
      refusal:
        'its record query could not be read in the uat org (SRC): INVALID_FIELD: No such column',
    });
  });
});

describe('a forge resource whose source is a production org', () => {
  /** A production source, as its Organization record says it, answering `rows` to a record's query. */
  function productionOf(rows: unknown[] = [{ Id: '500000000000001AAA' }]) {
    const queries: string[] = [];
    const conn = {
      query: vi.fn(async (soql: string) => {
        queries.push(soql);
        if (soql.includes('FROM Organization')) {
          return {
            totalSize: 1,
            done: true,
            records: [
              {
                Id: '00D000000000007AAA',
                IsSandbox: false,
                OrganizationType: 'Enterprise Edition',
              },
            ],
          };
        }
        return { totalSize: rows.length, done: true, records: rows };
      }),
    } as unknown as Pick<Connection, 'query'>;
    return { conn, queries };
  }
  const record = { object: 'Case', where: "CaseNumber = '1'" };

  it('refuses it without anonymize or accept: { realData: true }, naming both ways out, before a record of the source is read', async () => {
    const { conn, queries } = productionOf();

    const read = await readForgeSource(
      conn,
      converted({ kind: 'forge', source: 'uat', record }),
      'uat',
      'PROD',
    );

    expect(read).toEqual({
      refusal:
        'its source, the uat org (PROD), is a production org (its Organization record says ' +
        'IsSandbox false, edition Enterprise Edition): what it clones is real people’s data, ' +
        'and the resource says neither to anonymize it nor that it may be written as read into ' +
        'an org built for tests. Give the resource anonymize — Forge’s anonymization, a method ' +
        'for each category of personal field — or anonymize: { everything: true }, which ' +
        'replaces most of the rest too; or, reviewed in the file, accept: { realData: true }, ' +
        'which writes it as read. Emails and phone numbers are neutralized either way, unless ' +
        'keepContactPoints: true',
    });
    expect(queries.filter((soql) => !soql.includes('FROM Organization'))).toEqual([]);
  });

  it('reads it, as a production org, when the resource anonymizes what it clones, or the file accepts real data', async () => {
    const anonymized = converted({
      kind: 'forge',
      source: 'uat',
      record,
      anonymize: { rules: { email: 'fake', name: 'fake' } },
    });
    const accepted = converted({
      kind: 'forge',
      source: 'uat',
      record,
      accept: { realData: true },
    });

    for (const run of [anonymized, accepted]) {
      expect(await readForgeSource(productionOf().conn, run, 'uat', 'PROD')).toEqual({
        organizationId: '00D000000000007AAA',
        production: true,
        recordId: '500000000000001AAA',
      });
    }
    expect(accepted.acceptRealData).toBe(true);
    expect(anonymized.acceptRealData).toBe(false);
  });

  it('takes an anonymization whose fields name objects for one that leaves their other personal fields as read, and says which', () => {
    const production = { id: '00D000000000007AAA', sandbox: false, edition: 'Enterprise Edition' };
    const read = { organizationId: '00D000000000007AAA', production: true as const };
    const anonymize = {
      rules: { email: 'fake' as const },
      fields: [
        { objectApiName: 'Contact', fieldNames: ['Email'] },
        { objectApiName: 'Lead', fieldNames: [] },
      ],
    };
    const refused = converted({ kind: 'forge', source: 'uat', record, anonymize });
    const accepted = converted({
      kind: 'forge',
      source: 'uat',
      record,
      anonymize,
      accept: { realData: true },
    });

    expect(forgeAnonymizes(refused)).toBe(false);
    expect(realDataRefusal(refused, 'the uat org (PROD)', production)).toBe(
      'its source, the uat org (PROD), is a production org (its Organization record says ' +
        'IsSandbox false, edition Enterprise Edition): what it clones is real people’s data, ' +
        'and its anonymize names the fields it anonymizes on Contact, Lead (fields): any ' +
        'other personal field of them would be written as read into an org built for tests. ' +
        'Leave out fields, which anonymizes each personal field the clone finds, or, reviewed ' +
        'in the file, accept: { realData: true }. Emails and phone numbers are neutralized either way, ' +
        'unless keepContactPoints: true',
    );
    expect(realDataRefusal(accepted, 'the uat org (PROD)', production)).toBeUndefined();
    expect(realDataNotes(accepted, { role: 'uat', alias: 'PROD', read })[0]).toBe(
      'real data: its source, the uat org (PROD), is a production org; what it clones is ' +
        'anonymized as its anonymize says (email fake), on Contact, Lead only the fields ' +
        'named under fields: any other personal field of them is written as read, as the file ' +
        'accepts (accept: { realData: true })',
    );
    // Past a few objects, how many more: the file may name 2 000.
    const many = converted({
      kind: 'forge',
      source: 'uat',
      record,
      anonymize: {
        rules: {},
        fields: ['A__c', 'B__c', 'C__c', 'D__c', 'E__c', 'F__c', 'G__c'].map((objectApiName) => ({
          objectApiName,
          fieldNames: ['Email__c'],
        })),
      },
    });
    expect(realDataRefusal(many, 'the uat org (PROD)', production)).toContain(
      'names the fields it anonymizes on A__c, B__c, C__c, D__c, E__c and 2 more (fields)',
    );
  });

  it.each([
    ['that names no field on any object', { fields: [{ objectApiName: 'Lead', fieldNames: [] }] }],
    [
      'saved with everything anonymized, that does not say what its run left',
      { everything: true, fields: [{ objectApiName: 'Lead', fieldNames: ['Email'] }] },
    ],
    [
      'saved with everything anonymized, that says its run left nothing',
      { everything: true, fields: [{ objectApiName: 'Lead', fieldNames: ['Email'], asRead: [] }] },
    ],
  ])(
    'takes a template %s for one that anonymizes each personal field, as the clone does',
    (_case, { everything, fields }: { everything?: boolean; fields: object[] }) => {
      const saved = {
        ...ENTRY,
        config: {
          ...ENTRY.config,
          anonymizePII: true,
          ...(everything ? { anonymizationMode: 'everything' } : {}),
        },
        anonymization: { rules: {}, fields },
      };
      const run = converted({
        kind: 'forge',
        source: 'uat',
        tables: [{ object: 'Case' }],
        template: { file: templates([saved]), id: ENTRY.id },
      });

      expect(forgeAnonymizes(run)).toBe(true);
    },
  );

  it('takes one that says its run copied a field as it was for one that does not anonymize it', () => {
    const saved = {
      ...ENTRY,
      config: { ...ENTRY.config, anonymizePII: true, anonymizationMode: 'everything' },
      anonymization: {
        rules: {},
        fields: [
          { objectApiName: 'Contact', fieldNames: ['Email'], asRead: [] },
          { objectApiName: 'Lead', fieldNames: ['Email'], asRead: ['Name'] },
        ],
      },
    };
    const run = converted({
      kind: 'forge',
      source: 'uat',
      tables: [{ object: 'Case' }],
      template: { file: templates([saved]), id: ENTRY.id },
    });

    expect(forgeAnonymizes(run)).toBe(false);
    expect(
      realDataRefusal(run, 'the uat org (PROD)', {
        id: '00D000000000007AAA',
        sandbox: false,
        edition: 'Enterprise Edition',
      }),
    ).toContain('names the fields it anonymizes on Lead (fields)');
  });

  it('takes an anonymization that sets no method for what the clone makes of it: each category by its default method, and says what it replaces and leaves', () => {
    // The line says --anonymize, and the clone anonymizes by the defaults
    // (sandforge-clone.productionSource.test.ts): the plan refused it, its
    // way out named this very key, and said "written as read" of it once the
    // file accepted real data.
    const production = { id: '00D000000000007AAA', sandbox: false, edition: 'Enterprise Edition' };
    const read = { organizationId: '00D000000000007AAA', production: true as const };
    for (const accept of [undefined, { realData: true }]) {
      const empty = converted({
        kind: 'forge',
        source: 'uat',
        tables: [{ object: 'Case' }],
        anonymize: { rules: {} },
        ...(accept ? { accept } : {}),
      });

      expect(forgeAnonymizes(empty)).toBe(true);
      expect(forgeAnonymizeOf(empty)).toEqual({ anonymize: true });
      expect(realDataRefusal(empty, 'the uat org (PROD)', production)).toBeUndefined();
      expect(realDataNotes(empty, { role: 'uat', alias: 'PROD', read }).slice(0, 2)).toEqual([
        'real data: its source, the uat org (PROD), is a production org; what it clones is ' +
          'anonymized, each category by its default method',
        `personal data: ${anonymizationWords('standard', EVERYTHING_KEY)}`,
      ]);
    }
    // A template entry that anonymizes brings its anonymization with it.
    const fromEntry = converted({
      kind: 'forge',
      source: 'uat',
      tables: [{ object: 'Case' }],
      template: {
        file: templates([{ ...ENTRY, config: { ...ENTRY.config, anonymizePII: true } }]),
        id: ENTRY.id,
      },
    });
    expect(forgeAnonymizes(fromEntry)).toBe(true);
    // The way to everything those words name: the template of such a run,
    // its fields set aside by an anonymize of the resource's own.
    const everything = converted({
      kind: 'forge',
      source: 'uat',
      tables: [{ object: 'Case' }],
      template: {
        file: templates([
          {
            ...ENTRY,
            config: { ...ENTRY.config, anonymizePII: true, anonymizationMode: 'everything' },
            anonymization: {
              rules: {},
              fields: [{ objectApiName: 'Case', fieldNames: ['SuppliedEmail'] }],
            },
          },
        ]),
        id: ENTRY.id,
      },
      anonymize: { rules: {} },
    });
    expect(everything.template?.config.anonymizationMode).toBe('everything');
    expect(realDataNotes(everything, { role: 'uat', alias: 'PROD', read })).toContain(
      `personal data: ${anonymizationWords('everything')}`,
    );
  });

  it('says in the plan that the data is real, what is done to it, and that emails and phone numbers are neutralized unless kept', () => {
    const source = (production: boolean) => ({
      role: 'uat',
      alias: 'PROD',
      read: {
        organizationId: '00D000000000007AAA',
        ...(production ? { production: true as const } : {}),
      },
    });
    const accepted = converted({
      kind: 'forge',
      source: 'uat',
      record,
      accept: { realData: true },
    });
    const anonymized = converted({
      kind: 'forge',
      source: 'uat',
      record,
      anonymize: { rules: { email: 'fake', phone: 'mask' } },
      keepContactPoints: true,
    });

    expect(realDataNotes(accepted, source(true))).toEqual([
      'real data: its source, the uat org (PROD), is a production org; what it clones is written as read, as the file accepts (accept: { realData: true })',
      'contact points: neutralized before writing (emails under .invalid, phone numbers in a fictional range), as the clone does unless keepContactPoints',
    ]);
    expect(realDataNotes(anonymized, source(true))).toEqual([
      'real data: its source, the uat org (PROD), is a production org; what it clones is anonymized as its anonymize says (email fake, phone mask)',
      `personal data: ${anonymizationWords('standard', EVERYTHING_KEY)}`,
      'contact points: written as read (keepContactPoints: true)',
    ]);
    expect(realDataNotes(accepted, source(false))).toEqual([]);
  });
});

describe('the lines of a forge resource', () => {
  const input = {
    source: 'SRC',
    target: 'TGT',
    templateFile: join(dir ?? tmpdir(), 'template.json'),
    tables: tables.tables ?? [],
    maxTotal: 4,
    acceptAutomation: false,
  };

  it('gives the clone a line it reads: a dry run, then a run held to its count, its summary as it goes', () => {
    const template = join(dir, 'template.json');
    writeFileSync(template, JSON.stringify(converted(tables).template));
    const dry = forgeDryRunLine({ ...input, templateFile: template });
    const run = forgeApplyLine({
      ...input,
      templateFile: template,
      acceptAutomation: true,
      summary: join(dir, '1.summary.json'),
    });

    expect(parseCloneArgs(['node', 'sandforge-clone.ts', ...dry])).toMatchObject({
      dryRun: true,
      json: true,
      skipPreflight: true,
      maxTotal: 4,
      source: 'SRC',
      target: 'TGT',
      tables: [
        { objectApiName: 'Account', where: `Name = '${MARK}'` },
        { objectApiName: 'Contact' },
      ],
    });
    // A replace is dry-run while its own records are still in the org.
    expect(parseCloneArgs(['node', 'sandforge-clone.ts', ...dry]).acceptSecondCopy).toBe(true);
    expect(parseCloneArgs(['node', 'sandforge-clone.ts', ...run])).toMatchObject({
      dryRun: false,
      acceptAutomation: true,
      acceptSecondCopy: true,
      summary: join(dir, '1.summary.json'),
      maxTotal: 4,
    });
    const record = forgeDryRunLine({
      ...input,
      templateFile: template,
      tables: undefined,
      recordId: '001000000000001AAA',
    });
    expect(parseCloneArgs(['node', 'sandforge-clone.ts', ...record])).toMatchObject({
      record: '001000000000001AAA',
      tables: undefined,
    });
  });

  it('gives the clone the owners the file chooses, through the template it reads, and none it does not', () => {
    const template = join(dir, 'template.json');
    const read = (resource: EnvForgeResource) => {
      writeFileSync(template, JSON.stringify(converted(resource).template));
      const line = forgeDryRunLine({
        ...input,
        templateFile: template,
        tables: undefined,
        recordId: '001000000000001AAA',
      });
      return parseCloneArgs(['node', 'sandforge-clone.ts', ...line]);
    };

    expect(converted({ ...tables, owners: 'same' }).template.config.owners).toBe('same');
    expect(read({ ...tables, owners: 'same' }).owners).toBe('same');
    expect(read(tables).owners).toBeUndefined();
  });

  it('gives its removal, its preview and its verification lines they read', () => {
    const summary = join(dir, '1.summary.json');

    expect(
      parseRemoveArgs([
        'node',
        'sandforge-clone.ts',
        ...forgeRemoveLine({ target: 'TGT', summary, includeChanged: true, sweep: true }),
      ]),
    ).toMatchObject({ summaryPath: summary, includeChanged: true, sweep: true, json: true });
    expect(
      parseRemoveArgs([
        'node',
        'sandforge-clone.ts',
        ...forgePreviewLine({ target: 'TGT', summary, acceptAutomation: true }),
      ]),
    ).toMatchObject({ preview: true, acceptAutomation: true, json: true });
    // A destroy's sweep, to its preview too, which reads what it would take.
    expect(
      parseRemoveArgs([
        'node',
        'sandforge-clone.ts',
        ...forgePreviewLine({ target: 'TGT', summary, sweep: true }),
      ]),
    ).toMatchObject({ preview: true, sweep: true, json: true });
    expect(
      parseVerifyArgs([
        'node',
        'sandforge-clone.ts',
        ...forgeVerifyLine({ summary, target: 'TGT', source: 'SRC' }),
      ]),
    ).toEqual({
      summaryPath: summary,
      target: 'TGT',
      source: 'SRC',
      json: true,
      audit: undefined,
      // A resource's verification reads its records back; it reads no value.
      values: false,
    });
  });

  it('refuses a line that names no record, no records and no table, and a value that reads as a flag', () => {
    expect(() => forgeDryRunLine({ ...input, tables: [] })).toThrow(
      'A forge resource clones a record, the records a query chooses or tables: its line names none.',
    );
    expect(() => forgeDryRunLine({ ...input, source: '-SRC' })).toThrow(
      '--source cannot be "-SRC"',
    );
  });
});

describe('the anonymization the line of a forge resource of tables or a record says', () => {
  /** The dry run's and the run's lines of `resource`, as the clone reads them, with what each says. */
  function linesOf(resource: EnvForgeResource) {
    const run = converted(resource);
    const template = join(dir, 'template.json');
    writeFileSync(template, JSON.stringify(run.template));
    const line = {
      source: 'SRC',
      target: 'TGT',
      templateFile: template,
      tables: run.tables ?? [],
      maxTotal: 4,
      acceptAutomation: false,
      ...forgeAnonymizeOf(run),
    };
    const dry = forgeDryRunLine(line);
    const applied = forgeApplyLine({ ...line, summary: join(dir, '1.summary.json') });
    return {
      dry,
      applied,
      read: parseCloneArgs(['node', 'sandforge-clone.ts', ...dry]),
      readApplied: parseCloneArgs(['node', 'sandforge-clone.ts', ...applied]),
    };
  }

  it('says --no-anonymize for a file that accepts real data and anonymizes nothing: a production source is copied as the file accepts', () => {
    const { dry, applied, read, readApplied } = linesOf({ ...tables, accept: { realData: true } });

    expect(dry).toContain('--no-anonymize');
    expect(applied).toContain('--no-anonymize');
    expect(dry).not.toContain('--anonymize');
    // Read by the clone of tables, no longer refused as a clone of the whole org's own.
    for (const args of [read, readApplied]) {
      expect(args).toMatchObject({ anonymize: false, anonymizeGiven: true });
    }
  });

  it('says --anonymize for a template that anonymizes, whatever the file accepts', () => {
    for (const resource of [
      { ...tables, anonymize: { rules: { email: 'fake' as const } } },
      { ...tables, anonymize: { rules: { email: 'fake' as const } }, accept: { realData: true } },
      // A template that sets no method anonymizes all the same, by each
      // category's default: the clone reads its switch, not its methods.
      { ...tables, anonymize: { rules: {} }, accept: { realData: true } },
    ]) {
      const { dry, read } = linesOf(resource);
      expect(dry).toContain('--anonymize');
      expect(dry).not.toContain('--no-anonymize');
      expect(read).toMatchObject({ anonymize: true, anonymizeGiven: true });
    }
  });

  it('says neither for a file that accepts no real data and anonymizes nothing: the clone types the source, a production being refused at the plan', () => {
    const { dry, read } = linesOf(tables);

    expect(dry).not.toContain('--anonymize');
    expect(dry).not.toContain('--no-anonymize');
    expect(read).toMatchObject({ anonymize: false, anonymizeGiven: false });
    expect(forgeAnonymizeOf(converted(tables))).toEqual({});
  });
});

describe('the answers of sandforge-clone, as a forge resource reads them', () => {
  it('reads a dry run, a run’s summary, its preview, its verification and its removal off what the clone prints', async () => {
    const world = new EnvWorld({ source: { alias: 'SRC' } });
    world.seedSource('Account', [{ Name: MARK }, { Name: MARK }]);
    for (const account of world.source?.all('Account') ?? []) {
      world.seedSource('Contact', [{ LastName: MARK, AccountId: account.Id }]);
    }
    const template = join(dir, 'template.json');
    writeFileSync(template, JSON.stringify(converted(tables).template));
    const line = {
      source: 'SRC',
      target: 'TGT',
      templateFile: template,
      tables: [{ object: 'Account', where: `Name = '${MARK}'` }, { object: 'Contact' }],
      maxTotal: 10_000,
      acceptAutomation: false,
    };
    const summary = join(dir, '1.summary.json');
    const signal = new AbortController().signal;

    const dry = await world.runner(FORGE_SCRIPT, forgeDryRunLine(line), signal);
    const counted = forgeDryRunCount(readForgeDryRun(dry.stdout));
    const ran = await world.runner(
      FORGE_SCRIPT,
      forgeApplyLine({ ...line, maxTotal: counted.total, summary }),
      signal,
    );
    const run = readForgeRun(readFileSync(summary, 'utf8'));
    const preview = readForgePreview(
      (await world.runner(FORGE_SCRIPT, forgePreviewLine({ target: 'TGT', summary }), signal))
        .stdout,
    );
    const verified = readForgeVerify(
      (
        await world.runner(
          FORGE_SCRIPT,
          forgeVerifyLine({ summary, target: 'TGT', source: 'SRC' }),
          signal,
        )
      ).stdout,
    );
    const removal = readForgeRemoval(
      (await world.runner(FORGE_SCRIPT, forgeRemoveLine({ target: 'TGT', summary }), signal))
        .stdout,
    );

    expect(counted).toEqual({
      objects: [
        { object: 'Account', wouldCreate: 2 },
        { object: 'Contact', wouldCreate: 2 },
      ],
      total: 4,
      created: 4,
      apiRequests: expect.any(Number) as number,
      storageBytes: 4 * 2048,
      emails: [],
    });
    expect(ran.code).toBe(0);
    expect(forgeRunCount(run)).toEqual({
      objects: [
        { object: 'Account', created: 2, refused: 0, errors: [] },
        { object: 'Contact', created: 2, refused: 0, errors: [] },
      ],
      created: 4,
    });
    expect(preview.preview.planned).toBe(4);
    expect(preview.refusals).toEqual([]);
    expect(verified.result.verdict).toBe('verified');
    expect(verificationShortOf(verified)).toBeUndefined();
    expect(removal.result.status).toBe('success');
    expect(world.records('Account')).toEqual([]);
  });

  it('refuses an answer that does not read as the clone’s, naming the clone', () => {
    expect(() => readForgeDryRun('{"tool":"sandforge-seed"}')).toThrow(StepAnswerError);
    expect(() => readForgeRun('')).toThrow('sandforge clone did not answer the summary of a run');
  });
});

describe('what a forge dry run counted, as the plan reads it', () => {
  const dry = (over: Partial<ForgeDryRunAnswer> = {}): ForgeDryRunAnswer => ({
    tool: 'sandforge-clone',
    version: 1,
    dryRun: true,
    result: { wouldInsertCount: 3, failedCount: 0 },
    writePlan: {
      totalRows: 3,
      storageBytes: 6144,
      objects: [
        { objectApiName: 'Account', rows: 1, storageBytes: 2048 },
        { objectApiName: 'Contact', rows: 2, storageBytes: 4096 },
      ],
      emails: [{ limit: 'SingleEmail', emails: 2 }],
    },
    ...over,
  });

  it('counts each object as its gate does, exact when the dry run inserts every row it counts', () => {
    expect(forgeDryRunCount(dry())).toEqual({
      objects: [
        { object: 'Account', wouldCreate: 1 },
        { object: 'Contact', wouldCreate: 2 },
      ],
      total: 3,
      created: 3,
      storageBytes: 6144,
      emails: [{ limit: 'SingleEmail', emails: 2 }],
    });
  });

  it('counts the API requests its gate priced of the org to fill, never those of the source', () => {
    const priced = { target: { estimate: 131, sent: 40 }, source: { sent: 22 } };

    expect(forgeDryRunCount(dry({ apiRequests: priced })).apiRequests).toBe(131);
    expect(forgeDryRunCount(dry({ apiRequests: priced, writePlan: undefined })).apiRequests).toBe(
      131,
    );
    // Refused before its gate priced it: what it sent is no estimate of a run.
    expect(forgeDryRunCount(dry({ apiRequests: { target: { sent: 12 } } }))).not.toHaveProperty(
      'apiRequests',
    );
  });

  it('counts each object at most when the dry run links some of the rows its gate counted', () => {
    const counted = forgeDryRunCount(dry({ result: { wouldInsertCount: 2, failedCount: 0 } }));

    expect(counted.objects.every((object) => object.atMost === true)).toBe(true);
    expect(counted).toMatchObject({ total: 3, created: 2 });
  });

  it('notes, for a resource created, the copies a clone of these records already left', () => {
    const counted = forgeDryRunCount(
      dry({
        earlierCopies: {
          startedAt: '2026-12-29T18:22:31.000Z',
          objects: [{ objectApiName: 'Account', count: 1 }],
        },
      }),
    );

    expect(counted.notes).toBeUndefined();
    expect(counted.createNotes).toEqual([
      'the last clone of these records between the two orgs, started 2026-12-29 18:22 UTC, ' +
        'left copies still in the org, which are there twice then: Account (1)',
    ]);
    const mayHold = [{ objectApiName: 'Contact', count: 3 }];
    const lost = { startedAt: '2026-12-29T18:22:31.000Z', objects: [], mayHold };
    expect(forgeDryRunCount(dry({ earlierCopies: lost })).createNotes).toEqual([
      expect.stringContaining('got no answer for Contact (3) it sent'),
    ]);
    const olderRuns = [{ startedAt: '2026-12-28T18:22:31.000Z', objects: mayHold }];
    expect(forgeDryRunCount(dry({ earlierCopies: { ...lost, olderRuns } })).createNotes).toEqual([
      expect.stringMatching(/; an earlier one, started 2026-12-28 18:22 UTC, .*: Contact \(3\)$/),
    ]);
  });

  it('refuses a dry run that never came to count, one that counts nothing, and says what a real run would meet', () => {
    expect(forgeDryRunCount(dry({ writePlan: undefined })).refusal).toBe(
      'the clone never came to count what it would write, and a run held to no count is held to nothing',
    );
    expect(
      forgeDryRunCount(dry({ writePlan: { totalRows: 0, storageBytes: 0, objects: [] } })).refusal,
    ).toBe(
      'it would write nothing: the clone reads no record to write; look at its record or the conditions of its tables',
    );
    expect(
      forgeDryRunCount(
        dry({ wouldBeRefused: ['The run would write 3 records, more than --max-total 2'] }),
      ).refusal,
    ).toBe('The run would write 3 records, more than --max-total 2');
  });

  it('folds what the org refused of a run into its objects', () => {
    expect(
      forgeRunCount({
        tool: 'sandforge-clone',
        version: 1,
        dryRun: false,
        result: {
          successCount: 1,
          failedCount: 7,
          createdByObject: [{ objectApiName: 'Account', sourceIds: ['001000000000001AAA'] }],
          errors: [
            { objectApiName: 'Contact', failedCount: 2 },
            { objectApiName: 'Account', failedCount: 0 },
            { objectApiName: 'Order', failedCount: 2, notSent: 1 },
            { objectApiName: 'OrderItem', failedCount: 3, notSent: 3 },
          ],
        },
      }),
    ).toEqual({
      objects: [
        { object: 'Account', created: 1, refused: 0, errors: [] },
        { object: 'Contact', created: 0, refused: 2, errors: ['2 refused by the org'] },
        {
          object: 'Order',
          created: 0,
          refused: 2,
          errors: ['1 refused by the org', '1 not sent: no call carried them to the org'],
        },
        {
          object: 'OrderItem',
          created: 0,
          refused: 3,
          errors: ['3 not sent: no call carried them to the org'],
        },
      ],
      created: 1,
    });
  });

  it('names a step of the run by its words, and says its lookups left empty', () => {
    const { objects } = forgeRunCount({
      tool: 'sandforge-clone',
      version: 1,
      dryRun: false,
      result: {
        successCount: 0,
        failedCount: 0,
        createdByObject: [],
        errors: [
          {
            objectApiName: '__pass2__',
            name: 'Lookups set once every record is in',
            failedCount: 3,
          },
          {
            objectApiName: '__expandOrphanParents__',
            name: 'Contact, brought along as a missing parent',
            failedCount: 1,
          },
        ],
      },
    });
    expect(objects).toEqual([
      {
        object: 'Lookups set once every record is in',
        created: 0,
        refused: 3,
        errors: ['3 left empty'],
      },
      {
        object: 'Contact, brought along as a missing parent',
        created: 0,
        refused: 1,
        errors: ['1 refused by the org'],
      },
    ]);
  });

  it('says of the records a run left drafts that they are written, and apart those that may have their status', () => {
    const said = (failedCount: number, perhapsDraft?: number) =>
      forgeRunCount(
        readForgeRun(
          JSON.stringify({
            tool: 'sandforge-clone',
            version: 1,
            dryRun: false,
            result: {
              successCount: 1,
              failedCount: 0,
              createdByObject: [{ objectApiName: 'Order', sourceIds: ['801000000000001AAA'] }],
              errors: [
                {
                  objectApiName: 'Order',
                  failedCount,
                  leftDraft: true,
                  ...(perhapsDraft !== undefined ? { perhapsDraft } : {}),
                },
              ],
            },
          }),
        ),
      ).objects[0]?.errors;

    const still = (count: number) =>
      `${count} written, and left as drafts: their status was not given back`;
    const perhaps = (count: number) =>
      `${count} written, and may have their status, or still be drafts: the org did not say`;
    expect(said(1)).toEqual([still(1)]);
    expect(said(5, 3)).toEqual([still(2), perhaps(3)]);
    expect(said(3, 3)).toEqual([perhaps(3)]);
  });

  it('says what a verification found short, records not there and lookups that do not hold, or the readings that never agreed', () => {
    const verify = (over: Partial<ForgeVerifyAnswer['result']>): ForgeVerifyAnswer => ({
      tool: 'sandforge-clone',
      version: 1,
      action: 'verify',
      result: {
        verdict: 'partial',
        attempts: 2,
        objects: [
          {
            objectApiName: 'Contact',
            expected: 2,
            present: 1,
            deleted: 1,
            notVisible: 0,
            changed: 0,
            linksChecked: 1,
            linksBroken: 1,
          },
          {
            objectApiName: 'Case',
            expected: 1,
            present: 0,
            deleted: 0,
            notVisible: 0,
            changed: 0,
            linksChecked: 0,
            linksBroken: 0,
            error: 'INVALID_TYPE',
          },
        ],
        ...over,
      },
    });

    expect(verificationShortOf(verify({}))).toBe(
      'Contact 1 of 2 not there; Contact 1 lookup(s) that do not hold; Case not read (INVALID_TYPE)',
    );
    expect(verificationShortOf(verify({ verdict: 'unstable', attempts: 3 }))).toBe(
      "no two of 3 readings agreed: something still writes to the run's records; verify again once it is done",
    );
  });
});

describe('what an apply says of a verification that ended partial', () => {
  const WHOLE = {
    objectApiName: 'Contact',
    expected: 2,
    present: 2,
    deleted: 0,
    notVisible: 0,
    changed: 0,
    changedRecords: [],
    deletedIds: [],
    notVisibleIds: [],
    linksChecked: 1,
    linksBroken: 0,
    brokenLinks: [],
  };
  /** The answer of `clone --verify --json` for one object, read as the apply reads it. */
  const read = (found: object, run: object = {}): ForgeVerifyAnswer =>
    readForgeVerify(
      JSON.stringify({
        tool: 'sandforge-clone',
        version: 1,
        action: 'verify',
        result: { verdict: 'partial', attempts: 2, objects: [{ ...WHOLE, ...found }], ...run },
      }),
    );
  /** What leaves the resource partial, then what is said of it, applied. */
  const said = (answer: ForgeVerifyAnswer) => [
    verificationShortOf(answer),
    verificationBesidesOf(answer),
  ];

  /** An object of each reason a verification has to end partial, and what the apply says of it. */
  const CASES: ReadonlyArray<[found: object, short: string | undefined, besides?: string]> = [
    [{ present: 1, deleted: 1 }, 'Contact 1 of 2 not there'],
    [{ linksBroken: 1 }, 'Contact 1 lookup(s) that do not hold'],
    [
      { linksBroken: 1, emptyPerhapsByTheRun: ['AccountId'] },
      'Contact 1 lookup(s) that do not hold (AccountId found empty, perhaps left out by choice: ' +
        'what is kept of the run does not say)',
    ],
    [{ error: 'INVALID_TYPE' }, 'Contact not read (INVALID_TYPE)'],
    [{ linksUnchecked: 'no source' }, undefined, 'Contact lookups not checked (no source)'],
    [
      { moreInTheWindow: 2 },
      undefined,
      "Contact 2 more record(s) created during the run by the run's user than the run wrote",
    ],
    [
      { createdUnread: 'socket hang up' },
      undefined,
      'Contact: whether more were created during the run than it wrote could not be read ' +
        '(socket hang up): verify it again once the org answers',
    ],
    [
      { moreInTheWindow: 1, moreInTheWindowByType: { TextPost: 1 } },
      undefined,
      "Contact 1 more record(s) (1 TextPost) created during the run by the run's user than the run wrote",
    ],
  ];

  it.each(CASES)('says it, none dropped without a word: %o', (found, short, besides) => {
    expect(said(read(found))).toEqual([short, besides]);
  });

  it('has a word for every reason there is', () => {
    const held = CASES.flatMap(([found]) =>
      PARTIAL_REASONS.filter((reason) => reason.holds({ ...WHOLE, ...found })),
    );
    expect(new Set(held)).toEqual(new Set(PARTIAL_REASONS));
  });

  it('says why no lookup of the run was checked, and nothing of a run whose readings never agreed', () => {
    expect(said(read({}, { linksUnchecked: 'the source is gone' }))).toEqual([
      undefined,
      'lookups not checked (the source is gone)',
    ]);
    expect(said(read({}, { createdUnread: 'socket hang up' }))).toEqual([
      undefined,
      expect.stringMatching(/^whether more were created .* \(socket hang up\)/),
    ]);
    expect(
      verificationBesidesOf(read({ moreInTheWindow: 2 }, { verdict: 'unstable' })),
    ).toBeUndefined();
  });
});

describe('what the org to fill would refuse every row of a forge resource for', () => {
  const answer = (gaps: unknown[]): ForgeDryRunAnswer =>
    readForgeDryRun(
      JSON.stringify({
        tool: 'sandforge-clone',
        version: 1,
        dryRun: true,
        result: { wouldInsertCount: 2, failedCount: 0 },
        writePlan: {
          totalRows: 2,
          storageBytes: 4096,
          objects: [{ objectApiName: 'Account', rows: 2, storageBytes: 4096 }],
        },
        targetGaps: { gaps },
      }),
    );
  const required = {
    id: 'g1',
    kind: 'required_field_missing',
    severity: 'blocking',
    source: 'metadata',
    objectApiName: 'Account',
    field: 'Region__c',
    rows: 0,
    decisions: ['default_value'],
  };

  it('names a field only the org to fill requires and the clone does not write, with the way out', () => {
    // Live, the plan said "Account 2 to write" of a run whose every account
    // the org would refuse: the clone reads the gap and goes on.
    const run = converted(tables);

    expect(forgeTargetRefusal(answer([required]), run.template)).toBe(
      'the org to fill would refuse its rows: Account.Region__c, which the org requires and the ' +
        "clone does not write. Give a field the org requires a value in the template's " +
        'defaultValues (template: { file, id }), leave out an object its user may not create, or ' +
        'run it once the org has requests left',
    );
  });

  it('says of a field only a person account holds that the org requires it of a person account', () => {
    const run = converted(tables);
    const ofPersons = {
      ...required,
      field: 'Birth_Date__pc',
      detail: { type: 'date', reason: 'not-in-source', personAccountsOnly: true },
    };

    expect(forgeTargetRefusal(answer([ofPersons]), run.template)).toContain(
      'would refuse its rows: Account.Birth_Date__pc, which the org requires of a person account ' +
        'and the clone does not write. ',
    );
  });

  it('lets through a field the template gives a value, which the clone writes', () => {
    const run = converted(tables);
    const given = {
      ...run.template,
      config: {
        ...run.template.config,
        defaultValues: [{ object: 'Account', field: 'region__c', value: 'EMEA' }],
      },
    };

    expect(forgeTargetRefusal(answer([required]), given)).toBeUndefined();
  });

  it('names an object its user may not create, and leaves alone what only warns', () => {
    const run = converted(tables);
    const closed = { ...required, kind: 'object_not_createable', field: undefined };
    const warning = { ...required, severity: 'warning' };

    expect(forgeTargetRefusal(answer([closed, warning]), run.template)).toContain(
      'Account, which the user it writes as may not create.',
    );
    expect(forgeTargetRefusal(answer([warning]), run.template)).toBeUndefined();
    expect(forgeTargetRefusal(answer([]), run.template)).toBeUndefined();
  });

  it('names an object no permission set opens, and one a feature closes, in words rather than by kind', () => {
    const run = converted(tables);
    const throughParent = { ...required, kind: 'object_through_parent', field: undefined };
    const featureOff = { ...required, kind: 'object_feature_off', field: undefined };

    const said = forgeTargetRefusal(answer([throughParent, featureOff]), run.template) ?? '';

    expect(said).toContain('Account, which the user it writes as may not create');
    expect(said).toContain(
      'Account, which a feature or licence the org has not turned on keeps closed',
    );
    expect(said).not.toMatch(/object_through_parent|object_feature_off/);
  });
});

describe('a forge resource of depth: all, the whole org', () => {
  const whole: EnvForgeResource = {
    kind: 'forge',
    source: 'uat',
    depth: 'all',
    fit: { withinMB: 120 },
    anonymize: { rules: {} },
    maxTotal: 40_000,
    accept: { automation: true },
  };

  /** What a resource of the whole org converts into: no template, its choices as flags. */
  function wholeOf(resource: EnvForgeResource): EnvForgeRun {
    const read = forgeRunOfResource('demo', 'cloned', resource, dir, NOW);
    if ('refusals' in read) throw new Error(read.refusals.map((r) => r.message).join('\n'));
    return read.run;
  }

  it('converts into a clone of the whole org, with no template, the sample it asks and its anonymization', () => {
    expect(wholeOf(whole)).toEqual({
      source: 'uat',
      wholeOrg: { anonymize: true, keepContactPoints: false, fit: { withinMB: 120 } },
      maxTotal: 40_000,
      acceptAutomation: true,
      acceptRealData: false,
    });
    expect(wholeOf({ ...whole, fit: 'share', anonymize: undefined }).wholeOrg).toEqual({
      anonymize: false,
      keepContactPoints: false,
      fit: {},
    });
  });

  it('gives the clone lines it reads: --depth all and --config, no --template, its run answering the question with --yes', () => {
    const config = join(dir, 'whole.json');
    writeFileSync(config, '{}\n');
    const line = {
      source: 'SRC',
      target: 'TGT',
      templateFile: config,
      wholeOrg: wholeOf(whole).wholeOrg,
      maxTotal: 40_000,
      acceptAutomation: true,
    };
    const dry = forgeDryRunLine(line);
    const run = forgeApplyLine({ ...line, maxTotal: 9_876, summary: join(dir, '1.summary.json') });

    expect(dry).not.toContain('--template');
    expect(parseCloneArgs(['node', 'sandforge-clone.ts', ...dry])).toMatchObject({
      depth: 'all',
      dryRun: true,
      json: true,
      anonymize: true,
      anonymizeGiven: true,
      maxTotal: 40_000,
      acceptAutomation: true,
      sample: { options: { maxTotal: 40_000, withinMB: 120 } },
      choicesFrom: { flag: '--config', path: config },
    });
    // The clone asks before it writes a whole org: nobody is there to answer.
    expect(parseCloneArgs(['node', 'sandforge-clone.ts', ...run])).toMatchObject({
      depth: 'all',
      dryRun: false,
      yes: true,
      maxTotal: 9_876,
      summary: join(dir, '1.summary.json'),
    });
    expect(dry).not.toContain('--yes');
    // Real data accepted: the clone copies a production source as it is only when told.
    const asRead = forgeDryRunLine({
      ...line,
      wholeOrg: { anonymize: false, keepContactPoints: true },
    });
    expect(parseCloneArgs(['node', 'sandforge-clone.ts', ...asRead])).toMatchObject({
      anonymize: false,
      anonymizeGiven: true,
      keepContactPoints: true,
    });
    expect(parseCloneArgs(['node', 'sandforge-clone.ts', ...asRead])).not.toHaveProperty('sample');
  });

  it('gives a clone of the whole org --owners when the file chooses whose its records go in as', () => {
    const config = join(dir, 'whole.json');
    writeFileSync(config, '{}\n');
    const wholeOrg = wholeOf({ ...whole, owners: 'me' }).wholeOrg;
    expect(wholeOrg?.owners).toBe('me');
    const line = forgeDryRunLine({
      source: 'SRC',
      target: 'TGT',
      templateFile: config,
      wholeOrg,
      maxTotal: 40_000,
      acceptAutomation: true,
    });
    expect(line).toContain('--owners');
    expect(parseCloneArgs(['node', 'sandforge-clone.ts', ...line]).owners).toBe('me');
    expect(wholeOf(whole).wholeOrg).not.toHaveProperty('owners');
  });

  it('gives each key of its sample the --fit-* flag of its name, none dropped, and fingerprints them', () => {
    const fit: EnvForgeFit = {
      withinMB: 120,
      seed: 7,
      draw: 'oldest',
      window: { field: 'created', from: '2025-01-01', to: '2025-06-30' },
      where: { Account: "BillingCountry = 'France'", Lead: 'IsConverted = false' },
      strata: ['Account.RecordTypeId', 'Status'],
    };
    const run = wholeOf({ ...whole, fit: structuredClone(fit) });
    expect(run.wholeOrg?.fit).toEqual(fit);
    const line = forgeDryRunLine({
      source: 'SRC',
      target: 'TGT',
      templateFile: join(dir, 'whole.json'),
      wholeOrg: run.wholeOrg,
      maxTotal: 40_000,
      acceptAutomation: false,
    });
    const after = line.slice(line.indexOf('--fit'));
    expect(after.slice(0, after.indexOf('--dry-run'))).toEqual([
      '--fit',
      'share',
      '--fit-within',
      '120',
      '--fit-seed',
      '7',
      '--fit-draw',
      'oldest',
      '--fit-window',
      'created:2025-01-01..2025-06-30',
      '--fit-where',
      "Account=BillingCountry = 'France'",
      '--fit-where',
      'Lead=IsConverted = false',
      '--fit-strata',
      'Account.RecordTypeId',
      '--fit-strata',
      'Status',
      // The plan says the copies an earlier clone left, and stops nothing.
      '--accept-second-copy',
    ]);
    const windowOf = (window: NonNullable<EnvForgeFit['window']>): string[] => {
      const dry = forgeDryRunLine({
        source: 'SRC',
        target: 'TGT',
        templateFile: join(dir, 'whole.json'),
        wholeOrg: { anonymize: true, keepContactPoints: false, fit: { window } },
        maxTotal: 1,
        acceptAutomation: false,
      });
      return dry.slice(dry.indexOf('--fit-window'), dry.indexOf('--fit-window') + 2);
    };
    expect(windowOf({ field: 'modified', lastDays: 30 })).toEqual(['--fit-window', 'modified:30d']);
    expect(windowOf({ field: 'created', from: '2025-01-01T06:00:00Z' })).toEqual([
      '--fit-window',
      'created:2025-01-01T06:00:00Z..',
    ]);
    expect(windowOf({ field: 'created', to: '2025-06-30' })).toEqual([
      '--fit-window',
      'created:..2025-06-30',
    ]);
    // Another draw is another sample: the resource is replaced, never kept.
    const read = { organizationId: '00D000000000008AAA' };
    expect(forgeWritten(run, read)).not.toEqual(
      forgeWritten(wholeOf({ ...whole, fit: { ...structuredClone(fit), draw: 'recent' } }), read),
    );
  });

  it('has the clone read back each key of its sample from its line, as the sample the file asks', () => {
    const config = join(dir, 'whole.json');
    writeFileSync(config, '{}\n');
    const lineOf = (fit: EnvForgeFit): string[] =>
      forgeDryRunLine({
        source: 'SRC',
        target: 'TGT',
        templateFile: config,
        wholeOrg: wholeOf({ ...whole, fit }).wholeOrg,
        maxTotal: 40_000,
        acceptAutomation: false,
      });
    const optionsOf = (fit: EnvForgeFit) =>
      parseCloneArgs(['node', 'sandforge-clone.ts', ...lineOf(fit)]).sample?.options;

    expect(
      optionsOf({
        seed: 7,
        draw: 'oldest',
        window: { field: 'created', from: '2025-01-01', to: '2025-06-30' },
        where: { Account: "BillingCountry = 'France'", Lead: 'IsConverted = false' },
        strata: ['Account.RecordTypeId', 'Status'],
      }),
    ).toEqual({
      maxTotal: 40_000,
      seed: 7,
      draw: 'oldest',
      // The file's dates as the window holds them: the end takes its whole day.
      window: { field: 'CreatedDate', from: '2025-01-01T00:00:00Z', to: '2025-07-01T00:00:00Z' },
      rootWhere: { Account: "BillingCountry = 'France'", Lead: 'IsConverted = false' },
      strata: ['Account.RecordTypeId', 'Status'],
    });
    expect(optionsOf({ window: { field: 'modified', lastDays: 30 } })?.window).toEqual({
      field: 'LastModifiedDate',
      lastDays: 30,
    });
    expect(optionsOf({ window: { field: 'created', to: '2025-06-30T12:00:00Z' } })?.window).toEqual(
      {
        field: 'CreatedDate',
        to: '2025-06-30T12:00:00Z',
      },
    );
  });

  it('counts as anonymized, by each category’s default method, and is fingerprinted apart from a walk', () => {
    const run = wholeOf(whole);
    const read = { organizationId: '00D000000000008AAA', production: true as const };

    expect(forgeAnonymizes(run)).toBe(true);
    expect(realDataNotes(run, { role: 'uat', alias: 'PROD', read })).toEqual([
      'real data: its source, the uat org (PROD), is a production org; what it clones is ' +
        'anonymized, each category by its default method',
      `personal data: ${anonymizationWords('standard', EVERYTHING_KEY)}`,
      'contact points: neutralized before writing (emails under .invalid, phone numbers in a ' +
        'fictional range), as the clone does unless keepContactPoints',
    ]);
    expect(forgeWritten(run, read)).toMatchObject({
      record: null,
      tables: null,
      config: null,
      wholeOrg: { anonymize: true, keepContactPoints: false, fit: { withinMB: 120 } },
    });
    expect(forgeWritten(wholeOf({ ...whole, fit: 'share' }), read)).not.toEqual(
      forgeWritten(run, read),
    );
    // A walk's fingerprint keeps no key it did not have.
    expect(forgeWritten(converted(tables), read)).not.toHaveProperty('wholeOrg');
  });

  it('reads per object what a run past the ids its summary keeps created, from its counts', () => {
    expect(
      forgeRunCount(
        readForgeRun(
          JSON.stringify({
            tool: 'sandforge-clone',
            version: 1,
            dryRun: false,
            result: {
              successCount: 60_002,
              failedCount: 0,
              createdByObject: [],
              remapInJournal: true,
              createdCountByObject: [
                { objectApiName: 'Account', created: 2 },
                { objectApiName: 'Contact', created: 60_000 },
              ],
              errors: [],
            },
          }),
        ),
      ),
    ).toEqual({
      objects: [
        { object: 'Account', created: 2, refused: 0, errors: [] },
        { object: 'Contact', created: 60_000, refused: 0, errors: [] },
      ],
      created: 60_002,
    });
  });
});

describe('a forge resource of records, the records a query chooses', () => {
  const energy: EnvForgeResource = {
    kind: 'forge',
    source: 'uat',
    records: { object: 'Account', where: "Industry = 'Energy'", limit: 50 },
  };
  const ONE = '001000000000001AAA';
  const TWO = '001000000000002AAA';

  /** A source answering its Organization record, and `ids` to the query of the records. */
  function sourceOf(ids: string[]) {
    const queries: string[] = [];
    const conn = {
      query: vi.fn(async (soql: string) => {
        queries.push(soql);
        if (soql.includes('FROM Organization')) {
          return {
            totalSize: 1,
            done: true,
            records: [{ Id: '00D000000000008AAA', IsSandbox: true }],
          };
        }
        return { totalSize: ids.length, done: true, records: ids.map((Id) => ({ Id })) };
      }),
    } as unknown as Pick<Connection, 'query'>;
    return { conn, queries };
  }

  it('converts into a template with no input of its own, the records on the line, their object listed', () => {
    const run = converted(energy);

    expect(run.records).toEqual(energy.records);
    expect(run.template.config).not.toHaveProperty('soqlQuery');
    expect(run.template.config).not.toHaveProperty('queryScope');
    expect(run.template.config).not.toHaveProperty('maxRoots');
    expect(forgeObjectsOf(run)).toEqual([{ object: 'Account' }]);
    expect(forgeRecordsQueryOf({ ...energy.records!, orderBy: 'CreatedDate DESC' })).toBe(
      "SELECT Id FROM Account WHERE (Industry = 'Energy') ORDER BY CreatedDate DESC LIMIT 50",
    );
  });

  it('reads the records its query chooses at the plan, as the run reads them, and refuses none with the way to count them', async () => {
    const { conn, queries } = sourceOf([TWO, ONE]);

    expect(await readForgeSource(conn, converted(energy), 'uat', 'SRC')).toEqual({
      organizationId: '00D000000000008AAA',
      roots: { count: 2, sha256: rootsSha256([ONE, TWO]) },
    });
    expect(queries).toContain(
      "SELECT Id FROM Account WHERE (Industry = 'Energy') ORDER BY Id LIMIT 50",
    );
    expect(await readForgeSource(sourceOf([]).conn, converted(energy), 'uat', 'SRC')).toEqual({
      refusal:
        "its records query chooses no Account in the uat org (SRC) (WHERE Industry = '…'): " +
        'there is nothing to clone. Count what it chooses there with sf data query -o SRC -q ' +
        `"SELECT COUNT() FROM Account WHERE Industry = '…'", with its own values in the place of …, ` +
        'and check its where',
    });
  });

  it('fingerprints its query and the records it chose, and a resource of a record as before', () => {
    const read = (ids: string[]) => ({
      organizationId: '00D000000000008AAA',
      roots: { count: ids.length, sha256: rootsSha256(ids) },
    });
    const run = converted(energy);

    expect(forgeWritten(run, read([ONE, TWO]))).toMatchObject({
      records: { ...energy.records, roots: rootsSha256([ONE, TWO]) },
    });
    expect(forgeWritten(run, read([ONE, TWO]))).toEqual(forgeWritten(run, read([TWO, ONE])));
    expect(forgeWritten(run, read([ONE]))).not.toEqual(forgeWritten(run, read([ONE, TWO])));
    expect(Object.keys(forgeWritten(converted(tables), read([ONE])))).not.toContain('records');
  });

  it('gives the clone lines it reads: its query, the most it takes, and the plan its dry run keeps for its run', () => {
    const template = join(dir, 'template.json');
    writeFileSync(template, JSON.stringify(converted(energy).template));
    const plan = forgeRootsPlanFileOf(join(dir, 'journal'), '00D000000000008AAA', 'demo', 'cloned');
    const input = {
      source: 'SRC',
      target: 'TGT',
      templateFile: template,
      records: energy.records!,
      rootsPlanFile: plan,
      maxTotal: 40,
      acceptAutomation: false,
    };

    const dry = parseCloneArgs(['node', 'sandforge-clone.ts', ...forgeDryRunLine(input)]);
    expect(dry).toMatchObject({
      dryRun: true,
      record: undefined,
      roots: {
        query: {
          objectApiName: 'Account',
          roots: { where: "(Industry = 'Energy')", orderBy: 'Id', limit: 50 },
        },
        cap: 50,
        plan,
      },
    });
    const run = parseCloneArgs([
      'node',
      'sandforge-clone.ts',
      ...forgeApplyLine({ ...input, summary: join(dir, '1.summary.json') }),
    ]);
    expect(run).toMatchObject({ dryRun: false, maxTotal: 40, roots: { cap: 50, plan } });
    expect(plan).toBe(join(dir, 'journal', 'forge-roots', 'env-00D000000000008-demo-cloned.json'));
  });
});
