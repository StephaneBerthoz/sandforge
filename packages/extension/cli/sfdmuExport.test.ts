import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { typedWord } from './invocation.js';
import {
  SFDMU_FLAG,
  SFDMU_HELP,
  readSfdmuExport,
  sfdmuJson,
  sfdmuNoteLines,
  sfdmuOfLine,
  type SfdmuRun,
} from './sfdmuExport.js';

const LINE = { source: 'SRC', target: 'TGT', batchSize: 200 };
const PUBLISHED = join(__dirname, '..', 'src', 'modules', 'migration', 'fixtures', 'published');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sfdmu-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** An export of these objects on the disk, by its path. */
function exportOf(objects: unknown[], name = 'export.json'): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify({ objects }), 'utf8');
  return path;
}

/** A run of an export of these objects, the line giving `match`. */
async function runOf(objects: unknown[], match: string[] = []): Promise<SfdmuRun> {
  const read = await readSfdmuExport({ path: exportOf(objects), match }, LINE);
  if ('refusal' in read) throw new Error(read.refusal);
  return read;
}

/** Why an export of these objects does not run. */
async function refusalOf(objects: unknown[], match: string[] = []): Promise<string> {
  const read = await readSfdmuExport({ path: exportOf(objects), match }, LINE);
  if (!('refusal' in read)) throw new Error('not refused');
  return read.refusal;
}

describe('sfdmuOfLine — what the line gives --sfdmu', () => {
  const line = (given: Partial<Parameters<typeof sfdmuOfLine>[0]> = {}) =>
    sfdmuOfLine({
      paths: ['export.json'],
      match: [],
      source: 'SRC',
      target: 'TGT',
      has: () => false,
      ...given,
    });

  it('is the export and the fields to match on, and nothing without the flag', () => {
    expect(line({ match: ['Account=Name'] })).toEqual({
      path: 'export.json',
      match: ['Account=Name'],
    });
    expect(line({ paths: [] })).toBeUndefined();
  });

  it('refuses what the export holds itself, by name, and two exports at once', () => {
    expect(line({ has: (flag) => flag === '--object' || flag === '--where' })).toEqual({
      refusal:
        '--sfdmu takes its objects, filters and operations from the export: --object, --where ' +
        'cannot be given with it.',
    });
    expect(line({ paths: ['a.json', 'b.json'] })).toEqual({
      refusal: '--sfdmu takes one export, not 2: run them one by one.',
    });
    expect(line({ target: undefined })).toEqual({
      refusal: '--sfdmu wants --source and --target, the two orgs it runs between.',
    });
  });

  it.each([
    ['source', 'csvfile', '--source csvfile is not an org: SFDMU then reads the records'],
    ['target', 'CSVFile', '--target csvfile is not an org: SFDMU then writes CSV files'],
  ] as const)(
    'refuses SFDMU’s csvfile as the %s, by name, with what to use',
    (side, word, said) => {
      const read = line({ [side]: word });

      expect(read).toMatchObject({ refusal: expect.stringContaining(said) as string });
      expect(read).toMatchObject({
        refusal: expect.stringMatching(/CSV Upload|Frozen Dataset/) as string,
      });
    },
  );
});

describe('readSfdmuExport — an export as a run takes it', () => {
  it.each(['simple', 'lookups', 'mock-fields', 'field-mapping-csv', 'values-mapping'])(
    'takes the published example "%s" as it is, given by its folder',
    async (name) => {
      const read = await readSfdmuExport({ path: join(PUBLISHED, name), match: [] }, LINE);

      expect(read).not.toHaveProperty('refusal');
      const run = read as SfdmuRun;
      expect(run.file).toBe(join(PUBLISHED, name, 'export.json'));
      expect(run.name).toBe('SFDMU export.json');
      for (const { operation, externalIdField, matchKey } of run.objects) {
        if (operation === 'upsert') expect(externalIdField ?? matchKey).toBeDefined();
      }
    },
  );

  it('carries the objects with their filters and keys, and the batch size of the line', async () => {
    const path = exportOf([
      {
        query: "SELECT Id, Name FROM Account WHERE Industry = 'Energy'",
        operation: 'Upsert',
        externalId: 'Name',
      },
      { query: 'SELECT Id, LastName FROM Contact', operation: 'Insert' },
    ]);
    const run = (await readSfdmuExport(
      { path, match: [] },
      { ...LINE, batchSize: 50 },
    )) as SfdmuRun;

    expect(
      run.objects.map((o) => [o.objectApiName, o.operation, o.where, o.matchKey, o.batchSize]),
    ).toEqual([
      ['Account', 'upsert', "Industry = 'Energy'", ['Name'], 50],
      ['Contact', 'insert', undefined, undefined, 50],
    ]);
  });

  it('refuses a file that is not there, that is no export, or that leaves nothing to run', async () => {
    const missing = join(dir, 'gone.json');
    expect(await readSfdmuExport({ path: missing, match: [] }, LINE)).toEqual({
      refusal: expect.stringMatching(/^--sfdmu .*gone\.json: cannot be read: ENOENT/) as string,
    });
    const notJson = join(dir, 'notes.json');
    writeFileSync(notJson, 'not json', 'utf8');
    expect(await readSfdmuExport({ path: notJson, match: [] }, LINE)).toEqual({
      refusal: expect.stringContaining('Nothing was imported: notes.json is not JSON') as string,
    });
    expect(await refusalOf([{ query: 'SELECT Id FROM Account', operation: 'Readonly' }])).toMatch(
      /it leaves no object to run\.\n {2}Account: its operation is Readonly, .*nothing is written to it/,
    );
  });

  it('refuses an object whose key it cannot hold, with the --match that runs it', async () => {
    const objects = [
      { query: 'SELECT Id, Name FROM Account', operation: 'Upsert', externalId: 'Name' },
      {
        query: 'SELECT Id, Name FROM Contract',
        operation: 'Update',
        externalId: 'Owner.Name',
      },
      {
        query: 'SELECT Id, Name FROM Asset',
        operation: 'Upsert',
        externalId: 'A__c;B__c;C__c;D__c;E__c;F__c',
      },
    ];
    const refusal = await refusalOf(objects);

    expect(refusal).toContain('  Contract: Owner.Name\n  Asset: A__c;B__c;C__c;D__c;E__c;F__c\n');
    expect(refusal).toContain(
      '--match Contract=<Field>[,<Field>...] --match Asset=<Field>[,<Field>...]',
    );
    // The way out it names, taken.
    const run = await runOf(objects, ['Contract=ContractNumber', 'asset=SerialNumber,Name']);
    expect(run.objects.map((o) => [o.objectApiName, o.matchKey])).toEqual([
      ['Account', ['Name']],
      ['Contract', ['ContractNumber']],
      ['Asset', ['SerialNumber', 'Name']],
    ]);
    // What the export's key was is no longer what the run does.
    expect(run.notes.map((note) => [note.code, note.object])).toEqual([
      ['contactPoints', undefined],
      ['upsertKey', 'Account'],
    ]);
  });

  it('names the lookup of a relationship no object of the export is named after, and the --match on it runs', async () => {
    // The export upserts its contacts on Email, and the refusal said that it
    // did not match that parent on the same field.
    const objects = [
      { query: 'SELECT Id, LastName FROM Contact', operation: 'Upsert', externalId: 'Email' },
      {
        query: 'SELECT Id, Name FROM Site__c',
        operation: 'Upsert',
        externalId: 'Lead_Contact__r.Email;Name',
      },
    ];

    expect(await refusalOf(objects)).toContain(
      '  Site__c: Lead_Contact__r.Email;Name, through a relationship no object of the export is ' +
        'named after: its lookup is Lead_Contact__c\n',
    );
    // The way out it names, taken.
    const run = await runOf(objects, ['Site__c=Lead_Contact__c,Name']);
    expect(run.objects.map((o) => [o.objectApiName, o.matchKey])).toEqual([
      ['Contact', ['Email']],
      ['Site__c', ['Lead_Contact__c', 'Name']],
    ]);
  });

  it('refuses an upsert on Id, which no upsert goes by, and lets an update on Id go', async () => {
    const onId = (operation: string) => [
      { query: 'SELECT Id, Name FROM Account', operation, externalId: 'Id' },
    ];

    expect(await refusalOf(onId('Upsert'))).toContain('  Account: Id, which no upsert goes by');
    expect((await runOf(onId('Update'))).objects[0]).toMatchObject({ operation: 'update' });
  });

  it('gives a custom External ID the fields the line gives in its place', async () => {
    const run = await runOf(
      [{ query: 'SELECT Id, Name FROM Account', operation: 'Upsert', externalId: 'Ext__c' }],
      ['Account=Name'],
    );

    expect(run.objects[0]).toMatchObject({ externalIdField: undefined, matchKey: ['Name'] });
  });

  it('refuses a --match on an object the export does not write, or that no key is for', async () => {
    const objects = [
      { query: 'SELECT Id, Name FROM Account', operation: 'Insert' },
      { query: 'SELECT Id, Name FROM Case', operation: 'Readonly' },
    ];

    expect(await refusalOf(objects, ['Case=Subject'])).toBe(
      '--match Case: the export writes no Case. It writes Account.',
    );
    expect(await refusalOf(objects, ['Account=Name'])).toContain(
      '--match Account: the export has the operation insert for it',
    );
    expect(await refusalOf(objects, ['=Name'])).toContain('--match wants "Object=Field');
  });

  it('refuses, on its object, what every configuration that runs is refused for', async () => {
    expect(
      await refusalOf([
        { query: 'SELECT Id, Name FROM Account', operation: 'Insert' },
        {
          query: 'SELECT Id FROM Contact WHERE AccountId IN (SELECT Id FROM Account)',
          operation: 'Insert',
        },
      ]),
    ).toMatch(/^--sfdmu .*: Contact: /);
  });
});

describe('sfdmuNoteLines — what Sync does otherwise than SFDMU, in a terminal', () => {
  const slave = [
    {
      query: "SELECT Id, Name FROM Account WHERE Industry = 'Energy' ORDER BY Name LIMIT 20",
      operation: 'Upsert',
      externalId: 'Name',
    },
    {
      query: 'SELECT Id, LastName FROM Contact',
      operation: 'Insert',
      master: false,
    },
    { query: 'SELECT Id, Subject FROM Case', operation: 'Insert', master: false },
  ];

  it('says each thing once, with the objects it is said of', async () => {
    const run = await runOf([
      { query: 'SELECT Id, Name FROM Account', operation: 'Upsert', externalId: 'Name' },
      { query: 'SELECT Id, Name FROM Region__c', operation: 'Upsert', externalId: 'Name' },
    ]);
    const lines = sfdmuNoteLines(run);

    expect(lines[0]).toBe(`SFDMU export: ${run.file}`);
    expect(lines[1]).toMatch(/^ {2}every email address is written under \.invalid/);
    expect(lines[2]).toBe(
      "  Account, Region__c: matched on Name, the export's key. A record with an empty field " +
        'there is refused, not created, and so are two records that hold the same values ' +
        'there, rather than one picked: --dry-run counts them.',
    );
    expect(lines).toHaveLength(3);
  });

  // A record whose key has an empty field is refused (`MATCH_KEY_EMPTY`):
  // an upsert on Email created no contact without one, unsaid.
  it('says a record with an empty key field is refused, an update as an upsert', async () => {
    const lines = sfdmuNoteLines(
      await runOf([
        { query: 'SELECT Id, Name FROM Account', operation: 'Update', externalId: 'Name' },
      ]),
    );

    expect(lines[2]).toBe(
      "  Account: each record to update is found by Name, the export's key. A record with an " +
        'empty field there, one the target does not hold, or one it holds twice, is refused: ' +
        '--dry-run counts them.',
    );
  });

  // Said of a survey, the hint gave a flag for Case, an object the export did
  // not hold: pasted as it was, the line was refused.
  it('gives each object matched on its name the --match that takes other fields', async () => {
    const entries = ['Survey__c', 'Case'].map((object) => ({
      query: `SELECT Id FROM ${object}`,
      operation: 'Update',
    }));
    const lines = sfdmuNoteLines(await runOf(entries));

    expect(lines).toContain(
      "  Survey__c, Case: the export names no externalId: SFDMU goes by the record's name, and " +
        'Sync matches on Name. An object with no Name field needs other fields to match on: ' +
        '--match Survey__c=<Field>[,<Field>...] --match Case=<Field>[,<Field>...]',
    );
    // The flags it names are ones the line takes.
    const matched = sfdmuNoteLines(
      await runOf(entries, ['Survey__c=Code__c', 'Case=Subject,Origin']),
    );
    expect(matched.filter((line) => line.includes('names no externalId'))).toEqual([]);
  });

  // The run leaves the fields an object is matched on as read, and the
  // terminal said every address and number was written unreachable.
  it('says the fields of a key go as read, and how to key an object on other fields than an email', async () => {
    const contact = {
      query: 'SELECT Id, LastName, Email FROM Contact',
      operation: 'Upsert',
      externalId: 'Email',
    };
    const lines = sfdmuNoteLines(await runOf([contact]));

    expect(lines[1]).toContain(
      "The fields of an object's key, its externalId or its --match, are written as read all " +
        'the same.',
    );
    expect(lines).toContain(
      "  Contact: its key holds Email, written as read: the target org's automation can reach " +
        'these addresses or numbers. To write them unreachable, key it on other fields, in the ' +
        "export's externalId or with --match for an update or an upsert.",
    );
    expect(SFDMU_HELP.replace(/\s+/g, ' ')).toContain(
      "Emails and phone numbers are written unreachable unless --keep-contact-points, but for those of an object's key, written as read.",
    );
    // Matched on other fields by the line, the key that held the email is gone.
    const matched = sfdmuNoteLines(await runOf([contact], ['Contact=LastName,FirstName']));
    expect(matched.filter((line) => line.includes('its key holds'))).toEqual([]);
  });

  it('gives, of an object SFDMU narrows to one filtered object, the clone that does', async () => {
    const line = sfdmuNoteLines(await runOf(slave)).find((said) => said.includes('master'));

    expect(line).toMatch(/^ {2}Contact, Case: master is false/);
    expect(line).toContain('To copy the records Account chooses with what each reaches');
    expect(line).toContain(
      '--source SRC --target TGT --query ' +
        typedWord("SELECT Id FROM Account WHERE Industry = 'Energy' ORDER BY Name LIMIT 20") +
        ' --dry-run',
    );
  });

  it('gives no clone where no object, or more than one, is filtered', async () => {
    const line = async (objects: unknown[]): Promise<string> =>
      sfdmuNoteLines(await runOf(objects)).find((said) => said.includes('master')) ?? '';
    const [, contact] = slave;

    const whole = { query: 'SELECT Id, Name FROM Account', operation: 'Insert' };
    expect(await line([whole, contact])).toMatch(/Add a WHERE to its query to read fewer\.$/);
    const filtered = (object: string) => ({
      query: `SELECT Id, Name FROM ${object} WHERE Name = 'A'`,
      operation: 'Insert',
    });
    expect(await line([filtered('Account'), filtered('Lead'), contact])).not.toContain('--query');
  });

  it('names the emptying for deleteOldData, on the objects that ask it', async () => {
    const old = { operation: 'Insert', deleteOldData: true };
    const line = sfdmuNoteLines(
      await runOf([
        { query: 'SELECT Id, Name FROM Account', ...old },
        { query: 'SELECT Id, LastName FROM Contact', ...old },
      ]),
    ).find((said) => said.includes('deleteOldData'));

    expect(line).toContain('--target TGT --objects Account,Contact --dry-run');
  });
});

describe('sfdmuJson — what the summary says of the export', () => {
  it('lists each note on its object, in words, and nothing of another run', async () => {
    const run = await runOf([
      { query: 'SELECT Id, Name FROM Account', operation: 'Upsert', externalId: 'Name' },
    ]);

    expect(sfdmuJson(run)).toEqual({
      sfdmu: {
        file: run.file,
        notes: [
          { code: 'contactPoints', message: expect.any(String) as string },
          {
            code: 'upsertKey',
            object: 'Account',
            detail: 'Name',
            message: expect.stringContaining('matched on Name') as string,
          },
        ],
      },
    });
    expect(sfdmuJson(undefined)).toEqual({});
    expect(SFDMU_FLAG).toBe('--sfdmu');
  });
});
