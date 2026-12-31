/**
 * The verification of what a Forge run created, once the target has settled.
 * READ-ONLY: it never writes to either org.
 *
 *   - **presence**: every record the run created is read back, per object,
 *     two hundred ids a query; one not read is looked for in the recycle bin
 *     (`queryAll`, `IsDeleted`), and one found in neither is counted as out of
 *     the user's sight, never as deleted;
 *   - **links**: on a sample of each object's records, every lookup the run
 *     set from a record it mapped — one whose value in the source names a row
 *     of the run's id map — is read in the target and compared with the id
 *     that row got there; one the run leaves empty on every record, and
 *     says so, found empty is counted apart, never as broken; the task an
 *     email names, which Salesforce chooses, is right when it is one of that
 *     email's (`emailsOwnTasks.ts`);
 *   - **changes since the run**: each record's `LastModifiedDate` against the
 *     target's date of the run's last stamp, as the removal of the run's
 *     records reads it to keep a record changed since;
 *   - **more than the run wrote**: per object, the records the run's user
 *     created in the run's window, counted against those of the run read
 *     back, and those the platform wrote with them, a person account's
 *     contact among them — a resume that wrote again a call under way when
 *     its run was killed left 200 contacts twice, and every one the run
 *     named was there. What the platform wrote of an object the run wrote
 *     none of, the contact role of an opportunity created with its contact,
 *     gets a line of its own, counted so;
 *   - **settling**: the first reading comes after a pause, and readings
 *     repeat until two in a row agree (three at most, two seconds apart, as
 *     Frozen's post-load check does); otherwise the verdict is `unstable`.
 */

import type { Connection } from 'jsforce';
import * as z from 'zod';
import type {
  ForgeFieldRefusal,
  ForgeLookupsLeftEmpty,
  ForgeRunObjectRecords,
  ForgeRunVerification,
  ForgeVerificationChange,
  ForgeVerificationLink,
  ForgeVerificationObject,
  ForgeVerificationVerdict,
  SeedLinkParents,
} from '@sandforge/shared';

import { EVENT } from '../../core/common/calendarRows.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { checkApiLimits } from '../../core/common/sforceLimitParser.js';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import { describedObjectSchema } from '../dataops/DataQualityScanner.js';
import { LIVE_ROWS, archivesRows, byIdReadsOf } from '../dataops/archivedActivities.js';
import { idLists, orgSession, readRecordsById } from '../dataops/RecordRemoval.js';
import {
  ACTIVITY_OF_RELATION,
  CONTACT,
  RECORD_CREATED_POST,
  TASK,
  lookupsThePlatformFills,
  rowsNotThePlatforms,
} from '../../core/common/platformRecords.js';
import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { articleStatusFilters } from '../seed/articleRemoval.js';
import { emailsOwnTasks, namesATask } from './emailsOwnTasks.js';
import { CLOCK_LEEWAY_MS } from './ForgeRunRemoval.js';
import { evenlyKept } from './fitBudget.js';
import { entryOf } from './objectNames.js';
import { leavesPartial } from './partialReasons.js';
import {
  CREATED_BY,
  CREATED_DATE,
  companionsAmong,
  createdInTheWindow,
  createdInTheWindowSoql,
  recordKey,
  type OrgWindow,
} from './platformCompanions.js';
import { ownValueReplaced } from './stages/mappedNames.js';
import { OPPORTUNITY_OBJECT, SYNCED_QUOTE_FIELD } from './stages/SyncedQuoteLines.js';

/** Default pause before the first reading, and between two readings (ms). */
export const DEFAULT_VERIFY_INTERVAL_MS = 2_000;
/** Most readings of the target: two that agree end it early. */
export const DEFAULT_VERIFY_ATTEMPTS = 3;
/** Records of each object whose lookups are checked. */
export const DEFAULT_LINK_SAMPLE = 20;
/** Records named per list the verification keeps: the counts say how many there were. */
export const NAMED_PER_LIST = 20;

/** What a verification reads of the org a run wrote to. */
export interface VerifiedOrg {
  /** A query answered in one page: every one sent names two hundred ids at most. */
  query(soql: string): Promise<{ totalSize: number; records: unknown[] }>;
  /** The same, the recycle bin included. */
  queryAll(soql: string): Promise<{ totalSize: number; records: unknown[] }>;
  describe(objectApiName: string): Promise<unknown>;
  /**
   * The org's objects, with the key prefix of their ids: what names the
   * object of a record the platform wrote with the run's, of an object the
   * run wrote none of.
   */
  describeGlobal?(): Promise<unknown>;
  /**
   * The org's clock now, as it writes a date: a run whose writes the target
   * did not date is dated by when it was recorded, read on that clock.
   */
  serverTime?(): Promise<string>;
  /** How a Bulk API job is read back by its id: whether one the run left running wrote on after it. */
  ingestJobs?: IngestJobReading;
}

/** What a verification reads of the org a run read from: what each record pointed at. */
export type SourceOrg = Pick<VerifiedOrg, 'query' | 'describe'> &
  // The tasks and events it archived are read through it, when it is given.
  Partial<Pick<VerifiedOrg, 'queryAll'>>;

/**
 * The org a verification reads, over a jsforce connection.
 *
 * @param conn - The org's connection.
 * @param context - Names the work in the API-usage warnings.
 */
export function verifiedOrg(conn: Connection, context: string): VerifiedOrg {
  const session = orgSession(conn, context);
  return {
    query: (soql) => session.query(soql),
    describe: (objectApiName) => session.describe(objectApiName),
    describeGlobal: () => session.describeGlobal(),
    queryAll: async (soql) => {
      const answer = await conn.query<Record<string, unknown>>(soql, { scanAll: true });
      checkApiLimits(conn.limitInfo, context);
      return { totalSize: answer.totalSize, records: answer.records };
    },
    serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
    ingestJobs: jsforceBulk(conn),
  };
}

/**
 * On how many records a run said it left one lookup empty; `'some'` where it
 * counted them with those of other lookups, or some of them are gone since.
 */
export type LeftEmptyCount = number | 'some';

/**
 * On how many rows of an object a run went without a field the target refused:
 * `'all'` when it wrote every row of the object so, `'some'` when nothing says
 * how many.
 */
export type WrittenWithoutCount = LeftEmptyCount | 'all';

/** What a verification needs of the run it verifies. */
export interface RunToVerify {
  /**
   * Per object, the run's records to read back, by their ids in the target:
   * what it created, less what its removals took.
   */
  records: readonly ForgeRunObjectRecords[];
  /** Source id to target id, as the run kept it: what each lookup was set to. */
  remapTable: Readonly<Record<string, string>>;
  /**
   * The target's date of the last stamp the run left on its records
   * (`writtenBetween.last`): a record modified after it was changed since.
   */
  runEndedAt?: Date;
  /**
   * When the run was recorded, on this machine's clock, right after its last
   * write: for a run the target did not date, read on the org's clock.
   */
  runRecordedAt?: Date;
  /**
   * How far the org's clock stood ahead of this machine's then, in
   * milliseconds, when the run kept it: read now otherwise, which moves the
   * run's end by whatever this machine's clock was set by since.
   */
  runRecordedAheadMs?: number;
  /**
   * What removals of the run left on records they did not delete, by record
   * id: a record last modified no later than that was not changed since.
   */
  removalStamps?: Readonly<Record<string, string>>;
  /** Per object, the fields the run was told to leave out, by their source names, whatever their case. */
  fieldExclusions?: Readonly<Record<string, readonly string[]>>;
  /** Per object, a source field and the target field the run wrote it under. */
  fieldMappings?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /**
   * Set when what was read of the run does not say every lookup it left
   * empty: the summary of an earlier version, a journal, a configuration no
   * longer kept. A lookup found empty is then counted as any other, and its
   * field named as one the run may have left so (`emptyPerhapsByTheRun`).
   */
  leftOutUnknown?: true;
  /**
   * A record as the run wrote it, from the source's lookups alone, its ids
   * the source's: for a run whose mappings, rules and fixed values are more
   * than a field left out or renamed. A lookup is then checked against what
   * comes out of it under the target's name.
   */
  writtenAs?: (objectApiName: string, row: Record<string, unknown>) => Record<string, unknown>;
  /**
   * Per object and field, on how many records the run said it left that
   * lookup empty, though it had copied the record it names: see
   * {@link LeftEmptyCount}. Which ones it did not say, so the count answers
   * for the lookups found empty of an object read whole, as many as it said,
   * on records unchanged since, and for no others: those are broken, their
   * field named as one the run may have left so (`emptyPerhapsByTheRun`). Of a
   * field it wrote rows without too, it adds to that count (`writtenWithout`).
   */
  leftEmptyOnSome?: Readonly<Record<string, Readonly<Record<string, LeftEmptyCount>>>>;
  /**
   * Per object, the fields rows were written again without, the target
   * having refused them, and on how many rows: empty on purpose in those. Not
   * which ones, so the count, less the records `leftEmptyByFilter` names,
   * answers for a lookup found empty of a record unchanged since the run, as
   * many as it said at most, or of any record once the run wrote every row
   * without it. The others are broken, their field named as one the run may
   * have left so (`emptyPerhapsByTheRun`) while a row is left it does not name.
   */
  writtenWithout?: Readonly<Record<string, Readonly<Record<string, WrittenWithoutCount>>>>;
  /**
   * Of those rows, how many the target refused the field on for anything but a
   * lookup filter ({@link refusedOtherThanByFilter}): `leftEmptyByFilter`
   * names none of them, and names lookups a second pass was refused, which no
   * row was written without. However many it names, these stay counted.
   */
  writtenWithoutUnnamed?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /**
   * Per object and field, the records whose lookup a lookup filter of the
   * target refused, which the run left empty (`lookupsLeftEmptyByFilter`):
   * such a lookup found empty is left empty by the filter, not broken.
   */
  leftEmptyByFilter?: ReadonlyArray<
    Pick<ForgeLookupsLeftEmpty, 'objectApiName' | 'field' | 'recordIds'>
  >;
  /**
   * Per object, the lookups the run leaves empty on every record it writes,
   * and says so ({@link lookupsLeftEmptyByTheRun}): such a lookup found empty
   * is left empty by the run, not broken.
   */
  leftEmptyByTheRun?: Readonly<Record<string, readonly string[]>>;
  /**
   * The records the platform wrote with one the run created, which the run
   * linked to and which go with their record — a person account's contact,
   * the task of an email —, by their source ids, as the run's summary lists
   * them (`withTheirRecordSourceIds`): the run's user created them in its
   * window, and they are counted with the run's records, never past them.
   */
  withTheirRecord?: readonly string[];
  /**
   * The target's date of the run's first write (`writtenBetween.first`): with
   * its end, the window in which a record the run's user created, and the
   * run did not, was created by the target's automation. Without it, a lookup
   * pointing at such a record is broken.
   */
  runStartedAt?: Date;
  /**
   * Set on a run that took up another where it stopped: what its user created
   * in the seconds before its first write is what the parts before it wrote,
   * and is counted from that write alone.
   */
  takenUp?: true;
  /**
   * Of a clone from records, its roots by their source ids
   * (`ForgeRunRoots`): the verification says how many of those it wrote or
   * linked to the target holds (`ForgeRunVerification.roots`).
   */
  roots?: { objectApiName: string; sourceIds: readonly string[] };
  /**
   * The user the run wrote as, when the run kept it: read otherwise from who
   * created the first of its records, which a run that wrote over records
   * the target held — a Sync's update — did not create.
   */
  runUserId?: string;
  /**
   * The lookups of a run that keeps no source to read them from, a seed's,
   * each checked by what it points at rather than against a source record
   * (`MembershipLink`): used when the source is unavailable, and then the
   * lookups are checked, and the verdict may be verified. Absent, a run with
   * no source to read leaves its lookups unchecked.
   */
  linksByMembership?: readonly MembershipLink[];
}

/**
 * One lookup of a run checked by what it points at (`RunToVerify.linksByMembership`):
 * a record among those named, or one the org held before the run began.
 */
export interface MembershipLink {
  /** The object whose records the lookup is on. */
  objectApiName: string;
  /** The lookup, by its API name in the target. */
  field: string;
  /** The object a parent is a record of: what a lookup that does not hold is said to miss. */
  parentObject: string;
  /** Where its parents come from, as the lookup that does not hold says it. */
  parents: SeedLinkParents;
  /** The records it may point at, by id: the run's records of the parent object, or those named. */
  among: readonly string[];
  /**
   * Whether a record the org held before the run began holds too, the run
   * having drawn its parents from the org's own: created before the run's
   * first write, by the org's clock.
   */
  heldBefore?: boolean;
  /**
   * Whether an empty lookup holds: one whose parents the run had none of, or
   * one read from the describe alone, which cannot say the run set it.
   */
  emptyHolds?: boolean;
}

/** How a verification goes. */
export interface RunVerifyOptions {
  /** Pause before the first reading and between two. Default {@link DEFAULT_VERIFY_INTERVAL_MS}. */
  intervalMs?: number;
  /** Most readings. Default {@link DEFAULT_VERIFY_ATTEMPTS}. */
  maxAttempts?: number;
  /** Records per object whose lookups are checked. Default {@link DEFAULT_LINK_SAMPLE}. */
  linkSample?: number;
  /** Clock injection for deterministic tests. */
  now?: () => Date;
  /** Sleep injection for deterministic tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** The orgs a verification reads. */
export interface RunVerifierDeps {
  /** The org the run wrote to. */
  target: VerifiedOrg;
  /**
   * The org the run read from, or why it cannot be read: the run did not
   * keep it, or it is no longer registered. Its lookups are then unchecked.
   */
  source: SourceOrg | { unavailable: string };
}

/** One lookup the run set on a record, and the id it set it to. */
interface ExpectedLink {
  field: string;
  expected: string;
}

/** What is checked of one object's lookups, read once before the readings. */
interface LinkPlan {
  /** The target fields read on the sample. */
  fields: string[];
  /** Target record key to the lookups the run set on it. */
  expected: Map<string, ExpectedLink[]>;
  /** The sample, by target id. */
  sample: string[];
  /** Set when the sample is every record of the object, the source's read for each. */
  whole?: true;
  /** Why the lookups could not be checked, when they could not. */
  unchecked?: string;
  /** The objects each lookup read may point at, as the target describes it. */
  referenceTo?: ReadonlyMap<string, readonly string[]>;
  /** Whether the target's object says who created a record: who the run wrote as. */
  createdBy?: boolean;
  /**
   * The lookups checked by what they point at (`MembershipLink`), each under
   * the target's name for its field, and the records it may point at by
   * their first fifteen characters. Absent from a plan read from the source.
   */
  members?: Array<MembershipLink & { amongKeys: ReadonlySet<string> }>;
}

/** What tells a lookup the target explains from one that broke: see `RunVerifier.explaining`. */
interface Explaining {
  /** The lookups the run left empty on a lookup filter's refusal, by {@link linkKey}. */
  emptiedByFilter: ReadonlySet<string>;
  /** The lookups the run leaves empty on every record, by object and field: see {@link fieldKey}. */
  emptiedByTheRun: ReadonlySet<string>;
  /** On how many records the run left a lookup empty, by object and field: see {@link fieldKey}. */
  emptiedOnSome: ReadonlyMap<string, LeftEmptyCount>;
  /**
   * On how many rows the run went without a field, those whose record it names
   * left out, by object and field: see {@link fieldKey}. None at zero.
   */
  wentWithout: ReadonlyMap<string, WrittenWithoutCount>;
  /** The records the run created, by their first fifteen characters. */
  createdByRun: ReadonlySet<string>;
  /** The records the platform wrote with the run's, by their ids in the target. */
  withTheirRecord: readonly string[];
  /** The run's window by the org's clock, in epoch milliseconds, when it is known. */
  window?: { from: number; to: number };
  /**
   * The window the records its user created are counted in against the
   * run's (`moreInTheWindow`): `window`, but ending with the run's last write
   * where the org dated it.
   */
  counted?: { from: number; to: number };
}

/** A lookup found elsewhere than the run set it, and who created its record. */
interface LinkFound {
  link: ForgeVerificationLink;
  createdBy: unknown;
}

/** One lookup of one record of one object, whichever length its id is written in. */
function linkKey(objectApiName: string, recordId: string, field: string): string {
  return `${objectApiName}:${recordId.slice(0, 15)}:${field}`;
}

/** One lookup of one object, on every record of it. */
function fieldKey(objectApiName: string, field: string): string {
  return `${objectApiName}.${field}`;
}

/** What tells the posts of a record's creation among those of a feed; nothing for another object. */
function postOfACreation(objectApiName: string): typeof RECORD_CREATED_POST | undefined {
  return objectApiName === RECORD_CREATED_POST.objectApiName ? RECORD_CREATED_POST : undefined;
}

/** One post more of `type`. */
function countType(byType: Map<string, number>, type: unknown): void {
  byType.set(String(type), (byType.get(String(type)) ?? 0) + 1);
}

/** One reading of one object. Compared whole across readings. */
interface ObjectReading {
  objectApiName: string;
  expected: number;
  present: number;
  deletedIds: string[];
  notVisibleIds: string[];
  changed: ForgeVerificationChange[];
  linksChecked: number;
  broken: ForgeVerificationLink[];
  /** The lookups that do not point where the run set them, the target explaining why. */
  explained: ForgeVerificationLink[];
  /** The lookups found empty that the run may have left so: see `ForgeVerificationObject.emptyPerhapsByTheRun`. */
  emptyPerhapsByTheRun?: string[];
  error?: string;
  recycleBinUnread?: string;
  linksUnchecked?: string;
  /** Records the run's user created in the run's window: see `ForgeVerificationObject.moreInTheWindow`. */
  createdInTheWindow?: number;
  /** Why they could not be counted: see `ForgeVerificationObject.createdUnread`. */
  createdUnread?: string;
  /** Records the platform wrote with the run's, read back: see `ForgeVerificationObject.withTheirRecord`. */
  withTheirRecord: number;
  /**
   * Of these, those that window holds: a run that took up another links to
   * what the platform wrote with a record of the part before it.
   */
  withTheirRecordInTheWindow?: number;
  /** Of the run's records read back, those the window `createdInTheWindow` counts holds. */
  ofTheRunInTheWindow?: number;
  /**
   * Records' creations the platform posted in the run's window as its user,
   * past those the run wrote itself ({@link RECORD_CREATED_POST}).
   */
  postedWithTheirRecord?: number;
  /** What else the platform wrote with the run's, of the records left to explain ({@link companionsAmong}). */
  alsoWithTheirRecord?: number;
  /** Of feed items, those still left, by type. */
  moreByType?: Readonly<Record<string, number>>;
}

/**
 * The columns a reading of the run's records asks for, tried in turn: when
 * each was last modified and by whom; or, for an object that keeps no
 * `LastModifiedDate`, its system stamp alone; or nothing past the id. Each
 * first with who created the record and when (`created`), which tells the
 * run's records the target dated in the run's window from those it did not —
 * a feed item the run copied keeps its source's date —, then without.
 */
const DATE_COLUMNS: readonly { modified?: string; by?: string; created?: true }[] = [
  { modified: 'LastModifiedDate', by: 'LastModifiedById', created: true },
  { modified: 'LastModifiedDate', by: 'LastModifiedById' },
  { modified: 'SystemModstamp', created: true },
  { modified: 'SystemModstamp' },
  {},
];

/** The objects of `describeGlobal`, as far as a verification reads them: each by its key prefix. */
const globalObjectsSchema = z
  .object({
    sobjects: z.array(z.object({ name: z.string(), keyPrefix: z.string().nullish() }).loose()),
  })
  .loose();

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The key prefix of the objects whose records of the platform's a run links to
 * its own, every org's alike: their own records hang from those too.
 */
const LINKED_BY_PREFIX: Readonly<Record<string, string>> = { [CONTACT]: '003', [TASK]: '00T' };

/** The key prefix of a record's id, which every record of its object shares. */
function prefixOf(id: string): string {
  return id.slice(0, 3);
}

/**
 * The records of an object whose lookups are checked: `size` of `ids`, the
 * first, the last, and the others at even steps between (`evenlyKept`), the
 * same records for the same ids. It used to be the first `size`, the records
 * of the run's first call: a lookup left empty at the end of an object, where
 * a second pass or a resume writes, was never read.
 */
export function linkSampleOf(ids: readonly string[], size: number): string[] {
  if (ids.length === 0 || size < 1) return [];
  return [ids[0], ...evenlyKept(ids.length - 1, size - 1).map((at) => ids[at + 1])];
}

/** A date the org wrote, in epoch milliseconds; NaN when there is none to read. */
function epochOf(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/** The id a row carries, when it carries one. */
function idOf(row: Record<string, unknown>): string | undefined {
  return typeof row.Id === 'string' ? row.Id : undefined;
}

/** JSON.stringify with recursively sorted object keys (stable comparison). */
function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableSerialize(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Verifies what a Forge run created in its target: whether each record is
 * there, whether its lookups point where the run set them, and which were
 * changed since the run — once the target has stopped moving.
 */
export class RunVerifier {
  /** Each object described once per org. */
  private readonly describes = new Map<string, Promise<unknown>>();
  /** When the target created each record a lookup points at outside the run, read once. */
  private readonly createdAt = new Map<string, number>();

  constructor(private readonly deps: RunVerifierDeps) {}

  /** Verify the run and say what was found. */
  async verify(run: RunToVerify, options: RunVerifyOptions = {}): Promise<ForgeRunVerification> {
    const now = options.now ?? (() => new Date());
    const sleep = options.sleep ?? defaultSleep;
    const intervalMs = options.intervalMs ?? DEFAULT_VERIFY_INTERVAL_MS;
    const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_VERIFY_ATTEMPTS);
    const sampleSize = options.linkSample ?? DEFAULT_LINK_SAMPLE;

    const runEnd = await this.runEnd(run);
    // What each sampled record pointed at in the source does not move while
    // the target settles: read once, before the first reading.
    const source = this.deps.source;
    const sourceUnavailable = 'unavailable' in source ? source.unavailable : undefined;
    const plans = new Map<string, LinkPlan>();
    if (!('unavailable' in source)) {
      for (const object of run.records) {
        plans.set(object.objectApiName, await this.linkPlan(source, run, object, sampleSize));
      }
    } else if (run.linksByMembership !== undefined) {
      // No source to read: each lookup is checked by what it points at, as
      // the run declared it, and the verdict may be verified. Without it a
      // seed's verdict was partial whatever the target held.
      for (const object of run.records) {
        plans.set(
          object.objectApiName,
          await this.membershipPlan(run.linksByMembership, object, sampleSize),
        );
      }
    }
    const linksUnchecked = run.linksByMembership !== undefined ? undefined : sourceUnavailable;

    // The target is read after a pause, then again until two readings agree:
    // what a flow or a trigger does once the run's last call is answered can
    // still be under way when the run reports.
    let previous: string | null = null;
    let stable: ObjectReading[] | null = null;
    let last: ObjectReading[] = [];
    let attempts = 0;
    const explaining = this.explaining(run, runEnd);
    // Why the user the run wrote as, or the objects the platform wrote with
    // it, are not known, the org not having answered: what was created during
    // the run is then not looked for, which leaves the verification partial.
    let createdUnread: string | undefined;
    const onCut = (reason: string): void => {
      createdUnread ??= reason;
    };
    const user = explaining.window
      ? (run.runUserId ?? (await this.runUser(run, onCut)))
      : undefined;
    const ofThePlatform = await this.writtenByThePlatformAlone(run, explaining, onCut);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attempts = attempt;
      await sleep(intervalMs);
      last = [];
      for (const object of run.records) {
        last.push(
          await this.read(run, object, runEnd, plans.get(object.objectApiName), explaining, user),
        );
      }
      for (const object of ofThePlatform) {
        last.push(await this.readWrittenByThePlatform(run, object, explaining, user));
      }
      const serialized = stableSerialize(last);
      if (previous !== null && serialized === previous) {
        stable = last;
        break;
      }
      previous = serialized;
    }

    const objects = (stable ?? last).map(objectResult);
    const roots = run.roots ? rootsInTheTarget(run, run.roots, stable ?? last) : undefined;
    return {
      verdict: verdictOf(stable !== null, objects, linksUnchecked ?? createdUnread),
      verifiedAt: now().toISOString(),
      attempts,
      objects,
      ...(linksUnchecked !== undefined ? { linksUnchecked } : {}),
      ...(createdUnread !== undefined ? { createdUnread } : {}),
      ...(roots ? { roots } : {}),
    };
  }

  /**
   * The run's end, in the target's dates: the one the run read back as it
   * ended, or, for a run the target did not date, when it was recorded, read
   * on the org's clock give or take {@link CLOCK_LEEWAY_MS}. NaN when neither
   * is known: no record is then taken for changed since.
   */
  private async runEnd(run: RunToVerify): Promise<number> {
    if (run.runEndedAt) return run.runEndedAt.getTime();
    if (!run.runRecordedAt) return Number.NaN;
    let aheadMs = run.runRecordedAheadMs ?? 0;
    const clock = this.deps.target.serverTime;
    if (clock && run.runRecordedAheadMs === undefined) {
      const before = Date.now();
      try {
        const orgNow = epochOf(await clock.call(this.deps.target));
        if (Number.isFinite(orgNow)) aheadMs = orgNow - (before + Date.now()) / 2;
      } catch {
        // Untold: the machine's clock stands for the org's.
      }
    }
    return run.runRecordedAt.getTime() + aheadMs + CLOCK_LEEWAY_MS;
  }

  /**
   * What tells a lookup the target explains from one that broke: the lookups
   * the run left empty on a lookup filter's refusal, by object, record and
   * field; the records the run created, by their ids in the target; and the
   * run's window, its first write to its end give or take
   * {@link CLOCK_LEEWAY_MS}, when both are known.
   *
   * What the run's user created is counted against the run's records in that
   * window, but up to the run's last write alone where the org dated it
   * (`runEndedAt`), as a removal ends a run by its writes: the org compares
   * dates to the second, so what it made in that second is in. Counted ten
   * seconds past it, a contact the run's user made by hand five seconds after
   * the run read as one more created "during the run" than the run wrote.
   * And from the first write alone of a run that took up another
   * ({@link RunToVerify.takenUp}).
   */
  private explaining(run: RunToVerify, runEnd: number): Explaining {
    const emptiedByFilter = new Set<string>();
    const named = new Map<string, number>();
    for (const { objectApiName, field, recordIds } of run.leftEmptyByFilter ?? []) {
      for (const id of recordIds) emptiedByFilter.add(linkKey(objectApiName, id, field));
      const ids = new Set(recordIds.map(recordKey)).size;
      const key = fieldKey(objectApiName, field);
      named.set(key, (named.get(key) ?? 0) + ids);
    }
    // A row a lookup filter refused is counted here and named there: counted
    // still, it excused another record's lookup, emptied since.
    const wentWithout = new Map(
      Object.entries(run.writtenWithout ?? {}).flatMap(([objectApiName, fields]) =>
        Object.entries(fields).flatMap(([field, count]): Array<[string, WrittenWithoutCount]> => {
          const key = fieldKey(objectApiName, field);
          if (typeof count !== 'number') return [[key, count]];
          const unnamed = run.writtenWithoutUnnamed?.[objectApiName]?.[field] ?? 0;
          const left = Math.max(unnamed, count - (named.get(key) ?? 0));
          return left > 0 ? [[key, left]] : [];
        }),
      ),
    );
    const emptiedByTheRun = new Set(
      Object.entries(run.leftEmptyByTheRun ?? {}).flatMap(([objectApiName, fields]) =>
        fields.map((field) => fieldKey(objectApiName, field)),
      ),
    );
    const emptiedOnSome = new Map(
      Object.entries(run.leftEmptyOnSome ?? {}).flatMap(([objectApiName, fields]) =>
        Object.entries(fields).map(([field, count]) => [fieldKey(objectApiName, field), count]),
      ),
    );
    const withTheirRecord = [
      ...new Set(
        (run.withTheirRecord ?? []).flatMap((sourceId) => {
          const targetId = run.remapTable[sourceId];
          return targetId === undefined ? [] : [targetId];
        }),
      ),
    ];
    const from = run.runStartedAt?.getTime() ?? Number.NaN;
    const known = Number.isFinite(from) && Number.isFinite(runEnd);
    const window = { from: from - CLOCK_LEEWAY_MS, to: runEnd + CLOCK_LEEWAY_MS };
    return {
      emptiedByFilter,
      emptiedByTheRun,
      emptiedOnSome,
      wentWithout,
      withTheirRecord,
      // Every record of the run, whether its id map names it or not: a seed
      // keeps no map, and a lookup pointing at its own record is the run's.
      createdByRun: new Set([
        ...Object.values(run.remapTable).map(recordKey),
        ...run.records.flatMap((object) => object.ids.map(recordKey)),
      ]),
      ...(known
        ? {
            window,
            counted: {
              from: run.takenUp ? from : window.from,
              to: run.runEndedAt ? runEnd : window.to,
            },
          }
        : {}),
    };
  }

  /**
   * Of the lookups found pointing at a record other than the one the run set
   * them to, those the target's automation set: the record they point at is
   * none the run created, and the user the run wrote as — who created the
   * record the lookup is on — created it during the run. Run on a large
   * client sandbox, the target's own automation created assets as the run
   * wrote its cases, and pointed four of them at those: counted as broken
   * lookups, they made the verdict partial. The others are broken.
   */
  private async setByAutomation(
    candidates: readonly LinkFound[],
    plan: LinkPlan,
    explaining: Explaining,
  ): Promise<{ explained: ForgeVerificationLink[]; broken: ForgeVerificationLink[] }> {
    const window = explaining.window;
    const judged = candidates.filter(
      ({ link, createdBy }) =>
        window !== undefined &&
        typeof createdBy === 'string' &&
        link.found !== null &&
        !explaining.createdByRun.has(recordKey(link.found)),
    );
    if (!window || judged.length === 0) {
      return { explained: [], broken: candidates.map(({ link }) => link) };
    }
    // Each record pointed at, read where its key prefix says it lives.
    const created = new Map<string, Record<string, unknown>>();
    const byObject = new Map<string, string[]>();
    for (const { link } of judged) {
      const object = await this.objectOfId(plan.referenceTo?.get(link.field) ?? [], link.found!);
      if (object === undefined) continue;
      byObject.set(object, [...(byObject.get(object) ?? []), link.found!]);
    }
    for (const [object, ids] of byObject) {
      try {
        const rows = await readRecordsById(
          byIdReadsOf(this.deps.target, object),
          object,
          [CREATED_BY, CREATED_DATE],
          [...new Set(ids)],
        );
        for (const row of rows) {
          const id = idOf(row);
          if (id) created.set(recordKey(id), row);
        }
      } catch {
        // Unread, the lookups pointing there stay broken.
      }
    }
    const explained: ForgeVerificationLink[] = [];
    const broken: ForgeVerificationLink[] = [];
    for (const candidate of candidates) {
      const { link, createdBy } = candidate;
      const pointedAt = link.found === null ? undefined : created.get(recordKey(link.found));
      const when = epochOf(pointedAt?.[CREATED_DATE]);
      const byTheRunsUser =
        judged.includes(candidate) &&
        typeof createdBy === 'string' &&
        typeof pointedAt?.[CREATED_BY] === 'string' &&
        recordKey(pointedAt[CREATED_BY]) === recordKey(createdBy);
      if (byTheRunsUser && when >= window.from && when <= window.to) {
        explained.push({ ...link, cause: 'automation' });
      } else {
        broken.push(link);
      }
    }
    return { explained, broken };
  }

  /**
   * The object a record of `id` belongs to among those a lookup may point at:
   * the one there is, or the one whose key prefix the id starts with.
   */
  private async objectOfId(
    referenceTo: readonly string[],
    id: string,
  ): Promise<string | undefined> {
    if (referenceTo.length === 1) return referenceTo[0];
    for (const object of referenceTo) {
      try {
        const described = await this.describe(this.deps.target, 'target', object);
        if ((described as { keyPrefix?: unknown }).keyPrefix === id.slice(0, 3)) return object;
      } catch {
        // An object the target cannot describe holds none of them.
      }
    }
    return undefined;
  }

  /** An object's describe, asked once per org. */
  private describe(org: Pick<VerifiedOrg, 'describe'>, side: string, name: string) {
    const key = `${side}:${name}`;
    let described = this.describes.get(key);
    if (!described) {
      described = org.describe(name);
      this.describes.set(key, described);
    }
    return described.then((raw) => describedObjectSchema.parse(raw));
  }

  /**
   * What is checked of one object's lookups: the lookups the target lets a
   * write set, under the name the run wrote each with, but those the run was
   * told to leave out; and, on the sample, what each pointed at in the source
   * that the run's id map holds — a lookup the run set from a record it
   * mapped. One whose source record is in no row of the map was written as
   * read, or left empty, and is not the run's to judge.
   */
  private async linkPlan(
    source: SourceOrg,
    run: RunToVerify,
    object: ForgeRunObjectRecords,
    sampleSize: number,
  ): Promise<LinkPlan> {
    const name = object.objectApiName;
    const empty: LinkPlan = { fields: [], expected: new Map(), sample: [] };
    try {
      const [target, read] = await Promise.all([
        this.describe(this.deps.target, 'target', name),
        this.describe(source, 'source', name),
      ]);
      const settable = new Set(
        target.fields
          .filter((f) => f.type === 'reference' && (f.createable === true || f.updateable === true))
          .map((f) => f.name),
      );
      const left = new Set((entryOf(run.fieldExclusions, name) ?? []).map((f) => f.toLowerCase()));
      const isLeftOut = (field: string): boolean => left.has(field.toLowerCase());
      const renamed = entryOf(run.fieldMappings, name) ?? {};
      const lookups = read.fields.filter((f) => f.type === 'reference' && !isLeftOut(f.name));
      const pairs = lookups
        .map((f) => ({ from: f.name, to: renamed[f.name] ?? f.name }))
        .filter(({ to }) => settable.has(to) && !isLeftOut(to));
      // A field of another type the run wrote under a lookup's name took its
      // place where it held a value: read with them.
      const inTheirPlace = read.fields
        .filter((f) => f.type !== 'reference' && settable.has(renamed[f.name] ?? ''))
        .map((f) => f.name)
        .filter((field) => !isLeftOut(field));
      // Through mappings of its own, any lookup of the source may be the one a
      // field was written from.
      const columns = [
        ...(run.writtenAs ? lookups.map((f) => f.name) : pairs.map((p) => p.from)),
        ...(pairs.length > 0 ? inTheirPlace : []),
      ];
      if (columns.length === 0) return empty;

      const sourceOf = new Map<string, string>();
      const targetOf = new Map<string, string>();
      for (const [sourceId, targetId] of Object.entries(run.remapTable)) {
        sourceOf.set(recordKey(targetId), sourceId);
        targetOf.set(recordKey(sourceId), targetId);
      }
      const sample = linkSampleOf(
        object.ids.filter((id) => sourceOf.has(recordKey(id))),
        sampleSize,
      );
      if (sample.length === 0) return empty;
      const rows = await readRecordsById(
        byIdReadsOf(source, name),
        name,
        columns,
        sample.map((id) => sourceOf.get(recordKey(id)) as string),
      );
      const expected = new Map<string, ExpectedLink[]>();
      const excluded = new Set(read.fields.map((f) => f.name).filter(isLeftOut));
      const replaced = ownValueReplaced(read.fields, { excluded, renamed, upserts: false });
      const parentOf = (value: unknown): string | undefined =>
        typeof value === 'string' ? targetOf.get(recordKey(value)) : undefined;
      for (const row of rows) {
        const sourceId = idOf(row);
        const targetId = sourceId ? targetOf.get(recordKey(sourceId)) : undefined;
        if (!targetId) continue;
        const links: ExpectedLink[] = [];
        // Salesforce fills these in itself: the run sent none.
        const filled = lookupsThePlatformFills(name, row);
        if (run.writtenAs) {
          const sent = new Map(
            Object.entries(run.writtenAs(name, row)).map(([f, value]) => [f.toLowerCase(), value]),
          );
          for (const to of settable) {
            const parent = filled.includes(to) ? undefined : parentOf(sent.get(to.toLowerCase()));
            if (parent) links.push({ field: to, expected: parent });
          }
        } else {
          for (const { from, to } of pairs) {
            if (replaced(from, row) || filled.includes(from)) continue;
            const parent = parentOf(row[from]);
            if (parent) links.push({ field: to, expected: parent });
          }
        }
        if (links.length > 0) expected.set(recordKey(targetId), links);
      }
      const fields = [...new Set([...expected.values()].flat().map((link) => link.field))];
      const referenceTo = new Map(
        target.fields
          .filter((f) => fields.includes(f.name))
          .map((f) => [f.name, f.referenceTo ?? []] as const),
      );
      return {
        fields,
        expected,
        sample: fields.length > 0 ? sample : [],
        ...(sample.length === object.ids.length && rows.length === sample.length
          ? { whole: true }
          : {}),
        referenceTo,
        createdBy: target.fields.some((f) => f.name === CREATED_BY),
      };
    } catch (err: unknown) {
      return { ...empty, unchecked: extractErrorMessage(err) };
    }
  }

  /**
   * What is checked of one object's lookups by what they point at: those of
   * its `links`, under the target's name for each field, on a sample of the
   * run's records. A declared lookup the target does not describe — one the
   * user may not read — leaves the object's lookups unchecked, and says it.
   */
  private async membershipPlan(
    links: readonly MembershipLink[],
    object: ForgeRunObjectRecords,
    sampleSize: number,
  ): Promise<LinkPlan> {
    const name = object.objectApiName;
    const empty: LinkPlan = { fields: [], expected: new Map(), sample: [] };
    const own = links.filter((link) => link.objectApiName.toLowerCase() === name.toLowerCase());
    if (own.length === 0 || object.ids.length === 0) return empty;
    try {
      const target = await this.describe(this.deps.target, 'target', name);
      const byName = new Map(target.fields.map((f) => [f.name.toLowerCase(), f]));
      const unread = own.filter((link) => !byName.has(link.field.toLowerCase()));
      if (unread.length > 0) {
        return {
          ...empty,
          unchecked:
            `${name} does not show ${unread.map((link) => link.field).join(', ')} to this user: ` +
            'the lookups the run filled there cannot be read',
        };
      }
      const members = own.map((link) => {
        const field = byName.get(link.field.toLowerCase());
        return {
          ...link,
          field: field?.name ?? link.field,
          amongKeys: new Set(link.among.map(recordKey)),
        };
      });
      const fields = [...new Set(members.map((member) => member.field))];
      return {
        fields,
        expected: new Map(),
        sample: linkSampleOf(object.ids, sampleSize),
        referenceTo: new Map(
          fields.map(
            (field) => [field, byName.get(field.toLowerCase())?.referenceTo ?? []] as const,
          ),
        ),
        createdBy: byName.has(CREATED_BY.toLowerCase()),
        members,
      };
    } catch (err: unknown) {
      return { ...empty, unchecked: extractErrorMessage(err) };
    }
  }

  /**
   * Of the records lookups point at outside the records named, those the org
   * created before `before`, by their first fifteen characters: read once
   * each, where its key prefix says it lives. One that cannot be read is not
   * among them.
   */
  private async createdBefore(
    pointedAt: ReadonlyArray<{ field: string; id: string }>,
    plan: LinkPlan,
    before: number,
  ): Promise<Set<string>> {
    const byObject = new Map<string, string[]>();
    for (const { field, id } of pointedAt) {
      if (this.createdAt.has(recordKey(id))) continue;
      const object = await this.objectOfId(plan.referenceTo?.get(field) ?? [], id);
      if (object === undefined) continue;
      byObject.set(object, [...(byObject.get(object) ?? []), id]);
    }
    for (const [object, ids] of byObject) {
      try {
        const rows = await readRecordsById(
          byIdReadsOf(this.deps.target, object),
          object,
          [CREATED_DATE],
          [...new Set(ids)],
        );
        for (const row of rows) {
          const id = idOf(row);
          if (id) this.createdAt.set(recordKey(id), epochOf(row[CREATED_DATE]));
        }
      } catch {
        // Unread, the lookups pointing there are judged as pointing elsewhere.
      }
    }
    return new Set(
      pointedAt
        .map(({ id }) => recordKey(id))
        .filter((key) => (this.createdAt.get(key) ?? Number.NaN) < before),
    );
  }

  /**
   * One reading of the lookups of a sample checked by what they point at: a
   * record among those named holds; one the org held before the run, where
   * the run drew its parents from the org's own; an empty one where nothing
   * else could be set. Any other is broken, unless the target's automation
   * set it (`setByAutomation`). Learnt of a seed, which reads no source: its
   * lookups were never checked, and its verdict was always partial.
   */
  private async checkMembership(
    rows: ReadonlyArray<Record<string, unknown>>,
    plan: LinkPlan,
    explaining: Explaining,
    reading: ObjectReading,
    runStartedAt: number,
  ): Promise<void> {
    const elsewhere: LinkFound[] = [];
    const outside: Array<{ link: ForgeVerificationLink; createdBy: unknown; field: string }> = [];
    for (const row of rows) {
      const id = idOf(row);
      if (!id) continue;
      for (const member of plan.members ?? []) {
        const value = row[member.field];
        const found = typeof value === 'string' && value !== '' ? value : null;
        if (found === null && member.emptyHolds === true) continue;
        reading.linksChecked++;
        if (found !== null && member.amongKeys.has(recordKey(found))) continue;
        const link: ForgeVerificationLink = {
          recordId: id,
          field: member.field,
          expected: member.parentObject,
          found,
          parents: member.parents,
        };
        if (found === null) reading.broken.push(link);
        else if (member.heldBefore === true) {
          outside.push({ link, createdBy: row[CREATED_BY], field: member.field });
        } else elsewhere.push({ link, createdBy: row[CREATED_BY] });
      }
    }
    if (outside.length > 0) {
      // A run whose first write the target did not date takes a record
      // outside it for one the org held: nothing says otherwise.
      const held = Number.isFinite(runStartedAt)
        ? await this.createdBefore(
            outside.map(({ link, field }) => ({ field, id: link.found as string })),
            plan,
            runStartedAt,
          )
        : undefined;
      for (const candidate of outside) {
        if (held === undefined || held.has(recordKey(candidate.link.found as string))) continue;
        elsewhere.push(candidate);
      }
    }
    await this.judgeElsewhere(elsewhere, plan, explaining, reading);
  }

  /**
   * The lookups found elsewhere than the run set them: broken, but for the
   * tasks of its emails Salesforce chose ({@link emailsOwnTasks}) and what
   * the target's automation set ({@link setByAutomation}). Where whose tasks
   * they are cannot be read, the object's lookups are not said right or wrong
   * for it: the reading says why.
   */
  private async judgeElsewhere(
    found: readonly LinkFound[],
    plan: LinkPlan,
    explaining: Explaining,
    reading: ObjectReading,
  ): Promise<void> {
    const ofATask = found.filter(({ link }) => namesATask(reading.objectApiName, link.field));
    const elsewhere = found.filter((each) => !ofATask.includes(each));
    if (ofATask.length > 0) {
      try {
        const { tied, nameTheirs } = await emailsOwnTasks(
          this.deps.target,
          ofATask.map(({ link }) => ({ email: link.recordId, task: link.found })),
        );
        for (const each of ofATask) {
          const email = recordKey(each.link.recordId);
          if (nameTheirs.has(email)) continue;
          // Tied, and naming none: Salesforce fills the field, the run did not.
          if (each.link.found === null && tied.has(email)) reading.linksChecked--;
          else elsewhere.push(each);
        }
      } catch (err: unknown) {
        reading.linksChecked -= ofATask.length;
        reading.linksUnchecked = extractErrorMessage(err);
      }
    }
    reading.broken.push(
      ...elsewhere.filter(({ link }) => link.found === null).map(({ link }) => link),
    );
    const pointing = elsewhere.filter(({ link }) => link.found !== null);
    if (pointing.length === 0) return;
    const { explained, broken } = await this.setByAutomation(pointing, plan, explaining);
    reading.explained.push(...explained);
    reading.broken.push(...broken);
  }

  /**
   * The user the run wrote as: who created the first of its records the
   * target reads back. Undefined when none can be read.
   *
   * @param onCut - Told why, when a read of one the org did not answer left it unknown.
   */
  private async runUser(
    run: RunToVerify,
    onCut: (reason: string) => void,
  ): Promise<string | undefined> {
    let cut: string | undefined;
    for (const object of run.records) {
      const first = object.ids[0];
      if (first === undefined) continue;
      try {
        const [row] = await readRecordsById(
          byIdReadsOf(this.deps.target, object.objectApiName),
          object.objectApiName,
          [CREATED_BY],
          [first],
        );
        const user = row?.[CREATED_BY];
        if (typeof user === 'string' && /^[A-Za-z0-9]{15,18}$/.test(user)) return user;
      } catch (err: unknown) {
        // An object that keeps no creator: the next.
        if (mayPassByTheNextRun(err)) cut ??= extractErrorMessage(err);
      }
    }
    if (cut !== undefined) onCut(cut);
    return undefined;
  }

  /**
   * The records of `objectApiName` the run's user created in the run's window,
   * by the org's dates; undefined when they cannot be counted, `reading` told
   * why when the org did not answer. Of an event
   * and of the relations of an activity, those the platform writes itself are
   * none of them: it writes one relation to each address of an email as it
   * takes the email, and one copy of an event in the calendar of each user
   * invited, as the run's user, and the run never writes such a one.
   */
  private async countInTheWindow(
    objectApiName: string,
    user: string,
    window: { from: number; to: number },
    reading: ObjectReading,
    only?: { field: string; value: string },
  ): Promise<number | undefined> {
    // The archived ones too, which the run's own are read back with.
    const all = archivesRows(objectApiName);
    try {
      const count =
        `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)} ` +
        `WHERE ${createdInTheWindowSoql(user, window)}` +
        (only ? ` AND ${assertSoqlIdentifier(only.field)} = '${only.value}'` : '') +
        (ACTIVITY_OF_RELATION[objectApiName] === undefined && objectApiName !== EVENT
          ? ''
          : rowsNotThePlatforms(objectApiName)
              .map((sent) => ` AND ${sent}`)
              .join(''));
      let counted = 0;
      for (const status of articleStatusFilters(objectApiName)) {
        const answer = all
          ? await this.deps.target.queryAll(`${count} AND ${LIVE_ROWS}`)
          : await this.deps.target.query(`${count}${status}`);
        counted += answer.totalSize;
      }
      return counted;
    } catch (err: unknown) {
      // An object that keeps no creator, or no date, is counted by none.
      if (mayPassByTheNextRun(err)) reading.createdUnread ??= extractErrorMessage(err);
      return undefined;
    }
  }

  /**
   * How many of the records the platform wrote with the run's are records of
   * `object` the target reads back: told by their key prefix, which every id
   * of an object shares with the run's own of it. Gone since with their
   * record, a removal's or anyone's, the target counts them no more among
   * what the run's user created, and neither do they. Refused, none is
   * counted: the window is counted against the run's records alone. Not
   * answered, why (`createdUnread`): what more was created is not known then.
   *
   * @param postsByType - Given, of the posts of a feed, how many that window
   *   holds of each type.
   * @returns How many are there, and how many of them the window counted
   *   holds, a record that says neither who created it nor when among them.
   */
  private async withTheirRecordThere(
    object: ForgeRunObjectRecords,
    explaining: Explaining,
    prefix: string | undefined = object.ids[0]?.slice(0, 3),
    user?: string,
    postsByType?: Map<string, number>,
  ): Promise<
    Pick<ObjectReading, 'withTheirRecord' | 'withTheirRecordInTheWindow' | 'createdUnread'>
  > {
    const none = { withTheirRecord: 0 };
    if (prefix === undefined) return none;
    const own = new Set(object.ids.map(recordKey));
    const ids = explaining.withTheirRecord.filter(
      (id) => id.slice(0, 3) === prefix && !own.has(recordKey(id)),
    );
    if (ids.length === 0) return none;
    const { counted } = explaining;
    let createdUnread: string | undefined;
    const posted = postsByType && postOfACreation(object.objectApiName);
    for (const columns of [[CREATED_BY, CREATED_DATE, ...(posted ? [posted.field] : [])], []]) {
      try {
        const rows = await readRecordsById(
          byIdReadsOf(this.deps.target, object.objectApiName),
          object.objectApiName,
          columns,
          ids,
        );
        const there = new Map(
          rows.flatMap((row) => {
            const id = idOf(row);
            return id === undefined ? [] : [[recordKey(id), row]];
          }),
        );
        if (user === undefined || !counted) return { withTheirRecord: there.size };
        const within = [...there.values()].filter(
          (row) => createdInTheWindow(row, user, counted) !== false,
        );
        if (posted && columns.length > 0) {
          for (const row of within) countType(postsByType, row[posted.field]);
        }
        return { withTheirRecord: there.size, withTheirRecordInTheWindow: within.length };
      } catch (err: unknown) {
        // Without their dates, then none.
        if (mayPassByTheNextRun(err)) createdUnread = extractErrorMessage(err);
      }
    }
    return { ...none, ...(createdUnread !== undefined ? { createdUnread } : {}) };
  }

  /**
   * The objects of the records the platform wrote with the run's that the
   * run wrote none of, named by the key prefix of their ids: the contact role
   * the platform writes as it takes an opportunity with its contact, the
   * opportunity's own created by the run. Counted under no object, they had
   * no line: neither there, nor more than the run wrote. None when the
   * target will not list its objects, as before; `onCut` is told why when it
   * did not answer.
   */
  private async writtenByThePlatformAlone(
    run: RunToVerify,
    explaining: Explaining,
    onCut: (reason: string) => void,
  ): Promise<Array<{ objectApiName: string; prefix: string }>> {
    const written = new Set(run.records.flatMap((object) => object.ids.slice(0, 1)).map(prefixOf));
    const prefixes = [...new Set(explaining.withTheirRecord.map(prefixOf))].filter(
      (prefix) => !written.has(prefix),
    );
    const list = this.deps.target.describeGlobal;
    if (prefixes.length === 0 || !list) return [];
    try {
      const { sobjects } = globalObjectsSchema.parse(await list.call(this.deps.target));
      return prefixes.flatMap((prefix) => {
        const object = sobjects.find((o) => o.keyPrefix === prefix);
        return object ? [{ objectApiName: object.name, prefix }] : [];
      });
    } catch (err: unknown) {
      if (mayPassByTheNextRun(err)) onCut(extractErrorMessage(err));
      return [];
    }
  }

  /**
   * One reading of an object the run wrote none of, and the platform wrote
   * records of with the run's: those read back, as a person account's
   * contacts are counted beside the run's own, and the records the run's
   * user created of it in the run's window, which more than those are.
   */
  private async readWrittenByThePlatform(
    run: RunToVerify,
    object: { objectApiName: string; prefix: string },
    explaining: Explaining,
    user?: string,
  ): Promise<ObjectReading> {
    const posts = new Map<string, number>();
    const reading: ObjectReading = {
      objectApiName: object.objectApiName,
      expected: 0,
      present: 0,
      deletedIds: [],
      notVisibleIds: [],
      changed: [],
      linksChecked: 0,
      broken: [],
      explained: [],
      ...(await this.withTheirRecordThere(
        { objectApiName: object.objectApiName, ids: [] },
        explaining,
        object.prefix,
        user,
        posts,
      )),
    };
    if (user !== undefined && explaining.counted) {
      const counted = await this.countInTheWindow(
        object.objectApiName,
        user,
        explaining.counted,
        reading,
      );
      if (counted !== undefined) {
        reading.createdInTheWindow = counted;
        const ownPosts = await this.creationsPosted(reading, user, explaining.counted, posts);
        await this.explainMore(run, reading, explaining, user, ownPosts);
      }
    }
    return reading;
  }

  /**
   * Of a feed, the creations the platform posted in the window past those the
   * run wrote or links to (`own`, by type), added to the reading: written with
   * its records, as the user created them.
   *
   * @returns `own`; nothing for an object that is no feed.
   */
  private async creationsPosted(
    reading: ObjectReading,
    user: string,
    window: OrgWindow,
    own: ReadonlyMap<string, number>,
  ): Promise<ReadonlyMap<string, number> | undefined> {
    const posted = postOfACreation(reading.objectApiName);
    if (!posted) return undefined;
    const { objectApiName } = reading;
    const posts = await this.countInTheWindow(objectApiName, user, window, reading, posted);
    const ownPosts = own.get(posted.value) ?? 0;
    if (posts !== undefined && posts > ownPosts) reading.postedWithTheirRecord = posts - ownPosts;
    return own;
  }

  /**
   * Of the records its user created during the run past those known to be the
   * run's, those the platform wrote with them, added to the reading: asked
   * only where some are left, so that a run whose counts agree reads nothing
   * more.
   */
  private async explainMore(
    run: RunToVerify,
    reading: ObjectReading,
    explaining: Explaining,
    user: string,
    ownPosts?: ReadonlyMap<string, number>,
  ): Promise<void> {
    const window = explaining.counted;
    if (!window || reading.createdInTheWindow === undefined || reading.createdUnread !== undefined)
      return;
    const ofTheRun = (objectApiName: string): string[] => {
      const prefix = LINKED_BY_PREFIX[objectApiName];
      return [
        ...new Set([
          ...run.records.flatMap((o) => (o.objectApiName === objectApiName ? o.ids : [])),
          ...explaining.withTheirRecord.filter((id) => prefixOf(id) === prefix),
        ]),
      ];
    };
    const { records, moreByType, unread } = await companionsAmong(this.deps.target, {
      objectApiName: reading.objectApiName,
      more: reading.createdInTheWindow - ofTheRunIn(reading),
      user,
      window,
      ofTheRun,
      everyRecord: () => run.records.flatMap((o) => o.ids),
      known: new Set(
        [...run.records.flatMap((o) => o.ids), ...explaining.withTheirRecord].map(recordKey),
      ),
      ...(ownPosts ? { ownPosts } : {}),
    });
    if (records > 0) reading.alsoWithTheirRecord = records;
    if (moreByType) reading.moreByType = moreByType;
    if (unread !== undefined) reading.createdUnread = unread;
  }

  /** One reading of one object's records in the target. */
  private async read(
    run: RunToVerify,
    object: ForgeRunObjectRecords,
    runEnd: number,
    plan: LinkPlan | undefined,
    explaining: Explaining,
    user?: string,
  ): Promise<ObjectReading> {
    const name = object.objectApiName;
    const reading: ObjectReading = {
      objectApiName: name,
      expected: object.ids.length,
      present: 0,
      deletedIds: [],
      notVisibleIds: [],
      changed: [],
      linksChecked: 0,
      broken: [],
      explained: [],
      withTheirRecord: 0,
      ...(plan?.unchecked !== undefined ? { linksUnchecked: plan.unchecked } : {}),
    };

    let rows: Array<Record<string, unknown>> | undefined;
    let columns: (typeof DATE_COLUMNS)[number] = {};
    let error: string | undefined;
    // A record's creation the platform posts is told by its type among the
    // run's own records too: one the run copied is the run's.
    const posted = postOfACreation(name);
    const byType = new Map<string, number>();
    for (const candidate of DATE_COLUMNS) {
      try {
        const names = [
          candidate.modified,
          candidate.by,
          ...(candidate.created
            ? [CREATED_DATE, CREATED_BY, ...(posted ? [posted.field] : [])]
            : []),
        ].filter((c): c is string => !!c);
        rows = await readRecordsById(byIdReadsOf(this.deps.target, name), name, names, object.ids);
        columns = candidate;
        break;
      } catch (err: unknown) {
        error ??= extractErrorMessage(err);
      }
    }
    if (!rows) return { ...reading, error: error ?? 'The org gave no reason.' };

    const read = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const id = idOf(row);
      if (id) read.set(recordKey(id), row);
    }
    const missing = object.ids.filter((id) => !read.has(recordKey(id)));
    let archived = 0;
    if (missing.length > 0) {
      const bin = await this.recycleBin(name, missing);
      if ('unread' in bin) {
        reading.notVisibleIds = missing;
        reading.recycleBinUnread = bin.unread;
      } else {
        for (const id of missing) {
          const state = bin.found.get(recordKey(id));
          if (state === 'deleted') reading.deletedIds.push(id);
          else if (state === 'there') archived++;
          else reading.notVisibleIds.push(id);
        }
      }
    }
    reading.present = read.size + archived;
    Object.assign(
      reading,
      await this.withTheirRecordThere(object, explaining, undefined, user, byType),
    );
    if (user !== undefined && explaining.counted) {
      const window = explaining.counted;
      const counted = await this.countInTheWindow(name, user, window, reading);
      if (counted !== undefined) {
        reading.createdInTheWindow = counted;
        // The run's own records the window holds, told by id: those the
        // target dated elsewhere, or as created by another user, are not in
        // its count. Counted as present, the 150 feed items a clone copied
        // with their source's dates stood for 150 of the 225 the platform
        // posted, and the other 75 read as written past the run. A record
        // whose row says neither is taken to be in it, as before.
        let own = archived;
        for (const row of read.values()) {
          if (createdInTheWindow(row, user, window) === false) continue;
          own++;
          if (posted) countType(byType, row[posted.field]);
        }
        reading.ofTheRunInTheWindow = own;
        const ownPosts = await this.creationsPosted(reading, user, window, byType);
        await this.explainMore(run, reading, explaining, user, ownPosts);
      }
    }

    // Changed since the run: modified after its last stamp, both by the org's
    // clock, and after what a removal of it left on the record, which was
    // that removal's doing.
    const stamps = new Map(
      Object.entries(run.removalStamps ?? {}).map(([id, date]) => [recordKey(id), epochOf(date)]),
    );
    if (columns.modified && Number.isFinite(runEnd)) {
      for (const id of object.ids) {
        const row = read.get(recordKey(id));
        if (!row) continue;
        const modified = epochOf(row[columns.modified]);
        if (!Number.isFinite(modified)) continue;
        if (modified <= runEnd || modified <= (stamps.get(recordKey(id)) ?? Number.NaN)) continue;
        const by = columns.by ? row[columns.by] : undefined;
        reading.changed.push({
          recordId: id,
          modifiedAt: String(row[columns.modified]),
          ...(typeof by === 'string' ? { modifiedById: by } : {}),
        });
      }
    }

    if (plan && plan.sample.length > 0) {
      try {
        const sampled = await readRecordsById(
          byIdReadsOf(this.deps.target, name),
          name,
          plan.createdBy ? [...plan.fields, CREATED_BY] : plan.fields,
          plan.sample,
        );
        if (plan.members !== undefined) {
          await this.checkMembership(
            sampled,
            plan,
            explaining,
            reading,
            run.runStartedAt?.getTime() ?? Number.NaN,
          );
          return reading;
        }
        const dated = columns.modified !== undefined && Number.isFinite(runEnd);
        const whole = dated && plan.whole === true && sampled.length === plan.sample.length;
        const without = new WentWithout(explaining, reading, { dated, whole });
        /** Pointing elsewhere: broken, unless the target's automation set it. */
        const elsewhere: LinkFound[] = [];
        for (const row of sampled) {
          const id = idOf(row);
          if (!id) continue;
          for (const { field, expected } of plan.expected.get(recordKey(id)) ?? []) {
            const value = row[field];
            const found = typeof value === 'string' && value !== '' ? value : null;
            if (found !== null && recordKey(found) === recordKey(expected)) {
              reading.linksChecked++;
              continue;
            }
            // Left empty by the run itself on a lookup filter's refusal, and
            // said: counted, never broken.
            if (found === null && explaining.emptiedByFilter.has(linkKey(name, id, field))) {
              reading.linksChecked++;
              reading.explained.push({
                recordId: id,
                field,
                expected,
                found,
                cause: 'lookup-filter',
              });
              continue;
            }
            // Left empty by the run on every record of the object, as it
            // said: counted apart, never broken. One pointing elsewhere is
            // judged as any other.
            if (found === null && explaining.emptiedByTheRun.has(fieldKey(name, field))) {
              reading.linksChecked++;
              reading.explained.push({ recordId: id, field, expected, found, cause: 'run' });
              continue;
            }
            const link: ForgeVerificationLink = { recordId: id, field, expected, found };
            // Written again without the field, the target having refused it:
            // empty on purpose, as the run said.
            if (without.took(link)) continue;
            reading.linksChecked++;
            if (found === null && !namesATask(name, field)) reading.broken.push(link);
            else elsewhere.push({ link, createdBy: row[CREATED_BY] });
          }
        }
        await this.judgeElsewhere(elsewhere, plan, explaining, reading);
        const { notSet, broken } = without.pastItsRows();
        reading.linksChecked += notSet.length + broken.length;
        reading.explained.push(...notSet.map((link) => ({ ...link, cause: 'run' as const })));
        reading.broken.push(...broken);
        judgeEmpty(reading, explaining, whole, run.leftOutUnknown === true);
      } catch (err: unknown) {
        reading.linksUnchecked = extractErrorMessage(err);
      }
    }
    return reading;
  }

  /**
   * The records not read back, as the recycle bin and `queryAll` see them:
   * deleted, there all along (a record a plain query does not return), or
   * neither. A task or an event the org archived is read back with the others
   * (`byIdReadsOf`). Why the bin could not be read, when it could not.
   */
  private async recycleBin(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<{ found: Map<string, 'deleted' | 'there'> } | { unread: string }> {
    const found = new Map<string, 'deleted' | 'there'>();
    try {
      const object = assertSoqlIdentifier(objectApiName);
      for (const list of idLists(ids)) {
        const answer = await this.deps.target.queryAll(
          `SELECT Id, IsDeleted FROM ${object} WHERE Id IN (${list})`,
        );
        for (const record of answer.records) {
          if (typeof record !== 'object' || record === null) continue;
          const row = record as Record<string, unknown>;
          const id = idOf(row);
          if (!id) continue;
          const deleted = row.IsDeleted === true || row.IsDeleted === 'true';
          found.set(recordKey(id), deleted ? 'deleted' : 'there');
        }
      }
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
    return { found };
  }
}

/**
 * The lookups found empty that a run wrote without on purpose, on some rows of
 * an object whose records it does not name (`RunToVerify.writtenWithout`).
 *
 * One row written so once left the field unjudged on every record of the
 * object: lookups emptied since, on records the run had written with them, read
 * as verified. Taken for the run's are those of a run that wrote every row
 * without the field, and those of a record nobody changed since, unless more of
 * them are empty than the run said in all: a parent deleted since empties a
 * lookup without a change of its record that is sure to show.
 */
class WentWithout {
  private readonly changed: ReadonlySet<string>;
  /** Per field written without on some rows, the lookups found empty as the run may have left them. */
  private readonly taken = new Map<string, ForgeVerificationLink[]>();

  /**
   * @param read.dated - Whether what changed since the run is known.
   * @param read.whole - Whether it is, and every record of the object was read.
   */
  constructor(
    private readonly said: Pick<Explaining, 'wentWithout' | 'emptiedOnSome'>,
    private readonly of: Pick<ObjectReading, 'objectApiName' | 'changed'>,
    private readonly read: { dated: boolean; whole: boolean },
  ) {
    this.changed = new Set(of.changed.map(({ recordId }) => recordKey(recordId)));
  }

  /** On how many rows the run went without the field, on records it does not name. */
  private rowsWithout(field: string): WrittenWithoutCount | undefined {
    return this.said.wentWithout.get(fieldKey(this.of.objectApiName, field));
  }

  /** Whether a lookup is found empty as the run left it, for all that is known so far. */
  took(link: ForgeVerificationLink): boolean {
    const count = this.rowsWithout(link.field);
    if (link.found !== null || count === undefined) return false;
    if (count === 'all') return true;
    if (!this.read.dated || this.changed.has(recordKey(link.recordId))) return false;
    this.taken.set(link.field, [...(this.taken.get(link.field) ?? []), link]);
    return true;
  }

  /**
   * Of those, the ones past the rows the run wrote without the field. On an
   * object read whole, those it said it could not set (`emptiedOnSome`) are
   * empty beside them, and answer for as many (`notSet`): each of the two
   * counts judged alone against all the empty lookups, a run nobody had
   * touched read as broken. More are empty than it said in all, and which are
   * its own is not known: every one is `broken`.
   */
  pastItsRows(): { notSet: ForgeVerificationLink[]; broken: ForgeVerificationLink[] } {
    const notSet: ForgeVerificationLink[] = [];
    const broken: ForgeVerificationLink[] = [];
    for (const [field, links] of this.taken) {
      const rows = this.rowsWithout(field);
      if (typeof rows !== 'number' || links.length <= rows) continue;
      const left = this.read.whole
        ? this.said.emptiedOnSome.get(fieldKey(this.of.objectApiName, field))
        : undefined;
      if (typeof left === 'number' && links.length <= rows + left)
        notSet.push(...links.slice(rows));
      else broken.push(...links);
    }
    return { notSet, broken };
  }
}

/**
 * The lookups found empty that nothing explained yet, against what the run
 * said it left so without naming the records. Every record of the object read
 * and dated (`whole`), as many empty as it said, and none of those changed
 * since: they are the run's. Otherwise the count answers for none of them —
 * on a sample of a larger object it covered the lookups someone had emptied
 * since, all of them at times, and the run read as verified —: they stay
 * broken, and the reading names the fields the run may have left empty, those
 * it wrote rows without (`Explaining.wentWithout`) among them; every one found
 * so, of a run that does not say all it left out (`unsaid`).
 */
function judgeEmpty(
  reading: ObjectReading,
  explaining: Pick<Explaining, 'emptiedOnSome' | 'wentWithout'>,
  whole: boolean,
  unsaid: boolean,
): void {
  const empty = new Map<string, ForgeVerificationLink[]>();
  for (const link of reading.broken) {
    if (link.found === null) empty.set(link.field, [...(empty.get(link.field) ?? []), link]);
  }
  const changed = new Set(reading.changed.map(({ recordId }) => recordKey(recordId)));
  const perhaps: string[] = [];
  for (const [field, links] of empty) {
    const key = fieldKey(reading.objectApiName, field);
    const said = explaining.emptiedOnSome.get(key);
    const asLeft = links.every(({ recordId }) => !changed.has(recordKey(recordId)));
    if (whole && asLeft && said === links.length) {
      reading.broken = reading.broken.filter((link) => !links.includes(link));
      reading.explained.push(...links.map((link) => ({ ...link, cause: 'run' as const })));
    } else if (unsaid || said !== undefined || explaining.wentWithout.has(key)) {
      perhaps.push(field);
    }
  }
  if (perhaps.length > 0) reading.emptyPerhapsByTheRun = perhaps.sort();
}

/**
 * Of a clone from records, its roots the run wrote or linked to (`of`), and
 * of them those the target holds: a root it created and the last reading
 * found, deleted and unseen ones aside, or one it linked to, which the
 * target held before the run. Nothing when the roots' object could not be
 * read back.
 */
function rootsInTheTarget(
  run: Pick<RunToVerify, 'remapTable' | 'records'>,
  roots: NonNullable<RunToVerify['roots']>,
  readings: readonly ObjectReading[],
): { inTarget: number; of: number } | undefined {
  const reading = readings.find((r) => r.objectApiName === roots.objectApiName);
  if (reading?.error !== undefined) return undefined;
  const created = new Set(
    run.records
      .filter((object) => object.objectApiName === roots.objectApiName)
      .flatMap((object) => object.ids.map(recordKey)),
  );
  const missing = new Set(
    [...(reading?.deletedIds ?? []), ...(reading?.notVisibleIds ?? [])].map(recordKey),
  );
  let of = 0;
  let inTarget = 0;
  for (const sourceId of roots.sourceIds) {
    const targetId = run.remapTable[sourceId];
    if (targetId === undefined) continue;
    of++;
    const key = recordKey(targetId);
    if (!created.has(key) || (reading !== undefined && !missing.has(key))) inTarget++;
  }
  return { inTarget, of };
}

/**
 * How many of the records its user created in the run's window are the run's:
 * those it wrote, and what the platform wrote with them, created by its user
 * in its window as they were, the posts of their creation among it: each
 * counted by what the window holds.
 */
function ofTheRunIn(reading: ObjectReading): number {
  return (
    (reading.ofTheRunInTheWindow ?? reading.present) +
    (reading.withTheirRecordInTheWindow ?? reading.withTheirRecord) +
    (reading.postedWithTheirRecord ?? 0) +
    (reading.alsoWithTheirRecord ?? 0)
  );
}

/** One object's result, from the reading the verdict stands on, its lists cut short. */
function objectResult(reading: ObjectReading): ForgeVerificationObject {
  const leftByTheRun = reading.explained.filter((l) => l.cause === 'run').length;
  const withTheirRecord =
    reading.withTheirRecord +
    (reading.postedWithTheirRecord ?? 0) +
    (reading.alsoWithTheirRecord ?? 0);
  const ofTheRun = ofTheRunIn(reading);
  return {
    objectApiName: reading.objectApiName,
    expected: reading.expected,
    present: reading.present,
    deleted: reading.deletedIds.length,
    notVisible: reading.notVisibleIds.length,
    changed: reading.changed.length,
    changedRecords: reading.changed.slice(0, NAMED_PER_LIST),
    deletedIds: reading.deletedIds.slice(0, NAMED_PER_LIST),
    notVisibleIds: reading.notVisibleIds.slice(0, NAMED_PER_LIST),
    linksChecked: reading.linksChecked,
    linksBroken: reading.broken.length,
    brokenLinks: reading.broken.slice(0, NAMED_PER_LIST),
    ...(reading.emptyPerhapsByTheRun ? { emptyPerhapsByTheRun: reading.emptyPerhapsByTheRun } : {}),
    ...(reading.explained.length > 0
      ? {
          linksLeftEmptyByFilter: reading.explained.filter((l) => l.cause === 'lookup-filter')
            .length,
          linksSetByAutomation: reading.explained.filter((l) => l.cause === 'automation').length,
          ...(leftByTheRun > 0 ? { linksLeftEmptyByTheRun: leftByTheRun } : {}),
          explainedLinks: reading.explained.slice(0, NAMED_PER_LIST),
        }
      : {}),
    ...(reading.error !== undefined ? { error: reading.error } : {}),
    ...(reading.linksUnchecked !== undefined ? { linksUnchecked: reading.linksUnchecked } : {}),
    ...(reading.recycleBinUnread !== undefined
      ? { recycleBinUnread: reading.recycleBinUnread }
      : {}),
    ...(withTheirRecord > 0 ? { withTheirRecord } : {}),
    // Told of a count whose every part was read: with the platform's own
    // records unread, those would be said as written past the run.
    ...(reading.createdUnread === undefined &&
    reading.createdInTheWindow !== undefined &&
    reading.createdInTheWindow > ofTheRun
      ? {
          moreInTheWindow: reading.createdInTheWindow - ofTheRun,
          ...(reading.moreByType ? { moreInTheWindowByType: { ...reading.moreByType } } : {}),
        }
      : {}),
    ...(reading.createdUnread !== undefined ? { createdUnread: reading.createdUnread } : {}),
  };
}

/**
 * What the readings come to: `unstable` without two that agreed; `partial`
 * when a record is not there, a lookup does not hold, a part could not be
 * checked, or the run's user created more records of an object in the run's
 * window than the run's read back, with what the platform wrote with them;
 * `verified` otherwise (`PARTIAL_REASONS`). A record changed since the run is there, and
 * listed: it lowers nothing on its own, a lookup it changed being checked. A
 * lookup the target explains — left empty by its lookup filter, set by its
 * automation — holds as the target took it, and one the run left empty on
 * every record, as it said, holds as the run wrote it: each is counted apart.
 */
function verdictOf(
  stable: boolean,
  objects: readonly ForgeVerificationObject[],
  unchecked: string | undefined,
): ForgeVerificationVerdict {
  if (!stable) return 'unstable';
  return objects.some(leavesPartial) || unchecked !== undefined ? 'partial' : 'verified';
}

/**
 * A verification's counts, every object together, as the audit trail and the
 * command's line keep them: counts only, never a record.
 */
export function verificationTotals(verification: ForgeRunVerification): Record<string, number> {
  const sum = (pick: (o: ForgeVerificationObject) => number): number =>
    verification.objects.reduce((total, o) => total + pick(o), 0);
  // The lookups the target or the run explains, only when there are any.
  const leftEmpty = sum((o) => o.linksLeftEmptyByFilter ?? 0);
  const byAutomation = sum((o) => o.linksSetByAutomation ?? 0);
  const byTheRun = sum((o) => o.linksLeftEmptyByTheRun ?? 0);
  return {
    expected: sum((o) => o.expected),
    present: sum((o) => o.present),
    deleted: sum((o) => o.deleted),
    notVisible: sum((o) => o.notVisible),
    changed: sum((o) => o.changed),
    linksChecked: sum((o) => o.linksChecked),
    linksBroken: sum((o) => o.linksBroken),
    ...(leftEmpty > 0 ? { linksLeftEmptyByFilter: leftEmpty } : {}),
    ...(byAutomation > 0 ? { linksSetByAutomation: byAutomation } : {}),
    ...(byTheRun > 0 ? { linksLeftEmptyByTheRun: byTheRun } : {}),
    attempts: verification.attempts,
  };
}

/**
 * Per object, the lookups a run leaves empty on every record it writes, and
 * says it does: what {@link RunToVerify.leftEmptyByTheRun} takes. A clone of
 * the whole org leaves an opportunity's synced quote empty
 * (`ForgeExecutor.withoutSyncedQuotes`): filled in, the target starts the
 * sync at once and writes the quote's lines over the products the run
 * copied. Any other run fills it in, and names none.
 *
 * @param wholeOrg - Whether the run is a clone of the whole org: a summary's
 *   `wholeOrg`, a history entry's `config.inputMode` of `org`.
 */
export function lookupsLeftEmptyByTheRun(wholeOrg: boolean): Record<string, string[]> {
  return wholeOrg ? { [OPPORTUNITY_OBJECT]: [SYNCED_QUOTE_FIELD] } : {};
}

/**
 * Per object, the rows a clone wrote, for {@link writtenWithoutByObject}: those
 * it created. Nothing for a run that wrote over records the target held, whose
 * rows written without a field are counted among those it created.
 */
export function rowsCreated(
  created: ReadonlyArray<{ objectApiName: string; count: number }>,
  wroteOver: number,
): ReadonlyMap<string, number> {
  return new Map(
    wroteOver > 0 ? [] : created.map(({ objectApiName, count }) => [objectApiName, count]),
  );
}

/**
 * Per object and field, on how many rows the target refused it for anything
 * but a lookup filter: what {@link RunToVerify.writtenWithoutUnnamed} takes. A
 * refusal whose cause is not said may be a filter's, and is not counted.
 */
export function refusedOtherThanByFilter(
  results: ReadonlyArray<{
    objectApiName: string;
    fields: ReadonlyArray<{
      field: string;
      rows?: number | undefined;
      refusedBy?: ForgeFieldRefusal | undefined;
    }>;
  }>,
): Record<string, Record<string, number>> {
  const byObject: Record<string, Record<string, number>> = {};
  for (const { objectApiName, fields } of results) {
    for (const { field, rows = 0, refusedBy } of fields) {
      if (refusedBy === undefined || refusedBy === 'lookup-filter' || rows === 0) continue;
      const counts = (byObject[objectApiName] ??= {});
      counts[field] = (counts[field] ?? 0) + rows;
    }
  }
  return byObject;
}

/**
 * Per object, the fields a run wrote rows again without and on how many, as its
 * result names them (`writtenWithoutFields`): what
 * {@link RunToVerify.writtenWithout} takes.
 *
 * @param written - Per object, the rows the run wrote, those it wrote over
 *   among them; an object it says nothing of is one whose rows are not known.
 */
export function writtenWithoutByObject(
  results: ReadonlyArray<{
    objectApiName: string;
    fields: ReadonlyArray<{ field: string; rows?: number | undefined }>;
  }>,
  written: ReadonlyMap<string, number> = new Map(),
): Record<string, Record<string, WrittenWithoutCount>> {
  const byObject: Record<string, Record<string, WrittenWithoutCount>> = {};
  for (const { objectApiName, fields } of results) {
    const counts = (byObject[objectApiName] ??= {});
    for (const { field, rows } of fields) {
      const before = counts[field] ?? 0;
      counts[field] = typeof before !== 'number' || rows === undefined ? 'some' : before + rows;
    }
  }
  for (const [objectApiName, counts] of Object.entries(byObject)) {
    const every = written.get(objectApiName) ?? 0;
    for (const [field, count] of Object.entries(counts)) {
      if (every > 0 && typeof count === 'number' && count >= every) counts[field] = 'all';
    }
  }
  return byObject;
}
