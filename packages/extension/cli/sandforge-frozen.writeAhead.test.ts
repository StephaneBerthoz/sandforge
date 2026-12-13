import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SasReferenceIdMappingStore } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import {
  FROZEN_EARLIER_LOAD_OPEN,
  refuseOnEarlierLoadOpen,
} from '../src/modules/frozendataset/earlierLoadOpen.js';

/**
 * A Frozen load killed outright as one of its calls goes, in a process of its
 * own (`testing/frozenLoadKilled.ts`): the real loader, journal, adapter and
 * batch writer. Put in the journal's queue and left there, the line of the
 * call was still on its way to the disk as the call went; killed then, the
 * load left a call no journal named, whose records the next load wrote a
 * second time. A kill is no exception: it runs none of the `finally` that a
 * thrown error runs, and a test that throws proves nothing of it.
 */

/** The org the child's load writes to, as the sas names its files. */
const ORG = 'org-dev';

/** The folder of the command lines, the child's working folder inside the repository. */
const EXTENSION = resolve(__dirname, '..');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The child's load into a sas of its own, killed at its `n`-th call: how it ended, and the sas. */
function killedAt(n: number): Promise<{ code: number | null; sasDir: string; stderr: string }> {
  const sasDir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-killed-'));
  dirs.push(sasDir);
  return new Promise((done, failed) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(__dirname, 'testing', 'frozenLoadKilled.ts'), sasDir, String(n)],
      { cwd: EXTENSION, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.once('error', failed);
    child.once('close', (code) => done({ code, sasDir, stderr }));
  });
}

describe('a Frozen load killed as a call goes', () => {
  it.each([
    ['its first, before it named a record', 1, 'Account', 1, false],
    ['a later one, once its account answered', 2, 'Contact', 2, true],
  ])(
    'leaves its journal naming the call, %s, and the next load of the sas is refused for it',
    async (_name, n, objectApiName, rows, named) => {
      const { code, sasDir, stderr } = await killedAt(n);

      // Killed, not ended: no line of its own end, and no exit 0.
      expect(code).not.toBe(0);
      expect(stderr).not.toContain('Error');
      const store = new SasReferenceIdMappingStore(sasDir, { orgId: ORG });
      const [stopped, ...more] = await store.stoppedCalls();
      expect(more).toEqual([]);
      expect(stopped?.call).toMatchObject({ objectApiName, rows });
      expect(stopped?.loadedAt !== undefined).toBe(named);

      const refused: unknown = await refuseOnEarlierLoadOpen(store, 'TGT').catch(
        (err: unknown) => err,
      );
      expect(refused).toMatchObject({ code: FROZEN_EARLIER_LOAD_OPEN });
    },
    60_000,
  );
});
