import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { EnvForgeResource } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { askSf } from '../src/core/connection/sfRun.js';
import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-clone';
import { TOOLS, cloneRecordsLine } from './sandforge-mcp';
import { convertResource, dryRunLineOf, applyLineOf } from './env/envKinds.js';
import { forgeAnonymizes, realDataNotes, realDataRefusal } from './env/kinds/forge.js';
import type { EnvFileResource } from './env/envFile.js';
import { ROWS, rootsSource, sourceConn, targetConn } from './testing/cloneRootsWorld.js';

/*
 * The rule of a production source, run whole: the clone's line read by its
 * parser, the source typed from its Organization record as an org answers
 * the two statements, the line it says before it reads a row, and what its
 * JSON says it did — for a clone of a record, of a query, of the whole org,
 * and for the lines the MCP server and `sandforge env` hand it.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const TYPED = 'SELECT Id, IsSandbox FROM Organization LIMIT 1';
const EDITION = 'SELECT OrganizationType FROM Organization LIMIT 1';
const NOW = new Date('2026-12-12T09:00:00.000Z');

/** What the source's Organization record says: a sandbox, a Developer Edition, a production org, or nothing. */
type SourceKind = 'sandbox' | 'developer' | 'production' | 'unreadable';

let stdout: string[];
let stderr: string[];
let journalDir: string;

beforeEach(() => {
  vi.clearAllMocks();
  stdout = [];
  stderr = [];
  journalDir = mkdtempSync(join(tmpdir(), 'sandforge-clone-production-source-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journalDir);
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    stderr.push(`${String(line)}\n`);
  });
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    stderr.push(`${String(line)}\n`);
  });
  vi.mocked(askSf).mockImplementation(() => {
    throw new Error('sf org display reached');
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(journalDir, { recursive: true, force: true });
});

/**
 * The two orgs: the source answering `typeOrg`'s two statements as an org of
 * `kind` answers them — `IsSandbox`, then the edition of an org that is not a
 * sandbox —, or refusing the first; every other read answered by the roots'
 * world. The statements the source is sent, in order.
 */
function withOrgs(
  kind: SourceKind,
  onCreate?: Parameters<typeof targetConn>[0],
): { statements: string[] } {
  const statements: string[] = [];
  const source = sourceConn(rootsSource()) as unknown as {
    request: (request: unknown) => Promise<unknown>;
  };
  const answer = source.request.bind(source);
  source.request = async (request: unknown) => {
    const soql = (request as { soql?: string }).soql;
    if (soql !== undefined) statements.push(soql);
    if (soql === TYPED) {
      if (kind === 'unreadable') throw new Error('socket hang up');
      return {
        totalSize: 1,
        done: true,
        records: [{ Id: '00D000000000001AAA', IsSandbox: kind === 'sandbox' }],
      };
    }
    if (soql === EDITION) {
      return {
        totalSize: 1,
        done: true,
        records: [
          { OrganizationType: kind === 'developer' ? 'Developer Edition' : 'Enterprise Edition' },
        ],
      };
    }
    return answer(request);
  };
  const conns = {
    SRC: source as unknown as Connection,
    TGT: targetConn(onCreate).conn,
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
  vi.mocked(makeConn).mockImplementation((org) => conns[org.alias as keyof typeof conns]);
  return { statements };
}

/** Run the command and return the exit code it stopped on, or the error it threw. */
async function run(words: string[]): Promise<number | undefined | Error> {
  try {
    await main(['node', 'sandforge-clone.ts', ...words]);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    return err as Error;
  }
}

/** The JSON the command printed on stdout. */
function json(): { anonymize: boolean } {
  return JSON.parse(stdout.join('')) as { anonymize: boolean };
}

/** A clone of one record from SRC to TGT with `extra` flags. */
function recordLine(...extra: string[]): string[] {
  return [
    '--record',
    ROWS.energyOne,
    '--source',
    'SRC',
    '--target',
    'TGT',
    '--skip-preflight',
    ...extra,
  ];
}

/** A template the panel exported, of the record, anonymizing or not. */
function templateFile(anonymizes: boolean): string {
  const path = join(journalDir, `tpl-${String(anonymizes)}.json`);
  writeFileSync(
    path,
    JSON.stringify({
      id: 'tpl-1',
      name: 'Accounts',
      description: '',
      config: {
        inputMode: 'record',
        recordId: ROWS.energyOne,
        depth: 'direct',
        anonymizePII: anonymizes,
        skipEmpty: true,
        batchSize: 'auto',
      },
      ...(anonymizes ? { anonymization: { rules: { email: 'fake' } } } : {}),
      objectCount: 1,
      recordCount: 1,
      createdAt: '2026-10-01T08:00:00.000Z',
      lastUsedAt: '2026-10-01T08:00:00.000Z',
    }),
    'utf8',
  );
  return path;
}

const OFF = 'anonymize: off, the personal data copied as SRC holds it\n';
const ON = 'anonymize: on\n';
const PRODUCTION =
  'anonymize: on, SRC being a production org (--no-anonymize copies its personal data as it is)\n';
const UNTOLD =
  'anonymize: on, SRC could not be told from a production org (its Organization record could ' +
  'not be read: socket hang up; --no-anonymize copies its personal data as it is)\n';

type Flag = 'none' | '--anonymize' | '--no-anonymize';
type Template = 'none' | 'anonymizes' | 'does not';

/** The line each case says before it reads a row. */
function lineOf(source: SourceKind, flag: Flag, template: Template): string {
  if (flag === '--anonymize' || template === 'anonymizes')
    return flag === '--no-anonymize' ? OFF : ON;
  if (flag === '--no-anonymize') return OFF;
  if (source === 'production') return PRODUCTION;
  if (source === 'unreadable') return UNTOLD;
  return OFF;
}

describe('a clone of a record, its source typed for whether it anonymizes', () => {
  const cases: Array<[SourceKind, Flag, Template]> = [];
  for (const source of ['sandbox', 'developer', 'production', 'unreadable'] as const) {
    for (const flag of ['none', '--anonymize', '--no-anonymize'] as const) {
      for (const template of ['none', 'anonymizes', 'does not'] as const) {
        cases.push([source, flag, template]);
      }
    }
  }

  it.each(cases)(
    'from a %s source, flag %s, template %s: its dry run says what it anonymizes and why, as its JSON does',
    async (source, flag, template) => {
      const { statements } = withOrgs(source);
      const words = [
        ...(template === 'none'
          ? ['--record', ROWS.energyOne]
          : ['--template', templateFile(template === 'anonymizes')]),
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--skip-preflight',
        ...(flag === 'none' ? [] : [flag]),
        '--dry-run',
        '--json',
      ];

      expect(await run(words)).toBeUndefined();

      const line = lineOf(source, flag, template);
      expect(stderr.join('')).toContain(line);
      expect(json().anonymize).toBe(line !== OFF);
      // The source typed only when nothing on the line or in the template said it.
      const open = flag === 'none' && template !== 'anonymizes';
      expect(statements.filter((soql) => soql === TYPED)).toHaveLength(open ? 1 : 0);
    },
  );
});

describe('the reads of the source', () => {
  it('types the source once on a real run, for its audit and for whether it anonymizes, and anonymizes a production', async () => {
    const { statements } = withOrgs('production');

    expect(await run(recordLine('--json'))).toBeUndefined();

    expect(stderr.join('')).toContain(PRODUCTION);
    expect(json().anonymize).toBe(true);
    expect(statements.filter((soql) => soql === TYPED)).toHaveLength(1);
    expect(statements.filter((soql) => soql === EDITION)).toHaveLength(1);
  });

  it('types it after the records a query chooses, so a query refused for them sends that statement alone', async () => {
    const { statements } = withOrgs('production');

    expect(
      await run([
        '--query',
        "SELECT Id FROM Account WHERE Industry = 'Mining'",
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--dry-run',
        '--json',
      ]),
    ).toBe(1);

    expect(stderr.join('')).toContain('refused (NO_ROOTS)');
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('FROM Account');
  });

  it('anonymizes the records a query chooses from a production org, its line said once they are read', async () => {
    const { statements } = withOrgs('production');

    expect(
      await run([
        '--query',
        "SELECT Id FROM Account WHERE Industry = 'Energy'",
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--skip-preflight',
        '--dry-run',
        '--json',
      ]),
    ).toBeUndefined();

    expect(stderr.join('')).toContain(PRODUCTION);
    expect(json().anonymize).toBe(true);
    expect(statements[0]).toContain('FROM Account');
    expect(statements[1]).toBe(TYPED);
  });
});

describe('--files from a production source', () => {
  it('is refused, exit 2, nothing read of the target, each way out it names going', async () => {
    withOrgs('production');

    expect(await run(recordLine('--files', '--dry-run'))).toBe(2);
    expect(stderr.join('')).toContain(
      '--files: SRC is a production org, whose personal data a clone anonymizes unless ' +
        '--no-anonymize is given, and the content of a file cannot be anonymized: add ' +
        '--files-as-is to accept that files are copied as they are, give --no-anonymize, or ' +
        'leave out --files.\n',
    );

    for (const way of [['--files', '--files-as-is'], ['--files', '--no-anonymize'], []]) {
      stderr = [];
      withOrgs('production');
      expect(await run(recordLine(...way, '--dry-run')), way.join(' ')).toBeUndefined();
      expect(stderr.join('')).not.toContain('--files: SRC is a production org');
    }
  });
});

describe('the lines other callers hand the clone', () => {
  it('anonymizes a production source cloned by clone_record and clone_records, whose lines never say --no-anonymize', async () => {
    const tool = TOOLS.find((served) => served.definition.name === 'clone_record');
    if (!tool) throw new Error('no clone_record');
    const read = await tool.read(
      { source: 'SRC', target: 'TGT', recordId: ROWS.energyOne, dryRun: true },
      {} as never,
      {} as never,
    );
    if (!('call' in read)) throw new Error(JSON.stringify(read.refusal));
    const { run: ran } = read.call;
    if (!('args' in ran)) throw new Error('clone_record runs no script');
    const lines = [
      ran.args,
      cloneRecordsLine({
        source: 'SRC',
        target: 'TGT',
        object: 'Account',
        where: "Industry = 'Energy'",
        limit: 5,
        dryRun: true,
      }),
    ];

    for (const words of lines) {
      stdout = [];
      stderr = [];
      withOrgs('production');
      expect(words).not.toContain('--no-anonymize');
      expect(await run([...words])).toBeUndefined();
      expect(stderr.join('')).toContain(PRODUCTION);
      expect(json().anonymize).toBe(true);
    }
  });

  const forms: Array<[string, Pick<EnvForgeResource, 'record' | 'records' | 'tables'>]> = [
    ['record', { record: { id: ROWS.energyOne } }],
    ['records', { records: { object: 'Account', where: "Industry = 'Energy'", limit: 5 } }],
    ['tables', { tables: [{ object: 'Account', where: "Industry = 'Energy'" }] }],
  ];

  it.each(forms)(
    'copies as it is what a forge resource of %s accepts as real data from a production source, its dry run and its run, and anonymizes what it does not',
    async (_form, scope) => {
      /** A forge resource converted as env converts it, its template where the line reads it. */
      const ready = (resource: EnvForgeResource): EnvFileResource => {
        const converted = convertResource('demo', 'r', resource, journalDir, NOW);
        if ('refusals' in converted) {
          throw new Error(converted.refusals.map((r) => r.message).join());
        }
        const { run: forgeRun } = converted;
        if (forgeRun.kind !== 'forge') throw new Error('not a forge run');
        const { kind, ...rest } = forgeRun;
        writeFileSync(join(journalDir, 'r.json'), JSON.stringify(rest.template));
        return {
          name: 'r',
          kind,
          dependsOn: [],
          fingerprint: '',
          run: rest,
          source: { role: 'uat', alias: 'SRC' },
        };
      };
      const context = { target: 'TGT', templateFile: join(journalDir, 'r.json'), runId: '' };
      const accepting: EnvForgeResource = {
        kind: 'forge',
        source: 'uat',
        ...scope,
        accept: { realData: true },
      };

      // The two lines env runs, through the kind's own line builders.
      const dry = dryRunLineOf(ready(accepting), context).args;
      const applied = applyLineOf(ready(accepting), {
        ...context,
        summaryFile: join(journalDir, '1.summary.json'),
        maxTotal: 50,
      }).args;
      for (const line of [dry, applied]) {
        stdout = [];
        stderr = [];
        withOrgs('production');
        expect(line).toContain('--no-anonymize');
        expect(await run(line)).toBeUndefined();
        expect(stderr.join('')).toContain(OFF);
        expect(json().anonymize).toBe(false);
      }

      // Without the acceptance, the plan refuses such a source; its line, run
      // all the same, anonymizes it.
      const plain = dryRunLineOf(ready({ kind: 'forge', source: 'uat', ...scope }), context).args;
      expect(plain).not.toContain('--no-anonymize');
      stdout = [];
      stderr = [];
      withOrgs('production');
      expect(await run(plain)).toBeUndefined();
      expect(stderr.join('')).toContain(PRODUCTION);
      expect(json().anonymize).toBe(true);
    },
  );
});

describe('a forge resource whose anonymize sets no method, or names the fields it anonymizes', () => {
  /** A resource converted as env converts it: its run, as the plan reads it. */
  const runOf = (resource: EnvForgeResource) => {
    const converted = convertResource('demo', 'r', resource, journalDir, NOW);
    if ('refusals' in converted) throw new Error(converted.refusals.map((r) => r.message).join());
    const { run: forgeRun } = converted;
    if (forgeRun.kind !== 'forge') throw new Error('not a forge run');
    const { kind, ...rest } = forgeRun;
    return { kind, rest };
  };
  /** The contacts' names the clone writes, the resource's own line run against a production source. */
  const written = async (resource: EnvForgeResource): Promise<string[]> => {
    const { kind, rest } = runOf(resource);
    writeFileSync(join(journalDir, 'r.json'), JSON.stringify(rest.template));
    const line = applyLineOf(
      {
        name: 'r',
        kind,
        dependsOn: [],
        fingerprint: '',
        run: rest,
        source: { role: 'uat', alias: 'SRC' },
      },
      {
        target: 'TGT',
        templateFile: join(journalDir, 'r.json'),
        runId: '',
        summaryFile: join(journalDir, `${String(Date.now())}.summary.json`),
        maxTotal: 50,
      },
    ).args;
    const contacts: string[] = [];
    stdout = [];
    stderr = [];
    withOrgs('production', (call) => {
      if (call.name === 'Contact')
        contacts.push(...call.rows.map((row) => String(row['LastName'])));
    });
    expect(await run([...line, '--accept-automation'])).toBeUndefined();
    return contacts.sort();
  };
  const base: EnvForgeResource = {
    kind: 'forge',
    source: 'uat',
    record: { id: ROWS.energyOne },
    accept: { realData: true },
  };
  const PRODUCTION_ORG = {
    id: '00D000000000001AAA',
    sandbox: false,
    edition: 'Enterprise Edition',
  };
  const READ = { organizationId: '00D000000000001AAA', production: true as const };

  it('has its records anonymized by the clone all the same, each category by its default method', async () => {
    // Positive control: accepted as it is, the contacts go as the source holds them.
    expect(await written(base)).toEqual(['One', 'One bis']);
    expect(json().anonymize).toBe(false);

    const anonymized = await written({ ...base, anonymize: { rules: {} } });

    expect(anonymized).toHaveLength(2);
    // Drawn by the name's default method, never emptied.
    for (const name of anonymized) expect(name).not.toMatch(/^(|undefined|null)$/);
    expect(anonymized).not.toContain('One');
    expect(anonymized).not.toContain('One bis');
    expect(json().anonymize).toBe(true);
  });

  it.each([
    ['sets no method', {}],
    ['sets one', { name: 'fake' as const }],
  ])(
    'is refused from a production org when its fields leave an object’s personal fields as read, and said so once accepted: its anonymize %s',
    async (_case, rules) => {
      // Contact named with its email alone: the clone leaves its names.
      const anonymize = { rules, fields: [{ objectApiName: 'Contact', fieldNames: ['Email'] }] };
      const refused = runOf({ ...base, accept: undefined, anonymize }).rest;
      const accepted = runOf({ ...base, anonymize }).rest;

      // What the clone does with it, the resource's own line: the names as read.
      expect(await written({ ...base, anonymize })).toEqual(['One', 'One bis']);
      expect(json().anonymize).toBe(true);

      // The plan passed it, and said every personal field was anonymized.
      expect(forgeAnonymizes(refused)).toBe(false);
      expect(realDataRefusal(refused, 'the uat org (SRC)', PRODUCTION_ORG)).toContain(
        'its anonymize names the fields it anonymizes on Contact (fields): any other personal ' +
          'field of it would be written as read into an org built for tests. Leave out ' +
          'fields, which anonymizes each personal field the clone finds, or, reviewed in the file',
      );
      const [note] = realDataNotes(accepted, { role: 'uat', alias: 'SRC', read: READ });
      expect(note).toContain(
        'on Contact only the fields named under fields: any other personal field of it is ' +
          'written as read, as the file accepts (accept: { realData: true })',
      );
      expect(note).not.toContain('every personal field');
    },
  );

  it('anonymizes each personal field when its fields name only ones it does not recognize, which the plan foresees', async () => {
    const anonymize = { rules: {}, fields: [{ objectApiName: 'Contact', fieldNames: ['Ref__c'] }] };
    const { rest } = runOf({ ...base, anonymize });

    const anonymized = await written({ ...base, anonymize });

    expect(anonymized).toHaveLength(2);
    for (const name of ['One', 'One bis']) expect(anonymized).not.toContain(name);
    // Nothing is described as the plan is made: a production is refused all the same.
    const unless =
      ', unless SandForge recognizes none of those fields as personal: the clone then sets them ' +
      'aside, and says so';
    expect(realDataRefusal({ ...rest, acceptRealData: false }, 'SRC', PRODUCTION_ORG)).toContain(
      `into an org built for tests${unless}.`,
    );
    const [note] = realDataNotes(rest, { role: 'uat', alias: 'SRC', read: READ });
    expect(note).toContain(`(accept: { realData: true })${unless}`);
  });

  it('anonymizes each personal field when its fields name none on any object, as the plan says', async () => {
    const anonymize = { rules: {}, fields: [{ objectApiName: 'Contact', fieldNames: [] }] };
    const { rest } = runOf({ ...base, accept: undefined, anonymize });

    const anonymized = await written({ ...base, anonymize });

    expect(anonymized).toHaveLength(2);
    for (const name of ['One', 'One bis']) expect(anonymized).not.toContain(name);
    expect(forgeAnonymizes(rest)).toBe(true);
    expect(realDataRefusal(rest, 'the uat org (SRC)', PRODUCTION_ORG)).toBeUndefined();
  });

  it('names the template a resource takes its fields from, and the way out the file has: an anonymize of its own', async () => {
    // A template the panel exported from a run that anonymized: its
    // anonymization names the fields of each object it wrote.
    const exported = {
      ...runOf({ ...base, anonymize: { rules: { name: 'fake' } } }).rest.template,
      id: 'tpl-cases',
      anonymization: {
        rules: { name: 'fake' },
        fields: [{ objectApiName: 'Contact', fieldNames: ['LastName'] }],
      },
    };
    writeFileSync(join(journalDir, 'forge-templates.json'), JSON.stringify([exported]));
    const byTemplate: EnvForgeResource = {
      kind: 'forge',
      source: 'uat',
      record: { id: ROWS.energyOne },
      template: { file: 'forge-templates.json', id: 'tpl-cases' },
    };

    const refusal = realDataRefusal(runOf(byTemplate).rest, 'the uat org (SRC)', PRODUCTION_ORG);

    expect(refusal).toContain(
      'and the template tpl-cases of forge-templates.json names the fields it anonymizes on ' +
        'Contact (fields): any other personal field of it would be written as read into an org ' +
        'built for tests. Give the resource its own anonymize, which takes the place of the ' +
        'template’s — anonymize: { rules: {} } anonymizes each personal field the clone finds — ' +
        'or, reviewed in the file, accept: { realData: true }.',
    );
    // Accepted as it is, the note names the template too.
    const [note] = realDataNotes(runOf({ ...byTemplate, accept: { realData: true } }).rest, {
      role: 'uat',
      alias: 'SRC',
      read: READ,
    });
    expect(note).toContain(
      'anonymized as the template tpl-cases of forge-templates.json says (name fake), on Contact',
    );

    // The way out it names, taken: no longer refused, and every name anonymized.
    const own = { ...byTemplate, anonymize: { rules: {} } };
    expect(forgeAnonymizes(runOf(own).rest)).toBe(true);
    expect(realDataRefusal(runOf(own).rest, 'the uat org (SRC)', PRODUCTION_ORG)).toBeUndefined();
    const names = await written({ ...own, accept: { realData: true } });
    expect(names).toHaveLength(2);
    expect(names).not.toContain('One');
    expect(names).not.toContain('One bis');
  });

  it.each([
    ['none, as every template before 1.86.0', undefined],
    ['standard', 'standard' as const],
    ['everything', 'everything' as const],
  ])(
    'refuses and says of the fields of a template what the clone does with them, its mode %s',
    async (_case, anonymizationMode) => {
      // Contact named with its email alone: held to that list, the clone leaves its names.
      const { template } = runOf({ ...base, anonymize: { rules: {} } }).rest;
      const saved = {
        ...template,
        id: 'tpl-cases',
        config: { ...template?.config, ...(anonymizationMode ? { anonymizationMode } : {}) },
        anonymization: { rules: {}, fields: [{ objectApiName: 'Contact', fieldNames: ['Email'] }] },
      };
      writeFileSync(join(journalDir, 'forge-templates.json'), JSON.stringify([saved]));
      const resource: EnvForgeResource = {
        ...base,
        template: { file: 'forge-templates.json', id: 'tpl-cases' },
      };
      const refused = runOf({ ...resource, accept: undefined }).rest;

      const names = await written(resource);
      const asRead = names.includes('One') || names.includes('One bis');
      const refusal = realDataRefusal(refused, 'the uat org (SRC)', PRODUCTION_ORG);
      const [note] = realDataNotes(runOf(resource).rest, {
        role: 'uat',
        alias: 'SRC',
        read: READ,
      });

      // The mode everything sets the list aside, and the names go anonymized.
      expect(asRead).toBe(anonymizationMode !== 'everything');
      expect(forgeAnonymizes(refused)).toBe(!asRead);
      if (asRead) {
        expect(refusal).toContain('any other personal field of it would be written as read');
        expect(note).toContain('any other personal field of it is written as read');
      } else {
        expect(refusal).toBeUndefined();
        expect(note).toBe(
          'real data: its source, the uat org (SRC), is a production org; what it clones is ' +
            'anonymized, each category by its default method',
        );
      }
    },
  );

  it('counts fields that name no object as no restriction: the clone anonymizes every personal field', async () => {
    const anonymize = { rules: {}, fields: [] };

    expect(await written({ ...base, anonymize })).not.toContain('One');
    expect(forgeAnonymizes(runOf({ ...base, accept: undefined, anonymize }).rest)).toBe(true);
  });
});

describe('a run taken up that copied a production source as it is', () => {
  it('is refused naming --no-anonymize, which takes it up', async () => {
    // Begun with --no-anonymize, as a run of a production source went before
    // the source decided, and stopped part way.
    let interrupted = false;
    withOrgs('production', (call) => {
      if (call.name === 'Contact' && !interrupted) {
        interrupted = true;
        process.emit('SIGINT', 'SIGINT');
      }
    });
    expect(await run(recordLine('--no-anonymize'))).toBe(130);
    const dir = join(journalDir, 'forge-runs');
    const [journal] = readdirSync(dir).filter((name) => name.endsWith('.ndjson'));
    if (journal === undefined) throw new Error('the run kept no journal');

    // Taken up with the line it ran with but the flag: the source anonymizes it.
    stderr = [];
    withOrgs('production');
    expect(await run(recordLine('--resume', join(dir, journal)))).toBe(1);
    const said = stderr.join('');
    expect(said).toContain('refused (RESUME_CHANGED): The clone is set up otherwise');
    expect(said).toContain(
      'The run taken up copied the personal data of SRC as it holds it, and this one ' +
        'anonymizes it, as its anonymize line says: --no-anonymize takes it up as it began.',
    );

    // The way out it names, taken: taken up, no longer refused.
    stderr = [];
    withOrgs('production');
    expect(await run(recordLine('--no-anonymize', '--resume', join(dir, journal)))).toBeUndefined();
    expect(stderr.join('')).not.toContain('RESUME_CHANGED');
  });
});
