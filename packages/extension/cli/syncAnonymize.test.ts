import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fingerprintOf } from '../src/modules/frozendataset/FrozenSalt.js';
import { SyncRunAnonymizer } from '../src/modules/sync/syncAnonymization.js';
import { targetWriteFieldsOf } from '../src/modules/sync/targetWriteFields.js';
import { typedWord } from './invocation.js';
import { readSyncSalt, syncAnonymizationJson, syncAnonymizeLine } from './syncAnonymize.js';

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
    expect(await readSyncSalt({}, undefined)).toEqual({});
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
    expect(syncAnonymizeLine('everything', { anonymize: false }, true, kept)).toBe(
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

describe('syncAnonymizationJson', () => {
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
      });
    }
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
    expect(syncAnonymizationJson('standard', false, anonymizer.report(true))).toEqual({
      anonymizationMode: 'standard',
      anonymized: false,
    });
  });
});
