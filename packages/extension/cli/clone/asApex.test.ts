/**
 * `clone --as-apex` run whole against a source in memory: the files it writes,
 * its line and its `--json`, and what it refuses.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../sfSession.js', async (original) => ({
  ...(await original<typeof import('../sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));

import { APEX_TEXT_LITERAL } from '../../src/modules/forge/apexFixture/apexTestClass.js';
import { endOfAThrow, main } from '../sandforge-clone.js';
import { typedWord } from '../invocation.js';
import { loadOrg, makeConn } from '../sfSession.js';
import { ROWS, rootsSource, sourceConn, sourceId } from '../testing/cloneRootsWorld.js';
import { endingAs, ranToItsExit, recordWrites } from '../testing/refusalContract.js';
import { CONTACT_OF_THE_REGION, DENIED, STEWARD, regionConn } from '../testing/regionWorld.js';
import { HELP } from './args.js';
import { asApexArgsOf, asApexLines, onThisLineOf } from './asApex.js';

let root: string;
let writes: string[];

beforeEach(() => {
  vi.clearAllMocks();
  root = mkdtempSync(join(tmpdir(), 'sandforge-as-apex-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(root, 'journal'));
  writes = [];
  const conn = recordWrites(sourceConn(rootsSource()), writes) as Connection;
  vi.mocked(loadOrg).mockResolvedValue({
    alias: 'DEV',
    username: '',
    instanceUrl: 'https://dev.example.com',
    accessToken: 'token',
  });
  vi.mocked(makeConn).mockReturnValue(conn);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const classes = (): string => join(root, 'classes');
const lineFor = (record: string, to = classes(), ...more: string[]): string[] => [
  '--record',
  record,
  '--source',
  'DEV',
  '--as-apex',
  to,
  ...more,
];
const play = (line: string[]) =>
  ranToItsExit(() => endingAs(main, endOfAThrow)(['node', 'sandforge-clone.ts', ...line]));

describe('clone --as-apex', () => {
  it('writes the class of a case, its account and its contact, and its -meta.xml', async () => {
    const run = await play(lineFor(ROWS.caseOfRetail));
    expect(run.stderr).toBe('');
    expect(run.code).toBe(0);
    expect(readdirSync(classes()).sort()).toEqual([
      'CaseTestSetup.cls',
      'CaseTestSetup.cls-meta.xml',
    ]);
    const cls = readFileSync(join(classes(), 'CaseTestSetup.cls'), 'utf8');
    expect(cls).toContain('insert case1;');
    expect(cls).toContain('ContactId = contact1.Id');
    // The case is named after its account, and its contact too.
    expect(cls).toContain(`Subject = '${APEX_TEXT_LITERAL}'`);
    expect(cls).not.toMatch(/retail/i);
    expect(readFileSync(join(classes(), 'CaseTestSetup.cls-meta.xml'), 'utf8')).toContain(
      '<apiVersion>62.0</apiVersion>',
    );
    expect(run.stdout).toContain('3 record(s) of 3 object(s)');
    // The industry holds the account's name: no text of it is the org's.
    expect(run.stdout).toContain('given a fixed value: Account.Industry, Case.Subject');
    expect(run.stdout).toContain(
      'sf project deploy start --dry-run --metadata ApexClass:CaseTestSetup ' +
        '--test-level RunSpecifiedTests --tests CaseTestSetup --target-org DEV',
    );
    expect(writes).toEqual([]);
  });

  it('answers counts, names and paths under --json, no value of a record', async () => {
    const run = await play(lineFor(ROWS.caseOfRetail, join(classes(), 'RetailCase.cls'), '--json'));
    const answer = JSON.parse(run.stdout) as Record<string, unknown>;
    expect(answer).toMatchObject({
      tool: 'sandforge-clone',
      action: 'as-apex',
      source: 'DEV',
      className: 'RetailCase',
      files: {
        cls: join(classes(), 'RetailCase.cls'),
        meta: join(classes(), 'RetailCase.cls-meta.xml'),
      },
      leftOut: [],
      notCreated: [],
      textsReplaced: ['Account.Industry', 'Case.Subject'],
      textsAsRead: ['Contact.Department'],
    });
    expect(JSON.stringify(answer)).not.toContain('Retail case');
    expect(run.code).toBe(0);
  });

  it('names the picklists it writes as the org holds them, on its line and under --json', async () => {
    const conn = recordWrites(sourceConn(rootsSource()), writes) as Connection;
    const describeOf = conn.sobject.bind(conn);
    conn.sobject = ((name: string) => ({
      describe: async () => {
        const answer = await describeOf(name).describe();
        const picklist = {
          type: 'picklist',
          picklistValues: [{ value: 'Sales', label: 'Sales', active: true }],
        };
        return {
          ...answer,
          fields: answer.fields.map((f) => (f.name === 'Department' ? { ...f, ...picklist } : f)),
        };
      },
    })) as unknown as Connection['sobject'];
    vi.mocked(makeConn).mockReturnValue(conn);
    const run = await play(lineFor(ROWS.caseOfRetail, classes(), '--json'));
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      textsAsRead: [],
      valuesAsRead: ['Contact.Department'],
    });
    expect(run.stderr).toMatch(
      /checkboxes as the org holds them, to read too: Contact\.Department$/m,
    );
    expect(run.stderr).toContain('anonymize: on, every field told as personal;');
  });

  it('says an object --max kept it from reading whole, on its line, in the class and under --json', async () => {
    const run = await play(lineFor(ROWS.energyOne, classes(), '--max', '1', '--json'));
    expect(run.code).toBe(0);
    expect(run.stderr).toContain(
      'not created, or not all of them: Contact, with why at the top of the class',
    );
    expect(JSON.parse(run.stdout)).toMatchObject({
      objects: expect.arrayContaining([{ objectApiName: 'Contact', records: 1 }]),
      notCreated: [{ objectApiName: 'Contact', why: 'capped', most: 1 }],
    });
    expect(readFileSync(join(classes(), 'AccountTestSetup.cls'), 'utf8')).toContain(
      '// Not all created: Contact, read up to the 1 record(s) asked for of each object.',
    );
  });

  it('writes over no class already there, and names the line that writes another', async () => {
    await play(lineFor(ROWS.caseOfRetail));
    const path = join(classes(), 'CaseTestSetup.cls');
    writeFileSync(path, 'the project’s own');
    const refused = await play(lineFor(ROWS.caseOfRetail));
    expect(refused.code).toBe(2);
    const other = join(classes(), 'CaseTestSetup2.cls');
    expect(refused.stderr).toContain(`${path} is there already`);
    expect(refused.stderr).toContain(`--as-apex ${typedWord(other)}`);
    expect(readFileSync(path, 'utf8')).toBe('the project’s own');
    const named = await play(lineFor(ROWS.caseOfRetail, other));
    expect(named.code).toBe(0);
    expect(readFileSync(other, 'utf8')).toContain('class CaseTestSetup2 {');
  });

  it('refuses a record that is not there, with the code a clone of it is refused with', async () => {
    const run = await play(lineFor(sourceId('500', 999), classes(), '--json'));
    expect(run.code).toBe(1);
    expect(run.stderr).toMatch(/refused \(NO_ROOTS\): /);
    expect(JSON.parse(run.stdout)).toMatchObject({
      action: 'as-apex',
      refused: { code: 'NO_ROOTS' },
    });
    expect(existsSync(classes())).toBe(false);
  });

  it.each([
    [
      'the depth its own line takes when a lookup must name a record it does not create',
      'Campaign',
      '--depth full, or --record <id> with the Id of the record it names.',
    ],
    [
      'another record, and no depth, when a lookup must name hours, which no clone creates',
      'BusinessHours',
      '--record <id> with the Id of another record.',
    ],
  ])('names %s', async (_what, object, onThisLine) => {
    const conn = recordWrites(sourceConn(rootsSource()), writes) as Connection;
    const describeOf = conn.sobject.bind(conn);
    conn.sobject = ((name: string) => ({
      describe: async () => {
        const answer = await describeOf(name).describe();
        if (name !== 'Case') return answer;
        const required = { referenceTo: [object], nillable: false };
        return {
          ...answer,
          fields: answer.fields.map((f) => (f.name === 'AccountId' ? { ...f, ...required } : f)),
        };
      },
    })) as unknown as Connection['sobject'];
    vi.mocked(makeConn).mockReturnValue(conn);
    const run = await play(lineFor(ROWS.caseOfRetail));
    expect(run.stderr).toMatch(/refused \(APEX_REQUIRED_RECORD\): Case\.AccountId must name/);
    expect(run.stderr).toContain(`On this line: ${onThisLine}`);
    expect(run.code).toBe(1);
    expect(existsSync(classes())).toBe(false);
  });

  describe('of an org that does not say how it classifies its fields', () => {
    beforeEach(() => {
      const conn = recordWrites(sourceConn(rootsSource()), writes) as Connection;
      conn.tooling.query = (async () => {
        throw new Error("sObject type 'FieldDefinition' is not supported.");
      }) as unknown as Connection['tooling']['query'];
      vi.mocked(makeConn).mockReturnValue(conn);
    });

    it('writes no class, and says what the org answered, the access to give and the flag that accepts its objects', async () => {
      const run = await play(lineFor(ROWS.caseOfRetail, classes(), '--json'));
      expect(run.code).toBe(2);
      const said = 'refused (CLASSIFICATION_UNREAD): DEV did not say how it classifies in Setup';
      expect(run.stderr).toContain(said);
      const { refused } = JSON.parse(run.stdout) as { refused: { code: string; message: string } };
      expect(refused.code).toBe('CLASSIFICATION_UNREAD');
      expect(refused.message).toContain("sObject type 'FieldDefinition' is not supported.");
      expect(refused.message).toContain('the permission View Setup and Configuration');
      expect(refused.message).toMatch(
        /--accept-unread-classification Case,Account,Contact\. No class was written\.$/,
      );
      expect(existsSync(classes())).toBe(false);
    });

    it('writes the class once each is accepted by name, and names them in it', async () => {
      const line = (accepted: string) =>
        lineFor(ROWS.caseOfRetail, classes(), '--accept-unread-classification', accepted);
      const part = await play(line('Case,Account'));
      expect(part.code).toBe(2);
      expect(part.stderr).toContain('--accept-unread-classification Contact. No class');
      const run = await play(line('case,Account,Contact'));
      expect(run.code).toBe(0);
      expect(readFileSync(join(classes(), 'CaseTestSetup.cls'), 'utf8')).toContain(
        '// Personal fields told by their names alone: Account, Case, Contact.',
      );
    });
  });

  describe('of a record whose clone meets an object only as it reads its records', () => {
    const cls = (): string => readFileSync(join(classes(), 'ContactTestSetup.cls'), 'utf8');

    it('asks the org of it then, and writes the field it classifies as no one holds it', async () => {
      const { conn, asked } = regionConn('personal');
      vi.mocked(makeConn).mockReturnValue(conn);
      const run = await play(lineFor(CONTACT_OF_THE_REGION));
      expect(run.stderr).toBe('');
      expect(run.code).toBe(0);
      expect(asked.at(-1)).toEqual(['Region__c']);
      expect(run.stdout).toContain(
        'met as the records were read, and asked about then: Region__c\n',
      );
      expect(run.stdout).toContain('  Region__c.Origin_Note__c: GDPR\n');
      expect(cls()).toContain('new Region__c(');
      expect(cls()).not.toContain(STEWARD);
      expect(cls()).not.toContain('told by their names alone');
    });

    it('writes no class while the org does not say it, and one once it is accepted by name', async () => {
      vi.mocked(makeConn).mockReturnValue(regionConn('refused').conn);
      const run = await play(lineFor(CONTACT_OF_THE_REGION, classes(), '--json'));
      expect(run.code).toBe(2);
      const { refused } = JSON.parse(run.stdout) as { refused: { code: string; message: string } };
      expect(refused.code).toBe('CLASSIFICATION_UNREAD');
      expect(refused.message).toContain(DENIED);
      expect(refused.message).toMatch(
        /--accept-unread-classification Region__c\. No class was written\.$/,
      );
      expect(existsSync(classes())).toBe(false);

      const accepted = await play(
        lineFor(CONTACT_OF_THE_REGION, classes(), '--accept-unread-classification', 'region__c'),
      );
      expect(accepted.code).toBe(0);
      expect(cls()).toContain('// Personal fields told by their names alone: Region__c.');
    });
  });

  it('refuses a flag it does not read before any org is reached', async () => {
    const run = await play(lineFor(ROWS.caseOfRetail, classes(), '--upsert'));
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('--upsert');
    expect(loadOrg).not.toHaveBeenCalled();
  });
});

describe('the flags that do what a refusal says to', () => {
  const refused = { ok: false, code: 'APEX_REQUIRED_RECORD', message: '' } as const;

  it('name the smaller depth only on a line that asked for a deeper one', () => {
    const none = { ...refused, noDepthHelps: true } as const;
    expect(onThisLineOf(none, 'direct')).not.toContain('--depth');
    expect(onThisLineOf(none, 'full')).toMatch(/another record, or --depth direct$/);
    expect(onThisLineOf(refused, 'direct')).toMatch(/^--depth full, or --record <id>/);
  });
});

describe('the lines a class written ends on', () => {
  it('names ten of the values as the org holds them, and says where the others are named', () => {
    const valuesAsRead = Array.from({ length: 14 }, (_, n) => `Case.Field_${n + 1}__c`);
    const lines = asApexLines(
      {
        ok: true,
        className: 'CaseTestSetup',
        cls: '',
        meta: '',
        objects: [{ objectApiName: 'Case', records: 1 }],
        leftOut: [],
        textsReplaced: [],
        textsAsRead: [],
        valuesAsRead,
        judgedByName: [],
        notCreated: [],
        moreObjects: false,
        updates: 0,
      },
      'CaseTestSetup.cls',
      'DEV',
    );
    expect(lines).toContain(
      'picklists, numbers, dates, times and checkboxes as the org holds them, to read too: ' +
        `${valuesAsRead.slice(0, 10).join(', ')} and 4 more, all named at the top of the class`,
    );
  });

  it('says the rows left aside for a record of the setup, apart from the objects not read whole', () => {
    const lines = asApexLines(
      {
        ok: true,
        className: 'CaseTestSetup',
        cls: '',
        meta: '',
        objects: [{ objectApiName: 'Case', records: 1 }],
        leftOut: [],
        textsReplaced: [],
        textsAsRead: [],
        valuesAsRead: [],
        judgedByName: [],
        notCreated: [
          { objectApiName: 'Contact', why: 'capped', most: 1 },
          {
            objectApiName: 'CaseTeamMember',
            records: 2,
            why: 'setupRecord',
            names: 'CaseTeamRole',
          },
        ],
        moreObjects: false,
        updates: 0,
      },
      'CaseTestSetup.cls',
      'DEV',
    );
    expect(lines).toContain(
      "not created: 2 CaseTeamMember: each must name a CaseTeamRole of the org's setup, which no class creates",
    );
    expect(lines).toContain(
      'not created, or not all of them: Contact, with why at the top of the class',
    );
  });

  it('says the same of them in its help', () => {
    const help = HELP.replace(/\s+/g, ' ');
    expect(help).toContain('Every field told as personal holds a made-up value or none');
    expect(help).toContain('under --json (textsAsRead, valuesAsRead): read them before you commit');
  });
});

describe('the line of --as-apex', () => {
  const line = ['--as-apex', 'classes', '--record', ROWS.caseOfRetail, '--source', 'DEV'];

  it('goes one level from the record unless told otherwise', () => {
    expect(asApexArgsOf(line)).toEqual({
      dir: 'classes',
      record: ROWS.caseOfRetail,
      source: 'DEV',
      depth: 'direct',
      json: false,
    });
    expect(
      asApexArgsOf([...line, '--depth', 'custom', '--custom-depth', '2', '--max', '5']),
    ).toEqual(expect.objectContaining({ depth: 'custom', customDepth: 2, maxRecordsPerObject: 5 }));
  });

  it('takes --custom-depth as asking for the custom depth, five levels when none is given', () => {
    expect(asApexArgsOf([...line, '--custom-depth', '2'])).toEqual(
      expect.objectContaining({ depth: 'custom', customDepth: 2 }),
    );
    expect(asApexArgsOf([...line, '--depth', 'custom'])).toEqual(
      expect.objectContaining({ depth: 'custom', customDepth: 5 }),
    );
    // The default its help states.
    expect(HELP).toMatch(/--custom-depth <n> .*\(default: 5\)/);
  });

  it('takes the class name from a file named in place of a folder', () => {
    expect(
      asApexArgsOf(['--as-apex', join('classes', 'RetailCase.cls'), ...line.slice(2)]),
    ).toEqual(expect.objectContaining({ dir: 'classes', className: 'RetailCase' }));
  });

  it.each([
    ['a target, which it never writes to', [...line, '--target', 'UAT'], /leave out --target/],
    ['no record', ['--as-apex', 'classes', '--source', 'DEV'], /takes --record <id>/],
    [
      'a word that is no record Id',
      [...line.slice(0, 2), '--record', 'x', ...line.slice(4)],
      /15 or 18/,
    ],
    [
      'the depth of a whole org',
      [...line, '--depth', 'all'],
      /direct \(the default\), full or custom/,
    ],
    ['a number that is none', [...line, '--max', 'many'], /whole number of 1 or more/],
    ['more levels than are walked', [...line, '--custom-depth', '40'], /whole number from 1 to 10/],
    [
      'a number of levels beside another depth',
      [...line, '--depth', 'full', '--custom-depth', '2'],
      /--depth custom --custom-depth 2, or --depth full alone/,
    ],
    [
      'a file whose name Apex refuses',
      ['--as-apex', 'My__Class.cls', ...line.slice(2)],
      /no Apex class:/,
    ],
  ])('refuses %s', (_what, given, why) => {
    const read = asApexArgsOf(given);
    expect('refused' in read && read.refused).toMatch(why);
    expect('refused' in read && read.refused).toMatch(/Nothing was run\.$/);
  });
});
