import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SecretVault } from '../src/core/storage/SecretVault.js';
import { MissingSaltError } from '../src/modules/frozendataset/DeterministicPseudonymizer.js';
import { secretStorageSaltKeeper } from '../src/modules/frozendataset/FrozenSalt.js';
import {
  keepingSaltKeeper,
  keptSalt,
  keptSaltPath,
  saltKeptFromNowOn,
  saltSecretKept,
} from './keptSalt.js';

const GIVEN = 'a-team-salt-of-sixteen-characters';

describe('the salt the command lines keep on this machine', () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-kept-salt-'));
    env = { SANDFORGE_JOURNAL_DIR: join(dir, 'journals') };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is drawn once, and given to every run after', () => {
    expect(keptSalt(env)).toBeUndefined();
    const salt = saltKeptFromNowOn(env);
    expect(salt).toMatch(/^[\w-]{40,}$/);
    expect(saltKeptFromNowOn(env)).toBe(salt);
    expect(keptSalt(env)).toBe(salt);
  });

  it.skipIf(process.platform === 'win32')('is read by its owner alone', () => {
    saltKeptFromNowOn(env);
    expect(statSync(keptSaltPath(env)).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(keptSaltPath(env))).mode & 0o777).toBe(0o700);
  });

  it('gives way to the salt the run is given, and is kept for no run that has one', async () => {
    const file = join(dir, 'team.salt');
    writeFileSync(file, GIVEN);
    expect(await keepingSaltKeeper(env, file, true).forExtraction()).toEqual({
      salt: GIVEN,
      source: 'file',
    });
    expect(
      await keepingSaltKeeper(
        { ...env, SANDFORGE_FROZEN_SALT: GIVEN },
        undefined,
        true,
      ).forExtraction(),
    ).toEqual({ salt: GIVEN, source: 'environment' });
    expect(keptSalt(env)).toBeUndefined();
  });

  it('is made by no dry run, which reads the one there', async () => {
    const dryRun = keepingSaltKeeper(env, undefined, false);
    await expect(dryRun.forExtraction()).rejects.toThrow(MissingSaltError);
    expect(await dryRun.read()).toBeUndefined();

    const kept = await keepingSaltKeeper(env, undefined, true).forExtraction();
    expect(kept.source).toBe('machine');
    expect(await dryRun.forExtraction()).toEqual(kept);
    expect(await dryRun.read()).toEqual(kept);
  });

  it.each([{ CI: 'true' }, { TF_BUILD: 'True' }, { JENKINS_URL: 'http://jenkins' }])(
    'is kept on no CI runner (%o), whose job caches the folder: a run draws its own',
    async (runner) => {
      const job = { ...env, ...runner };
      expect(saltKeptFromNowOn(job)).toBeUndefined();
      await expect(keepingSaltKeeper(job, undefined, true).forExtraction()).rejects.toThrow(
        MissingSaltError,
      );
      expect(existsSync(join(dir, 'journals'))).toBe(false);
      // The one a secret of the job gives is read all the same.
      expect(
        await keepingSaltKeeper(
          { ...job, SANDFORGE_FROZEN_SALT: GIVEN },
          undefined,
          true,
        ).forExtraction(),
      ).toEqual({ salt: GIVEN, source: 'environment' });
    },
  );

  it('is not written over a file that reads as none: the run draws its own', async () => {
    saltKeptFromNowOn(env);
    writeFileSync(keptSaltPath(env), 'short');
    expect(saltKeptFromNowOn(env)).toBeUndefined();
    expect(readFileSync(keptSaltPath(env), 'utf8')).toBe('short');
    await expect(keepingSaltKeeper(env, undefined, true).forExtraction()).rejects.toThrow(
      MissingSaltError,
    );
  });

  it('is the one the runs of a pipeline find in the secret storage of their host, and no other secret goes to the disk', async () => {
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journals'));
    vi.stubEnv('SANDFORGE_FROZEN_SALT', '');
    const hostOf = (): SecretVault => {
      const secrets = new Map<string, string>();
      return new SecretVault({
        get: async (key) => secrets.get(key) ?? saltSecretKept(key),
        store: async (key, value) => {
          secrets.set(key, saltSecretKept(key, value) ?? value);
        },
        delete: async (key) => void secrets.delete(key),
      });
    };
    const { salt } = await secretStorageSaltKeeper(hostOf()).forExtraction();
    expect(keptSalt()).toBe(salt);
    expect(await secretStorageSaltKeeper(hostOf()).forExtraction()).toMatchObject({ salt });

    await hostOf().storeSecret('org.token', 'kept-in-memory');
    expect(await hostOf().getSecret('org.token')).toBeUndefined();
  });
});
