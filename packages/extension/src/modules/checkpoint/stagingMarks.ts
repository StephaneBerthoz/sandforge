/**
 * Which sandboxes the editor marks Staging, kept on this machine for the
 * command line, whose deletes there then ask what the panel's do.
 *
 * The mark is set in the org's edit dialog, on the Organizations page, and lives in the editor's own
 * storage, which no command reads: Production Guard asked before every delete
 * of a sandbox so marked, and `sandforge checkpoint rewind` deleted there
 * without a word of it. The mark goes beside the org's checkpoints, in the
 * store the panel and the command line share:
 *
 * ```
 * <store>/<organizationId>/staging.json
 * ```
 *
 * It says whether the sandbox is marked, and since when: a mark taken off in
 * the editor is kept as taken off. A checkpoint taken in the panel says it
 * too, as of when it was taken (`CheckpointOrg.staging`), whatever machine
 * it was imported from: the later word of the two holds. An environment's
 * checkpoints are in a store of its own: the shared one is read beside it.
 */

import { randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import * as z from 'zod';
import type { CheckpointOrg, OrgCheckpoint } from '@sandforge/shared';
import {
  CHECKPOINT_FILE_MODE,
  defaultCheckpointStoreRoot,
  makePrivateDir,
  organizationKey,
} from './OrgCheckpointStore.js';

/** The file of an org's folder that says whether the editor marks it Staging. */
export const STAGING_FILE = 'staging.json';

const stagingSchema = z.object({ staging: z.boolean(), at: z.iso.datetime() });

/** What a store keeps of an org: whether it is marked, and since when. */
type Mark = z.infer<typeof stagingSchema>;

const fileOf = (root: string, organizationId: string): string =>
  join(root, organizationKey(organizationId), STAGING_FILE);

/** What a file that is there and does not read may have said. */
const UNREAD = 'unread';

/**
 * The mark the store at `root` keeps of an org: none when no file is there,
 * nor for what is no Organization Id. A file cut short, or that this user may
 * not read, was read as no mark, and the whole of a full copy could be
 * emptied without a word: what it said is not known, and is said so.
 */
async function keptIn(
  root: string,
  organizationId: string,
): Promise<Mark | typeof UNREAD | undefined> {
  let file: string;
  try {
    file = fileOf(root, organizationId);
  } catch {
    return undefined;
  }
  try {
    return stagingSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? undefined : UNREAD;
  }
}

/**
 * Keep whether the editor marks the org Staging. A mark kept already as it is
 * stays, with its date; one taken off that was never kept keeps nothing, and
 * a file that does not read is written again.
 *
 * @throws When the Organization Id is not one, or the file cannot be written.
 */
export async function keepStagingMark(
  organizationId: string,
  staging: boolean,
  options: { root?: string; now?: Date } = {},
): Promise<void> {
  const root = options.root ?? defaultCheckpointStoreRoot();
  const file = fileOf(root, organizationId);
  const kept = await keptIn(root, organizationId);
  if (kept !== UNREAD && (kept?.staging ?? false) === staging) return;
  const written = `${file}.${randomBytes(4).toString('hex')}`;
  await makePrivateDir(dirname(file));
  try {
    const at = (options.now ?? new Date()).toISOString();
    await writeFile(written, `${JSON.stringify({ staging, at })}\n`, {
      encoding: 'utf8',
      mode: CHECKPOINT_FILE_MODE,
    });
    await rename(written, file);
  } catch (err: unknown) {
    await rm(written, { force: true });
    throw err;
  }
}

/** The stores the editor and the command line share; the editor may not be told of the folder a shell's SANDFORGE_JOURNAL_DIR names. */
const sharedStores = (): readonly string[] => [
  defaultCheckpointStoreRoot(),
  defaultCheckpointStoreRoot({}),
];

/** What each store of `roots` keeps of an org. */
async function keptAcross(
  roots: readonly string[],
  organizationId: string,
): Promise<Array<Mark | typeof UNREAD>> {
  const words: Array<Mark | typeof UNREAD> = [];
  for (const each of new Set(roots.map((dir) => resolve(dir)))) {
    const kept = await keptIn(each, organizationId);
    if (kept) words.push(kept);
  }
  return words;
}

/**
 * What the latest of `words` says. One that does not read holds no date: it
 * may be the latest, and may say the sandbox is marked, so it is taken to.
 */
function latestSays(words: ReadonlyArray<Mark | typeof UNREAD>): boolean {
  const read = words.filter((word) => word !== UNREAD);
  if (read.length < words.length) return true;
  const [latest] = read.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return latest?.staging === true;
}

/**
 * Whether the org of a checkpoint is a sandbox marked Staging, as this
 * machine knows it: by the latest of what the editor kept, in the
 * checkpoint's store or the shared one, and of what the checkpoint says.
 */
export async function markedStaging(
  checkpoint: Pick<OrgCheckpoint, 'takenAt'> & {
    org: Pick<CheckpointOrg, 'organizationId' | 'staging'>;
  },
  root: string,
  shared: readonly string[] = sharedStores(),
): Promise<boolean> {
  const words = await keptAcross([root, ...shared], checkpoint.org.organizationId);
  // The checkpoint's own word goes first: kept at the same instant, it holds.
  if (checkpoint.org.staging === true) words.unshift({ staging: true, at: checkpoint.takenAt });
  return latestSays(words);
}

/**
 * Whether an org is a sandbox marked Staging, as this machine knows it, for a
 * command that holds no checkpoint of it: by the latest of what the editor
 * kept, in the shared stores and in `root`, the command's own when it has one.
 * On a machine whose editor never marked it, no; where the file that says so
 * does not read, yes, until the editor marks it, or takes the mark off, again.
 */
export async function orgMarkedStaging(
  organizationId: string,
  root?: string,
  shared: readonly string[] = sharedStores(),
): Promise<boolean> {
  return latestSays(
    await keptAcross([...(root === undefined ? [] : [root]), ...shared], organizationId),
  );
}
