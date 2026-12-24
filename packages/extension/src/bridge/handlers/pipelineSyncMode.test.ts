import { describe, expect, it } from 'vitest';
import type { SyncAnonymizationReport } from '@sandforge/shared';
import { syncFilesProblem, syncModeWords } from './pipelineSyncMode.js';

/*
 * What a Sync step refuses and says when the editor asks for everything: held
 * here to every shape of a configuration and a report; the steps' own tests
 * play them in a pipeline.
 */

const FILES = { maxFileSizeMB: 5, maxRunMB: 50 };
const REPORT: SyncAnonymizationReport = {
  fields: { Contact: ['LastName'] },
  saltFingerprint: '0123456789ab',
  saltSource: 'secretStorage',
};

describe('the files of a Sync step', () => {
  it('stop it in the mode everything alone, unless accepted, or its records are copied as they are', () => {
    const who = 'Sync step "Copy"';
    expect(syncFilesProblem(who, { files: FILES }, 'everything')).toMatch(
      /^Sync step "Copy" copies the files of its records, .* as sandforge\.anonymization\.mode asks: .* save the configuration\.$/,
    );
    expect(
      syncFilesProblem(who, { files: { ...FILES, acceptedAsIs: false } }, 'everything'),
    ).toBeDefined();
    expect(
      syncFilesProblem(who, { files: { ...FILES, acceptedAsIs: true } }, 'everything'),
    ).toBeUndefined();
    expect(syncFilesProblem(who, {}, 'everything')).toBeUndefined();
    expect(syncFilesProblem(who, { files: FILES, anonymize: false }, 'everything')).toBeUndefined();
    expect(syncFilesProblem(who, { files: FILES, anonymize: true }, 'standard')).toBeUndefined();
  });
});

describe('the mode a Sync step’s line says', () => {
  it('names every key left as the source holds it, one field or several of an object', () => {
    expect(
      syncModeWords({}, 'everything', {
        ...REPORT,
        matchedAsRead: { Contact: ['Email', 'Phone'], Lead: 'Email' },
        keysAsRead: { Contact: ['Tax_Id__c'] },
      }),
    ).toBe(
      '; personal data in the mode everything, as sandforge.anonymization.mode asks, but for ' +
        'the keys that go as the source holds them (Contact.Email, Contact.Phone, Lead.Email, ' +
        'Contact.Tax_Id__c)',
    );
  });

  it('says nothing in the mode standard, nor of a run that reports nothing anonymized', () => {
    expect(syncModeWords({ anonymize: true }, 'standard', REPORT)).toBe('');
    expect(syncModeWords({ anonymize: false }, 'standard', undefined)).toBe('');
    expect(syncModeWords({}, 'everything', undefined)).toBe('');
    expect(syncModeWords({ anonymize: false }, 'everything', undefined)).toContain(
      'its configuration says anonymize: false',
    );
  });
});
