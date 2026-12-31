/**
 * The salt a command line that anonymizes keeps on this machine when it is
 * given none, as VS Code keeps the one of its extractions.
 *
 * A Sync given neither `SANDFORGE_FROZEN_SALT` nor `--salt-file` drew one for
 * its run alone. A run stopped after the contacts, and the next one that wrote
 * the rest, gave one person two names: the case and its contact no longer
 * answered each other. A pipeline drew one a run as well.
 *
 * It goes in `keys/` of the folder the commands keep their journals in, a
 * folder and a file their owner alone opens, never in the `--store` a project
 * may commit: whoever holds it and the target could try values until one gives
 * what was written. Delete the file, and the next run draws another.
 *
 * None is kept on a CI runner, whose job caches that folder for the next one,
 * where every workflow that reads the cache would read it: the salt is given
 * there from a secret of the job, or each run draws its own.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { onCiRunner } from '../src/core/common/onCiRunner.js';
import { makeOwnerOnlyDirSync, OWNER_ONLY_FILE_MODE } from '../src/core/storage/ownerOnlyFiles.js';
import { MissingSaltError } from '../src/modules/frozendataset/DeterministicPseudonymizer.js';
import {
  FROZEN_SALT_SECRET_KEY,
  commandLineSaltKeeper,
  newFrozenSalt,
  saltProblem,
  type FrozenSaltKeeper,
} from '../src/modules/frozendataset/FrozenSalt.js';
import { journalDirOf } from './journalDir.js';

/** Where the salt of the runs given none is kept. */
export function keptSaltPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(journalDirOf(env), 'keys', 'salt.key');
}

/** The salt kept here; undefined where none that reads as one is. */
export function keptSalt(env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    const salt = readFileSync(keptSaltPath(env), 'utf8').trim();
    return saltProblem(salt) === undefined ? salt : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The salt kept here from now on: the one there, or a new one. Undefined where
 * the disk keeps none, and on a CI runner: a run then draws its own.
 *
 * @param drawn - The new one.
 */
export function saltKeptFromNowOn(
  env: NodeJS.ProcessEnv = process.env,
  drawn: string = newFrozenSalt(),
): string | undefined {
  const there = keptSalt(env);
  if (there !== undefined || onCiRunner(env)) return there;
  const file = keptSaltPath(env);
  try {
    makeOwnerOnlyDirSync(dirname(file));
    // Not over one another command line kept meanwhile, whose runs draw with it.
    writeFileSync(file, `${drawn}\n`, { mode: OWNER_ONLY_FILE_MODE, flag: 'wx' });
  } catch {
    // Read back below: another's, or none.
  }
  return keptSalt(env);
}

/**
 * The keeper of a command line that anonymizes: the salt it is given
 * (`commandLineSaltKeeper`), else the one kept here, made by the first run
 * that writes.
 *
 * @param keeps - Whether the run may keep one: a dry run makes none.
 */
export function keepingSaltKeeper(
  env: NodeJS.ProcessEnv,
  saltFile: string | undefined,
  keeps: boolean,
): FrozenSaltKeeper {
  const given = commandLineSaltKeeper(env, saltFile);
  return {
    read: async () => {
      const known = await given.read();
      if (known !== undefined || saltFile !== undefined) return known;
      const salt = keptSalt(env);
      return salt === undefined ? undefined : { salt, source: 'machine' };
    },
    forExtraction: async () => {
      const known = await given.read();
      if (known) return known;
      const salt = keeps ? saltKeptFromNowOn(env) : keptSalt(env);
      if (salt === undefined) throw new MissingSaltError();
      return { salt, source: 'machine' };
    },
  };
}

/** What `SecretVault` puts before the key of a secret. */
const VAULT_PREFIX = 'sandforge.';

/**
 * The salt as the secret storage of a command line keeps it: the one kept
 * here, or, for one the host stores, the one kept from now on. Undefined for
 * every other secret, none of which goes to the disk.
 *
 * @param key - The key of the secret, as `SecretVault` names it.
 */
export function saltSecretKept(key: string, stored?: string): string | undefined {
  if (key !== `${VAULT_PREFIX}${FROZEN_SALT_SECRET_KEY}`) return undefined;
  return stored === undefined ? keptSalt() : saltKeptFromNowOn(process.env, stored);
}
