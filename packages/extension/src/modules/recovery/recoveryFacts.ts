/**
 * What SandForge keeps of a sandbox on this machine, read for its way back
 * into service: the steps are deduced from it (`recoveryStatus.ts`), never
 * from the org, which is asked nothing here.
 *
 * - **The org the sandbox is now** is the one its newest refresh made it, as
 *   the sandbox answered it — never `SalesforceOrg.orgId`, which stays the
 *   Organization Id the entry was registered with. A refresh only
 *   production's history reported names no org yet: nothing of the org now
 *   is read until the sandbox answers, rather than the runs of the org it
 *   was taken for its own. Without a refresh, the org the sandbox answered
 *   as last.
 * - **The org it was before** is the one the refresh names, else the one the
 *   detector still holds for a refresh production alone reported.
 * - **Runs, checkpoints, replays and notes** are filed by Organization Id, in
 *   the stores the command line shares (`~/.sandforge`); **the inventories**
 *   by the sandbox's My Domain host, which survives the refresh; **the
 *   masking runs and the frozen loads** in the audit trail of the window,
 *   by entry, since the refresh was noticed, and those the command line ran
 *   on the org now — `sandforge dataops`, an environment's mask and frozen
 *   resources — by its Organization Id, whenever they ran
 *   (`recoveryRuns.ts`), each masking with its verification; the objects the
 *   last masking addressed, whenever it ran; **what a person acknowledged**
 *   under the refresh's key.
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  AUDIT_TRAIL_LIMIT,
  RECOVERY_MASK_OBJECTS_MAX,
  checkpointOrganizationIdSchema,
  guardTierOf,
  hostSchema,
  isDevelopmentOrg,
  orgDisplayName,
  recoveryAckKey,
  recoveryAcksSchema,
  type AuditAction,
  type RecoveryAcks,
  type RecoveryStatus,
  type SalesforceOrg,
} from '@sandforge/shared';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { readKept } from '../../core/storage/unreadKept.js';
import { AuditTrailStore } from '../audit/auditTrail.js';
import { readInventories } from '../audit/auditStore.js';
import { myDomainHostOf } from '../audit/orgHost.js';
import { organizationKey, type OrgCheckpointStore } from '../checkpoint/OrgCheckpointStore.js';
import { sourceDataOf } from '../checkpoint/replay/replaySourceGuard.js';
import type { ReplayEntry, ReplayStore } from '../checkpoint/replay/replayStore.js';
import { parseManifest } from '../frozendataset/manifest.js';
import type { DetectedSandboxRefresh } from '../monitor/SandboxRefreshDetector.js';
import type { UsersRunRecord, UsersRunStore } from '../users/usersRunStore.js';
import { newestToReplay } from './recoveryCheckpoints.js';
import { lastHandoffOf } from './recoveryHandoff.js';
import { refreshKeyOf } from './recoveryProgress.js';
import {
  commandLineFrozenLoadsOf,
  commandLineMaskingsOf,
  maskingsOfTrail,
  newestMaskingOf,
} from './recoveryRuns.js';
import type { RecoveryFacts } from './recoveryStatus.js';
import { readSavedTesters, recoveryTestersKey } from './recoveryUsers.js';

/** What a sandbox's acknowledgements are keyed by while no refresh of it was noticed. */
export const NO_REFRESH_KEY = 'none';

/** Where SandForge keeps what the facts are read from. */
export interface RecoveryFactsDeps {
  configStore: Pick<ConfigStore, 'get' | 'set' | 'getByCategory'>;
  /** The registered org: `OrgManager.getOrg`. */
  orgOf(entryId: string): SalesforceOrg | undefined;
  /** `SandboxRefreshDetector.refreshesOf`, newest first. */
  refreshesOf(entryId: string): readonly DetectedSandboxRefresh[];
  /** `SandboxRefreshDetector.organizationIdOf`: the org a sandbox answered as last. */
  organizationIdOf(entryId: string): string | undefined;
  /** The checkpoints, shared with the command line. */
  checkpoints(): Promise<Pick<OrgCheckpointStore, 'list'>>;
  /** The replays of the checkpoints into other orgs. */
  replays(): Pick<ReplayStore, 'list'>;
  /** The users runs. */
  users(): Pick<UsersRunStore, 'list' | 'readNow'>;
  /** The command lines' folder: the inventories of the jobs and the handoff notes. */
  journalDir: string;
  /** Where the frozen dataset is kept, as the Frozen Dataset page names it. */
  frozenDatasetDir(): string;
  /** How many users the last list read of an org found to bring back, when one was read. */
  usersListed?(entryId: string, organizationId: string): number | undefined;
}

/** Why there are no facts to tell of an entry: it is not registered, or is a production org. */
export type RecoveryFactsRefusal = 'ORG_NOT_FOUND' | 'NOT_A_DEVELOPMENT_ORG';

/** An Organization Id, when `id` is one. */
function organizationIdOrNone(id: string | undefined): string | undefined {
  return id !== undefined && checkpointOrganizationIdSchema.safeParse(id).success ? id : undefined;
}

/** Whether two Organization Ids name one org, whatever their form. */
function sameOrg(a: string, b: string): boolean {
  return organizationKey(a) === organizationKey(b);
}

/** Text of at most `max` characters, else none: what the contract holds of a name. */
function boundedOrNone(text: string | undefined, max: number): string | undefined {
  return text !== undefined && text !== '' && text.length <= max ? text : undefined;
}

/**
 * The key a sandbox's acknowledgements are kept under: its newest refresh's
 * ({@link refreshKeyOf}), or {@link NO_REFRESH_KEY} while none was noticed —
 * a step skipped on a sandbox no refresh was noticed on is not skipped after
 * the next one.
 */
export function recoveryAckKeyOf(
  entryId: string,
  refresh: DetectedSandboxRefresh | undefined,
  organizationIdOf: (entryId: string) => string | undefined,
): string {
  return recoveryAckKey(
    entryId,
    refresh !== undefined ? refreshKeyOf(refresh, organizationIdOf) : NO_REFRESH_KEY,
  );
}

/** The acknowledgements kept under `key`; none when nothing that reads is kept. */
export function readAcks(configStore: Pick<ConfigStore, 'get'>, key: string): RecoveryAcks {
  const kept = configStore.get<unknown>(key);
  return readKept(recoveryAcksSchema, kept, `The note of the steps done ${key}`) ?? { steps: {} };
}

/**
 * Where the frozen dataset is kept, as the Frozen Dataset page and
 * `sandforge frozen` resolve it: the folder its configuration names, else
 * `dataset` in its sas, else in `~/.sandforge-sas`.
 */
export function frozenDatasetDirOf(
  configStore: Pick<ConfigStore, 'get'>,
  home: string = homedir(),
): string {
  const config = configStore.get<{ sasDir?: unknown; datasetDir?: unknown }>('frozen:config');
  if (typeof config?.datasetDir === 'string' && config.datasetDir !== '') return config.datasetDir;
  const sas =
    typeof config?.sasDir === 'string' && config.sasDir !== ''
      ? config.sasDir
      : join(home, '.sandforge-sas');
  return join(sas, 'dataset');
}

/** The frozen dataset kept in `datasetDir`, as the page shows it; none when its manifest does not read. */
async function frozenManifestOf(
  datasetDir: string,
): Promise<RecoveryFacts['frozenManifest'] | undefined> {
  let text: string;
  try {
    text = await readFile(join(datasetDir, 'manifest.json'), 'utf8');
  } catch {
    return undefined;
  }
  try {
    const manifest = parseManifest(JSON.parse(text));
    const measured = Object.values(manifest.volumetry.measured);
    const sourceAlias = boundedOrNone(manifest.source.orgAlias, 255);
    return {
      frozenAt: new Date(manifest.frozenAt).toISOString(),
      ...(sourceAlias !== undefined ? { sourceAlias } : {}),
      objects: measured.length,
      records: measured.reduce((sum, count) => sum + Math.max(0, Math.trunc(count)), 0),
    };
  } catch {
    return undefined;
  }
}

/** When the newest run of `action` on the entry since `since` ended a success. */
function lastSuccessOf(
  configStore: Pick<ConfigStore, 'get' | 'set'>,
  entryId: string,
  action: AuditAction,
  since: string | undefined,
): string | undefined {
  const from = since !== undefined ? Date.parse(since) : Number.NEGATIVE_INFINITY;
  const entry = new AuditTrailStore(configStore)
    .list({ orgId: entryId, limit: AUDIT_TRAIL_LIMIT })
    .entries.find(
      (one) =>
        one.action === action && one.outcome === 'success' && Date.parse(one.timestamp) > from,
    );
  return entry?.timestamp;
}

/** An object's API name, as the contract holds one. */
const OBJECT_API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/**
 * The objects Masking is offered for the sandbox: those the newest masking
 * run of the entry addressed — before its refresh too, since the copy brought
 * the same objects back from production —, else those of the newest masking
 * run on this machine, of any org. A run stopped before it masked anything
 * names none, and is passed over. DataOps then opens on the template that
 * masks them (`dataOpsLanding.ts`).
 */
function maskObjectsOf(
  configStore: Pick<ConfigStore, 'get' | 'set'>,
  entryId: string,
): RecoveryFacts['maskObjects'] {
  const runs = new AuditTrailStore(configStore)
    .list({ limit: AUDIT_TRAIL_LIMIT })
    .entries.filter((entry) => entry.action === 'anonymize_execute')
    .map((entry) => ({
      orgId: entry.orgId,
      objects: [
        ...new Set(
          (Array.isArray(entry.objects) ? entry.objects : [])
            .map((object) => object.objectApiName)
            .filter(
              (name): name is string => typeof name === 'string' && OBJECT_API_NAME.test(name),
            ),
        ),
      ].slice(0, RECOVERY_MASK_OBJECTS_MAX),
    }))
    .filter((run) => run.objects.length > 0);
  const own = runs.find((run) => run.orgId === entryId);
  const chosen = own ?? runs[0];
  return chosen !== undefined
    ? { objects: chosen.objects, from: own !== undefined ? 'org' : 'machine' }
    : undefined;
}

/**
 * The last run of an org's users that nobody writes any more. One cut short —
 * its window closed, a disk that took no more of its file — says it is
 * running still, with nobody at work on it: it is what the next run replaces,
 * and passed over, the page went on from the run before it.
 */
async function lastRunOf(
  store: Pick<UsersRunStore, 'list' | 'readNow'>,
  organizationId: string,
): Promise<UsersRunRecord | undefined> {
  for (const run of await store.list(organizationId)) {
    if (run.status !== 'running') return run;
    const now = await store.readNow(organizationId, run.run);
    if (now !== undefined && !now.atWork) return now.record;
  }
  return undefined;
}

/**
 * Whether a removal of a users run put back what it set up, as its file
 * keeps each removal: one that ended a success, or put something back. A
 * removal the org refused all of leaves the run standing.
 */
function takenBack(run: Pick<UsersRunRecord, 'removals'>): boolean {
  return (run.removals ?? []).some((removal) => removal.status === 'success' || removal.undone > 0);
}

/** Whether a saved pipeline starts on the refresh of the entry. */
function refreshPipelineOf(
  configStore: Pick<ConfigStore, 'getByCategory'>,
  entryId: string,
): boolean {
  return Object.values(configStore.getByCategory('pipelines')).some((saved) => {
    const triggers = (saved as { triggers?: unknown } | null)?.triggers;
    return (
      Array.isArray(triggers) &&
      triggers.some((trigger: unknown) => {
        const one = trigger as {
          type?: unknown;
          enabled?: unknown;
          config?: { orgId?: unknown };
        } | null;
        return (
          one?.type === 'sandbox_refresh' && one.enabled !== false && one.config?.orgId === entryId
        );
      })
    );
  });
}

/** The refresh as the page shows it. */
function refreshOf(
  refresh: DetectedSandboxRefresh,
  before: string | undefined,
  orgOf: RecoveryFactsDeps['orgOf'],
): NonNullable<RecoveryStatus['refresh']> {
  const after = organizationIdOrNone(refresh.organizationId);
  const previousInstanceName = boundedOrNone(refresh.previousInstanceName, 40);
  const instanceName = boundedOrNone(refresh.instanceName, 40);
  const production = refresh.reportedBy !== undefined ? orgOf(refresh.reportedBy) : undefined;
  const reportedBy = boundedOrNone(
    production !== undefined ? orgDisplayName(production, production.username) : undefined,
    255,
  );
  return {
    detectedAt: new Date(refresh.detectedAt).toISOString(),
    evidence: refresh.evidence,
    ...(before !== undefined ? { previousOrganizationId: before } : {}),
    ...(after !== undefined ? { organizationId: after } : {}),
    ...(previousInstanceName !== undefined ? { previousInstanceName } : {}),
    ...(instanceName !== undefined ? { instanceName } : {}),
    ...(reportedBy !== undefined ? { reportedBy } : {}),
    // Every refresh noticed forgets what was cached of the org before
    // (`ExtensionHandlers.forgetOrg`), before anything reads it again.
    cachesForgotten: true,
  };
}

/** A checkpoint taken to its end, as the steps tell one from another. */
interface ReadyCheckpoint {
  checkpointId: string;
  name: string;
  takenAt: string;
  keptUntilDeleted: boolean;
  beforeRun?: true;
  /** Whether its org held no production data: a small sandbox, a scratch or a developer org. */
  freeOfRealData: boolean;
}

/** The org's checkpoints taken to their end, newest first. */
async function readyCheckpointsOf(
  store: Pick<OrgCheckpointStore, 'list'>,
  organizationId: string,
): Promise<ReadyCheckpoint[]> {
  const listed = await store.list({ organizationId });
  return listed
    .flatMap((entry) =>
      entry.checkpoint?.status === 'ready'
        ? [
            {
              checkpointId: entry.checkpointId,
              name: entry.checkpoint.name,
              takenAt: new Date(entry.checkpoint.takenAt).toISOString(),
              keptUntilDeleted: entry.checkpoint.expiresAt === null,
              ...(entry.checkpoint.beforeRun !== undefined ? { beforeRun: true as const } : {}),
              freeOfRealData: sourceDataOf(entry.checkpoint.org).kind === 'free',
            },
          ]
        : [],
    )
    .sort((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt));
}

/**
 * When the maskings of the org the sandbox was before its refresh ended, none
 * of which a verification found values left by: the window's between the
 * refresh before and this one, and the command line's by the org's Id.
 */
async function maskingsOfTheOrgBefore(
  deps: RecoveryFactsDeps,
  entryId: string,
  before: string,
): Promise<string[]> {
  const [refresh, earlier] = deps.refreshesOf(entryId);
  const to = refresh !== undefined ? Date.parse(refresh.detectedAt) : Number.POSITIVE_INFINITY;
  const from = earlier !== undefined ? Date.parse(earlier.detectedAt) : Number.NEGATIVE_INFINITY;
  const inTheWindow = maskingsOfTrail(deps.configStore, 'editor', (one) => {
    const at = Date.parse(one.timestamp);
    return one.orgId === entryId && at > from && at <= to;
  });
  return [...inTheWindow, ...(await commandLineMaskingsOf(deps.journalDir, before))]
    .filter((run) => run.verification?.verdict !== 'left')
    .map((run) => run.at);
}

/** When a replay still in the org now last wrote; undefined for one that wrote nothing, or was removed. */
function writtenAt(replay: ReplayEntry): string | undefined {
  return replay.removed === true ? undefined : replay.replayedAt;
}

/** The newest of `instants`; undefined of none. */
function newestOf(instants: ReadonlyArray<string | undefined>): string | undefined {
  return instants
    .filter((at): at is string => at !== undefined)
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}

/**
 * When a replay last wrote records that may be real into the org now: one not
 * masked, of a checkpoint its org's storage or mark does not clear, nor the
 * person who replayed it, nor a masking of that org before it was taken —
 * what the refresh's own checkpoint holds when the sandbox is masked after
 * each refresh. A checkpoint deleted since clears nothing.
 */
function mayBeRealSince(
  replays: readonly ReplayEntry[],
  checkpoints: readonly ReadyCheckpoint[],
  maskingsBefore: readonly string[],
): string | undefined {
  return newestOf(
    replays
      .filter(({ checkpointId, choices }) => {
        if (choices === undefined || choices.mask || choices.noRealData === true) return false;
        const checkpoint = checkpoints.find((one) => one.checkpointId === checkpointId);
        if (checkpoint === undefined) return true;
        const takenAt = Date.parse(checkpoint.takenAt);
        return (
          !checkpoint.freeOfRealData && !maskingsBefore.some((at) => Date.parse(at) <= takenAt)
        );
      })
      .map(writtenAt),
  );
}

/**
 * What SandForge keeps of a registered org, read for its recovery: see the
 * module's comment. A production org, or one the registry does not know, has
 * none.
 */
export async function recoveryFactsOf(
  deps: RecoveryFactsDeps,
  entryId: string,
): Promise<{ facts: RecoveryFacts } | { refused: RecoveryFactsRefusal }> {
  const org = deps.orgOf(entryId);
  if (org === undefined) return { refused: 'ORG_NOT_FOUND' };
  if (!isDevelopmentOrg(org)) return { refused: 'NOT_A_DEVELOPMENT_ORG' };
  const tier = guardTierOf(org);
  if (tier === 'production') return { refused: 'NOT_A_DEVELOPMENT_ORG' };

  const kind =
    org.orgType === 'Sandbox' ? 'sandbox' : org.orgType === 'Scratch' ? 'scratch' : 'developer';
  // The detector follows sandboxes alone.
  const refresh = kind === 'sandbox' ? deps.refreshesOf(entryId)[0] : undefined;
  const now =
    refresh !== undefined
      ? organizationIdOrNone(refresh.organizationId)
      : organizationIdOrNone(deps.organizationIdOf(entryId) ?? org.orgId);
  const before =
    refresh !== undefined
      ? organizationIdOrNone(
          refresh.previousOrganizationId ??
            (refresh.organizationId === undefined ? deps.organizationIdOf(entryId) : undefined),
        )
      : undefined;
  const host = myDomainHostOf(org.instanceUrl);
  const myDomainHost = host !== undefined && hostSchema.safeParse(host).success ? host : undefined;
  const since = refresh?.detectedAt;

  const store = await deps.checkpoints();
  const checkpointsBefore = before !== undefined ? await readyCheckpointsOf(store, before) : [];
  const checkpointsNow = now !== undefined ? await readyCheckpointsOf(store, now) : [];
  const newestBefore = newestToReplay(checkpointsBefore);

  let replayedAt: string | undefined;
  let replayedUnmaskedAt: string | undefined;
  if (before !== undefined && now !== undefined) {
    const replays = await deps
      .replays()
      .list({ sourceOrganizationId: before, targetOrganizationId: now });
    replayedAt = newestOf(replays.map(writtenAt));
    if (replayedAt !== undefined) {
      const maskings = await maskingsOfTheOrgBefore(deps, entryId, before);
      replayedUnmaskedAt = mayBeRealSince(replays, checkpointsBefore, maskings);
    }
  }

  const lastRun = now !== undefined ? await lastRunOf(deps.users(), now) : undefined;

  let inventoryBefore: RecoveryFacts['inventoryBefore'];
  let inventoryNowAt: string | undefined;
  if (myDomainHost !== undefined) {
    const { kept } = await readInventories(deps.journalDir, myDomainHost);
    const of = (one: (typeof kept)[number]): boolean =>
      now !== undefined && sameOrg(one.inventory.organizationId, now);
    const earlier = kept.find((one) => !of(one));
    if (earlier !== undefined) {
      inventoryBefore = {
        savedAt: earlier.inventory.savedAt,
        organizationId: earlier.inventory.organizationId,
        jobs: earlier.inventory.jobs.length,
      };
    }
    inventoryNowAt = kept.find(of)?.inventory.savedAt;
  }

  const testers = readSavedTesters(deps.configStore, recoveryTestersKey(myDomainHost, entryId));
  const frozenManifest = await frozenManifestOf(deps.frozenDatasetDir());
  const handoffAt = now !== undefined ? await lastHandoffOf(deps.journalDir, now) : undefined;
  const usersToBringBack = now !== undefined ? deps.usersListed?.(entryId, now) : undefined;
  // The window's since the refresh it noticed; the command line's of the org
  // now by its Id, which an apply in CI right after the refresh ran on
  // before any window noticed it.
  const from = since !== undefined ? Date.parse(since) : Number.NEGATIVE_INFINITY;
  const masking = newestMaskingOf(
    maskingsOfTrail(
      deps.configStore,
      'editor',
      (one) => one.orgId === entryId && Date.parse(one.timestamp) > from,
    ),
    now !== undefined ? await commandLineMaskingsOf(deps.journalDir, now) : [],
  );
  const maskedAt = masking?.at;
  const frozenLoadedAt = newestOf([
    lastSuccessOf(deps.configStore, entryId, 'frozen_load', since),
    ...(now !== undefined ? await commandLineFrozenLoadsOf(deps.journalDir, now) : []),
  ]);
  const maskObjects = maskObjectsOf(deps.configStore, entryId);

  const facts: RecoveryFacts = {
    orgId: entryId,
    alias: orgDisplayName(org, org.username) || entryId,
    tier,
    kind,
    ...(kind === 'sandbox' && org.sandboxType !== undefined
      ? { sandboxType: org.sandboxType }
      : {}),
    ...(myDomainHost !== undefined ? { myDomainHost } : {}),
    ...(now !== undefined ? { organizationId: now } : {}),
    ...(refresh !== undefined ? { refresh: refreshOf(refresh, before, deps.orgOf) } : {}),
    acks: readAcks(
      deps.configStore,
      recoveryAckKeyOf(entryId, refresh, (id) => deps.organizationIdOf(id)),
    ),
    ...(newestBefore !== undefined
      ? {
          checkpointBefore: {
            checkpointId: newestBefore.checkpointId,
            name: newestBefore.name,
            takenAt: newestBefore.takenAt,
          },
        }
      : {}),
    ...(replayedAt !== undefined ? { replayedAt } : {}),
    ...(replayedUnmaskedAt !== undefined ? { replayedUnmaskedAt } : {}),
    checkpointsNow: checkpointsNow.map(({ name, takenAt, keptUntilDeleted, beforeRun }) => ({
      name,
      takenAt,
      keptUntilDeleted,
      ...(beforeRun ? { beforeRun } : {}),
    })),
    ...(lastRun !== undefined
      ? {
          lastUsersRun: {
            run: lastRun.run,
            at: lastRun.endedAt ?? lastRun.startedAt,
            status: lastRun.status === 'running' ? 'partial' : lastRun.status,
          },
        }
      : {}),
    ...(lastRun !== undefined && takenBack(lastRun) ? { lastUsersRunTakenBack: true } : {}),
    ...(usersToBringBack !== undefined ? { usersToBringBack } : {}),
    ...(maskedAt !== undefined ? { maskedAt } : {}),
    ...(masking !== undefined ? { masking } : {}),
    ...(maskObjects !== undefined ? { maskObjects } : {}),
    ...(frozenLoadedAt !== undefined ? { frozenLoadedAt } : {}),
    ...(frozenManifest !== undefined ? { frozenManifest } : {}),
    ...(inventoryBefore !== undefined ? { inventoryBefore } : {}),
    ...(inventoryNowAt !== undefined ? { inventoryNowAt } : {}),
    ...(handoffAt !== undefined ? { handoffAt } : {}),
    ...(testers !== undefined ? { testersSavedAt: testers.savedAt } : {}),
    refreshPipeline: refreshPipelineOf(deps.configStore, entryId),
  };
  return { facts };
}
