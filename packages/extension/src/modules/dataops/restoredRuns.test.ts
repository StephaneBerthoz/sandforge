import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { MaskingCheckpointStore, type MaskingProgress } from './MaskingCheckpointStore.js';
import { MaskingJournals, maskingJournalFile } from './maskingWriteAhead.js';
import { forgetRunsPutBack } from './restoredRuns.js';

const FINGERPRINT = 'a'.repeat(64);

/** An id shaped as the org gives one, numbered. */
function idOf(n: number): string {
  return `003${String(n).padStart(12, '0')}`;
}

describe('a masking run that stopped, once its records are put back', () => {
  let folder: string;
  let config: ConfigStore;
  let checkpoints: MaskingCheckpointStore;
  let journals: MaskingJournals;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'sandforge-restored-runs-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    checkpoints = new MaskingCheckpointStore(config);
    journals = new MaskingJournals({
      backups: () => path.join(folder, 'backups'),
      checkpoints: () => checkpoints,
      log: () => undefined,
    });
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  /** Keep where a run of `templateId` stopped. */
  function stopped(
    templateId: string,
    objects: MaskingProgress[],
    over: { orgId?: string; setId?: string } = {},
  ): void {
    const { orgId = 'org-1', setId } = over;
    checkpoints.save({
      id: `run-of-${templateId}`,
      orgId,
      templateId,
      fingerprint: FINGERPRINT,
      savedAt: '2026-01-01T00:00:00.000Z',
      objects,
      ...(setId !== undefined ? { setId } : {}),
    });
  }

  function kept(templateId: string, orgId = 'org-1'): boolean {
    return checkpoints.load(orgId, templateId, FINGERPRINT) !== undefined;
  }

  it('forgets every template a run of which went through the object, whatever the case of its name', () => {
    stopped('tpl-1', [{ objectApiName: 'Contact', done: false, afterId: idOf(200), refused: [] }]);
    stopped('tpl-2', [{ objectApiName: 'Contact', done: true, refused: [] }]);

    expect(forgetRunsPutBack(checkpoints, journals, 'org-1', 'contact')).toBe(true);
    expect([kept('tpl-1'), kept('tpl-2')]).toEqual([false, false]);
  });

  it('keeps the place of a run that never reached the object, of a set of slices and of another org', () => {
    stopped('tpl-1', [
      { objectApiName: 'Contact', done: false, refused: [] },
      { objectApiName: 'Lead', done: true, refused: [] },
    ]);
    stopped('tpl-2', [{ objectApiName: 'Contact', done: false, afterId: idOf(9), refused: [] }], {
      setId: 'set-1',
    });
    stopped('tpl-3', [{ objectApiName: 'Contact', done: true, refused: [] }], { orgId: 'org-10' });

    expect(forgetRunsPutBack(checkpoints, journals, 'org-1', 'Contact')).toBe(false);
    expect([kept('tpl-1'), kept('tpl-2'), kept('tpl-3', 'org-10')]).toEqual([true, true, true]);
  });

  it('forgets a run killed outright too, whose place its journal alone holds', () => {
    const progress: MaskingProgress = { objectApiName: 'Contact', done: false, refused: [] };
    const run = { runId: 'run-1', orgId: 'org-1', templateId: 'tpl-1' };
    const dead = {
      checkpoints: () => checkpoints,
      backups: () => path.join(folder, 'backups'),
      log: () => undefined,
      self: { pid: 1, startedAt: '2020-01-01T00:00:00.000Z' },
    };
    const killed = new MaskingJournals(dead);
    const journal = killed.begin(
      { ...run, fingerprint: FINGERPRINT },
      () => ({ objects: [progress] }),
      { namesGiven: () => 'AAAA' },
    );
    killed.firstWrite(run, journal).before();
    journal?.sent(progress, [{ Id: idOf(1), Email: 'masked-1@example.invalid' }]);
    const file = maskingJournalFile(path.join(folder, 'masking-journal'), 'org-1', 'tpl-1');
    expect(existsSync(file)).toBe(true);

    const next = new MaskingJournals({
      ...dead,
      self: { pid: 2, startedAt: '2026-01-01T00:00:00.000Z' },
      checks: { isAlive: () => false },
    });
    expect(forgetRunsPutBack(checkpoints, next, 'org-1', 'Contact')).toBe(true);

    expect(existsSync(file)).toBe(false);
    expect(kept('tpl-1')).toBe(false);
    expect(next.reading('org-1', 'tpl-1').refusal).toBeUndefined();
  });
});
