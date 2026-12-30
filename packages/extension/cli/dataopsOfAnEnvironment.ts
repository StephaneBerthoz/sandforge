/**
 * What an environment tells the dry run of its masking, for the lines its
 * plan relays: the rules file and the store it hands the script are its own,
 * in a folder gone once the plan ends. A plan sent its reader to add rules to
 * `/tmp/sandforge-env-plan-…/customers.json`, deleted by then, and named a
 * store that never was the one its runs keep.
 */

import { statfs } from 'node:fs/promises';
import { dirname } from 'node:path';

/** The options `sandforge env` gives the dry run of a mask resource. */
export const OF_AN_ENVIRONMENT = {
  /** The file of the environment, which holds the rules or names their template. */
  file: '--environment',
  /** The store the runs of the resource keep their snapshots in. */
  store: '--run-store',
} as const;

/** The two, as the line gives them. */
export interface OfAnEnvironment {
  environment?: string;
  runStore?: string;
}

/**
 * What the line gives of an environment, or why it cannot be read: both are
 * said by a dry run alone.
 */
export function ofAnEnvironment(
  get: (flag: string) => string | undefined,
  dryRun: boolean,
): OfAnEnvironment | { refusal: string } {
  const environment = get(OF_AN_ENVIRONMENT.file);
  const runStore = get(OF_AN_ENVIRONMENT.store);
  const given = [
    ...(environment !== undefined ? [OF_AN_ENVIRONMENT.file] : []),
    ...(runStore !== undefined ? [OF_AN_ENVIRONMENT.store] : []),
  ];
  if (given.length > 0 && !dryRun) {
    return {
      refusal: `${given.join(' and ')}: a dry run alone says it. Add --dry-run, or leave it out.`,
    };
  }
  return {
    ...(environment !== undefined ? { environment } : {}),
    ...(runStore !== undefined ? { runStore } : {}),
  };
}

/** The bytes free where `dir` is, or will be made: under the folder nearest it that is there. */
export async function bytesFreeUnder(dir: string): Promise<number | undefined> {
  for (let at = dir; ; at = dirname(at)) {
    try {
      const { bavail, bsize } = await statfs(at);
      return Number(bavail) * Number(bsize);
    } catch {
      if (dirname(at) === at) return undefined;
    }
  }
}
