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
  sameSourceOrg,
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
 * Records earlier runs of the configuration copied, or linked, that a run
 * which finds none of its own leaves aside, by the two names they are kept
 * under: `leftAside` of the command's `--json`.
 */
export interface LeftAside {
  source: string;
  target: string;
  records: number;
  /**
   * `orgsNotKept`: by a version that kept the names alone, which may be other
   * aliases of the two orgs; `otherSource`: into the very target, from a
   * source this one may be since a refresh, under another alias;
   * `targetReplaced`: into the org the target's alias named before.
   */
  why: 'orgsNotKept' | 'otherSource' | 'targetReplaced';
}

/**
 * Have the store of a saved configuration know the orgs of a line, before its
 * run looks for what earlier runs kept there.
 *
 * What a version before 1.96.0 kept under the aliases of the line names no
 * Organization Id: the run takes it for its own, as it always did, and says
 * the ids beside it, so that another alias finds it from then on. A run that
 * finds no pair of its two orgs says which it leaves aside, and how to have
 * them found when they are of its orgs ({@link LeftAside}): an insert copies
 * again what they say was copied.
 *
 * @returns The orgs of the line, with what its source was to the runs before,
 *   and what it leaves aside.
 */
export async function storeKnowsOrgs(
  input: StoreOrgsInput,
): Promise<{ orgs: RunOrgs; leftAside: LeftAside[] }> {
  const { store, configs, configId, dryRun, say } = input;
  const pairs = nodeSyncIdMap(store);
  const kept = existsSync(join(store, SYNC_LINKS_DIR));
  let { orgs } = input;
  let leftAside: LeftAside[] = [];
  try {
    if (!dryRun && kept) await pairs.sayOrgs(configId, orgs);
    if (kept) orgs = await pairs.withSources(configId, orgs);
    if (!dryRun) configs.sayOrgs(configId, orgs);
    if (kept) leftAside = leftAsideOf(orgs, await pairs.namesOf(configId));
    for (const line of leftAsideLines(configId, orgs, leftAside)) say(line);
  } catch (err: unknown) {
    say(`which orgs ${store} keeps records of could not be read: ${extractErrorMessage(err)}`);
  }
  return { orgs, leftAside };
}

/** What of `kept` a run between `orgs` leaves aside: nothing once some of it is between them. */
export function leftAsideOf(orgs: RunOrgs, kept: ReadonlyMap<RunOrgs, number>): LeftAside[] {
  if ([...kept.keys()].some((names) => betweenSameOrgs(names, orgs))) return [];
  const byNames = new Map<string, LeftAside>();
  for (const [names, records] of kept) {
    const why = whyAside(names, orgs);
    if (why === undefined) continue;
    const { sourceOrgId: source, targetOrgId: target } = names;
    const key = JSON.stringify([source, target, why]);
    const before = byNames.get(key)?.records ?? 0;
    byNames.set(key, { source, target, records: before + records, why });
  }
  return [...byNames.values()];
}

/** Why records kept under `names` are not those of a run between `orgs`: nothing for those of other orgs. */
function whyAside(names: RunOrgs, orgs: RunOrgs): LeftAside['why'] | undefined {
  if (sameNames(names, orgs)) return 'targetReplaced';
  const [was, target] = [names.targetOrganizationId, orgs.targetOrganizationId];
  if (!mayBeOne(was, target)) return undefined;
  if (
    sameSourceOrg(names, orgs) ||
    mayBeOne(names.sourceOrganizationId, orgs.sourceOrganizationId)
  ) {
    return 'orgsNotKept';
  }
  return was !== undefined && target !== undefined ? 'otherSource' : undefined;
}

/** What a run says of the records it leaves aside: a line for each two names they are kept under. */
export function leftAsideLines(
  configId: string,
  orgs: RunOrgs,
  leftAside: readonly LeftAside[],
): string[] {
  return leftAside.map(({ source, target, records, why }) => {
    const said = `configuration ${configId}: ${records} record(s) of its earlier runs`;
    if (why === 'targetReplaced') {
      return (
        `${said} were copied into the org ${target} named before, one refreshed or signed in ` +
        'again since: an insert copies every record it reads into the one it names now'
      );
    }
    const first =
      `run it once with --source ${typedWord(source)} --target ${typedWord(target)} first: this ` +
      'line does not know these records, and an insert copies them again';
    const back = aliasesBack({ source, target }, orgs);
    return why === 'orgsNotKept'
      ? `${said} are kept under ${source} -> ${target}, by a version of SandForge that did not ` +
          `keep which orgs these are. If they are the two orgs of this line, ${first}${back}`
      : `${said} were copied into ${target} from ${source}, another org than the source of this ` +
          `line. If this one is that org refreshed since, under another alias, ${first}${back}`;
  });
}

/**
 * The command that has the aliases kept name the orgs of the line, of those
 * the line does not give: an org signed in again under a new alias, or on
 * another machine, has none of its earlier ones, and `sf` knows no org by them.
 */
function aliasesBack(kept: Pick<LeftAside, 'source' | 'target'>, orgs: RunOrgs): string {
  const back = [
    [kept.source, orgs.sourceOrgId],
    [kept.target, orgs.targetOrgId],
  ].flatMap(([alias, now]) =>
    alias === now
      ? []
      : [`${typedWord(alias)}=${now.includes('@') ? typedWord(now) : `<username of ${now}>`}`],
  );
  return back.length > 0
    ? `. Where sf no longer knows it by that alias: sf alias set ${back.join(' ')}`
    : '';
}

/** Whether an id kept may be the one of the line: either is not known, or they are one. */
const mayBeOne = (kept: string | undefined, now: string | undefined): boolean =>
  kept === undefined || now === undefined || kept.slice(0, 15) === now.slice(0, 15);
