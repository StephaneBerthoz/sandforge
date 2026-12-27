import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** What the disk answers the next writes to the manifest, in their order: none, it writes. */
const disk = vi.hoisted(() => ({ refusals: [] as string[] }));

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    writeFileSync: (...args: Parameters<typeof real.writeFileSync>) => {
      const code = disk.refusals.length > 0 ? disk.refusals.shift() : undefined;
      if (code === undefined) return real.writeFileSync(...args);
      // A disk that fills up has emptied the file it was to write again.
      if (code === 'ENOSPC') real.writeFileSync(args[0], '');
      throw Object.assign(new Error(`${code}: the disk said no, open 'manifest.json'`), { code });
    },
  };
});

import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { writeCountingContract } from './CountingContract.js';
import { buildFrozenManifest, parseManifest, serializeManifest } from './manifest.js';
import { PostLoadVerifier, type PostLoadVerdict } from './PostLoadVerifier.js';

const guard = new SasPathGuard(findRepoRoot(process.cwd()));

describe('PostLoadVerifier — a manifest its verdict cannot be written into', () => {
  let sasDir: string;
  let manifestPath: string;
  let contractPath: string;
  let said: string[];

  beforeEach(() => {
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-verifier-manifest-'));
    said = [];
    contractPath = writeCountingContract(guard, sasDir, {
      version: 1,
      orgId: '00D-target',
      datasetVersion: '1.0.0',
      writtenAt: '2026-02-01T10:00:00.000Z',
      objects: {
        Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
      },
    });
    const at = '2026-01-15T00:00:00.000Z';
    manifestPath = path.join(sasDir, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      serializeManifest(
        buildFrozenManifest({
          version: '1.0.0',
          source: { orgId: '00D-source', decisionDate: at },
          saltFingerprint: 'abcdef012345',
          rulesVersion: '1.0.0',
          volumetry: { budgetMax: 2500, measured: { Account: 1 }, measuredAt: at },
          nonReidentification: { passed: true, checks: [], author: 'tester', checkedAt: at },
          author: 'tester',
        }),
      ),
      'utf8',
    );
  });

  afterEach(() => {
    disk.refusals = [];
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  function verify(): Promise<PostLoadVerdict> {
    return new PostLoadVerifier({
      orgAccess: { query: () => Promise.resolve([]), count: () => Promise.resolve(1) },
    }).verify({
      orgId: '00D-target',
      contractPath,
      manifestPath,
      sleep: () => Promise.resolve(),
      onProgress: (event) => said.push(event.message),
    });
  }

  it.each(['EACCES', 'EPERM', 'EROFS'])(
    'keeps the verdict it measured when the manifest is refused under %s, and says it is not in it',
    async (code) => {
      // Of a dataset in a folder that is read only, the whole verification
      // ended as an error, its counts made and lost.
      const before = fs.readFileSync(manifestPath, 'utf8');
      disk.refusals = [code];

      const verdict = await verify();

      expect(verdict.status).toBe('passed');
      expect(verdict.manifestPath).toBeUndefined();
      expect(verdict.manifestNotWritten).toBe(`${code}: the disk said no, open 'manifest.json'`);
      expect(said.at(-1)).toBe(
        'Post-load verification: passed (2 measurement(s)); the verdict could not be written ' +
          `into the manifest: ${code}: the disk said no, open 'manifest.json'`,
      );
      expect(fs.readFileSync(manifestPath, 'utf8')).toBe(before);
    },
  );

  it('puts back the manifest a full disk emptied as the verdict was written into it', async () => {
    const before = fs.readFileSync(manifestPath, 'utf8');
    disk.refusals = ['ENOSPC'];

    const verdict = await verify();

    expect(verdict.status).toBe('passed');
    expect(verdict.manifestPath).toBeUndefined();
    expect(verdict.manifestNotWritten).toContain('ENOSPC');
    expect(fs.readFileSync(manifestPath, 'utf8')).toBe(before);
  });

  it('still fails when the manifest could not be put back, or for another reason than the disk’s', async () => {
    // Emptied for good, the dataset no longer loads: no verdict hides that.
    disk.refusals = ['ENOSPC', 'ENOSPC'];
    await expect(verify()).rejects.toThrow('ENOSPC');

    disk.refusals = [];
    fs.writeFileSync(manifestPath, 'not a manifest', 'utf8');
    await expect(verify()).rejects.toThrow();
    manifestPath = path.join(process.cwd(), 'manifest.json');
    await expect(verify()).rejects.toThrow(/repository/i);
  });

  it('says where the verdict went once it is written, and nothing beside it', async () => {
    const verdict = await verify();

    expect(verdict.manifestPath).toBe(manifestPath);
    expect(verdict.manifestNotWritten).toBeUndefined();
    expect(said.at(-1)).toBe('Post-load verification: passed (2 measurement(s))');
    expect(
      parseManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8'))).controls.dryRunLoad?.status,
    ).toBe('passed');
  });
});
