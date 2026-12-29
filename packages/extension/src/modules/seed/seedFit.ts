/**
 * The counts a seed's template takes to fit what its target has left of its
 * data storage: proposed with the refusal of a seed that does not fit, and
 * seeded by `--fit` on the command line, the gate met again by what it seeds.
 *
 * Two of the five templates of the gallery do not fit a Developer Edition's
 * 5 MB — Service Cloud Starter takes about 7.6 MB, Sales Cloud Starter 14.9 —
 * and a new user who picked one was refused with "lower the records per
 * object", left to work the counts out by hand, children by their parents.
 * The template holds everything a fit needs: its counts, its relations, the
 * sizes Salesforce documents, and what `/limits` said at the gate. Fitting
 * it reads nothing more.
 *
 * - An object whose count no relation of the seed sets — no relation, or
 *   one to records the org holds — keeps about the share of its count, at
 *   least one.
 * - A child of a relation to the records the seed writes keeps no more than
 *   the share of its count, nor than the parents kept can hold
 *   (`plannedChildCount`): accounts with two contacts each, cut to 121
 *   accounts at a share of 0.2429, write the 242 contacts they hold, not the
 *   243 that share of 1,000 gives.
 * - Rows a template gives — a scenario's, a CSV's — and the children a
 *   relation places by key are kept whole: they are a scenario's cases, and
 *   its tests name them.
 * - An object the template gives more than once is cut, capped and proposed
 *   as one, its entries sharing its count as they did.
 * - The share is the largest that fits, to one record of the object it steps
 *   by — the root with the most records, a child following its parents: the
 *   records and what the target's automation that still runs creates under
 *   them within the budget, their API requests leaving a tenth of the day.
 *   One record more of that object, and they no longer fit.
 * - Caps, asked of the command line, come first: at most so many records of
 *   an object, or of every one, the children following their parents; the
 *   share, when asked too, is taken of what the caps leave.
 * - No count is ever raised: a fit only takes records away.
 *
 * The room kept for the target's automation is counted from what still runs
 * once the run's mute holds (`stillRunningOf`), one record of each object its
 * flows create per record they fire on. A seed inserts its records; the only
 * ones it writes again are the article versions a scenario publishes once
 * written, and what fires on their update is counted for them alone.
 */

import {
  BYTES_PER_MB,
  plannedChildCount,
  relationFor,
  seedEntriesByObject,
  seedObjectRecords,
  seedObjectsAtCounts,
  stillRunningOf,
  type AuditFit,
  type ForgeAutomationWrite,
  type ForgeTargetAutomation,
  type MutePlan,
  type SeedFitApplied,
  type SeedFitProposal,
  type SeedObjectConfig,
  type SeedRelation,
  type SeedRelationCountedDistribution,
  type SeedTemplate,
  type StillRunning,
  type StillRunningEntry,
} from '@sandforge/shared';
import {
  automationRoomOf,
  largestFitting,
  roomBytesOf,
  storageFitBudgetOf,
  type AutomationRoom,
  type FitBudget,
  type RoomPerRecord,
} from '../forge/fitBudget.js';
import { formatMBPast } from '../forge/ForgeRunGate.js';
import type { SeedUnsetFields } from './describedFields.js';
import { ARTICLE_VERSION_OBJECT } from './seedKnowledge.js';
import {
  seedRequestsEstimate,
  seedStorageBytes,
  type SeedFlowStart,
  type SeedWritePath,
} from './seedStorage.js';

/** The template a fit reads: its objects and their relations. */
type FitTemplate = Pick<SeedTemplate, 'objects' | 'relations'>;

/**
 * The codes a seed asked to fit is refused under, before its first write, on
 * the command's line and in its `--json` summary: the target would not say
 * what data storage it has left, so there is nothing to fit to; or no count
 * of the template fits what it has left.
 */
export const SEED_FIT_STORAGE_UNREAD = 'SEED_FIT_STORAGE_UNREAD';
export const SEED_CANNOT_FIT = 'SEED_CANNOT_FIT';

/** At most so many records of an object (`objects`), and of every object not named (`all`). */
export interface SeedFitCaps {
  all?: number;
  objects?: Readonly<Record<string, number>>;
}

/** What a fit is asked: the largest share that fits, caps, or caps then the share. */
export interface SeedFitAsk {
  /** By share. Without caps, a fit is by share whatever this says. */
  share?: boolean;
  caps?: SeedFitCaps;
}

/** A seed's template fitted to its target: the proposal, and what held it. */
export interface SeedFit {
  proposal: SeedFitProposal;
  /**
   * What held the counts: what the target has left of its storage, the bound
   * asked (`within`), or today's API requests; `caps` when what the caps
   * leave fits as it is, `whole` when the template does, nothing cut.
   */
  heldBy: 'storage' | 'within' | 'apiRequests' | 'caps' | 'whole';
  /** The records proposed. */
  records: number;
  /** The API requests their writes make. */
  requests: number;
}

/**
 * The room a seed keeps under its records for what the target's automation
 * creates there, and why none is kept when that automation could not be
 * read: what a fit's proposal says to the page that shows it.
 */
export interface SeedAutomationRoom extends AutomationRoom {
  /** Why no room is kept: the target's automation was not read. */
  unread?: string;
  /**
   * Of `perRecord`, what the flows create whose start condition the seed's
   * records may not meet: counted, at most, and never refused for
   * (`seedStorageGate`).
   */
  atMost?: RoomPerRecord[];
  /**
   * The flows that create records under the seed's, whose start condition
   * requires fields of them filled the seed leaves, or may leave, empty: left
   * out of `perRecord` when none of its records starts them, in `atMost`
   * otherwise.
   */
  starts?: SeedFlowStart[];
}

/** Of the records a seed writes of an object, those it leaves a field empty on: every one, some, or none. */
export type SeedLeavesEmpty = (objectApiName: string, field: string) => 'every' | 'some' | 'none';

/** What still runs of the target's automation as a seed writes, and the room it takes under the records. */
export interface SeedRoom {
  /** Absent when the target's automation could not be read. */
  running?: StillRunning<ForgeTargetAutomation>;
  room: SeedAutomationRoom;
  /** Why no room is kept: the target's automation was not read; `room.unread` says the same. */
  unread?: string;
}

/** The writes a seed makes of its records, as what still runs is read for them. */
export type SeedWrites = (objectApiName: string, write: ForgeAutomationWrite) => boolean;

/**
 * The writes a seed makes: it inserts the records of each object of its
 * template, and writes again, to publish them, the article versions of a
 * scenario's run — the only records it updates.
 *
 * @param publishes - Whether the run publishes its articles once written (a scenario's).
 */
export function seedWritesOf(
  template: { objects: ReadonlyArray<Pick<SeedObjectConfig, 'objectApiName' | 'recordCount'>> },
  publishes = false,
): SeedWrites {
  return seedWritesOfObjects(
    template.objects.filter((o) => o.recordCount > 0).map((o) => o.objectApiName),
    publishes,
  );
}

/**
 * The writes a seed makes of `written`, the objects it creates records of,
 * as {@link seedWritesOf} says them: for a read that names the objects
 * alone, the confirmation's, whose offer to mute is the plan its run makes.
 *
 * @param publishes - Whether the run publishes its articles once written (a scenario's).
 */
export function seedWritesOfObjects(written: readonly string[], publishes = false): SeedWrites {
  const names = new Set(written);
  return (objectApiName, write) =>
    names.has(objectApiName) &&
    (write === 'insert' ||
      (write === 'update' && publishes && objectApiName === ARTICLE_VERSION_OBJECT));
}

/**
 * What still runs of the target's automation as the seed writes, once its
 * mute's plan holds — nothing assigned — and the room the records it creates
 * take under the seed's: the one computation the fit and the gate count
 * their room from. A read that failed keeps no room, and says why.
 *
 * A flow whose start condition requires a field filled (`requiresFilled`)
 * that the seed leaves empty on every
 * record it writes, and that nothing else running on them may fill first,
 * starts for none of them: no room is kept for it, and it is named. Run for
 * real, a flow that opens a task under each contact created under an account
 * was counted under contacts seeded with no account: 2.73 MB of tasks that
 * never came, and a seed that fitted was refused. One the seed may leave the
 * field empty on, or that something else may fill, is counted at most.
 *
 * @param plan - The sets the mute is to hold; absent for a seed that does not mute.
 * @param leavesEmpty - Which of its records the seed leaves a field empty on
 *   ({@link seedLeavesEmptyOf}); absent, every flow is counted as it starts.
 */
export function seedRoomOf(
  read: ForgeTargetAutomation | { unread: string },
  plan: Pick<MutePlan, 'assign'> | undefined,
  writes: SeedWrites,
  leavesEmpty?: SeedLeavesEmpty,
): SeedRoom {
  if (typeof read.unread === 'string') {
    return { room: { perRecord: [], notCounted: [], unread: read.unread }, unread: read.unread };
  }
  const running = stillRunningOf(read as ForgeTargetAutomation, plan, writes);
  if (!leavesEmpty) return { running, room: automationRoomOf(running, writes) };
  const starts: SeedFlowStart[] = [];
  const startsForNone = new Set<StillRunningEntry>();
  const atMostEntries: StillRunningEntry[] = [];
  for (const entry of running.firing) {
    const flow = entry.flow;
    const required = flow?.requiresFilled ?? [];
    if (entry.write !== 'insert' || flow?.condition !== 'read' || !flow.creates?.length) continue;
    const every = required.filter((field) => leavesEmpty(entry.objectApiName, field) === 'every');
    const some = required.filter((field) => leavesEmpty(entry.objectApiName, field) === 'some');
    const named = { objectApiName: entry.objectApiName, name: entry.name };
    if (every.length > 0 && !othersMayFill(running.firing, entry)) {
      startsForNone.add(entry);
      starts.push({ ...named, fields: every, why: 'leftEmpty' });
    } else if (every.length > 0 || some.length > 0) {
      atMostEntries.push(entry);
      starts.push({
        ...named,
        fields: every.length > 0 ? every : some,
        why: every.length > 0 ? 'automationMayFill' : 'mayBeLeftEmpty',
      });
    }
  }
  const room = automationRoomOf(
    { firing: running.firing.filter((entry) => !startsForNone.has(entry)) },
    writes,
  );
  const atMost = automationRoomOf({ firing: atMostEntries }, writes).perRecord;
  return {
    running,
    room: {
      ...room,
      ...(atMost.length > 0 ? { atMost } : {}),
      ...(starts.length > 0 ? { starts } : {}),
    },
  };
}

/**
 * Whether something else that still runs as the seed inserts records of the
 * flow's object may fill a field of them before the flow is started: an Apex
 * trigger, whose code is not read; a flow before the save; a process or a
 * workflow rule, which run before the flows after it and may update the
 * record.
 */
function othersMayFill(firing: readonly StillRunningEntry[], flow: StillRunningEntry): boolean {
  return firing.some(
    (entry) =>
      entry !== flow &&
      entry.objectApiName === flow.objectApiName &&
      entry.write === 'insert' &&
      (entry.kind === 'trigger' ||
        entry.kind === 'process' ||
        entry.kind === 'workflowRule' ||
        entry.flow?.timing === 'beforeSave'),
  );
}

/**
 * Which of the records a seed writes leave a field empty, for what the start
 * conditions of the target's flows require filled: none, for a field a rule,
 * the object's relation or every row of it gives, or one the org requires or
 * fills itself; every one, for a lookup none of them gives that the org leaves
 * empty; some — at most —, for one some rows give, one the org may give a
 * default of its own, or one of an object whose describe could not be read.
 * Only the objects a flow requires a field of are described.
 *
 * @param unset - What a record created with no value of a field holds there,
 *   from the object's describe (`DescribedFields.unset`).
 */
export async function seedLeavesEmptyOf(
  template: FitTemplate,
  read: ForgeTargetAutomation | { unread: string },
  unset: (objectApiName: string) => Promise<SeedUnsetFields>,
): Promise<SeedLeavesEmpty> {
  const required = new Set(
    'objects' in read
      ? read.objects
          .filter((object) => object.flows.some((flow) => (flow.requiresFilled ?? []).length > 0))
          .map((object) => object.objectApiName)
      : [],
  );
  const described = new Map<string, SeedUnsetFields | undefined>();
  for (const object of template.objects) {
    if (object.recordCount <= 0 || !required.has(object.objectApiName)) continue;
    if (described.has(object.objectApiName)) continue;
    described.set(object.objectApiName, await unset(object.objectApiName).catch(() => undefined));
  }
  const leftEmptyBy = (object: SeedObjectConfig, field: string): 'every' | 'some' | 'none' => {
    const { objectApiName } = object;
    const same = (name: string): boolean => name.toLowerCase() === field.toLowerCase();
    if (object.fieldRules.some((rule) => same(rule.fieldApiName))) return 'none';
    const relation = relationFor(objectApiName, template.relations);
    if (relation && same(relation.lookupField)) return 'none';
    const rows = object.rows ?? [];
    const given = rows.filter((row) =>
      Object.entries(row.values).some(
        ([name, value]) => same(name) && value !== null && value !== '',
      ),
    ).length;
    if (rows.length > 0 && given === rows.length) return 'none';
    const fields = described.get(objectApiName);
    if (!fields) return 'some';
    if ([...fields.filled].some(same)) return 'none';
    if (given > 0) return 'some';
    return [...fields.empty].some(same) ? 'every' : 'some';
  };
  return (objectApiName, field) => {
    // An object given twice leaves the field empty on every record, or on
    // none, only when each of its entries does.
    const entries = template.objects.filter((o) => o.objectApiName === objectApiName);
    const [first = 'none', ...others] = entries.map((entry) => leftEmptyBy(entry, field));
    return others.every((other) => other === first) ? first : 'some';
  };
}

/**
 * An object of a template as a fit counts it, its entries together: an object
 * given twice is cut, capped and proposed once.
 */
interface FitObject {
  objectApiName: string;
  /** The records its entries ask for. */
  records: number;
  /** Of them, those of the entries that give rows, which are kept whole. */
  kept: number;
  /** How many of its entries the share scales. */
  scaledEntries: number;
  /** Why its count is kept as the template gives it, if it is. */
  keptWhole?: 'rows' | 'byKey';
}

/** The objects of a template, each once, in the order first named. */
function fitObjectsOf(template: FitTemplate): FitObject[] {
  return [...seedEntriesByObject(template.objects)].map(([objectApiName, entries]) => {
    const byKey = relationFor(objectApiName, template.relations)?.distribution.mode === 'byKey';
    const whole = byKey ? entries : entries.filter((entry) => entry.rows !== undefined);
    const count = (some: readonly SeedObjectConfig[]): number =>
      some.reduce((sum, entry) => sum + entry.recordCount, 0);
    return {
      objectApiName,
      records: count(entries),
      kept: count(whole),
      scaledEntries: entries.length - whole.length,
      ...(whole.length === entries.length
        ? { keptWhole: byKey ? ('byKey' as const) : ('rows' as const) }
        : {}),
    };
  });
}

/** The relation of `objectApiName` to the records the seed writes of another object of it, if any. */
function generatedRelationOf(
  objectApiName: string,
  template: FitTemplate,
): (SeedRelation & { distribution: SeedRelationCountedDistribution }) | undefined {
  const relation = relationFor(objectApiName, template.relations);
  if (
    !relation ||
    relation.parents.kind !== 'generated' ||
    relation.distribution.mode === 'byKey' ||
    relation.parentObject === objectApiName ||
    !template.objects.some((o) => o.objectApiName === relation.parentObject)
  ) {
    return undefined;
  }
  return relation as SeedRelation & { distribution: SeedRelationCountedDistribution };
}

/** The records of an object the share scales, once its cap holds: those of its rows are kept. */
function scaledRecords(object: FitObject, caps?: SeedFitCaps): number {
  const free = object.records - object.kept;
  const cap = caps?.objects?.[object.objectApiName] ?? caps?.all;
  if (cap === undefined) return free;
  return Math.min(free, Math.max(object.kept > 0 ? 0 : 1, Math.floor(cap) - object.kept));
}

/**
 * Each object's count at `share` of what its caps leave, in the template's
 * order: a root about the share of its count, at least one for each of its
 * entries; a child of a relation to the records the seed writes no more than
 * its parents kept can hold; rows and keyed children as the template gives
 * them. Never more than the template asks.
 */
export function seedCountsAt(
  template: FitTemplate,
  share: number,
  caps?: SeedFitCaps,
): Map<string, number> {
  const objects = fitObjectsOf(template);
  const byName = new Map(objects.map((o) => [o.objectApiName, o]));
  const counted = new Map<string, number>();
  const visiting = new Set<string>();
  const countOf = (objectApiName: string): number => {
    const known = counted.get(objectApiName);
    if (known !== undefined) return known;
    const object = byName.get(objectApiName) as FitObject;
    if (object.keptWhole) {
      counted.set(objectApiName, object.records);
      return object.records;
    }
    visiting.add(objectApiName);
    const most = scaledRecords(object, caps);
    const least = Math.min(object.scaledEntries, most);
    const scaled = Math.round(share * most);
    const relation = generatedRelationOf(objectApiName, template);
    const placed =
      relation && !visiting.has(relation.parentObject)
        ? plannedChildCount(relation.distribution, countOf(relation.parentObject)) - object.kept
        : scaled;
    const count = object.kept + Math.max(least, Math.min(scaled, placed));
    visiting.delete(objectApiName);
    counted.set(objectApiName, count);
    return count;
  };
  return new Map(objects.map((o) => [o.objectApiName, countOf(o.objectApiName)]));
}

/**
 * The template with the counts of a fit: those it proposes, every other
 * part as it was, the entries of an object sharing its count as they did. A
 * proposal that cannot fit leaves it as it was.
 */
export function fittedTemplate<T extends Pick<SeedTemplate, 'objects'>>(
  template: T,
  proposal: Pick<SeedFitProposal, 'objects' | 'cannotFit'>,
): T {
  if (proposal.cannotFit !== undefined) return template;
  const before = new Map(
    seedObjectRecords(template.objects).map((o) => [o.objectApiName, o.recordCount]),
  );
  const after = new Map(proposal.objects.map((o) => [o.objectApiName, o.after]));
  return {
    ...template,
    objects: seedObjectsAtCounts(template.objects, (objectApiName) => {
      const count = after.get(objectApiName);
      return count !== undefined && count < (before.get(objectApiName) ?? 0) ? count : undefined;
    }),
  };
}

/**
 * The object whose records the share steps by: of those the share scales,
 * the one with the most records once capped, a root first — a child follows
 * its parents. Absent when every count is kept whole.
 */
function stepObjectOf(
  template: FitTemplate,
  caps: SeedFitCaps | undefined,
): { objectApiName: string; records: number } | undefined {
  const scaled = fitObjectsOf(template).filter((o) => !o.keptWhole);
  const roots = scaled.filter((o) => !generatedRelationOf(o.objectApiName, template));
  let best: { objectApiName: string; records: number } | undefined;
  for (const object of roots.length > 0 ? roots : scaled) {
    const records = scaledRecords(object, caps);
    if (!best || records > best.records) best = { objectApiName: object.objectApiName, records };
  }
  return best;
}

/** What counts take, as a fit measures them. */
interface Measure {
  counts: Map<string, number>;
  /** The records' bytes and the room's under them, together. */
  bytes: number;
  roomBytes: number;
  requests: number;
  records: number;
}

/** Records, as a sentence counts them. */
function recordsWords(n: number): string {
  return `${n} record${n === 1 ? '' : 's'}`;
}

/**
 * Fit a seed's template to its target: the largest share of every count —
 * after the caps, when asked — whose records, and what the target's
 * automation that still runs creates under them, take no more than the
 * budget, their writes no more API requests than leave a tenth of the
 * day. Proposed, never applied here: a person applies it, or `--fit`.
 *
 * What cannot be cut — rows a template gives, one record of each other
 * object, or what the caps leave when no share is asked — past the budget is
 * said in `cannotFit`, with the counts it would take and nothing proposed.
 *
 * The proposal's budget names the bound that held it — the storage, the MB
 * asked, or the day's API requests when their writes would leave less than a
 * tenth of it — and says why no room was kept when the target's automation
 * could not be read (`automationUnread`): the page that shows it says no
 * more than what was computed here. Its requests are priced as the gate
 * prices them, by the same write path (`path`): the duplicate rules the gate
 * read, the partitions of the run.
 */
export function fitSeedTemplate(input: {
  template: FitTemplate;
  personObjects: readonly string[];
  budget: FitBudget;
  room: Pick<SeedAutomationRoom, 'perRecord' | 'notCounted' | 'unread'>;
  ask?: SeedFitAsk;
  path?: SeedWritePath;
}): SeedFit {
  const { template, personObjects, budget, room } = input;
  const objects = fitObjectsOf(template);
  const caps = input.ask?.caps;
  const byShare = input.ask?.share === true || caps === undefined;
  const measureAt = (share: number): Measure => {
    const counts = seedCountsAt(template, share, caps);
    const fitted = fittedTemplate(template, {
      objects: objects.map((o) => ({
        objectApiName: o.objectApiName,
        before: o.records,
        after: counts.get(o.objectApiName) ?? o.records,
      })),
    });
    const roomBytes = roomBytesOf(room, (objectApiName) => counts.get(objectApiName) ?? 0);
    return {
      counts,
      bytes: seedStorageBytes(fitted, personObjects) + roomBytes,
      roomBytes,
      requests: seedRequestsEstimate(fitted, input.path),
      records: [...counts.values()].reduce((sum, n) => sum + n, 0),
    };
  };
  const inStorage = (m: Measure): boolean => m.bytes <= budget.bytes;
  const inRequests = (m: Measure): boolean =>
    budget.runRequests === undefined || m.requests <= budget.runRequests;
  const fits = (m: Measure): boolean => inStorage(m) && inRequests(m);

  const proposalOf = (
    share: number,
    m: Measure,
    heldBy: SeedFit['heldBy'],
    cannotFit?: string,
  ): SeedFitProposal => ({
    share,
    budget: {
      ...storageFitBudgetOf(budget, m.roomBytes, room),
      ...(heldBy === 'apiRequests' ? { limitedBy: 'apiRequests' as const } : {}),
    },
    objects: objects.map(({ objectApiName, records, keptWhole }) => ({
      objectApiName,
      before: records,
      after: m.counts.get(objectApiName) ?? records,
      ...(keptWhole ? { keptWhole } : {}),
    })),
    estimateMB: m.bytes / BYTES_PER_MB,
    ...(cannotFit !== undefined ? { cannotFit } : {}),
    ...(room.unread !== undefined ? { automationUnread: room.unread } : {}),
  });
  const result = (
    share: number,
    m: Measure,
    heldBy: SeedFit['heldBy'],
    cannotFit?: string,
  ): SeedFit => ({
    proposal: proposalOf(share, m, heldBy, cannotFit),
    heldBy,
    records: m.records,
    requests: m.requests,
  });
  /** Why `m` is past the budget, in words: its storage, or its requests. */
  const overWords = (m: Measure): string => {
    if (inStorage(m)) {
      return (
        `about ${m.requests} API requests, past the ${budget.runRequests ?? 0} that leave the ` +
        'org a tenth of its daily requests'
      );
    }
    const said = formatMBPast(m.bytes / BYTES_PER_MB, budget.bytes / BYTES_PER_MB);
    return (
      `${said.over} MB` +
      (m.roomBytes > 0 ? ", room for what the org's automation creates under them included" : '') +
      `, past the ${said.bound} MB that fit`
    );
  };
  /** What holds `m` past the budget: the requests when its storage fits, the budget's bound otherwise. */
  const overBy = (m: Measure): SeedFit['heldBy'] =>
    inStorage(m) ? 'apiRequests' : budget.terms.limitedBy;
  const keptRows = objects.reduce((sum, o) => sum + o.kept, 0);

  const whole = measureAt(1);
  if (fits(whole)) {
    const cut = objects.some((o) => (whole.counts.get(o.objectApiName) ?? 0) < o.records);
    return result(1, whole, cut ? 'caps' : 'whole');
  }
  if (!byShare) {
    return result(
      1,
      whole,
      overBy(whole),
      `with these caps the seed takes ${overWords(whole)}: lower them, or fit by share`,
    );
  }
  const step = stepObjectOf(template, caps);
  if (!step) {
    return result(
      1,
      whole,
      overBy(whole),
      `the ${keptRows} rows the template gives take ${overWords(whole)}, and rows are kept whole`,
    );
  }
  const at = (k: number): Measure => measureAt(k / step.records);
  const k = largestFitting(step.records, (n) => fits(at(n)));
  if (k === 0) {
    const least = at(1);
    return result(
      1 / step.records,
      least,
      overBy(least),
      `the least it can be cut to — one ${step.objectApiName} and what follows it` +
        (keptRows > 0 ? `, with the ${keptRows} rows the template gives kept whole` : '') +
        `, ${recordsWords(least.records)} — takes ${overWords(least)}`,
    );
  }
  // The requests held it when the storage alone would have let more through.
  const kStorage = largestFitting(step.records, (n) => inStorage(at(n)));
  return result(k / step.records, at(k), kStorage > k ? 'apiRequests' : budget.terms.limitedBy);
}

/**
 * The fit proposed with the refusal of a seed for its storage or its API
 * requests: by share, from what the gate read, room kept for what still runs
 * of the target's automation, its requests priced by the gate's write path.
 * Nothing when the target would not say its storage: there is nothing to fit
 * to.
 */
export function seedFitProposalOf(
  budget: FitBudget | { unread: string },
  template: FitTemplate,
  personObjects: readonly string[],
  room: Pick<SeedAutomationRoom, 'perRecord' | 'notCounted' | 'unread'>,
  path?: SeedWritePath,
): SeedFitProposal | undefined {
  if ('unread' in budget) return undefined;
  return fitSeedTemplate({ template, personObjects, budget, room, path }).proposal;
}

/**
 * What the audit trail keeps of the fit a seed's counts came from, as the
 * page that applied it says it (`SeedFitApplied`): the share, the bound
 * asked, the records the fitted seed sets out to write and those the
 * template held before. A fit only takes records away: a request that says
 * the template held fewer than the seed writes is not taken at its word, and
 * nothing is kept of it. Nothing either for a seed whose counts were not fitted.
 *
 * @param kept - The records the seed sets out to write: its objects' counts, added.
 */
export function seedAuditFitOf(
  applied: SeedFitApplied | undefined,
  kept: number,
): AuditFit | undefined {
  if (!applied || applied.before < kept) return undefined;
  return {
    module: 'seed',
    share: applied.share,
    ...(applied.withinMB !== undefined ? { withinMB: applied.withinMB } : {}),
    kept,
    inSource: applied.before,
  };
}
