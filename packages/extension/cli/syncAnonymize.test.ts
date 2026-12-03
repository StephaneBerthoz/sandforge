import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fingerprintOf } from '../src/modules/frozendataset/FrozenSalt.js';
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
      `anonymize: on, every personal field (--anonymize-everything); pseudonyms keyed by the ` +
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
      'anonymize: on, every personal field (--anonymize-everything); no salt given ' +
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
});
