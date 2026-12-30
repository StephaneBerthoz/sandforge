/**
 * The owners and users of a clone's records found again in the org it writes
 * to, for a run under `owners: 'same'`, on the rules a checkpoint's replay
 * keeps an owner by (`core/common/sameOwners.ts`).
 *
 * A clone of a record or of a query's records does not carry ids as read: it
 * sends no `OwnerId`, and the target gives every record the user the run
 * writes as: what seeding a sandbox wants, and what its default stays. Asked
 * to keep the owners, it would otherwise have them typed one by one as owner
 * mappings, even between two sandboxes of one production, whose users share
 * their Ids; a queue that owns cases or leads would be lost, and sharing,
 * assignment, reports by owner and approvals tested on the copy would be
 * those of one user.
 *
 * A clone of whole tables or of the whole org carries ids as read, which two
 * sandboxes of one production share: it asks here only of the users and
 * queues the target holds no record of under their Id, and of a team's users.
 * A queue of another Id, a user made apart in each sandbox, went otherwise to
 * the user the run writes as.
 *
 * Asked once per user or queue the rows name, as each object's rows come:
 * - the target, for the users of those Ids;
 * - for those it does not hold as users who may own a record, the source for
 *   their usernames, then the target for the same usernames, a sandbox's
 *   name taken off the source's and the target's put on. Whether the source
 *   is a sandbox, and the name the target's sandbox gives its usernames — the
 *   end of the username of the user the run writes as — are read once, the
 *   first time a user is looked for by username. One that cannot be read is
 *   taken for no sandbox: a username is then looked for as read and as its
 *   production holds it, never under a name guessed;
 * - the source, for the developer names of the queues, and the target's
 *   queues with the objects each takes, once a run.
 *
 * A user the target does not show the user the run writes as — the sharing
 * of users kept private — is one it does not hold, and its records go to
 * that user, said with why.
 */

import type { ForgeOwnersChoice, ForgeOwnersReport } from '@sandforge/shared';
import { idLists } from '../dataops/RecordRemoval.js';
import { sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import {
  ORG_USER_FIELDS,
  QUEUES_SOQL,
  QUEUE_KEY_PREFIX,
  QUEUE_OBJECTS_SOQL,
  USER_KEY_PREFIX,
  firstUserNamed,
  orgQueuesOf,
  orgUserOf,
  ownsRecords,
  sameQueueOf,
  sameUserOf,
  sameUsernamesOf,
  sandboxSuffixOf,
  type OrgQueue,
  type OrgUser,
  type SameUser,
} from '../../core/common/sameOwners.js';

/** Reads an org with SOQL: every row a statement returns. */
export type OrgRows = (soql: string) => Promise<readonly Record<string, unknown>[]>;

/** What {@link OwnersInTarget} reads the two orgs with. */
export interface OwnersInTargetOrgs {
  readonly source: OrgRows;
  readonly target: OrgRows;
  /**
   * The id of the user the run writes to the target as: the end of its
   * username is the name the target's sandbox gives the usernames it copied.
   */
  readonly writesAs: () => Promise<string | undefined>;
}

/** The target's owner that stands for one read, and whether it was found by username; or why none. */
export type SameOwner =
  | { id: string; byUsername: boolean }
  | { why: 'notInTarget' | 'inactive' | 'queueMissing' };

/** Whether the object's field is the record's owner. */
const OWNER_FIELD = 'OwnerId';

/** A Salesforce id, 15 or 18 characters. */
const SALESFORCE_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** An id's key, as an org compares ids: its first fifteen characters. */
const keyOf = (id: string): string => id.slice(0, 15);

/** A lookup of the rows' object, with the objects it can name. */
export interface OwnerLookup {
  readonly name: string;
  readonly isReference?: boolean;
  readonly referenceTo?: readonly string[];
}

/**
 * The users and queues `rows` name: in their owner, a user or a queue, and in
 * any other lookup that can name a user. Ids mapped by the user's own owner
 * mappings are not among them: the mapping comes first.
 */
export function ownersNamed(
  rows: readonly Record<string, unknown>[],
  lookups: readonly OwnerLookup[],
  ownerMappings: Readonly<Record<string, string>> = {},
): Set<string> {
  const named = new Set<string>();
  const fields = lookups.filter(
    (lookup) =>
      lookup.isReference !== false &&
      (lookup.name === OWNER_FIELD || (lookup.referenceTo ?? []).includes('User')),
  );
  for (const row of rows) {
    for (const { name } of fields) {
      const id = row[name];
      if (typeof id !== 'string' || !SALESFORCE_ID.test(id)) continue;
      if (name === OWNER_FIELD && ownerMappings[id] !== undefined) continue;
      const queue = name === OWNER_FIELD && id.startsWith(QUEUE_KEY_PREFIX);
      if (id.startsWith(USER_KEY_PREFIX) || queue) named.add(id);
    }
  }
  return named;
}

/**
 * The users and queues of a run's source, found again in its target: learnt
 * as each object's rows come ({@link OwnersInTarget.learn}), then answered
 * without a read ({@link OwnersInTarget.owner}, {@link OwnersInTarget.user}).
 */
export class OwnersInTarget {
  /** By the key of a source user, the target's user that stands for it, or why none. */
  private readonly users = new Map<string, SameUser>();
  /** By the key of a source queue, its developer name; undefined when the source named none. */
  private readonly queueNames = new Map<string, string | undefined>();
  /** The target's queues, read the first time a row names one. */
  private targetQueues: OrgQueue[] | undefined;
  /** Whether the source is a sandbox, and the end the target's sandbox gives its usernames. */
  private sandboxes: Promise<{ readFromSandbox: boolean; targetSuffix?: string }> | undefined;
  /** The last {@link learn} asked, which the next one waits for. */
  private learning: Promise<void> = Promise.resolve();
  /** The statements sent, both orgs together. */
  private sent = 0;

  constructor(private readonly orgs: OwnersInTargetOrgs) {}

  /** The statements {@link learn} has sent so far. */
  get requests(): number {
    return this.sent;
  }

  /** Read with `query`, counted. */
  private async rows(query: OrgRows, soql: string): Promise<readonly Record<string, unknown>[]> {
    this.sent++;
    return query(soql);
  }

  /**
   * Learn what the target holds of the users and queues `ids` name that are
   * not known yet: see the module's comment. A read refused throws, as any
   * read of a run's rows does. One learn at a time: parents are copied side
   * by side, and one owned by a queue another was still learning went to the
   * user the run writes as, the target said to lack a queue it holds.
   *
   * @param absentById - The target was found to hold no record of these ids
   *   (`idsTheTargetLacks`): its users are looked for by username alone,
   *   without asking it again under their Id.
   */
  learn(ids: Iterable<string>, { absentById = false } = {}): Promise<void> {
    const learnt = this.learning.then(() => this.learnUnknown(ids, absentById));
    // One refused is thrown to whoever asked: the next one asks for its own.
    this.learning = learnt.catch(() => undefined);
    return learnt;
  }

  private async learnUnknown(ids: Iterable<string>, absentById: boolean): Promise<void> {
    const users: string[] = [];
    const queues: string[] = [];
    for (const id of ids) {
      const key = keyOf(id);
      if (id.startsWith(USER_KEY_PREFIX) && !this.users.has(key)) users.push(id);
      else if (id.startsWith(QUEUE_KEY_PREFIX) && !this.queueNames.has(key)) queues.push(id);
    }
    if (users.length > 0) await this.learnUsers([...new Set(users)], absentById);
    if (queues.length > 0) await this.learnQueues([...new Set(queues)]);
  }

  private async learnUsers(ids: readonly string[], absentById: boolean): Promise<void> {
    const byId = new Map<string, OrgUser>();
    for (const list of absentById ? [] : idLists(ids)) {
      for (const row of await this.rows(
        this.orgs.target,
        `SELECT ${ORG_USER_FIELDS} FROM User WHERE Id IN (${list})`,
      )) {
        const user = orgUserOf(row);
        if (user) byId.set(keyOf(user.id), user);
      }
    }
    const lacking = ids.filter((id) => !ownsRecords(byId.get(keyOf(id))));
    const byUsername = new Map<string, OrgUser>();
    if (lacking.length > 0) {
      const usernames = new Map<string, string>();
      for (const list of idLists(lacking)) {
        for (const row of await this.rows(
          this.orgs.source,
          `SELECT Id, Username FROM User WHERE Id IN (${list})`,
        )) {
          if (typeof row.Id === 'string' && typeof row.Username === 'string') {
            usernames.set(keyOf(row.Id), row.Username);
          }
        }
      }
      if (usernames.size > 0) {
        const { readFromSandbox, targetSuffix } = await this.sandboxesOnce();
        const names = new Map<string, string[]>();
        for (const [key, username] of usernames) {
          names.set(key, sameUsernamesOf(username, readFromSandbox, targetSuffix));
        }
        const found = new Map<string, OrgUser>();
        for (const list of idLists([...new Set([...names.values()].flat())].sort())) {
          for (const row of await this.rows(
            this.orgs.target,
            `SELECT ${ORG_USER_FIELDS} FROM User WHERE Username IN (${list})`,
          )) {
            const user = orgUserOf(row);
            if (user) found.set(user.username.toLowerCase(), user);
          }
        }
        for (const [key, candidates] of names) {
          const user = firstUserNamed(candidates, found);
          if (user) byUsername.set(key, user);
        }
      }
    }
    for (const id of ids) {
      const key = keyOf(id);
      this.users.set(key, sameUserOf(byId.get(key), byUsername.get(key)));
    }
  }

  /** Whether the source is a sandbox, and the end the target's sandbox gives its usernames: read once. */
  private sandboxesOnce(): Promise<{ readFromSandbox: boolean; targetSuffix?: string }> {
    this.sandboxes ??= (async () => {
      const isSandbox = async (query: OrgRows): Promise<boolean> => {
        try {
          const [row] = await this.rows(query, 'SELECT IsSandbox FROM Organization LIMIT 1');
          return row?.IsSandbox === true;
        } catch {
          return false;
        }
      };
      const readFromSandbox = await isSandbox(this.orgs.source);
      if (!(await isSandbox(this.orgs.target))) return { readFromSandbox };
      let targetSuffix: string | undefined;
      try {
        const me = await this.orgs.writesAs();
        if (me !== undefined && SALESFORCE_ID.test(me)) {
          const [row] = await this.rows(
            this.orgs.target,
            `SELECT Username FROM User WHERE Id = '${sanitizeSoqlValue(me)}'`,
          );
          targetSuffix = sandboxSuffixOf(typeof row?.Username === 'string' ? row.Username : '');
        }
      } catch {
        targetSuffix = undefined;
      }
      return { readFromSandbox, ...(targetSuffix !== undefined ? { targetSuffix } : {}) };
    })();
    return this.sandboxes;
  }

  private async learnQueues(ids: readonly string[]): Promise<void> {
    const names = new Map<string, string | undefined>(ids.map((id) => [keyOf(id), undefined]));
    for (const list of idLists(ids)) {
      for (const row of await this.rows(
        this.orgs.source,
        `SELECT Id, DeveloperName FROM Group WHERE Id IN (${list})`,
      )) {
        if (typeof row.Id === 'string' && typeof row.DeveloperName === 'string') {
          names.set(keyOf(row.Id), row.DeveloperName);
        }
      }
    }
    if (this.targetQueues === undefined) {
      const queueObjects = await this.rows(this.orgs.target, QUEUE_OBJECTS_SOQL);
      this.targetQueues = orgQueuesOf(queueObjects, await this.rows(this.orgs.target, QUEUES_SOQL));
    }
    // Known only once the target's queues are: `owner` answers from both.
    for (const [key, name] of names) this.queueNames.set(key, name);
  }

  /** The target's user that stands for a source user, or why none; nothing when it was never learnt. */
  user(sourceId: string): SameUser | undefined {
    return this.users.get(keyOf(sourceId));
  }

  /**
   * The target's owner of a record of `objectApiName` that stands for the
   * source's: a user ({@link user}), or a queue of the same Id or developer
   * name that takes the object. Nothing for an id never learnt, or neither a
   * user's nor a queue's.
   */
  owner(objectApiName: string, sourceId: string): SameOwner | undefined {
    if (sourceId.startsWith(USER_KEY_PREFIX)) {
      const same = this.user(sourceId);
      if (same === undefined) return undefined;
      return 'id' in same ? { id: same.id, byUsername: same.how === 'username' } : same;
    }
    if (!sourceId.startsWith(QUEUE_KEY_PREFIX) || !this.queueNames.has(keyOf(sourceId))) {
      return undefined;
    }
    const queue = sameQueueOf(
      this.targetQueues ?? [],
      objectApiName,
      sourceId,
      this.queueNames.get(keyOf(sourceId)),
    );
    return queue !== undefined ? { id: queue, byUsername: false } : { why: 'queueMissing' };
  }

  /** The target's user that stands for a source user, when one does: what a lookup at a user goes for. */
  userId(sourceId: string): string | undefined {
    const same = this.user(sourceId);
    return same !== undefined && 'id' in same ? same.id : undefined;
  }
}

/** Whose the rows a run sent went in as, counted by row as they are cleaned. */
export interface OwnersTally {
  kept: number;
  byUsername: number;
  toRunningUser: number;
  reasons: { notInTarget: number; inactive: number; queueMissing: number };
  userLookups: { kept: number; leftEmpty: number };
}

/** A tally of no row. */
export function emptyOwnersTally(): OwnersTally {
  return {
    kept: 0,
    byUsername: 0,
    toRunningUser: 0,
    reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
    userLookups: { kept: 0, leftEmpty: 0 },
  };
}

/** What a cleaned row says of its owner and of its other lookups at a user (`CleanedRecord`). */
export interface RowOwner {
  readonly owner?:
    | 'kept'
    | 'byUsername'
    | 'toRunningUser'
    | 'notInTarget'
    | 'inactive'
    | 'queueMissing';
  readonly userLookups?: { readonly kept: number; readonly leftEmpty: number };
}

/** Add `rows` to `tally`, each by what became of its owner and of its other lookups at a user. */
export function countOwners(tally: OwnersTally, rows: readonly RowOwner[]): void {
  for (const { owner, userLookups } of rows) {
    if (owner === 'kept' || owner === 'byUsername') {
      tally.kept++;
      if (owner === 'byUsername') tally.byUsername++;
    } else if (owner !== undefined) {
      tally.toRunningUser++;
      if (owner !== 'toRunningUser') tally.reasons[owner]++;
    }
    if (userLookups) {
      tally.userLookups.kept += userLookups.kept;
      tally.userLookups.leftEmpty += userLookups.leftEmpty;
    }
  }
}

/** What {@link OwnersRead.end} reads of a run whose reads are over. */
interface RunRead {
  readonly config: { readonly writtenBefore: { readonly size: number } };
  readonly errors: ReadonlyArray<{
    readonly objectApiName: string;
    readonly stage: string;
    readonly skipped?: boolean;
  }>;
  /** The objects whose rows were not all read or sent. */
  readonly cutShort: { readonly size: number };
  /** The objects read. */
  readonly readByObject: { has(objectApiName: string): boolean };
  /** The journal of the run, which may take up another's. */
  readonly store?: { readonly resumes: boolean } | null;
}

/**
 * The owners of the rows a run read, whatever became of the rows: what an
 * owner mapping is held against. Held against the rows it wrote, an owner
 * whose one record was held back, skipped with its parent or not reached when
 * the run stopped was said to own none, and its id, which was right, sent to
 * be checked.
 */
export class OwnersRead {
  private readonly owners = new Set<string>();
  /** Whether the run read every row it set out to: until then, an owner not met may still be. */
  private whole = false;

  /** Note the owners `rows` name, as read: in `field`, of a lookup a mapping gave a user. */
  add(rows: ReadonlyArray<Readonly<Record<string, unknown>>>, field = 'OwnerId'): void {
    for (const row of rows) {
      const owner = row[field];
      if (typeof owner === 'string') this.owners.add(owner);
    }
  }

  /**
   * The run reads no more of its records: every row it set out to read was,
   * but of one that takes up or retries another, whose rows that one may have
   * read, or that failed, stopped or skipped the read of an object.
   */
  end({ config, errors, cutShort, readByObject, store }: RunRead): void {
    this.whole =
      config.writtenBefore.size === 0 &&
      store?.resumes !== true &&
      cutShort.size === 0 &&
      !errors.some(
        ({ objectApiName, stage, skipped }) =>
          stage === 'query' || (skipped === true && !readByObject.has(objectApiName)),
      );
  }

  /** Of the owners mapped, those that own no row of the run; none while that is not known. */
  notMet(ownerMappings: Readonly<Record<string, string>>): string[] {
    return this.whole ? Object.keys(ownerMappings).filter((id) => !this.owners.has(id)) : [];
  }
}

/** What {@link ownersReportOf} reads of a run: its choices of owners, and those of the rows it read. */
export interface OwnersRun {
  readonly config: {
    readonly owners: ForgeOwnersChoice;
    readonly ownerMappings: Readonly<Record<string, string>>;
  };
  readonly ownersRead: Pick<OwnersRead, 'notMet'>;
}

/**
 * What a run says of whose its records went in as (`ForgeOwnersReport`):
 * nothing when it sent no row with an owner, nor any other lookup at a user
 * it looked for the same of. An owner mapped that owns none of the rows it
 * read is named: an Id mistyped, or of a user who owns nothing here, left the
 * records it was meant for to another owner without a word.
 *
 * @param looked - Whether the run looked for the same users in the target
 *   (`same`): it says of the other lookups at a user even that it met none,
 *   where a run under `me` says only those it left empty.
 */
export function ownersReportOf(
  { config, ownersRead }: OwnersRun,
  tally: OwnersTally,
  looked: boolean,
): ForgeOwnersReport | undefined {
  const users = tally.userLookups.kept + tally.userLookups.leftEmpty;
  if (tally.kept + tally.toRunningUser === 0 && users === 0) return undefined;
  const mappedNotMet = ownersRead.notMet(config.ownerMappings);
  return {
    choice: config.owners,
    kept: tally.kept,
    byUsername: tally.byUsername,
    toRunningUser: tally.toRunningUser,
    reasons: { ...tally.reasons },
    ...(looked || users > 0 ? { userLookups: { ...tally.userLookups } } : {}),
    ...(mappedNotMet.length > 0 ? { mappedNotMet } : {}),
  };
}
