import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';

/** Whether the next write of a file of the sas stops halfway, as a process killed during it. */
const cut = vi.hoisted(() => ({ armed: false }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    writeFile: vi.fn(async (file: unknown, data: unknown, options: unknown) => {
      if (!cut.armed || typeof data !== 'string') {
        return actual.writeFile(file as string, data as string, options as never);
      }
      cut.armed = false;
      await actual.writeFile(file as string, data.slice(0, data.length / 2), options as never);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }),
  };
});

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

describe('a mapping whose write is cut short', () => {
  it('stays as it was, the loads it recorded still read, and no half file left beside it', async () => {
    // Written over in place, half a mapping made every later read of the sas
    // fail, and the list of what earlier loads created was lost.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-mapping-cut-'));
    tmpDirs.push(dir);
    const store = () =>
      new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: '00D-target',
      });
    await store().persist(new Map([['Account-000001', '001000000000001AAA']]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
      startedAt: new Date('2026-12-01T10:00:00.000Z'),
    });

    cut.armed = true;
    await expect(
      store().persist(new Map([['Account-000002', '001000000000002AAA']]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000002'] }],
        startedAt: new Date('2026-12-02T10:00:00.000Z'),
      }),
    ).rejects.toThrow('ENOSPC');

    const loads = await store().recordedLoads();
    expect(loads.map((load) => [...load.mapping.keys()])).toEqual([['Account-000001']]);
    expect(fs.readdirSync(dir).filter((name) => name.includes('referenceid-mapping'))).toEqual([
      'referenceid-mapping.00D-target.json',
    ]);
  });
});
