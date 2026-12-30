/**
 * What the resets of an environment gave back, kept with its state: which
 * records, the date each had when the checkpoint was taken, and the date the
 * reset left on it (`src/modules/checkpoint/givenBack.ts`). A plan, a replace
 * or a destroy hands it to the removal of the environment's runs, which reads
 * those records as the apply left them: kept as changed since, a destroy that
 * followed a reset left in the org every record the reset had given back.
 *
 * It is kept beside the state rather than read from the rewind's journal,
 * which goes with the next rewind of the org, and a job's cache that keeps the
 * state keeps it too. One reset adds to what the ones before it gave back, and
 * a destroy that took everything back deletes the list.
 */

import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import * as z from 'zod';
import type { EnvState } from '@sandforge/shared';
import {
  GIVEN_BACK_FILE,
  GivenBack,
  givenBackOfRewind,
} from '../../src/modules/checkpoint/givenBack.js';
import { setFileAside } from '../../src/core/storage/unreadKept.js';
import { OrgCheckpointStore } from '../../src/modules/checkpoint/OrgCheckpointStore.js';
import type { RunOptions } from '../scriptRunner.js';
import { envCheckpointStoreOf } from './envCheckpoints.js';
import type { EnvStore } from './envState.js';

/** What the state's list is read and written with. */
interface GivenBackDeps {
  store: EnvStore;
  journalDir: string;
  locksDir: string;
}

/** The one thing this reads of the checkpoint script's answer: which rewind it was. */
const ranSchema = z.object({ rewindId: z.string() });

/**
 * Add what a reset gave back to what the environment's state keeps, from the
 * list the rewind left beside its journal. Nothing of a rewind that was
 * stopped, or that wrote nothing: it left no list. Taken up, it lists what it
 * gave back before the stop too.
 */
export async function keepWhatResetGaveBack(
  deps: GivenBackDeps,
  state: Pick<EnvState, 'env' | 'org'>,
  checkpoint: string,
  answer: unknown,
): Promise<void> {
  const ran = ranSchema.safeParse(answer);
  if (!ran.success) return;
  const { organizationId } = state.org;
  const folder = new OrgCheckpointStore({
    root: envCheckpointStoreOf(deps.journalDir),
    locksDir: deps.locksDir,
  }).folderOf(organizationId, checkpoint);
  const given = await GivenBack.read(givenBackOfRewind(folder, ran.data.rewindId));
  if (given === undefined) return;
  const file = await deps.store.prepareFile(organizationId, state.env, GIVEN_BACK_FILE);
  let before: GivenBack | undefined;
  try {
    before = await GivenBack.read(file);
  } catch {
    // Kept beside the one that takes its place: what it said is told by nothing else.
    await setFileAside(file);
  }
  const kept = before ?? new GivenBack();
  kept.add(given);
  await kept.write(file);
}

/**
 * What a removal of one of the environment's runs, or its preview, is run
 * with: the list of what its resets gave back, when one did.
 */
export function withWhatResetsGaveBack(
  store: Pick<EnvStore, 'fileOf'>,
  where: { organizationId: string; env: string },
): RunOptions {
  const givenBack = store.fileOf(where.organizationId, where.env, GIVEN_BACK_FILE);
  return existsSync(givenBack) ? { givenBack } : {};
}

/** Drop the list once nothing of the environment is left in the org: one it cannot delete says nothing of a later apply's records. */
export async function forgetWhatResetsGaveBack(
  store: Pick<EnvStore, 'fileOf'>,
  where: { organizationId: string; env: string },
): Promise<void> {
  const file = store.fileOf(where.organizationId, where.env, GIVEN_BACK_FILE);
  await rm(file, { force: true }).catch(() => undefined);
}
