/**
 * The orgs of a line of `sandforge sync --config-file`, as its store knows
 * them.
 *
 * The line names its orgs by aliases, and an org has as many as one gives it.
 * What the runs of a saved configuration keep in their `--store` — the pairs
 * of the records they copied, watermarks, copied files — is kept under these
 * aliases and under the Organization Id of each org, which it is found again
 * by: an org signed in again under another alias had its configuration copy
 * everything a second time. So is a source refreshed since, by the alias it
 * keeps, its records being those of the org it copies.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { SyncConfigStore } from '../src/modules/sync/SyncConfigStore.js';
import { SYNC_LINKS_DIR, nodeSyncIdMap } from '../src/modules/sync/SyncIdMap.js';
import {
  betweenSameOrgs,
  idsBesideNames,
  sameNames,
  type RunOrgs,
} from '../src/modules/sync/runOrganization.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { typedWord } from './invocation.js';
import type { SfOrg } from './sfSession.js';
import type { TypedTarget } from './targetKind.js';

/**
 * The two orgs of a line: the aliases it gives them, and the Organization Id
 * of each — the source's as its session says it, the target's as its own
 * record does, or its session when it was not read.
 */
export function orgsOfLine(
  line: { source: string; target: string },
  source: Pick<SfOrg, 'orgId'>,
  target: Pick<SfOrg, 'orgId'>,
  typed: Pick<TypedTarget, 'id'> | undefined,
): RunOrgs {
  return {
    sourceOrgId: line.source,
    targetOrgId: line.target,
    ...idsBesideNames({ source: source.orgId, target: typed?.id ?? target.orgId }),
  };
}

/** What {@link storeKnowsOrgs} is given. */
export interface StoreOrgsInput {
  /** The run's `--store`. */
  store: string;
  configs: Pick<SyncConfigStore, 'sayOrgs'>;
  configId: string;
  orgs: RunOrgs;
  /** A dry run reads the store and changes nothing in it. */
  dryRun: boolean;
  say: (line: string) => void;
}

/**
 * Have the store know the orgs of a run before the run reads it.
 *
 * What a version before 1.96.0 kept under the aliases of the line names no
 * Organization Id: the run takes it for its own, as it always did, and says
 * the ids beside it, so that another alias finds it from then on. A run that
 * finds no pair of its two orgs says which it leaves aside: those such a
 * version kept under other aliases, which nothing tells to be of the same
 * orgs, with the line to run first; and those of the target its alias named
 * before, a sandbox refreshed since. An insert copies again what they say was
 * copied, which a run told by the aliases alone did not do.
 *
 * @returns The orgs of the line, with what its source was to the runs before.
 */
export async function storeKnowsOrgs(input: StoreOrgsInput): Promise<RunOrgs> {
  const { store, configs, configId, orgs, dryRun, say } = input;
  const pairs = nodeSyncIdMap(store);
  const kept = existsSync(join(store, SYNC_LINKS_DIR));
  let known = orgs;
  try {
    if (!dryRun && kept) await pairs.sayOrgs(configId, orgs);
    if (kept) known = await pairs.withSources(configId, orgs);
    if (!dryRun) configs.sayOrgs(configId, known);
    if (kept) {
      for (const line of leftAsideLines(configId, known, await pairs.namesOf(configId))) say(line);
    }
  } catch (err: unknown) {
    say(`which orgs ${store} keeps records of could not be read: ${extractErrorMessage(err)}`);
  }
  return known;
}

/** What a run that finds none of its pairs says of those the store keeps, which it leaves aside. */
export function leftAsideLines(
  configId: string,
  orgs: RunOrgs,
  kept: ReadonlyMap<RunOrgs, number>,
): string[] {
  if ([...kept.keys()].some((names) => betweenSameOrgs(names, orgs))) return [];
  const count = (some: ReadonlyArray<readonly [RunOrgs, number]>): number =>
    some.reduce((total, [, pairs]) => total + pairs, 0);
  const lines: string[] = [];
  const unsaid = [...kept].filter(
    ([names]) =>
      !sameNames(names, orgs) &&
      mayBeOne(names.sourceOrganizationId, orgs.sourceOrganizationId) &&
      mayBeOne(names.targetOrganizationId, orgs.targetOrganizationId),
  );
  if (unsaid.length > 0) {
    const [first] = unsaid[0];
    lines.push(
      `configuration ${configId}: ${count(unsaid)} record(s) of its earlier runs are kept under ` +
        `${unsaid.map(([names]) => `${names.sourceOrgId} -> ${names.targetOrgId}`).join(', ')}, ` +
        'by a version of SandForge that did not keep which orgs these are. If they are the two ' +
        'orgs of this line under other aliases, run it once with ' +
        `--source ${typedWord(first.sourceOrgId)} --target ${typedWord(first.targetOrgId)} ` +
        'first: this line does not know these records, and an insert copies them again',
    );
  }
  const before = [...kept].filter(([names]) => sameNames(names, orgs));
  if (before.length > 0) {
    lines.push(
      `configuration ${configId}: ${count(before)} record(s) of its earlier runs were copied ` +
        `into the org ${orgs.targetOrgId} named before, one refreshed or signed in again since: ` +
        'an insert copies every record it reads into the one it names now',
    );
  }
  return lines;
}

/** Whether an id kept may be the one of the line: either is not known, or they are one. */
const mayBeOne = (kept: string | undefined, now: string | undefined): boolean =>
  kept === undefined || now === undefined || kept.slice(0, 15) === now.slice(0, 15);
