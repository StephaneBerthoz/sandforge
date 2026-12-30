import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { EnvRun, EnvState } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writtenBy1951 } from '../../src/test/writtenBy.js';
import { commandOf } from '../invocation.js';
import type { EnvFileResource } from './envFile.js';
import { fieldsCopiedByRuns, fieldsCopiedNote } from './envFieldsCopied.js';

/*
 * The personal fields the runs of a forge resource copied as the source holds
 * them, held by an earlier version to its template: what its files say.
 */

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'sandforge-env-fields-'));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});
const fileOf = (path: string): string => join(folder, ...path.split('/'));
const put = (path: string, content: unknown): void => {
  mkdirSync(dirname(fileOf(path)), { recursive: true });
  writeFileSync(fileOf(path), JSON.stringify(content));
};

type Lists = Array<{ objectApiName: string; fieldNames: string[]; asRead?: string[] }>;

/** What a run was given: its mode, and the fields its template lists. */
const given = (anonymizationMode: string, fields: Lists) => ({
  config: { anonymizePII: true, anonymizationMode },
  anonymization: { rules: {}, fields },
});
const run = (n: number, over: Partial<EnvRun> = {}): EnvRun =>
  ({ n, script: 'sandforge-clone', exitCode: 0, objects: [], ...over }) as unknown as EnvRun;

/** What the runs of the one resource of a state copied, its file asking `now`. */
function copiedBy(runs: EnvRun[], now: unknown, kind = 'forge'): unknown {
  const resource = { name: 'data', kind: 'forge', run: { template: now } };
  const state = { resources: { data: { kind, runs } } } as unknown as EnvState;
  return fieldsCopiedByRuns([resource as unknown as EnvFileResource], state, fileOf)['data'];
}

const LISTS: Lists = [
  { objectApiName: 'Account', fieldNames: ['Phone'] },
  { objectApiName: 'Contact', fieldNames: ['Email'] },
];

describe('fieldsCopiedByRuns', () => {
  it('names what a run in the mode everything left, by its summary, of every run still in the org', () => {
    const now = given('everything', LISTS);
    const summary = (personalFieldsCopied: unknown) => ({
      anonymize: true,
      anonymizationMode: 'everything',
      personalFieldsCopied,
    });
    put('runs/data/1.summary.json', summary({ Lead: ['Name'] }));
    put('runs/data/2.summary.json', summary({ Contact: ['Department'], Account: ['Name'] }));
    put('runs/data/3.summary.json', summary({ Account: ['Website', 'Name'] }));
    const runs = [1, 2, 3].map((n) => run(n, { summary: `runs/data/${n}.summary.json` }));
    const [gone, ...there] = runs;

    expect(copiedBy([{ ...gone!, takenBack: true }, ...there], now)).toEqual({
      Account: ['Name', 'Website'],
      Contact: ['Department'],
    });
    // Another kind until now: its runs are taken back first.
    expect(copiedBy(there, now, 'seed')).toBeUndefined();
    put('runs/data/1.summary.json', summary({}));
    expect(copiedBy([gone!], now)).toBeUndefined();
  });

  it('leaves out those the template says its author left', () => {
    put('runs/data/1.summary.json', {
      anonymize: true,
      anonymizationMode: 'everything',
      personalFieldsCopied: { Account: ['Name', 'Website'], Contact: ['Department'] },
    });
    const asRead: Lists = [
      { objectApiName: 'Account', fieldNames: ['Phone'], asRead: ['Name'] },
      { objectApiName: 'Contact', fieldNames: ['Email'], asRead: ['Department'] },
    ];
    const runs = [run(1, { summary: 'runs/data/1.summary.json' })];
    expect(copiedBy(runs, given('everything', asRead))).toEqual({ Account: ['Website'] });
  });

  it('names the objects of the lists where the summary names no field, or is not there', () => {
    put('templates/data.1.json', given('everything', LISTS));
    const now = given('everything', LISTS);
    expect(copiedBy([run(1)], now)).toEqual({ Account: [], Contact: [] });
    put('runs/data/1.summary.json', { anonymize: true, anonymizationMode: 'everything' });
    expect(copiedBy([run(1, { summary: 'runs/data/1.summary.json' })], now)).toEqual({
      Account: [],
      Contact: [],
    });
    // One that says what its run left was held to nothing.
    put('templates/data.1.json', given('everything', [{ ...LISTS[0]!, asRead: [] }]));
    expect(copiedBy([run(1)], now)).toBeUndefined();
  });

  it('says of a run in the mode standard only what a template that names no field recognized had it copy', () => {
    const none: Lists = [
      { objectApiName: 'Contact', fieldNames: ['Ref__c'] },
      { objectApiName: 'Account', fieldNames: [] },
    ];
    const summary = (anonymizedFields: unknown, personalFieldsCopied: unknown) =>
      put('runs/data/1.summary.json', {
        anonymize: true,
        anonymizationMode: 'standard',
        anonymizedFields,
        personalFieldsCopied,
      });
    const runs = [run(1, { summary: 'runs/data/1.summary.json' })];
    const left = { Contact: ['Department', 'LastName'], Account: ['Name'] };
    put('templates/data.1.json', given('standard', none));
    summary({ Contact: ['Ref__c'] }, left);
    // The name of an account and a department are copied in that mode by any run.
    expect(copiedBy(runs, given('standard', none))).toEqual({ Contact: ['LastName'] });

    // Its lists set aside, as since 1.96.0.
    summary({ Contact: ['LastName', 'Ref__c'] }, { Contact: ['Department'], Account: ['Name'] });
    expect(copiedBy(runs, given('standard', none))).toBeUndefined();

    // A list that holds one is what its author chose.
    put('templates/data.1.json', given('standard', LISTS));
    summary({ Account: ['Phone'], Contact: ['Email'] }, left);
    expect(copiedBy(runs, given('standard', LISTS))).toBeUndefined();
    const social: Lists = [{ objectApiName: 'Contact', fieldNames: ['Customer_SSN__c'] }];
    put('templates/data.1.json', given('standard', social));
    summary({ Contact: ['Customer_SSN__c'] }, left);
    expect(copiedBy(runs, given('standard', social))).toBeUndefined();
  });

  it('reads the summary 1.95.1 printed, and says nothing of one that says its fields were left by choice', () => {
    const printed = JSON.parse(readFileSync(writtenBy1951('cloneOfEverything'), 'utf8')) as Record<
      string,
      unknown
    >;
    const now = given('everything', LISTS);
    const runs = [run(1, { summary: 'runs/data/1.summary.json' })];
    put('runs/data/1.summary.json', printed);
    expect(copiedBy(runs, now)).toMatchObject({ Account: expect.arrayContaining(['Name']) });

    put('runs/data/1.summary.json', { ...printed, leftAsChosen: true });
    expect(copiedBy(runs, now)).toBeUndefined();
  });

  it('says nothing of a run that anonymized nothing, whose files do not read, or never applied', () => {
    const now = given('everything', LISTS);
    put('runs/data/1.summary.json', {
      anonymize: false,
      personalFieldsCopied: { Account: ['Name'] },
    });
    mkdirSync(dirname(fileOf('templates/data.2.json')), { recursive: true });
    writeFileSync(fileOf('templates/data.2.json'), 'cut off part w');
    expect(
      copiedBy([run(1, { summary: 'runs/data/1.summary.json' }), run(2)], now),
    ).toBeUndefined();
    expect(fieldsCopiedByRuns([], undefined, fileOf)).toEqual({});
  });
});

describe('fieldsCopiedNote', () => {
  it('names the fields by object, the first few, and the line that clones them again', () => {
    const REPLACE = `${commandOf('env')} apply --org uat --replace data deletes`;
    const note = fieldsCopiedNote({ Account: ['Name', 'Website'], Contact: [] }, 'data', 'uat');
    expect(note).toContain(
      'copied these as the source holds them: Account: Name, Website; Contact: fields its ' +
        'template does not list.',
    );
    expect(note).toContain(REPLACE);

    const long = (n: number): string => `${'Long_name_of_a_custom_field_'.repeat(2)}${n}__c`;
    const many = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [long(i), Array.from({ length: 30 }, (_, j) => long(j))]),
    );
    const cut = fieldsCopiedNote(many, 'data', 'uat');
    expect(cut).toContain('and 26 more');
    expect(cut).toContain('; and 4 more objects');
    expect(cut).toContain(REPLACE);
    // A plan holds no longer a note.
    expect(cut.length).toBeLessThan(2_000);
  });
});
