/**
 * What applying a file to an org would do: a pure function of the file, the
 * state, what the org holds of each applied run (its removal preview), what
 * each resource to write would write (its own dry run), and what the org has
 * left today. It reads nothing and writes nothing; the command line runs the
 * previews and the dry runs it asks for, through the scripts.
 *
 * Per resource, one action:
 *
 * - `create`: the state holds none of it, or only what a destroy took back;
 * - `keep`: applied from the same fingerprint, and the org holds every record
 *   of its run as written;
 * - `drifted`: applied from the same fingerprint, and records of it are gone,
 *   changed since by someone, or could not be read — or, for a frozen
 *   resource, its verification FAILED an object, named: left alone unless
 *   `--replace` or `--replace-drifted` asks — or records of a run in a
 *   lower anonymization mode than it goes in now stay there, which a removal
 *   kept (`envModeLeft.ts`): no replace takes those;
 * - `replace`: what it writes changed, in the file or in what it names (a newer
 *   checkpoint, the records a query chooses); a resource it depends on
 *   runs again (new records, new Ids); its last run was stopped part way,
 *   partial or failed; its state was rebuilt by `state recover`, from run
 *   files that do not say what it was applied from; or the line asks. Its
 *   runs are taken back, then it runs again;
 * - `delete`: in the state, gone from the file: its runs are taken back;
 * - `blocked`: its dry run, its removal's preview, a summed gate or what this
 *   SandForge does not do refuses it — and the whole apply with it, before
 *   its first write.
 *
 * A mask resource has no removal to preview: its own dry run, on every plan
 * but a quick one, reads what the org holds of it. Applied from the same
 * fingerprint, it is kept while its condition selects as many records as it
 * masked, and drifted once it selects others — records copied in since,
 * which hold their original values. Replaced, it masks again, nothing taken
 * back first; deleted, its store goes, its snapshots with it, and its
 * records stay masked. A masking creates no record: what depends on one is
 * not replaced with it.
 *
 * A users resource has no removal to preview either: its own plan, the last
 * run named, reads what the org holds of its users, on every plan but a
 * quick one. A user held as that run left it is kept; one frozen again, or
 * whose assignment was taken away, is drift. Its replace converges in one
 * run. The emails Salesforce sends to the people whose address it asks back
 * are summed across every users resource the apply runs, and refuse the
 * apply (`USERS_EMAILS_NOT_ACCEPTED`) unless the line accepts them: never a
 * block of one resource, never the file's to accept.
 *
 * A seed resource whose relations draw their parents from the records
 * another resource created is counted exactly once that resource has run:
 * its dry run is handed their ids. While that resource runs in the same
 * apply, nobody knows them: its count is the most the file gives, and the
 * plan says so, and how many parents each relation draws once they are known.
 *
 * Each script gates its own run against what the org has left, and sees no
 * other: three seeds that each fit can together overrun a Developer Edition's
 * day. So the plan adds up, across what it writes, each dry run's API
 * requests, data storage and emails, and blocks every writing action when a
 * sum goes past what the target has left. An environment half applied is
 * worse than none in a pipeline, and fifteen emails spent are gone for the
 * day.
 *
 * The checkpoints the file asks (`envCheckpoints.ts`) are part of the plan:
 * each take's cost, by the checkpoint script's own estimate, in the sum of
 * the API requests, and its refusal as the apply's, before its first write.
 * With a checkpoint taken after the last apply, the whole org is compared
 * with it, through its own preview: records of the environment written since
 * that hold again what they held once applied — a reset gives them back, and
 * dates them — are kept, not drifted.
 */

import {
  BYTES_PER_MB,
  type EnvAction,
  type EnvActionDraw,
  type EnvActionGates,
  type EnvActionKind,
  type EnvEmailLimit,
  type EnvPersonalDataLeft,
  type EnvPlan,
  type EnvPlanDrift,
  type EnvPlanObject,
  type EnvResourceKind,
  type EnvResourceState,
  type EnvRunResult,
  type EnvState,
} from '@sandforge/shared';
import { formatMB } from '../../src/modules/forge/ForgeRunGate.js';
import {
  checkpointPlanLines,
  checkpointRefusalOf,
  checkpointRequestsOf,
  checkpointStepsOf,
  checkpointWarningsOf,
  planCheckpointsOf,
  type CheckpointEstimateRead,
} from './envCheckpoints.js';
import { appliedFrom, CHANGED_IN_FILE, changedWhys, modeMovedWhy } from './envChangedWhy.js';
import { fieldsCopiedNote, type FieldsCopied } from './envFieldsCopied.js';
import type { EnvFileResolved, EnvFileResource } from './envFile.js';
import {
  leftFreeWords,
  leftInLess,
  leftWords,
  runsInLess,
  wholeDestroyLine,
  type RunModes,
} from './envModeLeft.js';
import {
  drawnCountsOf,
  boundNoteOf,
  requestsOf,
  dryRunCountOf,
  targetRefusalOf,
  notesOf,
  type EnvDryRunAnswer,
  type EnvPreviewAnswer,
} from './envKinds.js';
import type { EnvDryRunCount } from './kinds/common.js';
import { relationsPreviewNotes } from './kinds/forgeRelations.js';
import {
  DATAOPS_SCRIPT,
  MASK_STATUS_WHY,
  createdAfterMasking,
  maskDeleteWhy,
  maskDriftWhy,
  maskHeldOf,
  maskKeptWhy,
  maskReplaceWords,
  type MaskCreatedAfter,
  type MaskPlace,
} from './kinds/mask.js';
import type { ReplayOfRun } from './kinds/replay.js';
import {
  USERS_SCRIPT,
  changeWords,
  usersDriftWhy,
  usersHeldOf,
  usersKeptWhy,
  type UsersDryRunAnswer,
} from './kinds/users.js';
import { refreshedStateWords } from './envGuards.js';
import { storageGateOf, storageLeftWords, type EnvStorageLeft } from './envStorageGate.js';
import { sandboxMyDomainOf } from './envTargetHost.js';
import { nameOf } from '../invocation.js';
import { withoutRecordIds } from '../relayedLines.js';
import { wouldBeRefusedJson, type RunRefusal } from '../runRefused.js';
import { usersLicenseRefusals, usersMovedRefusals } from './envUsersTogether.js';
import {
  stagingGateLine,
  stagingGateOf,
  stagingGateRefusal,
  type StagingAnswer,
} from './envStaging.js';

/**
 * What a resource's own verification of its last run found, where its kind
 * has one a plan reads (a frozen resource's): the objects it FAILED, each
 * named, and what it did not check, in words; or why it could not say.
 */
export type EnvRefreshed = { failed: string[]; notChecked?: string } | { unread: string };

/** What a removal preview of one run of a resource said, or why it said nothing. */
export type EnvRunPreview =
  | {
      n: number;
      preview: EnvPreviewAnswer;
      refreshed?: EnvRefreshed;
      /** Its removal is asked about first, in a sandbox marked Staging (`envStaging.ts`). */
      staging?: true;
    }
  /** The run left nothing to take back from: no summary, no run file, so it wrote nothing. */
  | { n: number; nothing: true }
  | { n: number; failed: string };

/**
 * A resource's dry run, through its own script, or why it did not answer:
 * with `refused`, its script refused it, as it would refuse the real run,
 * and said why under its code.
 */
export type EnvDryRun =
  | {
      answer: EnvDryRunAnswer;
      /** Its run is asked about first, in a sandbox marked Staging (`envStaging.ts`). */
      staging?: true;
    }
  | { failed: string; refused?: { code: string; message: string } };

/** What the target has left today, read once from its `/limits`. */
export interface EnvBudget {
  apiRequests: { remaining: number; max: number } | { unread: string };
  storage: EnvStorageLeft | { unread: string };
  emails: Partial<Record<EnvEmailLimit, { remaining: number; max: number }>> | { unread: string };
}

/** What a plan is made from. */
export interface EnvPlanInput {
  resolved: EnvFileResolved;
  org: EnvPlan['org'];
  state: EnvState | undefined;
  /** Each applied resource's runs, previewed; absent with `--quick`. */
  previews?: Readonly<Record<string, readonly EnvRunPreview[]>>;
  /** Each resource to create or replace, dry-run; absent with `--quick`. */
  dryRuns?: Readonly<Record<string, EnvDryRun>>;
  /** Absent with `--quick`. */
  budget?: EnvBudget;
  /** Each mask resource's DataOps store, from the root: where its plan says its snapshots are. */
  maskStores?: Readonly<Record<string, string>>;
  /** Resources the line asks to replace (`--replace`). */
  replace?: readonly string[];
  /** Replace every drifted resource (`--replace-drifted`). */
  replaceDrifted?: boolean;
  /** What a real apply would meet now, a guard's: no state without `--accept-no-state`. */
  refusal?: string;
  /** The code of that guard's refusal: `NO_STATE`. */
  refusalCodes?: readonly string[];
  warnings?: readonly string[];
  /** What the checkpoint script estimates a take costs, when the apply takes one; absent with `--quick`. */
  checkpointEstimate?: CheckpointEstimateRead;
  /** The whole org against the checkpoint taken after the last apply; absent with `--quick`. */
  drift?: EnvPlanDrift;
  /**
   * Of each seed resource whose relations draw their parents from another
   * resource's records: what each draw is handed, and why one cannot be.
   */
  draws?: Readonly<Record<string, { draws: EnvActionDraw[]; refusals: string[] }>>;
  /**
   * The line's `--accept-user-emails`: Salesforce may email the people whose
   * address a users resource asks back. Only the line accepts it.
   */
  acceptUserEmails?: boolean;
  /**
   * What answers for what a sandbox marked Staging is asked about first: the
   * line's `--accept-staging`, or the question of an apply. Neither, the plan
   * refuses it.
   */
  staging?: StagingAnswer;
  /**
   * Of each users resource whose last run was stopped before it answered,
   * why which run of `sandforge users` it was is not known: what it created
   * no removal takes back, and the plan says so.
   */
  usersUnknown?: Readonly<Record<string, string>>;
  /**
   * Of each replay resource applied, the checkpoint its last run replayed,
   * where its run says it: one its name resolves to since is another reason to
   * run again than a change in the file.
   */
  replayed?: Readonly<Record<string, ReplayOfRun>>;
  /**
   * Of each forge and replay resource the state holds, the anonymization mode
   * each of its runs went in, as its files say it: what a run in a lower mode
   * than the resource goes in now left in the org, the plan says.
   */
  runModes?: Readonly<Record<string, RunModes>>;
  /**
   * Of each forge resource applied, the personal fields its runs copied as
   * the source holds them, held by an earlier version to its template
   * (`fieldsCopiedByRuns`): said of one the plan keeps.
   */
  fieldsCopied?: Readonly<Record<string, FieldsCopied>>;
  /** Of them, those the org holds nothing in (`fieldsEmptyOf`), which the note names last. */
  fieldsEmpty?: Readonly<Record<string, FieldsCopied>>;
  /** The line that takes the environment back, records changed since included, as this one is typed. */
  destroyLine?: string;
  /** The state of the org before its refresh, kept under its former Id: said where the state is. */
  refreshed?: EnvPlan['state']['refreshed'];
  /**
   * Of each mask resource kept whose condition selects its records: what
   * the resources applied after it created since, counted under its
   * condition by their ids (`createdAfterMaskingCounted`). Absent, they
   * are read in their runs, and a condition may select them or not.
   */
  maskCreatedAfter?: Readonly<Record<string, MaskCreatedAfter>>;
}

/** The code of emails to people the line did not accept: only the line accepts them, never the file. */
export const USERS_EMAILS_NOT_ACCEPTED = 'USERS_EMAILS_NOT_ACCEPTED';

/**
 * A users plan's answer without the refusal the environment gives itself:
 * the emails to people, summed across every users resource the apply runs,
 * which the line alone accepts (`USERS_EMAILS_NOT_ACCEPTED`). Each script
 * refuses its own; the environment says the sum, once.
 */
export function withoutEmailsToPeopleRefusal<A extends EnvDryRunAnswer>(answer: A): A {
  if (answer.tool !== USERS_SCRIPT) return answer;
  const users = answer as UsersDryRunAnswer;
  const refusals = (users.refusals ?? []).filter(
    (refusal) => refusal.code !== USERS_EMAILS_NOT_ACCEPTED,
  );
  const rest: UsersDryRunAnswer = { ...users };
  delete rest.refusals;
  return (refusals.length > 0 ? { ...rest, refusals } : rest) as A;
}

/** A resource's action before its dry run and the gates are read. */
export interface EnvActionDraft {
  resource: string;
  kind: EnvResourceKind;
  action: Exclude<EnvActionKind, 'blocked'>;
  why: string;
  objects: EnvPlanObject[];
  /** What refuses it already: its removal's preview. */
  refusal?: string;
  /** The codes of what `refusal` says, where its script gave them. */
  refusalCodes?: string[];
  /** What the org holds of it could not be read, though it was applied. */
  heldUnread?: true;
  /** Of a drifted resource, the codes of what would refuse its replace now. */
  replaceRefusalCodes?: string[];
  /** What stays with the personal data a lower mode wrote: once replaced, or there now. */
  personalDataLeft?: EnvPersonalDataLeft[];
  /** What the plan says of what its replace leaves so. */
  leftNote?: string;
}

const WRITES: ReadonlySet<EnvActionKind> = new Set(['create', 'replace', 'delete']);
const RUNS: ReadonlySet<EnvActionKind> = new Set(['create', 'replace']);

/** Whether an action writes to the org: it runs a script, or takes a run back. */
export function writes(action: Pick<EnvAction, 'action'>): boolean {
  return WRITES.has(action.action);
}

/**
 * The resources a state holds that are still the org's: every one but those a
 * destroy took back whole.
 */
export function liveResources(state: EnvState | undefined): Array<[string, EnvResourceState]> {
  return Object.entries(state?.resources ?? {}).filter(
    ([, resource]) => resource.status !== 'destroyed',
  );
}

/**
 * Names in an order where each comes after those it depends on, ties in the
 * order given; a dependency on a name not given is passed over.
 */
export function dependencyOrder(
  names: readonly string[],
  dependsOn: (name: string) => readonly string[],
): string[] {
  const order: string[] = [];
  const placed = new Set<string>();
  const given = new Set(names);
  while (order.length < names.length) {
    const next =
      names.find(
        (name) =>
          !placed.has(name) &&
          dependsOn(name).every((dep) => !given.has(dep) || placed.has(dep) || dep === name),
      ) ?? names.find((name) => !placed.has(name));
    // A circle a state could only hold if written by hand: taken in the order given.
    if (next === undefined) break;
    order.push(next);
    placed.add(next);
  }
  return order;
}

/**
 * The order the runs of a state's resources are taken back in: each before
 * those it depended on when it was applied, the last applied first. The
 * removal keeps a record while records that stay hang from it: taking the
 * accounts back before the contacts under them would keep every account.
 * The users resources last, whatever their order: applied first, they are
 * taken back after every other, which a replay's owners may need active.
 */
export function removalOrder(state: EnvState | undefined, names: readonly string[]): string[] {
  const resources = state?.resources ?? {};
  const order = dependencyOrder(names, (name) => resources[name]?.dependsOn ?? []).reverse();
  const users = (name: string): boolean => resources[name]?.kind === 'users';
  return [...order.filter((name) => !users(name)), ...order.filter(users)];
}

/**
 * Whether the org holds a resource as applied though records of it were
 * written since: they are only changed — none gone, none unread — and the
 * whole org holds what the checkpoint taken after the apply holds. A rewind
 * to it gives records their values back and dates them; a removal reads the
 * date alone.
 */
function heldAsApplied(held: Held, drift: EnvPlanDrift | undefined): boolean {
  if (drift === undefined || drift.differs || drift.unread !== undefined) return false;
  return [...held.objects.values()].every((counts) => counts.gone === 0 && counts.unread === 0);
}

/** What a resource's record counts come to across its runs' previews. */
interface Held {
  objects: Map<string, { present: number; gone: number; changed: number; unread: number }>;
  changedBy: Map<string, number>;
  refusals: string[];
  /**
   * What a removal would be refused for that a frozen resource's replace is
   * not asked here: what its purge fires is the reload's own dry run's to say,
   * of every load it replaces.
   */
  removalAlone: string[];
  /** The code of each refusal and of each of `removalAlone`, where its script gave one. */
  codes: Map<string, string>;
  failed: string[];
  /** What its verification FAILED, each object named. */
  verified: string[];
  /** What its verification did not check, in words: no drift, and not said held as written alone. */
  notChecked: string[];
}

function heldOf(previews: readonly EnvRunPreview[]): Held {
  const held: Held = {
    objects: new Map(),
    changedBy: new Map(),
    refusals: [],
    removalAlone: [],
    codes: new Map(),
    failed: [],
    verified: [],
    notChecked: [],
  };
  for (const run of previews) {
    if ('failed' in run) {
      held.failed.push(`run ${run.n}: ${run.failed}`);
      continue;
    }
    if ('nothing' in run) continue;
    const refreshed = run.refreshed;
    if (refreshed !== undefined && 'unread' in refreshed) {
      held.failed.push(`run ${run.n}: its verification did not say (${refreshed.unread})`);
    } else if (refreshed !== undefined) {
      held.verified.push(...refreshed.failed);
      const { notChecked } = refreshed;
      if (notChecked !== undefined && !held.notChecked.includes(notChecked)) {
        held.notChecked.push(notChecked);
      }
    }
    const { preview } = run.preview;
    for (const object of preview.objects) {
      const counts = held.objects.get(object.objectApiName) ?? {
        present: 0,
        gone: 0,
        changed: 0,
        unread: 0,
      };
      counts.present +=
        object.toDelete + object.keptChanged + (object.keptDependents ?? 0) + object.undeletable;
      counts.gone += object.alreadyGone + object.notVisible;
      counts.changed += object.changedSince;
      counts.unread += object.unread;
      held.objects.set(object.objectApiName, counts);
      for (const [userId, n] of Object.entries(object.changedBy)) {
        const name = preview.userNames[userId] ?? userId;
        held.changedBy.set(name, (held.changedBy.get(name) ?? 0) + n);
      }
    }
    for (const refusal of run.preview.refusals) {
      if (!held.refusals.includes(refusal)) held.refusals.push(refusal);
    }
    codesOf(held.codes, run.preview.refusals, run.preview.refusalCodes);
    if ('removalAlone' in run.preview) {
      held.removalAlone.push(...run.preview.removalAlone);
      const aloneCodes =
        'removalAloneCodes' in run.preview ? run.preview.removalAloneCodes : undefined;
      codesOf(held.codes, run.preview.removalAlone, aloneCodes);
    }
  }
  return held;
}

/** Keep the code of each refusal, where the script gave one for each. */
function codesOf(
  codes: Map<string, string>,
  refusals: readonly string[],
  given: readonly string[] | undefined,
): void {
  if (given?.length !== refusals.length) return;
  refusals.forEach((refusal, at) => codes.set(refusal, given[at] ?? ''));
}

/** What a removal of a resource's runs would be refused for now, whatever else its replace is. */
function removalRefusalsOf(held: Held): string[] {
  return [...held.refusals, ...held.removalAlone];
}

/**
 * The codes of what a removal of a resource's runs would be refused for, each
 * once, as its scripts name them; none for a refusal whose script gave none.
 */
function removalRefusalCodesOf(held: Held, refusals = removalRefusalsOf(held)): string[] {
  return [...new Set(refusals.flatMap((refusal) => held.codes.get(refusal) || []))];
}

/**
 * What would refuse a replace of `name` now, in words, and the codes the plan
 * would refuse it under: the removal of its own runs, and of those of what
 * depends on it at any remove, which runs again with it. A masking writes over
 * the same records: nothing runs again for it.
 */
function replaceRefusedFor(
  input: Pick<EnvPlanInput, 'resolved' | 'previews'>,
  name: string,
): { refusals: string[]; codes: string[] } {
  const again = new Set([name]);
  // In the order apply runs them: what a resource depends on comes before it.
  for (const resource of input.resolved.resources) {
    if (resource.kind !== 'mask' && resource.dependsOn.some((dep) => again.has(dep))) {
      again.add(resource.name);
    }
  }
  const refused = [...again].flatMap((each) => {
    const { refusals, codes } = heldOf(input.previews?.[each] ?? []);
    return refusals.map((refusal) => ({
      said: each === name ? refusal : `${each}, which runs again with it: ${refusal}`,
      code: codes.get(refusal) || RESOURCE_BLOCKED,
    }));
  });
  return {
    refusals: refused.map(({ said }) => said),
    codes: [...new Set(refused.map(({ code }) => code))],
  };
}

/** `codes` as a draft or an action carries them: none when there are none. */
function codedWith(codes: readonly string[]): { refusalCodes?: string[] } {
  return codes.length > 0 ? { refusalCodes: [...new Set(codes)] } : {};
}

/**
 * What a draft carries of the runs it takes back first: what their removal
 * would be refused for now, or that what the org holds of them could not be read.
 */
function takenBackFirst(
  held: Held,
): Pick<EnvActionDraft, 'refusal' | 'refusalCodes' | 'heldUnread'> {
  const refused = removalRefusalsOf(held);
  const unread = held.failed.length > 0;
  return {
    ...(refused.length > 0
      ? {
          refusal: `a removal of its runs would be refused now: ${refused.join(' ')}`,
          ...codedWith(removalRefusalCodesOf(held)),
        }
      : unread
        ? {
            refusal: `what the org holds of it could not be read (${held.failed.join('; ')}): plan again`,
          }
        : {}),
    ...(unread ? { heldUnread: true as const } : {}),
  };
}

function heldObjects(held: Held): EnvPlanObject[] {
  return [...held.objects].map(([object, counts]) => ({
    object,
    present: counts.present,
    gone: counts.gone,
    changed: counts.changed,
  }));
}

/** What drifted of a resource, in words, or nothing when the org holds it as written. */
function driftOf(held: Held): string | undefined {
  const parts = [...held.objects].flatMap(([object, counts]) => {
    const said = [
      counts.gone > 0 ? `${counts.gone} gone` : '',
      counts.changed > 0 ? `${counts.changed} changed` : '',
      counts.unread > 0 ? `${counts.unread} not read` : '',
    ].filter(Boolean);
    return said.length > 0 ? [`${object} ${said.join(', ')}`] : [];
  });
  if (held.verified.length > 0) parts.push(`its verification: ${held.verified.join('; ')}`);
  if (parts.length === 0) return undefined;
  const by = [...held.changedBy].sort((a, b) => b[1] - a[1]);
  const who =
    by.length > 0 ? ` (last changed by ${by.map(([name, n]) => `${name} ${n}`).join(', ')})` : '';
  return `${parts.join('; ')}${who}`;
}

/**
 * What a destroy, or a delete, does to a users resource: what the
 * environment added taken away, each user put back as it was, where the org
 * still holds what the run left. Never an address put back under `.invalid`,
 * which its owner confirmed or will; never a user deleted.
 */
export const USERS_TAKEN_BACK_WHY =
  'undone: the assignments and memberships the environment created deleted by id, each ' +
  'user put back as it was before; an address asked back stays, and no user is deleted';

/** Why a resource `state recover` rebuilt is replaced, whatever the file says of it. */
export const RECOVERED_WHY =
  'its state was recovered from its run files, which do not say what it was applied from';

/** Why a resource's last run calls for a replace, from its status. */
const STATUS_WHY: Readonly<Partial<Record<EnvResourceState['status'], string>>> = {
  applying:
    'its last run was stopped part way: what its run file says it wrote is deleted, then it runs again',
  partial: 'its last run was partial: the org refused records of it, or kept some of its records',
  failed: 'its last run failed',
  destroying: 'a removal of it was stopped part way',
};

/**
 * Why a users resource's last run calls for a replace, from its status: a
 * replace converges from what that run left, nothing taken back first.
 */
const USERS_STATUS_WHY: Readonly<Partial<Record<EnvResourceState['status'], string>>> = {
  applying: 'its last run was stopped part way: a run converges from what it left',
  partial: 'its last run was partial: the org refused changes to its users',
  failed: 'its last run failed',
  destroying: 'a removal of it was stopped part way',
};

/**
 * How the last run of a resource's former kind ended, once the file gives it
 * another: that run is taken back before the new kind runs, whatever a run
 * of either kind would do with what it left.
 */
const FORMER_STATUS_WHY: Readonly<Partial<Record<EnvResourceState['status'], string>>> = {
  applying: 'its last run was stopped part way',
  partial: 'its last run was partial',
  failed: 'its last run failed',
  destroying: 'a removal of it was stopped part way',
};

/** Why a resource's last run calls for a replace, from its status and the kind that ran it. */
function statusWhyOf(kept: EnvResourceState, kind: EnvResourceKind): string | undefined {
  const words =
    kept.kind === 'mask'
      ? MASK_STATUS_WHY
      : kept.kind !== kind
        ? FORMER_STATUS_WHY
        : kind === 'users'
          ? USERS_STATUS_WHY
          : STATUS_WHY;
  return words[kept.status];
}

/**
 * Why a resource cannot be planned, before anything of the org is read: a
 * forge resource whose source the plan did not read, or could not — its
 * fingerprint is of the org its alias reaches and the record its query names;
 * a frozen resource whose dataset the plan did not read, or is not the one
 * the file pins; a replay whose checkpoint the plan did not resolve to one
 * this machine keeps, which its fingerprint and its lines are of.
 */
function sourceRefusal(resource: EnvFileResource): string | undefined {
  if (resource.kind === 'frozen') {
    const read = resource.dataset.read;
    if (read === undefined)
      return `its dataset at ${resource.dataset.dir} was not read: plan again`;
    return 'refusal' in read ? read.refusal : undefined;
  }
  if (resource.kind === 'replay') {
    const read = resource.checkpoint.read;
    if (read === undefined) return 'its checkpoint was not resolved: plan again';
    return 'refusal' in read ? read.refusal : undefined;
  }
  if (resource.kind !== 'forge') return undefined;
  const read = resource.source.read;
  if (read === undefined) {
    return `its source, the ${resource.source.role} org, was not read: plan again`;
  }
  return 'refusal' in read ? read.refusal : undefined;
}

/**
 * The code of what refuses a resource's source, where it has one: the MCP
 * server's guard of real data, or a replay's checkpoint this machine does not
 * keep (`REPLAY_CHECKPOINT_NOT_FOUND`) or cannot read.
 */
function sourceRefusalCodes(resource: EnvFileResource): string[] {
  const read =
    resource.kind === 'forge'
      ? resource.source.read
      : resource.kind === 'replay'
        ? resource.checkpoint.read
        : undefined;
  return read !== undefined && 'refusal' in read && read.code !== undefined ? [read.code] : [];
}

/** The org to fill, as the plan's lines name it. */
function targetOf(input: Partial<Pick<EnvPlanInput, 'org'>>): string {
  return input.org?.alias ?? input.org?.organizationId ?? 'the org';
}

/** The line that takes the environment back, records changed since included. */
function destroyLineOf(input: Partial<Pick<EnvPlanInput, 'org' | 'destroyLine'>>): string {
  return input.destroyLine ?? wholeDestroyLine(targetOf(input));
}

/**
 * Each resource's action before its dry run is read: the file against the
 * state and what the org holds of it. In the order the plan lists them:
 * what is taken back first, the last applied first; then the file's
 * resources in the order apply runs them.
 */
export function classifyResources(
  input: Pick<
    EnvPlanInput,
    | 'resolved'
    | 'state'
    | 'previews'
    | 'replace'
    | 'replaceDrifted'
    | 'drift'
    | 'dryRuns'
    | 'maskStores'
  > &
    Partial<Pick<EnvPlanInput, 'org' | 'usersUnknown' | 'replayed' | 'runModes' | 'destroyLine'>>,
): EnvActionDraft[] {
  const { resolved, state, previews } = input;
  const quick = previews === undefined;
  const asked = new Set(input.replace ?? []);
  const live = new Map(liveResources(state));
  const inFile = new Set(resolved.resources.map((resource) => resource.name));
  const actions = new Map<string, EnvActionDraft>();

  for (const resource of resolved.resources) {
    const kept = live.get(resource.name);
    const unread = sourceRefusal(resource);
    const unreadCodes = unread !== undefined ? sourceRefusalCodes(resource) : [];
    const kind = resource.kind;
    const before = state?.resources[resource.name];
    const modeMoved =
      before?.kind === kind ? modeMovedWhy(resource, input.runModes?.[resource.name]) : undefined;
    if (kept === undefined) {
      actions.set(resource.name, {
        resource: resource.name,
        kind,
        action: 'create',
        why:
          before?.status === 'destroyed'
            ? 'deleted by an earlier destroy: applied again' +
              (modeMoved !== undefined ? `; ${modeMoved}` : '')
            : 'not applied to this org yet',
        objects: [],
        ...(unread !== undefined ? { refusal: unread, ...codedWith(unreadCodes) } : {}),
      });
      continue;
    }
    const held = heldOf(previews?.[resource.name] ?? []);
    const reasons: string[] = [];
    // A state rebuilt from its run files names no fingerprint: what the file
    // writes now cannot be said to be what was applied, nor to differ from it.
    if (kept.recovered === true) {
      reasons.push(RECOVERED_WHY);
    } else {
      // A fingerprint is chained through what the resource depends on: one it
      // depends on changed moves it too, which is said as that one's change.
      // Another kind is the file's own change, whatever this one reads outside it.
      reasons.push(
        ...(kept.kind !== kind
          ? [CHANGED_IN_FILE]
          : changedWhys(
              resource,
              kept.fingerprint,
              Object.fromEntries(
                resource.dependsOn.map((dep) => [dep, state?.resources[dep]?.fingerprint]),
              ),
              input.replayed?.[resource.name],
            )),
      );
      // Changed otherwise too, its fingerprint alone does not say the mode moved.
      if (reasons.length > 0 && modeMoved !== undefined && !reasons.includes(modeMoved)) {
        reasons.push(modeMoved);
      }
    }
    const statusWhy = statusWhyOf(kept, kind);
    if (statusWhy !== undefined) reasons.push(statusWhy);
    // A masking run again writes over the same records, and makes no new one.
    const changedDeps = resource.dependsOn.filter((dep) => {
      const action = actions.get(dep);
      return action !== undefined && RUNS.has(action.action) && action.kind !== 'mask';
    });
    if (changedDeps.length > 0) {
      reasons.push(
        `the resources it depends on run again, with new records: ${changedDeps.join(', ')}`,
      );
    }
    if (asked.has(resource.name)) reasons.push('--replace asks it');
    // A run of another kind takes back nothing of the one before: its runs
    // are taken back first, as their removal's preview says it can; a
    // masking is never unmasked, its store deleted.
    const kindChanged = kept.kind !== kind;
    if (kindChanged && kept.kind === 'mask') {
      reasons.push(
        maskDeleteWhy(
          'apply',
          resource.name,
          kept,
          maskPlaceOf(input, resource.name),
          `its kind changed from mask to ${kind}`,
        ),
      );
    } else if (kindChanged) {
      // A masking's or a users resource's objects are its own, said in its
      // words: what the former kind's runs left is counted here instead.
      const former =
        kind === 'mask' || kind === 'users'
          ? actionCountsOf({ kind: kept.kind, objects: heldObjects(held) })
          : '';
      reasons.push(
        `its kind changed from ${kept.kind} to ${kind}: what its runs created is deleted first` +
          (former !== '' ? `, ${former}` : ''),
      );
    }
    if (kind === 'mask' || kind === 'users') {
      const draft =
        kind === 'mask'
          ? maskDraft(resource.name, kept, reasons, input, quick)
          : usersDraft(resource.name, reasons, input, quick);
      // Of another kind until now, it runs again: refused by nothing of its own yet.
      actions.set(resource.name, { ...draft, ...(kindChanged ? takenBackFirst(held) : {}) });
      continue;
    }
    // What runs in a lower mode left is no drift of the run it goes by now.
    const runs = previews?.[resource.name] ?? [];
    const less =
      input.runModes !== undefined
        ? runsInLess(resource, kept, input.runModes[resource.name])
        : new Set<number>();
    const left = leftInLess(
      runs.flatMap((run) => (less.has(run.n) && 'preview' in run ? [run.preview] : [])),
    );
    const own = less.size > 0 ? heldOf(runs.filter((run) => !less.has(run.n))) : held;
    const seen = quick ? undefined : driftOf(own);
    const given = seen !== undefined && heldAsApplied(own, input.drift);
    const drift = given ? undefined : seen;
    if (reasons.length === 0 && drift !== undefined && input.replaceDrifted === true) {
      reasons.push(`its records drifted (${drift}), and --replace-drifted asks it`);
    }
    const objects = heldObjects(held);
    const unchecked = own.notChecked.map((said) => `; ${said}`).join('');
    const heldUnread = held.failed.length > 0 ? { heldUnread: true as const } : {};
    const refusal =
      unread ??
      (held.refusals.length > 0
        ? `a removal of its runs would be refused now: ${held.refusals.join(' ')}`
        : held.failed.length > 0
          ? `what the org holds of it could not be read (${held.failed.join('; ')}): plan again`
          : undefined);
    const removalCodes =
      unread !== undefined
        ? unreadCodes
        : held.refusals.length > 0
          ? removalRefusalCodesOf(held, held.refusals)
          : [];
    if (reasons.length > 0) {
      actions.set(resource.name, {
        resource: resource.name,
        kind,
        action: 'replace',
        why: `replaced: ${reasons.join('; ')}`,
        objects,
        ...heldUnread,
        ...(refusal !== undefined ? { refusal, ...codedWith(removalCodes) } : {}),
        ...(left.kept.length > 0
          ? {
              personalDataLeft: left.kept,
              leftNote: leftWords(left.kept, targetOf(input), 'would stay', destroyLineOf(input)),
            }
          : {}),
      });
    } else if (quick) {
      actions.set(resource.name, {
        resource: resource.name,
        kind,
        action: 'keep',
        why:
          `${appliedFrom(resource, input.replayed?.[resource.name])}; what the org holds of it ` +
          'was not read (--quick)',
        objects,
        ...(unread !== undefined ? { refusal: unread, ...codedWith(unreadCodes) } : {}),
      });
    } else if (unread !== undefined || held.failed.length > 0) {
      actions.set(resource.name, {
        resource: resource.name,
        kind,
        action: 'keep',
        why: appliedFrom(resource, input.replayed?.[resource.name]),
        objects,
        ...heldUnread,
        refusal:
          unread ??
          `what the org holds of it could not be read (${held.failed.join('; ')}): plan again`,
        ...codedWith(unreadCodes),
      });
    } else if (drift !== undefined || left.present.length > 0) {
      const refused =
        drift !== undefined ? replaceRefusedFor(input, resource.name) : { refusals: [], codes: [] };
      const drifted =
        drift === undefined
          ? 'applied, but '
          : `its records changed since it was applied: ${drift}. Left as they are` +
            (refused.refusals.length > 0
              ? ', the other resources applied all the same: replacing it would be refused now: ' +
                refused.refusals.join(' ')
              : `: --replace ${resource.name} or --replace-drifted replaces it`);
      const stays =
        left.present.length === 0
          ? ''
          : left.free
            ? leftFreeWords(left.present, targetOf(input), resource.name)
            : leftWords(left.present, targetOf(input), 'stay', destroyLineOf(input));
      actions.set(resource.name, {
        resource: resource.name,
        kind,
        action: 'drifted',
        why:
          (drift !== undefined && stays !== '' ? `${drifted}. And ${stays}` : drifted + stays) +
          unchecked,
        objects,
        ...(refused.codes.length > 0 ? { replaceRefusalCodes: refused.codes } : {}),
        ...(left.present.length > 0 ? { personalDataLeft: left.present } : {}),
      });
    } else {
      const records = objects.reduce((sum, object) => sum + (object.present ?? 0), 0);
      const since = objects.reduce((sum, object) => sum + (object.changed ?? 0), 0);
      actions.set(resource.name, {
        resource: resource.name,
        kind,
        action: 'keep',
        why:
          (given
            ? `applied, and the org holds its ${records} record(s) as the checkpoint taken after ` +
              `the apply holds them: ${since} written since hold their values again, as a rewind ` +
              'gives them back'
            : `applied, and the org holds its ${records} record(s) as written`) + unchecked,
        objects,
      });
    }
  }

  const deletes = removalOrder(
    state,
    [...live.keys()].filter((name) => !inFile.has(name)),
  ).map((name): EnvActionDraft => {
    const kept = live.get(name);
    if (kept?.kind === 'mask') {
      return {
        resource: name,
        kind: 'mask',
        action: 'delete',
        why: maskDeleteWhy('apply', name, kept, maskPlaceOf(input, name)),
        objects: maskKeptObjects(kept),
      };
    }
    const held = heldOf(previews?.[name] ?? []);
    return {
      resource: name,
      kind: live.get(name)?.kind ?? 'seed',
      action: 'delete',
      why:
        kept?.kind === 'users'
          ? `in the state, gone from the file: ${USERS_TAKEN_BACK_WHY}`
          : 'in the state, gone from the file: its records are deleted',
      objects: heldObjects(held),
      ...takenBackFirst(held),
    };
  });
  return [...deletes, ...resolved.resources.flatMap((r) => actions.get(r.name) ?? [])];
}

/**
 * A mask resource's action, from what it runs again for: replaced for its
 * reasons, masking again; or, for none, kept or drifted as its own dry run
 * reads what the org holds of it — the records its condition selects now,
 * against those it masked. Drafted before its dry run, it is kept, and
 * drafted again once the dry run has read the org.
 */
function maskDraft(
  name: string,
  kept: EnvResourceState,
  reasons: readonly string[],
  input: Pick<
    EnvPlanInput,
    'dryRuns' | 'replaceDrifted' | 'resolved' | 'state' | 'maskCreatedAfter'
  >,
  quick: boolean,
): EnvActionDraft {
  const draft = (
    action: EnvActionDraft['action'],
    why: string,
    objects: EnvPlanObject[] = [],
    refusal?: string,
  ): EnvActionDraft => ({
    resource: name,
    kind: 'mask',
    action,
    why,
    objects,
    // Refused here for nothing but what it could not read of the org.
    ...(refusal !== undefined ? { refusal, heldUnread: true } : {}),
  });
  if (reasons.length > 0) {
    // What it masked before is of a masking: not of the seed it was until now.
    const before = kept.kind === 'mask' ? `; ${maskReplaceWords(kept)}` : '';
    return draft('replace', `replaced: ${reasons.join('; ')}${before}`);
  }
  if (quick) {
    return draft(
      'keep',
      'applied from the same file; what the org holds of it was not read (--quick)',
    );
  }
  if (input.dryRuns === undefined) return draft('keep', 'applied from the same file');
  const dry = input.dryRuns[name];
  if (dry === undefined) {
    return draft('keep', 'applied from the same file', [], 'it was not dry-run: plan again');
  }
  if ('failed' in dry || dry.answer.tool !== DATAOPS_SCRIPT) {
    const said = 'failed' in dry ? dry.failed : `${nameOf(dry.answer.tool)} answered its dry run`;
    return draft(
      'keep',
      'applied from the same file',
      [],
      `what the org holds of it could not be read (its dry run: ${said}): plan again`,
    );
  }
  // What the resources applied after it created since, read in their own
  // runs, is theirs: a replay after a masking is no drift of it.
  const order = input.resolved.resources.map((resource) => resource.name);
  const own = input.resolved.resources.find((resource) => resource.name === name);
  const condition = own?.kind === 'mask' ? own.run.where : undefined;
  const held = maskHeldOf(
    kept,
    dry.answer,
    input.maskCreatedAfter?.[name] ?? createdAfterMasking(name, input.state, order, condition),
  );
  if (held.unread !== undefined) {
    return draft(
      'keep',
      'applied from the same file',
      held.objects,
      `what the org holds of it could not be read: ${held.unread}`,
    );
  }
  if (held.drift === undefined) {
    return draft('keep', maskKeptWhy(held.masked, held.theirs, held.nothingToMask), held.objects);
  }
  if (input.replaceDrifted === true) {
    return draft(
      'replace',
      `replaced: its condition selects other records than it masked (${held.drift}), and ` +
        `--replace-drifted asks it; ${maskReplaceWords(kept)}`,
      held.objects,
    );
  }
  return draft('drifted', maskDriftWhy(name, held.drift), held.objects);
}

/**
 * A users resource's action, from what it runs again for: replaced for its
 * reasons, converging from its last run; or, for none, kept or drifted as
 * its own plan, the last run named, reads the org: a user held as that run
 * left it has nothing to change, one frozen again or whose assignment was
 * taken away is drift. Drafted before its plan, it is kept, and drafted
 * again once its plan has read the org.
 */
function usersDraft(
  name: string,
  reasons: readonly string[],
  input: Pick<EnvPlanInput, 'dryRuns' | 'replaceDrifted' | 'usersUnknown'>,
  quick: boolean,
): EnvActionDraft {
  const draft = (
    action: EnvActionDraft['action'],
    why: string,
    objects: EnvPlanObject[] = [],
    refusal?: string,
  ): EnvActionDraft => ({
    resource: name,
    kind: 'users',
    action,
    why,
    objects,
    // Refused here for nothing but what it could not read of the org.
    ...(refusal !== undefined ? { refusal, heldUnread: true } : {}),
  });
  // Its last run stopped before it answered, and nobody can say which run
  // of the script it was: said, never guessed.
  const unknown = input.usersUnknown?.[name];
  const said = unknown !== undefined ? [...reasons, unknown] : reasons;
  if (reasons.length > 0) return draft('replace', `replaced: ${said.join('; ')}`);
  if (quick) return draft('keep', 'applied from the same file; no word on its users (--quick)');
  if (input.dryRuns === undefined) return draft('keep', 'applied from the same file');
  const dry = input.dryRuns[name];
  if (dry === undefined) {
    return draft('keep', 'applied from the same file', [], 'it was not dry-run: plan again');
  }
  if ('failed' in dry || dry.answer.tool !== USERS_SCRIPT) {
    const said = 'failed' in dry ? dry.failed : `${nameOf(dry.answer.tool)} answered its plan`;
    return draft(
      'keep',
      'applied from the same file',
      [],
      `what the org holds of its users could not be read (its plan: ${said}): plan again`,
    );
  }
  const held = usersHeldOf(withoutEmailsToPeopleRefusal(dry.answer));
  if (held.unread !== undefined) {
    return draft(
      'keep',
      'applied from the same file',
      held.objects,
      `what the org holds of its users could not be read: ${held.unread}`,
    );
  }
  if (held.drift === undefined) return draft('keep', usersKeptWhy(held.users), held.objects);
  if (input.replaceDrifted === true) {
    return draft(
      'replace',
      `replaced: its users changed since it was applied (${held.drift}), and --replace-drifted ` +
        'asks it; a run converges from what the last one left',
      held.objects,
    );
  }
  return {
    ...draft('drifted', usersDriftWhy(name, held.drift, held.refused), held.objects),
    ...(held.refusedCodes !== undefined ? { replaceRefusalCodes: held.refusedCodes } : {}),
  };
}

/** Where a plan says a mask resource's store is, and the org a restore of it would name. */
function maskPlaceOf(
  input: Pick<EnvPlanInput, 'maskStores' | 'state'> & Partial<Pick<EnvPlanInput, 'org'>>,
  name: string,
): MaskPlace {
  const store = input.maskStores?.[name];
  const org = input.org ?? input.state?.org;
  return {
    alias: org?.alias ?? org?.organizationId ?? '<alias>',
    ...(store !== undefined ? { store } : {}),
  };
}

/** What a mask resource's last run masked, per object: what stays masked whatever a destroy does. */
function maskKeptObjects(kept: Pick<EnvResourceState, 'runs'>): EnvPlanObject[] {
  return (kept.runs.at(-1)?.objects ?? []).map((object) => ({
    object: object.objectApiName,
    present: object.masked ?? 0,
  }));
}

/**
 * The resources each resource depends on that run in the same apply before
 * it: its dry run read the org before they wrote, so what it draws from
 * their records — the existing parents of a relation — it could not count.
 * A masking writes over records the org holds, and creates none.
 */
export function readBefore(
  resolved: EnvFileResolved,
  drafts: ReadonlyArray<Pick<EnvActionDraft, 'resource' | 'action' | 'kind'>>,
): Map<string, string[]> {
  const running = new Set(drafts.filter((d) => RUNS.has(d.action)).map((d) => d.resource));
  const writing = new Set(
    drafts.filter((d) => RUNS.has(d.action) && d.kind !== 'mask').map((d) => d.resource),
  );
  const out = new Map<string, string[]>();
  for (const resource of resolved.resources) {
    if (!running.has(resource.name)) continue;
    const before = resource.dependsOn.filter((dep) => writing.has(dep));
    if (before.length > 0) out.set(resource.name, before);
  }
  return out;
}

/**
 * The replay resources `name` runs after, in the order apply runs them: those
 * it depends on, by `dependsOn` or by a relation's parents, and those what it
 * depends on runs after, at any remove.
 */
function replaysBefore(resolved: EnvFileResolved, name: string): string[] {
  const byName = new Map(resolved.resources.map((resource) => [resource.name, resource]));
  const seen = new Set<string>();
  const next = [...(byName.get(name)?.dependsOn ?? [])];
  while (next.length > 0) {
    const dep = next.pop() ?? '';
    if (seen.has(dep) || dep === name) continue;
    seen.add(dep);
    next.push(...(byName.get(dep)?.dependsOn ?? []));
  }
  return resolved.resources
    .filter((resource) => resource.kind === 'replay' && seen.has(resource.name))
    .map((resource) => resource.name);
}

/**
 * What the plan says of a seed that runs after a replay: its records are
 * written beside those the replay puts back from the checkpoint, never in
 * their place. Said, never refused: a seed after the replay may be wanted,
 * and the recipe after a refresh runs one. Nothing for another kind, nor for
 * a seed no replay runs before.
 */
function seedAfterReplayNotes(resolved: EnvFileResolved, resource: EnvFileResource): string[] {
  if (resource.kind !== 'seed') return [];
  const replays = replaysBefore(resolved, resource.name);
  if (replays.length === 0) return [];
  const one = replays.length === 1;
  return [
    `it runs after the ${one ? 'replay' : 'replays'} ${replays.join(', ')}: what it writes is ` +
      `added to the records the ${one ? 'replay puts' : 'replays put'} back from ` +
      `${one ? 'the checkpoint' : 'their checkpoints'}, never in their place; leave it out of ` +
      `the file if the ${one ? 'checkpoint already holds' : 'checkpoints already hold'} the ` +
      'data it would seed',
  ];
}

/** Add the counts of a dry run to an action's objects, by object. */
function withWouldCreate(objects: EnvPlanObject[], count: EnvDryRunCount): EnvPlanObject[] {
  const merged = objects.map((object) => ({ ...object }));
  for (const counted of count.objects) {
    const said = {
      wouldCreate: counted.wouldCreate,
      ...(counted.atMost === true ? { atMost: true as const } : {}),
    };
    const at = merged.find((object) => object.object === counted.object);
    if (at) Object.assign(at, said);
    else merged.push({ object: counted.object, ...said });
  }
  return merged;
}

/**
 * What a dry run counted, read as its kind reads it. A seed relation may draw
 * existing parents from what the resources it depends on write first in the
 * same apply: its dry run read the org before they did, and counted none of
 * those, which the file's count then stands in for, as the most it writes.
 */
function countOf(
  resolved: EnvFileResolved,
  name: string,
  answer: EnvDryRunAnswer,
  readTooEarly: boolean,
): { count: EnvDryRunCount } {
  const resource = resolved.resources.find((each) => each.name === name);
  const drawn = readTooEarly && resource !== undefined ? drawnCountsOf(resource) : undefined;
  // The emails to people are the plan's own gate, summed: never a block of one resource.
  const count = dryRunCountOf(withoutEmailsToPeopleRefusal(answer), drawn);
  const target = resource !== undefined ? targetRefusalOf(resource, answer) : undefined;
  // What the resource asks beside what its dry run ran: a verification under the same bound.
  const bound = resource !== undefined ? boundNoteOf(resource, answer) : undefined;
  return {
    count: {
      ...count,
      ...requestsOf(resource, answer),
      ...(target !== undefined && count.refusal === undefined ? { refusal: target } : {}),
      ...(bound !== undefined ? { notes: [...(count.notes ?? []), bound] } : {}),
    },
  };
}

/** Whether a resource's records hang from records the org holds before its run. */
function drawsFromEarlier(resolved: EnvFileResolved, name: string): boolean {
  const resource = resolved.resources.find((each) => each.name === name);
  return resource !== undefined && (drawnCountsOf(resource)?.size ?? 0) > 0;
}

/** The resources of `deps` a seed resource's relations draw their parents from. */
function drawnFromAmong(
  resolved: EnvFileResolved,
  name: string,
  deps: readonly string[],
): string[] {
  const resource = resolved.resources.find((each) => each.name === name);
  if (resource?.kind !== 'seed') return [];
  const from = new Set((resource.run.draws ?? []).map((draw) => draw.from));
  return deps.filter((dep) => from.has(dep));
}

/**
 * What a dry run counted that a run is held to: its records in all, as its
 * kind counts them. A forge run is given it as its `--max-total`, so a
 * scope that widened since its dry run is refused before its first write.
 */
export function dryRunTotalOf(dry: EnvDryRun | undefined): number | undefined {
  return dry !== undefined && 'answer' in dry ? dryRunCountOf(dry.answer).total : undefined;
}

/**
 * The codes of the day's sums, which refuse an apply whose resources each
 * fit and together do not: the plan's own, apart from those its scripts give
 * a resource alone (a seed's `SEED_STORAGE_EXCEEDED`, a clone's
 * `STORAGE_EXCEEDED`), which a pipeline could not tell them from.
 */
export const ENV_API_REQUESTS_EXCEEDED = 'ENV_API_REQUESTS_EXCEEDED';
export const ENV_STORAGE_EXCEEDED = 'ENV_STORAGE_EXCEEDED';
export const ENV_EMAILS_EXCEEDED = 'ENV_EMAILS_EXCEEDED';

/**
 * The code of a resource the plan blocks for what its script gave no code
 * of: its source or what the org holds of it not read, its dry run that did
 * not answer, its draws refused. A plan blocked so said no code at all.
 */
export const RESOURCE_BLOCKED = 'RESOURCE_BLOCKED';

/** The codes of a blocked resource: its script's, or {@link RESOURCE_BLOCKED} when it gave none. */
function codesOfBlocked(action: Pick<EnvAction, 'refusalCodes'>): readonly string[] {
  return action.refusalCodes !== undefined && action.refusalCodes.length > 0
    ? action.refusalCodes
    : [RESOURCE_BLOCKED];
}

/** What the summed gates refuse, each in its own words and under its code, against what the target has left. */
function summedRefusals(gates: EnvPlan['gates'], alias: string): RunRefusal[] {
  const refusals: RunRefusal[] = [];
  const { apiRequests, storage, emails } = gates;
  if (apiRequests.leftToday !== undefined && apiRequests.estimate > apiRequests.leftToday) {
    refusals.push({
      code: ENV_API_REQUESTS_EXCEEDED,
      message:
        `The resources the plan writes take about ${apiRequests.estimate} API requests, and ` +
        `${alias} has ${apiRequests.leftToday} left today: the apply would stop part way. ` +
        'Apply once the org has requests to spare — the limit is counted over the last 24 ' +
        'hours — or write fewer records.',
    });
  }
  if (storage.left !== undefined && storage.bytes > storage.left) {
    refusals.push({
      code: ENV_STORAGE_EXCEEDED,
      message:
        `The resources the plan writes take about ${formatMB(storage.bytes / BYTES_PER_MB)} MB ` +
        `of data storage, and ${alias} has ${storageLeftWords(storage, alias) ?? ''}: ` +
        'the org would refuse records part way. Write fewer records, or free storage first.',
    });
  }
  for (const limit of emails) {
    if (limit.left !== undefined && limit.emails > limit.left) {
      refusals.push({
        code: ENV_EMAILS_EXCEEDED,
        message:
          `The resources the plan writes make ${alias} send ${limit.emails} ${limit.limit} ` +
          `emails, and it has ${limit.left} left today: each resource alone may fit, the day ` +
          'does not. Apply the resources over two days, or keep the automation that sends ' +
          'them quiet.',
      });
    }
  }
  return refusals;
}

/**
 * The day's budget, summed across the resources the plan writes, each by
 * the action it was drafted with: a resource blocked still counts what it
 * would write. A removal's requests are not estimated, and are said to be
 * left out, but for a reload's purge, which its dry run counts.
 */
function sumGates(
  resources: readonly EnvFileResource[],
  drafts: readonly EnvActionDraft[],
  dryRuns: EnvPlanInput['dryRuns'],
  budget: EnvBudget | undefined,
  before: ReadonlyMap<string, string[]>,
  checkpoints: ReturnType<typeof checkpointRequestsOf>,
  acceptUserEmails = false,
): EnvPlan['gates'] {
  // A checkpoint's take reads every record of the org: its requests are the day's too.
  let estimate = checkpoints.estimate;
  let bytes = 0;
  const emails = new Map<EnvEmailLimit, number>();
  const notCounted: string[] = [...checkpoints.notCounted];
  let people: number | undefined;
  for (const draft of drafts) {
    const dry = dryRuns?.[draft.resource];
    // A masking is never taken back: its replace runs again, and its delete
    // deletes its store, on this machine. A users resource's replace
    // converges in one run, nothing taken back first. A frozen resource's is a
    // reload, whose own estimate counts the purge.
    const purgeCounted =
      draft.kind === 'frozen' &&
      dry !== undefined &&
      'answer' in dry &&
      dryRunCountOf(dry.answer).apiRequests !== undefined;
    if (
      (draft.action === 'delete' || draft.action === 'replace') &&
      draft.kind !== 'mask' &&
      !(draft.action === 'replace' && (draft.kind === 'users' || purgeCounted))
    ) {
      notCounted.push(`the removal of the runs of ${draft.resource}`);
    }
    if (!RUNS.has(draft.action)) continue;
    if (draft.kind === 'users') people ??= 0;
    if (dry === undefined || 'failed' in dry) {
      notCounted.push(`the run of ${draft.resource}, not dry-run`);
      continue;
    }
    const deps = before.get(draft.resource);
    if (deps !== undefined) {
      notCounted.push(
        draft.kind === 'mask'
          ? `what ${draft.resource} masks of the records ${deps.join(', ')} writes first`
          : `what ${draft.resource} draws from the records ${deps.join(', ')} writes first`,
      );
    }
    const count = dryRunCountOf(dry.answer);
    const resource = resources.find(({ name }) => name === draft.resource);
    const { apiRequests } = requestsOf(resource, dry.answer);
    if (apiRequests === undefined) {
      notCounted.push(
        `the requests of the run of ${draft.resource}, which its script does not estimate`,
      );
    } else {
      estimate += apiRequests;
    }
    bytes += count.storageBytes;
    for (const { limit, emails: n } of count.emails) {
      emails.set(limit, (emails.get(limit) ?? 0) + n);
    }
    if (count.emailsToPeople !== undefined) people = (people ?? 0) + count.emailsToPeople;
  }
  const api = budget?.apiRequests;
  const mail = budget?.emails;
  return {
    apiRequests: {
      estimate,
      ...(api !== undefined && !('unread' in api) ? { leftToday: api.remaining } : {}),
      partial: notCounted.length > 0,
      ...(notCounted.length > 0 ? { notCounted } : {}),
      ...(api !== undefined && 'unread' in api ? { unread: api.unread } : {}),
      ...(budget === undefined ? { unread: 'not read: --quick' } : {}),
    },
    storage: storageGateOf(bytes, budget?.storage),
    emails: [...emails].map(([limit, n]) => {
      const left = mail !== undefined && !('unread' in mail) ? mail[limit]?.remaining : undefined;
      return { limit, emails: n, ...(left !== undefined ? { left } : {}) };
    }),
    // Of the users resources the apply runs: what Salesforce sends to people,
    // which no daily limit counts and only the line accepts.
    ...(people !== undefined
      ? { emailsToPeople: { count: people, accepted: acceptUserEmails } }
      : {}),
  };
}

/**
 * What refuses an apply that would have Salesforce email people the line did
 * not accept: each users resource that would, and how many. Undefined when
 * none would, or the line accepted them.
 */
function emailsToPeopleRefusal(
  gates: EnvPlan['gates'],
  actions: readonly EnvAction[],
): string | undefined {
  const people = gates.emailsToPeople;
  if (people === undefined || people.count === 0 || people.accepted) return undefined;
  const each = actions.flatMap((action) => {
    const n = action.gates?.emailsToPeople ?? 0;
    if (action.kind !== 'users' || !RUNS.has(action.action) || n === 0) return [];
    return [
      `${action.resource} has Salesforce email ${n} ${n === 1 ? 'person' : 'people'} (the ` +
        `confirmation of ${n === 1 ? 'an address' : `${n} addresses`} asked back)`,
    ];
  });
  return (
    `${each.join(', ')}, which only the line accepts: --accept-user-emails. Nothing was ` +
    'written.'
  );
}

/**
 * What applying the file to the org would do, from what the command line
 * read: see the module's comment. Writes nothing.
 */
export function envPlan(input: EnvPlanInput): EnvPlan {
  const quick = input.previews === undefined;
  const drafts = classifyResources(input);
  const before = readBefore(input.resolved, drafts);
  const actions: EnvAction[] = drafts.map((draft) => {
    let objects = draft.objects;
    let gates: EnvActionGates | undefined;
    let refusal = draft.refusal;
    /** The codes of what `refusal` says, where its script gave them: none for the plan's own words. */
    let codes: readonly string[] = draft.refusal !== undefined ? (draft.refusalCodes ?? []) : [];
    const dry = RUNS.has(draft.action) ? input.dryRuns?.[draft.resource] : undefined;
    // A relation of it may draw existing parents from what they write: its
    // dry run read the org before they did, and counted none of those.
    const deps = before.get(draft.resource);
    const drawn = deps !== undefined && drawsFromEarlier(input.resolved, draft.resource);
    const draws = RUNS.has(draft.action) ? input.draws?.[draft.resource] : undefined;
    if (draws !== undefined && draws.refusals.length > 0) {
      refusal ??= draws.refusals.join(' ');
    }
    let dryNotes: string[] = [];
    // A users resource's plan names each user and what a run would change:
    // read for what is kept as for what runs.
    const usersRead = input.dryRuns?.[draft.resource];
    const users =
      draft.kind === 'users' && usersRead !== undefined && 'answer' in usersRead
        ? usersRead.answer.tool === USERS_SCRIPT
          ? usersRead.answer.users
          : undefined
        : undefined;
    if (dry !== undefined && 'failed' in dry) {
      // Refused by its script, as the real run would be: said in its words,
      // under its code, as what a dry run says a real run would meet. Each
      // record Id in them is said as a count, as the line the script said
      // live was relayed: the plan, the apply and their `--json` reach a
      // pipeline's log, and `--out` keeps them. Live, the clone's refusal of
      // a UserLicense root named it by its Id in both.
      if (dry.refused !== undefined && refusal === undefined) {
        refusal = `its own dry run says a real run would be refused: ${withoutRecordIds(dry.refused.message)}`;
        codes = [dry.refused.code];
      }
      refusal ??= `its dry run did not answer: ${dry.failed}`;
    } else if (dry !== undefined) {
      const counted = countOf(input.resolved, draft.resource, dry.answer, deps !== undefined);
      objects = withWouldCreate(objects, counted.count);
      gates = {
        ...(counted.count.apiRequests !== undefined
          ? { apiRequests: counted.count.apiRequests }
          : {}),
        storageBytes: counted.count.storageBytes,
        emails: counted.count.emails,
        ...(counted.count.emailsToPeople !== undefined
          ? { emailsToPeople: counted.count.emailsToPeople }
          : {}),
      };
      const own = counted.count.refusal;
      if (own !== undefined && refusal === undefined) {
        refusal = `its own dry run says a real run would be refused: ${withoutRecordIds(own)}`;
        codes = counted.count.refusalCodes ?? [];
      }
      dryNotes = [
        ...(counted.count.notes ?? []),
        ...(draft.action === 'create' ? (counted.count.createNotes ?? []) : []),
      ];
    } else if (RUNS.has(draft.action) && !quick) {
      refusal ??= 'it was not dry-run: plan again';
    }
    // The resources it draws its parents from by their ids, among those that
    // run first: nobody knows their records before they run.
    const unknown = deps !== undefined ? drawnFromAmong(input.resolved, draft.resource, deps) : [];
    const counted =
      deps !== undefined && dry !== undefined && draft.kind === 'mask'
        ? `; its dry run read the org before ${deps.join(', ')} writes: what they write under ` +
          'its condition it masks too, uncounted here'
        : deps !== undefined && dry !== undefined && drawn
          ? unknown.length > 0
            ? `; it draws its parents from the records ${unknown.join(', ')} creates in this ` +
              'apply, which nobody knows before it runs: counted at most as the file gives it'
            : `; its dry run read the org before ${deps.join(', ')} writes: what it draws from ` +
              'those records is counted at most as the file gives it'
          : '';
    // What its own dry run says of the load (encrypted fields, rewritten
    // picklists) goes with why; what the file asks of its data (real data
    // from production, a masking one-way) on lines of its own.
    const why = `${draft.why}${counted}${dryNotes.length > 0 ? `; ${dryNotes.join('; ')}` : ''}`;
    const resource = input.resolved.resources.find((each) => each.name === draft.resource);
    // What stays in the org as an earlier version wrote it, where nothing runs again.
    const copied =
      draft.action === 'keep' || draft.action === 'drifted'
        ? input.fieldsCopied?.[draft.resource]
        : undefined;
    const notes =
      resource !== undefined && RUNS.has(draft.action)
        ? [
            ...notesOf(resource, maskPlaceOf(input, draft.resource)),
            ...seedAfterReplayNotes(input.resolved, resource),
            ...(draft.leftNote !== undefined ? [draft.leftNote] : []),
          ]
        : copied !== undefined
          ? [
              fieldsCopiedNote(
                copied,
                draft.resource,
                targetOf(input),
                input.fieldsEmpty?.[draft.resource],
              ),
            ]
          : [];
    return {
      resource: draft.resource,
      kind: draft.kind,
      action: refusal !== undefined ? 'blocked' : draft.action,
      why,
      objects,
      ...(draws !== undefined && draws.draws.length > 0 ? { draws: draws.draws } : {}),
      ...(gates !== undefined ? { gates } : {}),
      ...(refusal !== undefined ? { refusal, ...codedWith(codes) } : {}),
      ...(draft.heldUnread !== undefined ? { heldUnread: draft.heldUnread } : {}),
      ...(draft.replaceRefusalCodes !== undefined
        ? { replaceRefusalCodes: draft.replaceRefusalCodes }
        : {}),
      ...(draft.personalDataLeft !== undefined ? { personalDataLeft: draft.personalDataLeft } : {}),
      ...(copied !== undefined
        ? {
            personalFieldsCopied: Object.fromEntries(
              Object.entries(copied).map(([object, fields]) => [object, [...fields]]),
            ),
          }
        : {}),
      ...(notes.length > 0 ? { notes } : {}),
      ...(users !== undefined ? { users } : {}),
    };
  });

  const file = input.resolved.checked.file;
  const checkpoints = planCheckpointsOf(
    checkpointStepsOf(
      file,
      input.state,
      drafts.some((draft) => WRITES.has(draft.action)),
    ),
    quick ? undefined : (input.checkpointEstimate ?? { unread: 'not estimated' }),
    // What a masking writes over is in the org already, and in the take's estimate.
    actions
      .filter((action) => RUNS.has(action.action) && action.kind !== 'mask')
      .flatMap((action) => action.objects)
      .reduce((sum, object) => sum + (object.wouldCreate ?? 0), 0),
  );
  const gates = {
    ...sumGates(
      input.resolved.resources,
      drafts,
      input.dryRuns,
      input.budget,
      before,
      checkpointRequestsOf(checkpoints),
      input.acceptUserEmails === true,
    ),
    ...stagingGateOf(drafts, input, input.staging),
  };
  const alias = input.org.alias ?? input.org.organizationId;
  // What the users resources of the file meet together, which no plan of one reads.
  for (const [name, moved] of usersMovedRefusals(actions)) {
    const action = actions.find((each) => each.resource === name);
    if (action === undefined || action.action === 'blocked') continue;
    action.action = 'blocked';
    action.refusal = moved.message;
    action.refusalCodes = [moved.code];
  }
  const summedAll = [
    ...summedRefusals(gates, alias),
    ...usersLicenseRefusals(actions, input.dryRuns),
  ];
  const summed = summedAll.map(({ message }) => message);
  // Those blocked by their own refusal, before the sums block the others.
  const blockedOwn = actions.filter((action) => action.action === 'blocked');
  if (summed.length > 0) {
    for (const action of actions) {
      if (!writes(action)) continue;
      action.refusal = summed.join(' ');
      action.action = 'blocked';
    }
  }

  const blocked = actions.filter((action) => action.action === 'blocked');
  const people = emailsToPeopleRefusal(gates, actions);
  const staging = stagingGateRefusal(gates, alias, 'apply', input.staging);
  const refusal =
    input.refusal ??
    (summed.length > 0
      ? `${summed.join(' ')} Nothing was written.`
      : blocked.length > 0
        ? `${blocked.length === 1 ? 'A resource is' : `${blocked.length} resources are`} ` +
          `blocked, and the apply refuses before its first write: ` +
          `${blocked.map((action) => `${action.resource} (${action.refusal ?? action.why})`).join('; ')}`
        : undefined) ??
    people ??
    staging?.message ??
    checkpointRefusalOf(checkpoints);
  // The codes of what `refusal` says, as a destroy's and an apply's carry
  // theirs: the guard's; the blocked resources', their scripts' or
  // RESOURCE_BLOCKED, then the day's sums'; or the checkpoint script's. A
  // plan refused for its sums, or for a resource its script gave no code of,
  // said none, and a pipeline read the code of a refused plan from no key.
  const refusalCodes =
    input.refusal !== undefined
      ? [...(input.refusalCodes ?? [])]
      : summed.length > 0
        ? [...blockedOwn.flatMap(codesOfBlocked), ...summedAll.map(({ code }) => code)]
        : blocked.length > 0
          ? blocked.flatMap(codesOfBlocked)
          : people !== undefined
            ? [USERS_EMAILS_NOT_ACCEPTED]
            : staging !== undefined
              ? [staging.code]
              : checkpoints.flatMap((checkpoint) =>
                  checkpoint.refusal !== undefined ? [checkpoint.refusal.code] : [],
                );
  // A Frozen load's dry run counts its emails, which the day's gate adds: it
  // counted none, and a load of 73 contacts into a Developer Edition of 15
  // single emails a day was let through, said nothing of.
  const warnings = [...(input.warnings ?? []), ...checkpointWarningsOf(file, input.state)];

  const count = (kind: EnvActionKind): number =>
    actions.filter((action) => action.action === kind).length;
  const state = input.state;
  return {
    env: input.resolved.checked.file.name,
    org: input.org,
    state:
      state !== undefined
        ? { found: true, serial: state.serial }
        : {
            found: false,
            ...(input.refreshed !== undefined ? { refreshed: input.refreshed } : {}),
          },
    actions,
    totals: {
      create: count('create'),
      keep: count('keep'),
      replace: count('replace'),
      delete: count('delete'),
      drifted: count('drifted'),
      blocked: count('blocked'),
    },
    gates,
    ...(checkpoints.length > 0 ? { checkpoints } : {}),
    ...(input.drift !== undefined ? { drift: input.drift } : {}),
    ...(refusal !== undefined ? { refusal, ...codedWith(refusalCodes) } : {}),
    ...(quick ? { quick: true as const } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * What a destroy would take back: every resource the state holds, the last
 * applied first, each with what the org holds of it, as its runs' previews
 * read it with the destroy's own switches. A resource whose removal a
 * preview says would be refused now is blocked, and the destroy with it,
 * before its first delete: taken back part way, the resources before it
 * would be gone and its own records would keep theirs.
 */
export function destructionPlan(
  input: Pick<
    EnvPlanInput,
    'resolved' | 'org' | 'state' | 'previews' | 'warnings' | 'maskStores' | 'staging'
  >,
): EnvPlan {
  const names = removalOrder(
    input.state,
    liveResources(input.state).map(([name]) => name),
  );
  const actions: EnvAction[] = names.map((name) => {
    const kept = input.state?.resources[name];
    // Never unmasked: its store goes, and its records stay as they are.
    if (kept?.kind === 'mask') {
      return {
        resource: name,
        kind: 'mask',
        action: 'delete',
        why: maskDeleteWhy('destroy', name, kept, maskPlaceOf(input, name)),
        objects: maskKeptObjects(kept),
      };
    }
    const held = heldOf(input.previews?.[name] ?? []);
    const refused = removalRefusalsOf(held);
    const refusal =
      refused.length > 0
        ? `a removal of its runs would be refused now: ${refused.join(' ')}`
        : held.failed.length > 0
          ? `what the org holds of it could not be read (${held.failed.join('; ')}): run destroy again`
          : undefined;
    const codes = refused.length > 0 ? removalRefusalCodesOf(held) : [];
    const notes = relationsPreviewNotes(
      (input.previews?.[name] ?? []).flatMap((run) => ('preview' in run ? [run.preview] : [])),
    );
    return {
      resource: name,
      kind: kept?.kind ?? 'seed',
      action: refusal !== undefined ? 'blocked' : 'delete',
      why:
        kept?.kind === 'users'
          ? `${USERS_TAKEN_BACK_WHY}, after every other resource`
          : 'deleted by destroy, into the recycle bin',
      objects: heldObjects(held),
      ...(refusal !== undefined ? { refusal } : {}),
      ...(codes.length > 0 ? { refusalCodes: codes } : {}),
      ...(notes.length > 0 ? { notes } : {}),
    };
  });
  const blocked = actions.filter((action) => action.action === 'blocked');
  const blockedCodes = [...new Set(blocked.flatMap(codesOfBlocked))];
  const removals = actions
    .filter((action) => action.kind !== 'mask')
    .map((action) => `the removal of the runs of ${action.resource}`);
  const state = input.state;
  const staging = stagingGateOf(actions, input, input.staging);
  const unconfirmed = stagingGateRefusal(
    staging,
    input.org.alias ?? input.org.organizationId,
    'destroy',
    input.staging,
  );
  return {
    env: input.resolved.checked.file.name,
    org: input.org,
    state: state !== undefined ? { found: true, serial: state.serial } : { found: false },
    actions,
    totals: {
      create: 0,
      keep: 0,
      replace: 0,
      delete: actions.length - blocked.length,
      drifted: 0,
      blocked: blocked.length,
    },
    gates: {
      apiRequests: {
        estimate: 0,
        partial: removals.length > 0,
        ...(removals.length > 0 ? { notCounted: removals } : {}),
      },
      storage: { bytes: 0 },
      emails: [],
      ...staging,
    },
    ...(blocked.length > 0
      ? {
          refusal:
            `${blocked.map((action) => `${action.resource}: ${action.refusal ?? ''}`).join(' ')} ` +
            'Nothing was deleted.',
          refusalCodes: blockedCodes,
        }
      : unconfirmed !== undefined
        ? { refusal: unconfirmed.message, refusalCodes: [unconfirmed.code] }
        : {}),
    ...(input.previews === undefined ? { quick: true as const } : {}),
    ...(input.warnings !== undefined && input.warnings.length > 0
      ? { warnings: [...input.warnings] }
      : {}),
  };
}

/** Whether the plan would write or delete anything: what `--fail-on-change` exits 3 on. */
export function planChanges(plan: Pick<EnvPlan, 'actions'>): boolean {
  return plan.actions.some((action) => action.action !== 'keep' && action.action !== 'drifted');
}

/**
 * Whether the org no longer holds the environment as applied: what
 * `--fail-on-drift` exits 3 on. With a checkpoint taken after the last apply,
 * the whole org is held to it, and one that could not be compared with it is
 * not taken for one that holds it; records a reset gave back their values
 * are kept, as their resource is. A resource applied whose records could not
 * be read is not taken for one the org holds either.
 */
export function planDrifts(plan: Pick<EnvPlan, 'actions' | 'drift'>): boolean {
  return planMoved(plan) || unreadResourcesOf(plan).length > 0;
}

/**
 * The resources whose records could not be read, by name. None where the
 * whole org was read against the checkpoint taken after the last apply, but
 * for users, of whom no checkpoint holds the activation nor the accesses.
 */
export function unreadResourcesOf(plan: Pick<EnvPlan, 'actions' | 'drift'>): string[] {
  return plan.actions
    .filter(
      (action) =>
        action.heldUnread === true && (plan.drift === undefined || action.kind === 'users'),
    )
    .map(({ resource }) => resource);
}

/** Whether the org was read, and no longer holds the environment as applied; or the whole org was not compared. */
export function planMoved(plan: Pick<EnvPlan, 'actions' | 'drift'>): boolean {
  const drift = plan.drift;
  if (drift !== undefined && (drift.differs || drift.unread !== undefined)) return true;
  // The whole org holds what the checkpoint after the apply holds: so does what it keeps.
  const asApplied = drift !== undefined;
  return plan.actions.some(
    (action) =>
      action.action === 'drifted' ||
      (!(asApplied && action.action === 'keep') &&
        action.objects.some((object) => (object.gone ?? 0) > 0 || (object.changed ?? 0) > 0)),
  );
}

/** An action's counts, per object, as the plan says them: `Account 3 to write, 1 changed`. */
export function actionCountsOf(action: Pick<EnvAction, 'kind' | 'objects'>): string {
  // A masking writes over records the org holds: what it masks, and holds
  // masked. A users resource sets up users the org holds, and makes none.
  const masks = action.kind === 'mask';
  const users = action.kind === 'users';
  return action.objects
    .map((object) => {
      const parts = [
        object.wouldCreate !== undefined
          ? `${object.atMost === true ? 'at most ' : ''}${object.wouldCreate} ` +
            (masks ? 'to mask' : users ? 'to set up' : 'to write')
          : '',
        object.present !== undefined && object.present > 0
          ? `${object.present} ${masks ? 'masked' : users ? 'set up' : 'in the org'}`
          : '',
        (object.gone ?? 0) > 0 ? `${object.gone} gone` : '',
        (object.changed ?? 0) > 0 ? `${object.changed} changed` : '',
      ].filter(Boolean);
      return parts.length > 0 ? `${object.object} ${parts.join(', ')}` : '';
    })
    .filter(Boolean)
    .join('; ');
}

/** How the last line of a plan names the act it is the plan of. */
const ACT_NOW: Readonly<Record<'apply' | 'destroy', string>> = {
  apply: 'an apply now',
  destroy: 'a destroy now',
};

/**
 * What a plan says of each user of a users resource it runs, under its why:
 * what a run would change, in the order it writes, or that the user is as
 * the file says; then the emails Salesforce would send to people.
 */
function usersLines(action: EnvAction): string[] {
  if (action.kind !== 'users' || !RUNS.has(action.action) || action.users === undefined) return [];
  const lines = action.users.map(
    (user) =>
      `           ${user.username}: ` +
      (user.changes.length > 0
        ? user.changes.map(changeWords).join(', ')
        : 'as the file says already: nothing to do'),
  );
  const asked = action.users.filter((user) => (user.emailsToPeople ?? 0) > 0);
  const n = action.gates?.emailsToPeople ?? 0;
  if (n > 0) {
    const whose = asked.map((user) => user.username).join(', ');
    lines.push(
      n === 1
        ? `           Salesforce sends 1 email to a person: the confirmation of ${whose}'s ` +
            'address asked back, a system email, which leaves under System email only too'
        : `           Salesforce sends ${n} emails to people: the confirmation of each address ` +
            `asked back (${whose}), system emails, which leave under System email only too`,
    );
  }
  return lines;
}

/** What a plan says of the line beside its last lines, which the plan holds no word of. */
export interface EnvPlanLinesExtra {
  /** What the audits the file asks cost once the apply wrote: `auditPlanLine`'s. */
  audits?: string;
}

/**
 * The plan as a terminal shows it, ending on what refuses the act it is the
 * plan of: an apply's, or a destroy's, which ended on "an apply now would be
 * refused" of an apply nobody asked for.
 */
export function planLines(
  plan: EnvPlan,
  act: 'apply' | 'destroy' = 'apply',
  extra: EnvPlanLinesExtra = {},
): string[] {
  // A sandbox by its My Domain, which a refresh keeps, beside its Id, which it changes.
  const myDomain = plan.org.kind === 'sandbox' ? sandboxMyDomainOf(plan.org.host) : undefined;
  const alias = plan.org.alias ?? plan.org.organizationId;
  const refreshed = plan.state.refreshed;
  const lines = [
    `plan of ${plan.env} on ${alias} ` +
      `(${plan.org.kind}${myDomain !== undefined ? ` ${myDomain}` : ''}, ${plan.org.organizationId})`,
    plan.state.found
      ? `state: kept on this machine, serial ${plan.state.serial ?? 0}`
      : refreshed !== undefined
        ? `state: ${refreshedStateWords(alias, refreshed)}`
        : 'state: none on this machine',
  ];
  for (const action of plan.actions) {
    const counts = actionCountsOf(action);
    lines.push(`  ${action.action.padEnd(8)} ${action.resource}${counts ? `  ${counts}` : ''}`);
    lines.push(`           ${action.why}`);
    lines.push(...usersLines(action));
    for (const draw of action.draws ?? []) {
      lines.push(
        `           ${draw.lookup} draws its parents from ` +
          (draw.parents !== undefined
            ? `the ${draw.parents} ${draw.object} record(s) ${draw.from} created`
            : `the ${draw.object} records ${draw.from} creates first`),
      );
    }
    for (const note of action.notes ?? []) lines.push(`           ${note}`);
    if (action.refusal !== undefined) lines.push(`           refused: ${action.refusal}`);
  }
  const { totals } = plan;
  lines.push(
    `totals: ${totals.create} to create, ${totals.replace} to replace, ${totals.delete} to ` +
      `delete, ${totals.keep} kept, ${totals.drifted} drifted, ${totals.blocked} blocked`,
  );
  const { apiRequests, storage, emails } = plan.gates;
  const left = (value: string | undefined, unread: string | undefined): string =>
    value !== undefined ? `, ${value} left` : unread !== undefined ? ` (left: ${unread})` : '';
  lines.push(
    `API requests: about ${apiRequests.estimate}` +
      left(apiRequests.leftToday?.toString(), apiRequests.unread) +
      (apiRequests.partial ? `; not counted: ${(apiRequests.notCounted ?? []).join(', ')}` : ''),
  );
  const storageLeft = storageLeftWords(storage, alias);
  lines.push(
    `data storage: about ${formatMB(storage.bytes / BYTES_PER_MB)} MB` +
      (storageLeft !== undefined ? `, ${storageLeft}` : left(undefined, storage.unread)),
  );
  for (const limit of emails) {
    lines.push(
      `emails (${limit.limit}): ${limit.emails}` +
        (limit.left !== undefined ? `, ${limit.left} left today` : ''),
    );
  }
  const people = plan.gates.emailsToPeople;
  if (people !== undefined && people.count > 0) {
    lines.push(
      `emails to people: ${people.count}, ` +
        (people.accepted
          ? 'accepted by the line (--accept-user-emails)'
          : 'which the line accepts with --accept-user-emails'),
    );
  }
  lines.push(...stagingGateLine(plan.gates));
  lines.push(...checkpointPlanLines(plan));
  if (extra.audits !== undefined) lines.push(extra.audits);
  for (const warning of plan.warnings ?? []) lines.push(`warning: ${warning}`);
  // Each refusal on its line, its code named, as a dry run names what a real run would meet.
  const refusals = planRefusals(plan);
  for (const { code, message } of refusals) {
    lines.push(`${ACT_NOW[act]} would be refused (${code}): ${message}`);
  }
  if (plan.refusal !== undefined && refusals.length === 0) {
    lines.push(`${ACT_NOW[act]} would be refused: ${plan.refusal}`);
  }
  return lines;
}

/**
 * The refusals an answer of `plan`, `apply` or `destroy` says before its
 * first write, each with its code: the sentence of `refusal` under each code
 * of `refusalCodes`. None when it is not refused.
 */
export function refusalsOfAnswer(answer: Pick<EnvPlan, 'refusal' | 'refusalCodes'>): RunRefusal[] {
  const { refusal } = answer;
  if (refusal === undefined) return [];
  return [...new Set(answer.refusalCodes ?? [])].map((code) => ({ code, message: refusal }));
}

/**
 * What an answer that refuses adds beside its `refusal`, a sentence a job
 * could not read a code from: `refused: { code, message }`, the first of its
 * refusals, the others under `alsoRefused`, as a run refused by its gate says
 * them (`refusedSummary`), so `jq -r '(.refused // .refusal).code'` reads a
 * code from every answer. `refusal` and `refusalCodes` stay as they were.
 */
export function refusedJson(refusals: readonly RunRefusal[]): {
  refused?: RunRefusal;
  alsoRefused?: RunRefusal[];
} {
  const [first, ...also] = refusals;
  if (first === undefined) return {};
  return { refused: first, ...(also.length > 0 ? { alsoRefused: also } : {}) };
}

/**
 * The refusals of a plan, one under each of its codes, in their order, each
 * in the words of what refused it: the plan's refusal for a plan refused for
 * one thing; refused for several — a resource blocked and the day's sums —,
 * each sum in its sentence and each blocked resource in its own words, under
 * its name. A code would otherwise have been said in the words of another:
 * a seed's own refusal in the sentence of the sums.
 */
export function planRefusals(plan: EnvPlan): RunRefusal[] {
  const { refusal } = plan;
  if (refusal === undefined) return [];
  const codes = [...new Set(plan.refusalCodes ?? [])];
  if (codes.length <= 1) return codes.map((code) => ({ code, message: refusal }));
  const sums = summedRefusals(plan.gates, plan.org.alias ?? plan.org.organizationId);
  // The sentence the sums gave every resource they blocked themselves.
  const bySums = sums.map(({ message }) => message).join(' ');
  const blocked = plan.actions.filter(
    (action) => action.action === 'blocked' && action.refusal !== bySums,
  );
  return codes.map((code) => {
    const sum = sums.filter((each) => each.code === code);
    if (sum.length > 0) {
      return {
        code,
        message: `${sum.map(({ message }) => message).join(' ')} Nothing was written.`,
      };
    }
    const of = blocked.filter((action) => codesOfBlocked(action).includes(code));
    return of.length > 0
      ? {
          code,
          message: of.map((action) => `${action.resource}: ${action.refusal ?? ''}`).join(' '),
        }
      : { code, message: refusal };
  });
}

/**
 * The refusals of an apply or a destroy refused before its first step: its
 * plan's, each in its own words, when its plan refused it; its own guard's
 * otherwise, under its code (`LOCKED`, `STATE_MOVED`, `NO_STATE`).
 */
export function refusalsOfRun(result: EnvRunResult): RunRefusal[] {
  return result.refusal !== undefined && result.refusal === result.plan.refusal
    ? planRefusals(result.plan)
    : refusalsOfAnswer(result);
}

/**
 * The answer `plan --json` gives: the plan, and of a plan that refuses, its
 * refusals as every answer that refuses says them (`refusedJson`), and as
 * the dry run of the apply it is says what a real run would meet,
 * `wouldBeRefused` and `wouldBeRefusedCodes` (`wouldBeRefusedJson`). Never
 * kept by `--out`: the saved plan is the plan, as its schema reads it.
 */
export function planAnswer(plan: EnvPlan): EnvPlan {
  const refusals = planRefusals(plan);
  return { ...plan, ...refusedJson(refusals), ...wouldBeRefusedJson(refusals) };
}
