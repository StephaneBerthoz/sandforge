import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ConfigStore } from '../src/core/storage/ConfigStore.js';
import { MaskingCheckpointStore } from '../src/modules/dataops/MaskingCheckpointStore.js';
import { RUN_FORGOTTEN } from '../src/modules/dataops/restoredRuns.js';
import { openMasking } from '../src/test/openMasking.js';
import { fileConfigStore } from './fileConfigStore.js';
import { maskingsOfStore } from './maskingsOfStore.js';

const ORG_ID = '00D000000000001AAA';
const OTHER_ORG_ID = '00D000000000002AAA';
const FINGERPRINT = 'a'.repeat(64);
const AT = '2026-01-01T00:00:00.000Z';

const contact = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

describe('the maskings sandforge dataops left stopped, told by another command', () => {
  let storeDir: string;
  let config: ConfigStore;
  let said: string[];

  beforeEach(() => {
    storeDir = join(mkdtempSync(join(tmpdir(), 'sandforge-maskings-of-store-')), 'backups');
    mkdirSync(storeDir);
    config = fileConfigStore(join(storeDir, 'snapshots.json'));
    said = [];
  });

  afterEach(() => {
    rmSync(join(storeDir, '..'), { recursive: true, force: true });
  });

  const told = (alias = 'DEV') =>
    maskingsOfStore({ alias, organizationId: ORG_ID }, (line) => said.push(line), storeDir);

  /** Keep where a run of whole objects under `orgId` stopped, done with the contacts. */
  function stopped(orgId: string): () => boolean {
    const checkpoints = new MaskingCheckpointStore(config);
    checkpoints.save({
      id: 'run-1',
      orgId,
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      savedAt: AT,
      objects: [{ objectApiName: 'Contact', done: true, refused: [] }],
    });
    return () => checkpoints.load(orgId, 'tpl-1', FINGERPRINT) !== undefined;
  }

  const set = (orgId: string, setId: string, organizationId?: string) =>
    openMasking(config, storeDir, {
      orgId,
      setId,
      ...(organizationId !== undefined ? { organizationId } : {}),
      objectApiName: 'Contact',
      field: 'Email',
      lastId: contact(9),
      lastActivityAt: AT,
    });

  it('are those of the alias, of the Organization Id, and of another alias of the same org, never those of the org the alias named before', async () => {
    const byAlias = set('DEV', 'set-alias');
    const byOther = set('DEV-OLD', 'set-other', ORG_ID.slice(0, 15));
    const refreshed = set('DEV', 'set-refreshed', OTHER_ORG_ID);
    const elsewhere = set('UAT', 'set-uat', OTHER_ORG_ID);
    // Its org is named by the snapshot taken with it alone.
    const place = stopped('DEV-SNAPSHOT');
    config.set(
      'backup:op-1',
      { operationId: 'op-1', orgId: 'DEV-SNAPSHOT', organizationId: ORG_ID },
      'backups',
    );

    const maskings = told();
    await maskings?.before('Contact', [{ id: contact(3), fields: ['Email'] }]);

    expect(await byAlias.listed()).toEqual([contact(3)]);
    expect(await byOther.listed()).toEqual([contact(3)]);
    expect(await refreshed.listed()).toEqual([]);
    expect(await elsewhere.listed()).toEqual([]);
    expect(place()).toBe(false);
    // Said in the command line's words, whatever is asked.
    const lines = maskings?.lines('page', false) ?? [];
    expect(lines).toContain(RUN_FORGOTTEN);
    expect(lines.join('\n')).toContain('sandforge dataops anonymize, run again as it was with');
    expect(lines.join('\n')).not.toContain('Masking tab');
    expect(said).toEqual([]);
  });

  it('are none, and nothing is made on the disk, where sandforge dataops never kept any', () => {
    const none = join(storeDir, 'none');

    expect(
      maskingsOfStore({ organizationId: ORG_ID }, (line) => said.push(line), none),
    ).toBeUndefined();
    expect(existsSync(none)).toBe(false);
    expect(said).toEqual([]);
  });

  it('are said not told when the store does not read, and what to do of one left there', () => {
    writeFileSync(join(storeDir, 'snapshots.json'), '{"backupSet:x": ');

    expect(told()).toBeUndefined();
    expect(said).toEqual([
      expect.stringMatching(
        /^The maskings kept in .+ could not be read .+: one left stopped there is not told .+ --abandon, and run it again\.$/,
      ),
    ]);
  });
});
