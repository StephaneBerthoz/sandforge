import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fingerprintOf } from '../src/modules/frozendataset/FrozenSalt.js';
import { SyncRunAnonymizer } from '../src/modules/sync/syncAnonymization.js';
import { targetWriteFieldsOf } from '../src/modules/sync/targetWriteFields.js';
import { commandOf, typedWord } from './invocation.js';
import { parseArgs as parseCloneArgs } from './sandforge-clone.js';
import {
  anonymizedCopyArgs,
  copiedAsHeldLine,
  readSyncSalt,
  syncAnonymizationJson,
  syncAnonymizeLine,
  syncCopiedAsHeldLines,
} from './syncAnonymize.js';

const SALT = 'a-team-salt-of-sixteen-characters';

describe('readSyncSalt', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sync-salt-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the salt from the variable first, then from the file given', async () => {
    const file = join(dir, 'team.salt');
    writeFileSync(file, `  ${SALT}\n`);

    expect(await readSyncSalt({ SANDFORGE_FROZEN_SALT: 'from-the-environment-0' }, file)).toEqual({
      salt: { salt: 'from-the-environment-0', source: 'environment' },
    });
    expect(await readSyncSalt({}, file)).toEqual({ salt: { salt: SALT, source: 'file' } });
    expect(await readSyncSalt({ SANDFORGE_JOURNAL_DIR: dir }, undefined)).toEqual({});
  });

  it('keeps the one it draws on this machine for the next runs, a dry run aside, and none where the disk keeps none', async () => {
    const env = { SANDFORGE_JOURNAL_DIR: join(dir, 'journals') };
    expect(await readSyncSalt(env, undefined)).toEqual({});
    expect(existsSync(join(dir, 'journals'))).toBe(false);

    const drawn = await readSyncSalt(env, undefined, true);
    expect(drawn).toEqual({ salt: { salt: expect.stringMatching(/^.{40,}$/), source: 'machine' } });
    expect(await readSyncSalt(env, undefined, true)).toEqual(drawn);
    expect(await readSyncSalt(env, undefined)).toEqual(drawn);

    // A file where the folder goes: the run draws its own, as it says.
    const closed = join(dir, 'closed');
    writeFileSync(closed, '');
    expect(await readSyncSalt({ SANDFORGE_JOURNAL_DIR: closed }, undefined, true)).toEqual({});
  });

  it('refuses a file it cannot read, or that holds no salt or too short a one, before any org is reached', async () => {
    const missing = join(dir, 'missing.salt');
    const empty = join(dir, 'empty.salt');
    const short = join(dir, 'short.salt');
    writeFileSync(empty, '\n');
    writeFileSync(short, 'short');

    const unread = await readSyncSalt({}, missing);
    expect(unread).toMatchObject({
      refused: expect.stringMatching(
        new RegExp(
          `^--salt-file ${typedWord(missing).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: the salt could not be read`,
        ),
      ),
    });
    expect(await readSyncSalt({}, empty)).toEqual({
      refused: `--salt-file ${typedWord(empty)} holds no salt. Nothing was read or written.`,
    });
    expect(await readSyncSalt({}, short)).toEqual({
      refused:
        'A salt holds 16 characters at least; this one holds 5. Nothing was read or written.',
    });
  });
});

describe('syncAnonymizeLine', () => {
  const kept = { salt: SALT, source: 'file' as const };

  it('says nothing of a standard run its configuration leaves as it is', () => {
    expect(syncAnonymizeLine('standard', {}, false, undefined)).toBeUndefined();
  });

  it('says why the run anonymizes, and the salt its pseudonyms are keyed by', () => {
    expect(syncAnonymizeLine('everything', {}, true, kept)).toBe(
      `anonymize: on, the personal fields SandForge recognizes (--anonymize-everything); pseudonyms keyed by the ` +
        `salt ${fingerprintOf(SALT)} (--salt-file)`,
    );
    expect(syncAnonymizeLine('everything', {}, false, kept)).toContain(
      '(SANDFORGE_ANONYMIZATION=everything)',
    );
    expect(syncAnonymizeLine('standard', { anonymize: true }, false, kept)).toContain(
      '(the configuration says anonymize: true)',
    );
  });

  it('says a run with no salt draws its own, and a configuration that turns it off', () => {
    expect(syncAnonymizeLine('everything', {}, true, undefined)).toBe(
      'anonymize: on, the personal fields SandForge recognizes (--anonymize-everything); no salt given ' +
        '(SANDFORGE_FROZEN_SALT or --salt-file): pseudonyms drawn for this run alone: the next ' +
        'run gives the same values other pseudonyms',
    );
    vi.stubEnv('CI', 'true');
    for (const dryRun of [true, false]) {
      expect(syncAnonymizeLine('everything', {}, true, undefined, dryRun)).toMatch(
        /: pseudonyms drawn for this run alone: .+\. A CI runner keeps none: to have every run give the same ones, keep a salt in a secret of the job and give it as SANDFORGE_FROZEN_SALT$/,
      );
    }
    vi.unstubAllEnvs();
    const kept = join('keys', 'salt.key');
    expect(syncAnonymizeLine('everything', {}, true, undefined, true)).toMatch(
      /: the run draws one and keeps it on this machine \(.+\), so that the next runs give the same values the same pseudonyms$/,
    );
    const machine = { salt: SALT, source: 'machine' as const };
    const said = syncAnonymizeLine('everything', {}, true, machine);
    expect(said).toContain(`salt ${fingerprintOf(SALT)} (kept on this machine, `);
    expect(said).toContain(kept);
    expect(syncAnonymizeLine('everything', { anonymize: false }, true, machine)).toBe(
      'anonymize: off, as the configuration says (anonymize: false)',
    );
  });

  it('says the files go as the source holds them, accepted so, rather than letting the records suggest they are covered', () => {
    const files = { maxFileSizeMB: 10, maxRunMB: 100, acceptedAsIs: true };
    expect(syncAnonymizeLine('everything', { files }, true, kept)).toMatch(
      /; the files of the records copied as the source holds them, content and name \(accepted as they are\)$/,
    );
    expect(syncAnonymizeLine('everything', {}, true, kept)).not.toContain('files');
  });
});

describe('copiedAsHeldLine', () => {
  const run = { anonymizationMode: 'everything' as const, source: 'SRC', target: 'TGT' };

  it('says nothing of a standard run', () => {
    expect(
      copiedAsHeldLine({ ...run, anonymizationMode: 'standard' }, [{ objectApiName: 'Account' }]),
    ).toBeUndefined();
  });

  it('says nothing of a run that anonymizes, which copies no personal data as held', () => {
    expect(copiedAsHeldLine(run, [{ objectApiName: 'Account' }], true)).toBeUndefined();
  });

  it('names the configuration that keeps the personal data as held in the mode everything', () => {
    expect(copiedAsHeldLine(run, [{ objectApiName: 'Account' }], false)).toMatch(
      /^anonymize everything: the configuration says anonymize: false, and Sync copies the personal data as SRC holds it/,
    );
  });

  it('gives a clone command with the run’s orgs, its objects and its filters, and that a filter lacks its values', () => {
    const said = copiedAsHeldLine(run, [
      { objectApiName: 'Account', where: "Industry = 'Tech'" },
      { objectApiName: 'Contact' },
    ]);

    // Said of every run, the line stays in the log of a job: whom a filter
    // names is typed again.
    expect(said).toContain(
      `A copy that anonymizes: ${commandOf('clone')} --source SRC --target TGT ` +
        `--object Account --where ${typedWord("Industry = '…'")} --object Contact ` +
        '--anonymize-everything, with its own values in the place of …;',
    );
    expect(said).not.toContain('Tech');
    // With none to hide, it runs as it stands.
    expect(copiedAsHeldLine(run, [{ objectApiName: 'Contact', where: 'Email != null' }])).toContain(
      `--object Contact --where ${typedWord('Email != null')} --anonymize-everything;`,
    );
    expect(said).toContain(
      `or mask the target afterwards: ${commandOf('dataops')} anonymize --org TGT ` +
        '--anonymize-everything.',
    );
  });

  it('gives a line the clone reads as a copy of those tables, every personal field anonymized', () => {
    const cloned = parseCloneArgs([
      'node',
      'sandforge-clone.ts',
      ...anonymizedCopyArgs(run, [
        { objectApiName: 'Account', where: "Industry = 'Tech'" },
        { objectApiName: 'Contact' },
      ]),
    ]);
    expect(cloned).toMatchObject({
      source: 'SRC',
      target: 'TGT',
      anonymize: true,
      anonymizationMode: 'everything',
    });
    expect(cloned.tables?.map((t) => t.objectApiName)).toEqual(['Account', 'Contact']);
  });

  it('quotes an alias the shell would split', () => {
    const said = copiedAsHeldLine({ ...run, source: 'my org' }, [{ objectApiName: 'Lead' }]);
    expect(said).toContain(`--source ${typedWord('my org')} --target TGT --object Lead`);
  });
});

describe('syncCopiedAsHeldLines', () => {
  it('counts the personal fields a run copies as they are, by object, and says what replaces them', () => {
    const copied = { fields: { Account: ['Name'], Contact: ['Birthdate', 'LastName'] } };
    expect(syncCopiedAsHeldLines(copied, 'SRC', {})).toEqual([
      'copies as SRC holds them 3 field(s) of 2 object(s) it recognizes as personal: Contact 2, ' +
        'Account 1 (--json names each); --anonymize-everything replaces them, but for those the ' +
        'write matches on and those the target holds unique',
    ]);
    // The flag does not change a configuration that says otherwise.
    expect(syncCopiedAsHeldLines(copied, 'SRC', { anonymize: false })[0]).toMatch(
      /; the configuration says anonymize: false$/,
    );
  });

  it('says what it could not read, and nothing of a run that anonymizes or copies none', () => {
    expect(
      syncCopiedAsHeldLines(
        { fields: {}, classificationUnread: ['Contact'], undescribed: ['Asset'] },
        'SRC',
        {},
      ),
    ).toEqual([
      'SRC did not say how it classifies the fields of Contact in Setup: a field it alone ' +
        'classifies as personal is copied and not counted',
      'Asset: not described by both orgs, so none of its fields was looked at',
    ]);
    expect(syncCopiedAsHeldLines({ fields: {} }, 'SRC', {})).toEqual([]);
    expect(syncCopiedAsHeldLines(undefined, 'SRC', {})).toEqual([]);
  });
});

describe('syncAnonymizationJson', () => {
  it('names the personal fields a run that does not anonymize copies, and what it could not read', () => {
    expect(
      syncAnonymizationJson('standard', false, undefined, {
        fields: { Contact: ['LastName'] },
        classificationUnread: ['Contact'],
      }),
    ).toEqual({
      anonymizationMode: 'standard',
      anonymized: false,
      personalFieldsCopied: { Contact: ['LastName'] },
      classificationUnread: ['Contact'],
    });
  });

  it('says the mode, whether the run anonymizes, and the fields per object once read', () => {
    const report = {
      fields: { Contact: ['Email', 'LastName'] },
      saltFingerprint: 'a1b2c3d4e5f6',
      saltSource: 'run' as const,
    };
    expect(syncAnonymizationJson('everything', true, report)).toEqual({
      anonymizationMode: 'everything',
      anonymized: true,
      anonymizedFields: { Contact: ['Email', 'LastName'] },
    });
    expect(syncAnonymizationJson('everything', true)).toEqual({
      anonymizationMode: 'everything',
      anonymized: true,
    });
    expect(syncAnonymizationJson('standard', false, report)).toEqual({
      anonymizationMode: 'standard',
      anonymized: false,
    });
  });

  it('names the short texts the run reads per object beside the fields it anonymizes, in a run as in a dry run', async () => {
    // The head of the summary named the fields alone, while `result.anonymization`
    // named the short texts too: a pipeline reading the head missed them.
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Ext_Email__c', type: 'email', createable: true, length: 80 },
        { name: 'LastName', type: 'string', createable: true, length: 80 },
        { name: 'Reference__c', type: 'string', createable: true, length: 255 },
        { name: 'Title', type: 'string', createable: true, length: 128 },
      ],
    });
    const contact = {
      objectApiName: 'Contact',
      operation: 'upsert' as const,
      externalIdField: 'Ext_Email__c',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 0,
    };
    const anonymizer = await SyncRunAnonymizer.begin(
      { mode: 'everything', salt: async () => ({ salt: SALT, source: 'file' }) },
      ['Contact'],
    );
    anonymizer.anonymize(contact, target, 'Ext_Email__c', [
      { Ext_Email__c: 'a@b.test', LastName: 'Martinez', Reference__c: 'Order 5521', Title: 'CFO' },
    ]);

    for (const report of [anonymizer.report(true), anonymizer.report(false)]) {
      expect(syncAnonymizationJson('everything', true, report)).toEqual({
        anonymizationMode: 'everything',
        anonymized: true,
        anonymizedFields: { Contact: ['LastName'] },
        shortTexts: { Contact: ['Reference__c', 'Title'] },
        // The email it matches on, written as read.
        keysAsRead: { Contact: ['Ext_Email__c'] },
      });
    }
    // The fields it left as read that are personal or hold personal data, as a clone names them.
    expect(
      syncAnonymizationJson('everything', true, {
        ...anonymizer.report(true),
        matchedAsRead: { Opportunity: 'Name' },
        keysAsRead: { Contact: ['Badge__c'] },
      }),
    ).toMatchObject({ keysAsRead: { Opportunity: ['Name'], Contact: ['Badge__c'] } });
    // And how many names of its other records it read them for, counted.
    const namesInTexts = { people: 3, companies: 1, requests: 4 };
    expect(
      syncAnonymizationJson('everything', true, { ...anonymizer.report(true), namesInTexts }),
    ).toMatchObject({ namesInTexts });
    // A run that read no short text names none, and one that does not anonymize nothing.
    expect(
      syncAnonymizationJson('everything', true, {
        fields: { Contact: ['LastName'] },
        saltFingerprint: 'a1b2c3d4e5f6',
        saltSource: 'run',
      }),
    ).not.toHaveProperty('shortTexts');
    expect(
      syncAnonymizationJson('standard', false, {
        ...anonymizer.report(true),
        matchedAsRead: { Opportunity: 'Name' },
      }),
    ).toEqual({
      anonymizationMode: 'standard',
      anonymized: false,
    });
  });
});
