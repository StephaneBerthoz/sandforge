import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import {
  contractCountsLoad,
  contractOfLoad,
  countingContractPath,
  readCountingContract,
  writeCountingContract,
  type CountingContract,
} from './CountingContract.js';

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

/** A contract of one account, written when `writtenAt` says, of the load `loadStartedAt` names. */
function contract(overrides: Partial<CountingContract> = {}): CountingContract {
  return {
    version: 1,
    orgId: '00D-target',
    datasetVersion: '1.0.0',
    writtenAt: '2026-09-24T10:05:01.000Z',
    objects: {
      Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
    },
    ...overrides,
  };
}

describe('the counting contract', () => {
  it('keeps the load it counts, as it reads back', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-contract-test-'));
    tmpDirs.push(dir);
    const guard = new SasPathGuard(repoRoot);

    const written = writeCountingContract(
      guard,
      dir,
      contract({ loadStartedAt: '2026-09-24T10:00:00.000Z' }),
    );

    expect(readCountingContract(guard, written).loadStartedAt).toBe('2026-09-24T10:00:00.000Z');
  });

  it('is kept per target org: a load into another org leaves the first one its contract', () => {
    // One contract per sas, the load into a second org replaced the first
    // org's, and a verification of that org's last load was refused.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-contract-test-'));
    tmpDirs.push(dir);
    const guard = new SasPathGuard(repoRoot);

    const intoA = writeCountingContract(
      guard,
      dir,
      contract({ orgId: 'org-a', loadStartedAt: '2026-09-24T10:00:00.000Z' }),
    );
    const intoB = writeCountingContract(
      guard,
      dir,
      contract({ orgId: 'org-b', loadStartedAt: '2026-09-24T11:00:00.000Z' }),
    );

    expect(intoA).toBe(countingContractPath(guard, dir, 'org-a'));
    expect(intoB).toBe(countingContractPath(guard, dir, 'org-b'));
    expect(intoA).not.toBe(intoB);
    expect(readCountingContract(guard, intoA)).toMatchObject({
      orgId: 'org-a',
      loadStartedAt: '2026-09-24T10:00:00.000Z',
    });
    expect(readCountingContract(guard, intoB).orgId).toBe('org-b');
  });

  it.skipIf(process.platform === 'win32')(
    'makes the sas and the contract their owner’s alone, and leaves a sas it is given with its mode',
    () => {
      const modeOf = (target: string): number => fs.statSync(target).mode & 0o777;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-contract-test-'));
      tmpDirs.push(dir);
      const guard = new SasPathGuard(repoRoot);
      const made = path.join(dir, 'sas');
      const given = path.join(dir, 'team-sas');
      fs.mkdirSync(given, { mode: 0o755 });
      fs.chmodSync(given, 0o755);

      const inMade = writeCountingContract(guard, made, contract());
      const inGiven = writeCountingContract(guard, given, contract());

      expect(modeOf(made)).toBe(0o700);
      expect(modeOf(inMade)).toBe(0o600);
      expect(modeOf(given)).toBe(0o755);
      expect(modeOf(inGiven)).toBe(0o600);
    },
  );

  it('refuses an org id that would name a file outside the sas', () => {
    const guard = new SasPathGuard(repoRoot);
    expect(() => countingContractPath(guard, os.tmpdir(), '../elsewhere')).toThrow(/Not an org id/);
  });

  describe('which load it counts', () => {
    const LAST_LOAD = {
      startedAt: '2026-09-24T10:00:00.000Z',
      endedAt: '2026-09-24T10:05:00.000Z',
    };

    it('counts the load that began when it says', () => {
      expect(
        contractCountsLoad(contract({ loadStartedAt: '2026-09-24T10:00:00.000Z' }), LAST_LOAD),
      ).toBe(true);
    });

    it('does not count a load that stopped after the one it counts', () => {
      // A cancelled load kept its mapping and wrote no contract: the one in
      // the sas is the load's before it.
      const stopped = {
        startedAt: '2026-09-24T11:00:00.000Z',
        endedAt: '2026-09-24T11:02:00.000Z',
      };

      expect(
        contractCountsLoad(contract({ loadStartedAt: '2026-09-24T10:00:00.000Z' }), stopped),
      ).toBe(false);
    });

    it('does not count a load whose mapping does not say when it began', () => {
      expect(
        contractCountsLoad(contract({ loadStartedAt: '2026-09-24T10:00:00.000Z' }), {
          endedAt: '2026-09-24T10:05:00.000Z',
        }),
      ).toBe(false);
    });

    describe('when written before contracts named their load', () => {
      it('counts the load whose mapping was written before it: the one that wrote it', () => {
        expect(contractCountsLoad(contract(), { endedAt: '2026-09-24T10:05:00.000Z' })).toBe(true);
      });

      it('does not count a load whose mapping was written after it', () => {
        expect(contractCountsLoad(contract(), { endedAt: '2026-09-24T11:02:00.000Z' })).toBe(false);
      });

      it('counts nothing it cannot date', () => {
        expect(
          contractCountsLoad(contract({ writtenAt: 'soon' }), {
            endedAt: '2026-09-24T10:05:00.000Z',
          }),
        ).toBe(false);
      });
    });
  });

  describe('of a load, among those of its sas', () => {
    const guard = new SasPathGuard(repoRoot);
    const FIRST = '2026-09-24T10:00:00.000Z';
    const SECOND = '2026-09-24T11:00:00.000Z';
    /** The load that began at `startedAt`, as the mapping names it. */
    const loadOf = (startedAt: string) => ({ startedAt, endedAt: '2026-09-24T12:00:00.000Z' });

    it('is the one named, or the one another Id of the org names, and none for a load that wrote none', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-contract-test-'));
      tmpDirs.push(dir);
      const ofThePage = writeCountingContract(
        guard,
        dir,
        contract({ orgId: 'org-registered', loadStartedAt: FIRST }),
      );
      const ofTheCommand = writeCountingContract(
        guard,
        dir,
        contract({ orgId: 'org-now', loadStartedAt: SECOND }),
      );
      // Of other orgs: written before contracts named their load, and cut short.
      writeCountingContract(
        guard,
        dir,
        contract({ orgId: 'org-old', writtenAt: '2026-09-25T10:00:00.000Z' }),
      );
      fs.writeFileSync(path.join(dir, 'counting-contract.org-broken.json'), '{"version":1,');

      expect(contractOfLoad(guard, ofThePage, loadOf(FIRST))).toBe(ofThePage);
      expect(contractOfLoad(guard, ofThePage, loadOf(SECOND))).toBe(ofTheCommand);
      expect(contractOfLoad(guard, ofTheCommand, loadOf(FIRST))).toBe(ofThePage);
      expect(contractOfLoad(guard, ofThePage, loadOf('2026-09-24T11:30:00.000Z'))).toBeUndefined();
    });
  });
});
