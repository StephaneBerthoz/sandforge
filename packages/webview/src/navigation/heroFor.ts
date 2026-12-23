import { holdsProductionCopy, isDevelopmentOrg, orgDisplayName } from '@sandforge/shared';
import type { RecoveryProgress, SalesforceOrg } from '@sandforge/shared';
import type { RecordedRun } from '../utils/auditRuns';
import { canFill } from '../utils/orgToFill';

/**
 * What the launcher, Home and the tour lead with, read from the orgs, the
 * refreshes the extension told of and what the org selected has received.
 * One rule for the three: the launcher offered Forge to a person whose only
 * org was a production org, and whose sessions had all expired, while Home
 * said "Connect your first org" to the same person and the tour sent them to
 * Monitor. It said "Fill <alias> with demo data" again on the second visit,
 * to an org SandForge had filled.
 *
 * Pure, with neither zod nor a store: the launcher's bundle reaches it.
 */

/** What the hero shows; the first rule that holds wins. */
export type Hero =
  /**
   * Rule 0: what the hero is read from is not in yet: the org list, or what
   * the one org to fill has received ({@link HeroPending}). "Fill <alias>
   * with demo data" showed, then gave way, at each opening of a filled org.
   */
  | { kind: 'none' }
  /** Rule 1: no org registered: the card that connects the first. */
  | { kind: 'firstOrg' }
  /** Rule 2: a refreshed sandbox to bring back into service, n of N steps. */
  | ({ kind: 'afterRefresh' } & RecoveryProgress)
  /** Rule 3: an org to reconnect. */
  | { kind: 'reconnect'; orgId: string; alias: string }
  /**
   * Rule 4: the one org connected, to fill with Seed ({@link fillIntentOf}),
   * unless it is a Dev Hub; with several, the one selected when it is a
   * scratch org or a Developer Edition no run of SandForge wrote to, and no
   * Dev Hub.
   */
  | { kind: 'seed'; orgId: string; alias: string }
  /**
   * Rule 4 once the org is filled: its last run that wrote filled it, and no
   * checkpoint of it was taken since. One now, before testing: a rewind then
   * puts its records back as the fill left them.
   */
  | { kind: 'takeCheckpoint'; orgId: string; alias: string }
  /**
   * Rule 4 once a checkpoint is taken: a line of state, with Rewind… and Fill
   * again. Its latest checkpoint, which a rewind reaches.
   */
  | ({ kind: 'rewind'; orgId: string; alias: string } & HeroCheckpoint)
  /** Rule 5: two orgs connected or more, one to fill: Forge copies into it. */
  | { kind: 'forge' }
  /** Rule 6: production orgs alone, or a Dev Hub alone: the sandbox to fill is still to add. */
  | { kind: 'addSandbox'; orgId: string; alias: string }
  /**
   * Rule 4, the one org connected holds production's data — a Partial Copy,
   * a Full sandbox, or one marked Staging —: Back into service on it, which
   * masks it, in place of filling it with demo data.
   */
  | { kind: 'copy'; orgId: string; alias: string };

/** A checkpoint a rewind reaches, as the line under Checkpoints names it. */
export interface HeroCheckpoint {
  checkpointId: string;
  name: string;
  /** When its take ended, on the org's clock. */
  takenAt: string;
}

/**
 * What an org has received, both answers in: the last run that wrote to it,
 * from this machine's audit trail, and its latest checkpoint. The launcher is
 * told them of the org selected (`sidebar:lastRun`, `sidebar:lastCheckpoint`);
 * Home and the tour read the same.
 */
export interface HeroHistory {
  orgId: string;
  /** The last run that wrote to it; none when no run of SandForge did. */
  lastRun?: Pick<RecordedRun, 'action' | 'status' | 'timestamp'>;
  /** Its latest checkpoint a rewind reaches; none when it has none. */
  checkpoint?: HeroCheckpoint;
}

/**
 * What an org has received, asked and not yet answered. A read that failed is
 * no longer pending: it is said by no history at all, and the fill is offered.
 */
export interface HeroPending {
  orgId: string;
  pending: true;
}

/** What {@link heroFor} reads. */
export interface HeroInput {
  /** The registered orgs; undefined until the extension has answered. */
  orgs: readonly SalesforceOrg[] | undefined;
  selectedOrgId: string | null | undefined;
  /** The sandboxes whose refresh was noticed, as `sidebar:afterRefresh` says them. */
  afterRefresh?: readonly RecoveryProgress[];
  /**
   * What the org selected has received: pending while it is read, undefined
   * when it is not asked, or could not be read.
   */
  history?: HeroHistory | HeroPending;
}

/**
 * The runs that fill an org: a seed and a load of a Frozen dataset, the two
 * modules the launcher lists under "Fill an org". Read from the action: a
 * removal files under the module of the run it takes back, and was read as
 * the fill it emptied.
 */
const FILL_ACTIONS: ReadonlySet<string> = new Set(['seed_execute', 'frozen_load']);

/** A checkpoint id: `ck-20261022-140512-a1b2`, from this machine's clock in UTC. */
const CHECKPOINT_ID = /^ck-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/;

/**
 * When the take of a checkpoint began, on this machine's clock, read from its
 * id; undefined when the id says no time. Its `takenAt` is on the org's
 * clock, a few minutes off this machine's, which dates the runs: a take two
 * minutes after a fill read as before it, and one before it as after.
 */
function takeBeganAt(checkpointId: string): number | undefined {
  const parts = CHECKPOINT_ID.exec(checkpointId);
  if (!parts) return undefined;
  const [, year, month, day, hour, minute, second] = parts.map(Number);
  const at = Date.UTC(year, month - 1, day, hour, minute, second);
  return Number.isNaN(at) ? undefined : at;
}

/**
 * Rule 4 told what the org received: after a fill, a checkpoint of it; once
 * one is taken, the line of state that rewinds to it. Undefined when nothing
 * moves the hero on from filling it.
 *
 * Only the last run that wrote is told, so a run of a test after the
 * checkpoint, a rewind to it, or a removal of the fill keeps the line of
 * state: Rewind… is what undoes it. A removal with no checkpoint leaves the
 * fill offered, as does a checkpoint of an org no run of SandForge wrote to.
 * While what the org received is read, the hero waits: rule 0.
 */
function afterFill(
  org: { orgId: string; alias: string },
  history: HeroHistory | HeroPending | undefined,
): Hero | undefined {
  if (history === undefined || history.orgId !== org.orgId) return undefined;
  if ('pending' in history) return { kind: 'none' };
  const { lastRun, checkpoint } = history;
  if (lastRun === undefined) return undefined;
  const filled =
    lastRun.action !== undefined &&
    FILL_ACTIONS.has(lastRun.action) &&
    lastRun.status === 'success';
  // Both on this machine's clock, to the second the id keeps: a take begun
  // within the second the fill ended is of after it. An id that says no time
  // is not known to be of after the fill.
  const began = checkpoint !== undefined ? takeBeganAt(checkpoint.checkpointId) : undefined;
  const takenAfterFill =
    began !== undefined && began >= Math.floor(lastRun.timestamp / 1000) * 1000;
  if (checkpoint !== undefined && (!filled || takenAfterFill)) {
    const { checkpointId, name, takenAt } = checkpoint;
    return { kind: 'rewind', ...org, checkpointId, name, takenAt };
  }
  return filled ? { kind: 'takeCheckpoint', ...org } : undefined;
}

/**
 * The refreshed sandbox whose recovery the hero leads with: one registered,
 * not a production org, and not finished; the selected org first, else the
 * one refreshed last.
 */
function recoveryToLead(
  orgs: readonly SalesforceOrg[],
  selectedOrgId: string | null | undefined,
  afterRefresh: readonly RecoveryProgress[],
): RecoveryProgress | undefined {
  const open = afterRefresh.filter((progress) => {
    const org = orgs.find((each) => each.id === progress.orgId);
    return org !== undefined && isDevelopmentOrg(org) && progress.done < progress.total;
  });
  const selected = open.find((progress) => progress.orgId === selectedOrgId);
  if (selected) return selected;
  const when = (progress: RecoveryProgress): number => {
    const at = Date.parse(progress.detectedAt);
    return Number.isNaN(at) ? -Infinity : at;
  };
  return open.reduce<RecoveryProgress | undefined>(
    (latest, progress) =>
      latest === undefined || when(progress) > when(latest) ? progress : latest,
    undefined,
  );
}

/** The kinds of an empty org of the developer's own: what a first fill is for. */
const OWN_EMPTY_KINDS: ReadonlySet<string> = new Set(['Scratch', 'Developer']);

/**
 * Rule 4 with several orgs connected: the org selected, when it is a scratch
 * org or a Developer Edition no run of SandForge wrote to, which a fill comes
 * first on; 'pending' while what it received is read. An import of several
 * orgs at once led with Forge, and the empty org it brought in was never
 * offered its fill. Once a run wrote to it, rule 5 leads as before. A Dev Hub
 * is never one: it holds the developer's own work.
 */
function freshOwnOrg(
  selected: SalesforceOrg | undefined,
  history: HeroHistory | HeroPending | undefined,
): SalesforceOrg | 'pending' | undefined {
  if (selected?.status !== 'connected' || !OWN_EMPTY_KINDS.has(selected.orgType)) return undefined;
  if (selected.devHub === true) return undefined;
  if (history === undefined || history.orgId !== selected.id) return undefined;
  if ('pending' in history) return 'pending';
  return history.lastRun === undefined ? selected : undefined;
}

/** Whether an org's session ended or failed: it is to reconnect. */
const lost = (org: SalesforceOrg): boolean => org.status === 'expired' || org.status === 'error';

/** The hero of the orgs and the refreshes given: the first of the rules 0 to 6 that holds. */
export function heroFor({ orgs, selectedOrgId, afterRefresh = [], history }: HeroInput): Hero {
  if (orgs === undefined) return { kind: 'none' };
  if (orgs.length === 0) return { kind: 'firstOrg' };

  const recovery = recoveryToLead(orgs, selectedOrgId, afterRefresh);
  if (recovery) return { kind: 'afterRefresh', ...recovery };

  const named = (org: SalesforceOrg) => ({ orgId: org.id, alias: orgDisplayName(org) });
  const selected = orgs.find((org) => org.id === selectedOrgId);
  const connected = orgs.filter((org) => org.status === 'connected');
  if (selected && lost(selected)) return { kind: 'reconnect', ...named(selected) };
  if (connected.length === 0) {
    const toReconnect = selected ?? orgs.find(lost) ?? orgs[0];
    return { kind: 'reconnect', ...named(toReconnect) };
  }

  const fillable = connected.filter(canFill);
  if (connected.length === 1 && holdsProductionCopy(connected[0])) {
    return { kind: 'copy', ...named(connected[0]) };
  }
  if (fillable.length > 0 && connected.length === 1) {
    const org = named(fillable[0]);
    const moved = afterFill(org, history);
    if (moved) return moved;
    // A Dev Hub holds the developer's own work: it leads with the org to
    // fill, still to add, unless the developer filled it all the same.
    return fillable[0].devHub === true ? { kind: 'addSandbox', ...org } : { kind: 'seed', ...org };
  }
  const fresh = freshOwnOrg(selected, history);
  if (fresh === 'pending') return { kind: 'none' };
  if (fresh) return { kind: 'seed', ...named(fresh) };
  if (fillable.length > 0) return { kind: 'forge' };

  // Every org connected is a production org: Forge copies from it, into a
  // sandbox still to add.
  const production = selected?.status === 'connected' ? selected : connected[0];
  return { kind: 'addSandbox', ...named(production) };
}

/** What the fill of an org asks Seed for. */
export interface FillIntent {
  seedMode: 'fill';
  targetOrgId: string;
  /** Fill again: the org was filled, and Seed opens on its gallery. */
  fillAgain?: true;
}

/**
 * The fill of an org, as rule 4's hero and every "Fill <org> with demo data"
 * ask it: Seed reads the org's own objects and opens its wizard on those that
 * hold no record, else CRM Starter's confirmation, the template made for a
 * first fill. CRM Starter filled accounts and contacts beside a developer's
 * invoices, which stayed empty. Seed decides, not the button: the launcher
 * cannot read the org. Fill again opens the gallery in CRM Starter's place:
 * the org holds it already.
 */
export function fillIntentOf(orgId: string, again = false): FillIntent {
  return again
    ? { seedMode: 'fill', targetOrgId: orgId, fillAgain: true }
    : { seedMode: 'fill', targetOrgId: orgId };
}

/**
 * The list `sidebar:afterRefresh` carries, each entry with the fields the
 * hero reads and no other; undefined when it is not one, the whole of it, so
 * the launcher keeps what it had.
 */
export function afterRefreshOf(payload: unknown): RecoveryProgress[] | undefined {
  if (!Array.isArray(payload)) return undefined;
  const count = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0;
  const read: RecoveryProgress[] = [];
  for (const entry of payload as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const { orgId, alias, detectedAt, done, total } = entry as Record<string, unknown>;
    if (
      typeof orgId !== 'string' ||
      typeof alias !== 'string' ||
      typeof detectedAt !== 'string' ||
      !count(done) ||
      !count(total)
    ) {
      return undefined;
    }
    read.push({ orgId, alias, detectedAt, done, total });
  }
  return read;
}
