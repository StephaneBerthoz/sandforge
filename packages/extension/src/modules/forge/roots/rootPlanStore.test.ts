import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { rootsSha256 } from '../stages/QueryRoots.js';
import {
  ROOT_PLAN_MAX_AGE_MS,
  RootPlanError,
  RootPlanSweepError,
  dryRunRootPlanPathOf,
  keepRootPlan,
  lastDryRunRootPlan,
  openRootPlan,
  rootPlanKeptUnder,
  rootsDirOf,
  sweepRootPlans,
  type RootPlanToKeep,
} from './rootPlanStore.js';

const id = (n: number): string => `001S${String(n).padStart(11, '0')}AAA`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function storage(): string {
  const dir = mkdtempSync(join(tmpdir(), 'root-plans-'));
  dirs.push(dir);
  return dir;
}

const NOW = new Date('2026-11-14T12:00:00.000Z');

function toKeep(over: Partial<RootPlanToKeep> = {}): RootPlanToKeep {
  return {
    sourceOrgId: 'src',
    fingerprint: 'a'.repeat(64),
    objectApiName: 'Account',
    query: { where: "Industry = 'Energy'", orderBy: 'CreatedDate DESC', limit: 50 },
    from: 'query',
    readAt: NOW.toISOString(),
    ids: [id(3), id(1), id(2), id(1)],
    ...over,
  };
}

describe('the roots a dry run keeps', () => {
  it('are kept sorted, each once, with the SHA-256 of their ids, and read back as kept', async () => {
    const file = dryRunRootPlanPathOf(storage(), 'a'.repeat(64));
    const kept = await keepRootPlan(file, toKeep());
    expect(kept.ids).toEqual([id(1), id(2), id(3)]);
    expect(kept.sha256).toBe(rootsSha256([id(1), id(2), id(3)]));
    expect(await openRootPlan(file)).toEqual(kept);
  });

  it('say which org they were read of, beside the alias it was named by', async () => {
    const file = dryRunRootPlanPathOf(storage(), 'a'.repeat(64));
    await keepRootPlan(file, toKeep({ sourceOrganizationId: '00D000000000001AAA' }));
    expect(await openRootPlan(file)).toMatchObject({
      sourceOrgId: 'src',
      sourceOrganizationId: '00D000000000001AAA',
    });
  });

  it('are their owner’s alone, in a folder of their own', async () => {
    const root = storage();
    const file = dryRunRootPlanPathOf(root, 'a'.repeat(64));
    await keepRootPlan(file, toKeep());
    if (process.platform === 'win32') return;
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(rootsDirOf(root)).mode & 0o777).toBe(0o700);
  });

  it('are refused gone when not there, and changed when their ids no longer give their SHA-256', async () => {
    const file = join(storage(), 'roots.json');
    await expect(openRootPlan(file)).rejects.toMatchObject({ fault: 'gone' });
    await keepRootPlan(file, toKeep());
    const plan = JSON.parse(readFileSync(file, 'utf8')) as { ids: string[] };
    plan.ids.push(id(9));
    writeFileSync(file, JSON.stringify(plan));
    await expect(openRootPlan(file)).rejects.toBeInstanceOf(RootPlanError);
    await expect(openRootPlan(file)).rejects.toMatchObject({ fault: 'changed' });
    writeFileSync(file, '{ not json');
    await expect(openRootPlan(file)).rejects.toMatchObject({ fault: 'changed' });
  });

  it('refuse to keep what is not an id', async () => {
    await expect(
      keepRootPlan(join(storage(), 'roots.json'), toKeep({ ids: ["001' OR Name != '"] })),
    ).rejects.toThrow();
  });

  it('are taken up by the run after their dry run within a day, and said too old past it', async () => {
    const root = storage();
    const fingerprint = 'b'.repeat(64);
    expect(await lastDryRunRootPlan(root, fingerprint, NOW)).toBeUndefined();
    await keepRootPlan(dryRunRootPlanPathOf(root, fingerprint), toKeep({ fingerprint }));
    expect(await lastDryRunRootPlan(root, fingerprint, NOW)).toMatchObject({ fingerprint });
    const later = new Date(NOW.getTime() + ROOT_PLAN_MAX_AGE_MS);
    expect(await lastDryRunRootPlan(root, fingerprint, later)).toBe('tooOld');
  });

  it('are taken up under the first of a run’s fingerprints that holds any, one that no longer reads passed over', async () => {
    const dir = storage();
    const [now, before] = ['a'.repeat(64), 'b'.repeat(64)];
    expect(await rootPlanKeptUnder(dir, [now, before])).toBeUndefined();

    await keepRootPlan(dryRunRootPlanPathOf(dir, before), toKeep({ fingerprint: before }));
    expect((await rootPlanKeptUnder(dir, [now, before]))?.fingerprint).toBe(before);

    await keepRootPlan(dryRunRootPlanPathOf(dir, now), toKeep());
    expect((await rootPlanKeptUnder(dir, [now, before]))?.fingerprint).toBe(now);

    writeFileSync(dryRunRootPlanPathOf(dir, now), '{}');
    expect((await rootPlanKeptUnder(dir, [now, before]))?.fingerprint).toBe(before);
  });

  it('name no file by what is no fingerprint', () => {
    expect(() => dryRunRootPlanPathOf(storage(), '../x')).toThrow(RootPlanError);
  });

  it('are swept a day after they were read, a half-written file by its date', async () => {
    const root = storage();
    await keepRootPlan(dryRunRootPlanPathOf(root, 'c'.repeat(64)), toKeep());
    await keepRootPlan(
      dryRunRootPlanPathOf(root, 'd'.repeat(64)),
      toKeep({ readAt: new Date(NOW.getTime() - ROOT_PLAN_MAX_AGE_MS).toISOString() }),
    );
    const half = join(rootsDirOf(root), 'x.json.1-ab.tmp');
    writeFileSync(half, '{');
    const old = new Date(NOW.getTime() - 2 * ROOT_PLAN_MAX_AGE_MS);
    utimesSync(half, old, old);
    expect(await sweepRootPlans(root, NOW)).toBe(2);
    expect(await lastDryRunRootPlan(root, 'c'.repeat(64), NOW)).toMatchObject({
      objectApiName: 'Account',
    });
    expect(await sweepRootPlans(storage(), NOW)).toBe(0);
  });

  it.skipIf(process.platform === 'win32')(
    'are swept past an entry the sweep cannot date, which it names once the others are gone',
    async () => {
      const root = storage();
      const dayAgo = new Date(NOW.getTime() - ROOT_PLAN_MAX_AGE_MS).toISOString();
      for (const fingerprint of ['e'.repeat(64), 'f'.repeat(64)]) {
        await keepRootPlan(
          dryRunRootPlanPathOf(root, fingerprint),
          toKeep({ fingerprint, readAt: dayAgo }),
        );
      }
      // A link to itself: neither read nor dated.
      symlinkSync('loop.json', join(rootsDirOf(root), 'loop.json'));

      const failed = await sweepRootPlans(root, NOW).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(failed).toBeInstanceOf(RootPlanSweepError);
      const sweep = failed as RootPlanSweepError;
      expect(sweep.removed).toBe(2);
      expect(sweep.left).toEqual(['loop.json']);
      expect(sweep.message).toMatch(/^loop\.json: ELOOP/);
      expect(readdirSync(rootsDirOf(root))).toEqual(['loop.json']);
    },
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'are each tried when they cannot be removed, the sweep then naming those it left and why',
    async () => {
      const root = storage();
      const dayAgo = new Date(NOW.getTime() - ROOT_PLAN_MAX_AGE_MS).toISOString();
      for (const fingerprint of ['e'.repeat(64), 'f'.repeat(64)]) {
        await keepRootPlan(
          dryRunRootPlanPathOf(root, fingerprint),
          toKeep({ fingerprint, readAt: dayAgo }),
        );
      }
      await keepRootPlan(dryRunRootPlanPathOf(root, 'g'.repeat(64)), toKeep());
      // Its files cannot be unlinked: as a folder another user's run made.
      chmodSync(rootsDirOf(root), 0o500);
      try {
        const failed = await sweepRootPlans(root, NOW).then(
          () => undefined,
          (error: unknown) => error,
        );

        expect(failed).toBeInstanceOf(RootPlanSweepError);
        const sweep = failed as RootPlanSweepError;
        expect(sweep.removed).toBe(0);
        expect([...sweep.left].sort()).toEqual([
          `${'e'.repeat(64)}.json`,
          `${'f'.repeat(64)}.json`,
        ]);
        expect(sweep.message).toMatch(/EACCES/);
      } finally {
        chmodSync(rootsDirOf(root), 0o700);
      }
      expect(readdirSync(rootsDirOf(root))).toHaveLength(3);
    },
  );

  it('tell of each plan swept the setup it was kept for, how many roots it held and when they were read', async () => {
    const root = storage();
    const readAt = new Date(NOW.getTime() - ROOT_PLAN_MAX_AGE_MS).toISOString();
    await keepRootPlan(dryRunRootPlanPathOf(root, 'c'.repeat(64)), toKeep());
    await keepRootPlan(dryRunRootPlanPathOf(root, 'd'.repeat(64)), toKeep({ readAt }));
    const half = join(rootsDirOf(root), 'x.json.1-ab.tmp');
    writeFileSync(half, '{');
    const old = new Date(NOW.getTime() - 2 * ROOT_PLAN_MAX_AGE_MS);
    utimesSync(half, old, old);

    const swept: Array<[string, { roots: number; readAt: string }]> = [];
    expect(await sweepRootPlans(root, NOW, (setup, held) => swept.push([setup, held]))).toBe(2);

    // Its three ids, each once; the half-written file held no plan to tell of.
    expect(swept).toEqual([['d'.repeat(64), { roots: 3, readAt }]]);
  });
});
