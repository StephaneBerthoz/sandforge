/**
 * What stands between a plan of `sandforge users` and the org, whoever asks
 * for it — the command line or the panel:
 *
 * - **the org typed before anything of its users is read**, live
 *   (`typeTarget`), and a production org refused, or one that will not say
 *   what it is: a plan answers of a scratch org, a Developer Edition org or a
 *   sandbox alone, and a production org's users are never read. The panel
 *   asks the registry first ({@link guardUsersOrg}), as a checkpoint and an
 *   emptying do: an org it holds for a production one is asked nothing, and
 *   one it holds for a sandbox must say so itself, an alias pointed at
 *   another org since. Production Guard asks before an update in production
 *   and lets it through once answered: it is not asked here, and nothing
 *   lifts the refusal;
 * - **the deliverability**, read only when a run would ask an address back
 *   (`forge/targetDeliverability.ts`), its reading handed to the plan, which
 *   holds the gates of the emails: the caller passes its acceptances;
 * - **what the org runs as a user or a login is written**, read as Forge
 *   reads it (`TargetAutomationReader`): `AUTOMATION_NOT_ACCEPTED` unless
 *   accepted, as every other module refuses it.
 *
 * And, before any plan, the users a sandbox has to hand back
 * ({@link usersToRestoreOf}), which a page lists for its user to pick.
 *
 * The question before a write, the words of a terminal and how a command
 * ends stay with the script (`cli/sandforge-users.ts`); the refusals here
 * carry their code, which a page words in its own language.
 */

import { randomUUID } from 'node:crypto';
import type { Connection } from 'jsforce';
import {
  USERS_AUTOMATION_PARTS,
  USERS_FIRED_MAX,
  USERS_MAX,
  firedOnWriteOf,
  isDevelopmentOrg,
  type ForgeFiredOnWrite,
  type ForgeTargetAutomation,
  type OrgTypeAndEdition,
  type UsersAutomation,
  type UsersConfigUser,
  type UsersPlanAnswer,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  isProductionTarget,
  typeTarget,
  untypedCauseOf,
  untypedWords,
  type TypedTarget,
  type UntypedCause,
} from '../../core/precheck/orgKindLive.js';
import { automationUnreadOf } from '../forge/ForgeRunGate.js';
import { CallsOut } from '../sync/callsOut.js';
import {
  TargetAutomationReader,
  targetAutomationQueries,
} from '../forge/TargetAutomationReader.js';
import { readEmailDeliverability, type DeliverabilityRead } from '../forge/targetDeliverability.js';
import {
  inChunks,
  soqlList,
  usersOrgOf,
  type UsersConnection,
  type UsersOrg,
  type UsersRow,
} from './usersOrg.js';
import {
  planUsers,
  usersPlanAnswerOf,
  type UsersOrgSummary,
  type UsersPlan,
  type UsersPlanOptions,
  type UsersRefusal,
} from './usersPlan.js';
import { openCallsNotes, openCallsSaid, readOpenCalls } from './usersOpenCalls.js';
import { addressRestoredOf, idKey, readUsersState, type UsersOrgState } from './usersResolve.js';
import type { UsersRunRecord } from './usersRunStore.js';

/** The code an automation not accepted refuses a run with, as every module's. */
export const AUTOMATION_NOT_ACCEPTED = 'AUTOMATION_NOT_ACCEPTED';

// ─── The org ─────────────────────────────────────────────────────────────────

/** What reaching the org came to, before anything of its users was read. */
export type UsersOrgReach =
  | {
      kind: 'reached';
      org: UsersOrg;
      organization: UsersOrgSummary;
      typed: TypedTarget;
      /** The requests sent outside the users module's port: the Organization record's. */
      typingRequests: number;
    }
  /** The org could not be typed: nothing else was read. */
  | { kind: 'untyped'; err: unknown; typingRequests: number }
  /** A production org: nothing else was read. */
  | { kind: 'production'; typed: TypedTarget; typingRequests: number }
  /** The session is of another org than its Organization record names: nothing of the users was read. */
  | {
      kind: 'otherSession';
      sessionOrganizationId: string;
      typed: TypedTarget;
      typingRequests: number;
    };

/**
 * Reach an org and type it before anything else is read: a production org,
 * or one that will not say what it is, stops there. Then the user connected,
 * whose username the answers carry, and whose session must be of the org
 * typed.
 *
 * @param options.scratch - The org is a scratch org, which says `IsSandbox`
 *   true as a sandbox does: `sf` tells it apart, and the registry.
 */
export async function reachUsersOrg(
  conn: UsersConnection,
  options: { alias?: string; scratch: boolean },
): Promise<UsersOrgReach> {
  let typingRequests = 0;
  let typed: TypedTarget;
  try {
    typed = await typeTarget({
      query: ((soql: string) => {
        typingRequests += 1;
        return conn.query(soql);
      }) as Connection['query'],
    });
  } catch (err: unknown) {
    return { kind: 'untyped', err, typingRequests };
  }
  if (isProductionTarget(typed)) return { kind: 'production', typed, typingRequests };
  // Its writes are noted while they are out: the restore of a backup that holds users waits for them.
  const org = usersOrgOf(conn, new CallsOut({ orgId: typed.id, runId: randomUUID(), by: 'users' }));
  const connected = await org.identity();
  if (idKey(connected.organizationId) !== idKey(typed.id)) {
    return {
      kind: 'otherSession',
      sessionOrganizationId: connected.organizationId,
      typed,
      typingRequests,
    };
  }
  return {
    kind: 'reached',
    org,
    organization: {
      organizationId: typed.id,
      kind: options.scratch ? 'scratch' : typed.sandbox ? 'sandbox' : 'developer',
      ...(options.alias !== undefined ? { alias: options.alias } : {}),
      username: connected.username,
    },
    typed,
    typingRequests,
  };
}

/** Why the panel sets up no user of an org: see {@link guardUsersOrg}. */
export interface UsersGuardRefusal {
  /**
   * `PRODUCTION`: a production org, or one that cannot be told from one;
   * `ORG_UNTYPED`: it could not be typed, for a cause something lifts;
   * `OTHER_SESSION`: the session is of another org than it says it is.
   */
  code: 'PRODUCTION' | 'ORG_UNTYPED' | 'OTHER_SESSION';
  /** What lifts an `ORG_UNTYPED`: a session to renew, an org to wait for, a permission to give. */
  cause?: UntypedCause;
  /** What the org, or the way to it, threw as it was typed: a page words a connection by it. */
  threw?: unknown;
  message: string;
}

/** The guard's answer: the org reached, or why nothing of its users may be read or written. */
export type UsersGuardResult =
  | {
      allowed: true;
      org: UsersOrg;
      organization: UsersOrgSummary;
      typingRequests: number;
    }
  | { allowed: false; refusal: UsersGuardRefusal };

/** What a refusal of the guard says it left. */
const NOTHING_READ = 'No user was read or written.';

/** The production refusal, `evidence` saying what showed it is one or cannot be told from one. */
function productionRefusal(orgName: string, evidence: string): UsersGuardResult {
  return {
    allowed: false,
    refusal: {
      code: 'PRODUCTION',
      message:
        `${orgName} is a production org, or cannot be told from one: ${evidence}. SandForge sets ` +
        'up the users of a sandbox, a scratch org or a Developer Edition org, and reads nothing ' +
        `of a production org's: nothing lifts this. ${NOTHING_READ}`,
    },
  };
}

/**
 * Ask, before anything of its users is read, whether the panel may set up
 * the users of an org: the registry first — an org it holds for a
 * production one, or holds nothing of, is asked nothing —, then the org
 * itself ({@link reachUsersOrg}). Both must say sandbox, scratch org or
 * Developer Edition org.
 *
 * @param request.orgName - How the user knows the org: its alias, else its username.
 * @param request.registered - The org as the registry holds it.
 */
export async function guardUsersOrg(
  conn: UsersConnection,
  request: { orgName: string; registered: OrgTypeAndEdition | undefined },
): Promise<UsersGuardResult> {
  const { orgName, registered } = request;
  if (registered === undefined) {
    return productionRefusal(orgName, 'SandForge has no record of what kind of org it is');
  }
  if (!isDevelopmentOrg(registered)) {
    return productionRefusal(orgName, 'SandForge has it registered as a production org');
  }
  const reached = await reachUsersOrg(conn, {
    alias: orgName,
    scratch: registered.orgType === 'Scratch',
  });
  switch (reached.kind) {
    case 'untyped': {
      const cause = untypedCauseOf(reached.err);
      if (cause === undefined) {
        return productionRefusal(
          orgName,
          `it did not say what org it is (${extractErrorMessage(reached.err)})`,
        );
      }
      return {
        allowed: false,
        refusal: {
          code: 'ORG_UNTYPED',
          cause,
          threw: reached.err,
          message:
            `${untypedWords(orgName, reached.err, cause)} SandForge sets up the users of no org ` +
            `it cannot tell from a production one. ${NOTHING_READ}`,
        },
      };
    }
    case 'production':
      return productionRefusal(
        orgName,
        reached.typed.edition
          ? `its Organization record says IsSandbox false, edition ${reached.typed.edition}`
          : 'its Organization record says IsSandbox false, and no edition',
      );
    case 'otherSession':
      return {
        allowed: false,
        refusal: {
          code: 'OTHER_SESSION',
          message:
            `The session SandForge holds for ${orgName} is of ${reached.sessionOrganizationId}, ` +
            `and its Organization record says ${reached.typed.id}: reconnect it on the ` +
            `Organizations page. ${NOTHING_READ}`,
        },
      };
    case 'reached':
      return {
        allowed: true,
        org: reached.org,
        organization: reached.organization,
        typingRequests: reached.typingRequests,
      };
  }
}

// ─── What the org runs as users are written ──────────────────────────────────

/** What the read of the org's automation came to: read, not read and why, or not asked. */
export type UsersAutomationRead =
  | { kind: 'read'; automation: ForgeTargetAutomation }
  | { kind: 'unread'; reason: string }
  | { kind: 'none' };

/** When what fires on a save runs. */
const SAVE_WHEN: Readonly<Record<'before' | 'after' | 'beforeAndAfter', string>> = {
  before: 'before save',
  after: 'after save',
  beforeAndAfter: 'before and after save',
};

const UNREAD_WORDS: Readonly<Record<string, string>> = {
  flows: 'the flows',
  triggers: 'the Apex triggers',
  processes: 'the Process Builder processes',
  workflowRules: 'the workflow rules',
};

function firedWords(kind: string, name: string): string {
  if (kind === 'flow') return `flow "${name}"`;
  if (kind === 'process') return `process "${name}"`;
  if (kind === 'workflowRule') return `workflow rule "${name}"`;
  return `Apex trigger ${name}`;
}

/** What fires, in words: `User: Apex trigger UserTrigger (after save)`. */
export function firedEntryWords(entry: ForgeFiredOnWrite): string {
  return `${entry.objectApiName}: ${firedWords(entry.kind, entry.name)} (${SAVE_WHEN[entry.when]})`;
}

/** A part of the automation that could not be read, in words: `the Apex triggers`. */
export function unreadPartWords(part: string): string {
  return UNREAD_WORDS[part] ?? part;
}

/**
 * Read what the org runs on `objects` as their records are updated: a user's
 * profile, activation and address are `User` rows, a freeze a `UserLogin`
 * row. A permission set assignment and a group membership run nothing a
 * flow or a trigger can be written on. Never throws: what kept the read from
 * an answer is said.
 */
export async function readUsersAutomation(
  conn: Connection,
  orgName: string,
  objects: readonly string[],
): Promise<UsersAutomationRead> {
  if (objects.length === 0) return { kind: 'none' };
  try {
    const reader = new TargetAutomationReader(targetAutomationQueries(async () => conn));
    return { kind: 'read', automation: await reader.read(orgName, objects) };
  } catch (err: unknown) {
    return { kind: 'unread', reason: extractErrorMessage(err) };
  }
}

/** What fires, per object, as `objects` are updated. */
export function firedOf(read: UsersAutomationRead): ForgeFiredOnWrite[] {
  return read.kind === 'read' ? firedOnWriteOf(read.automation, 'update') : [];
}

/** Whether `part` is one whose read, refused, leaves what fires unknown. */
function hidesWhatFires(part: string): part is (typeof USERS_AUTOMATION_PARTS)[number] {
  return (USERS_AUTOMATION_PARTS as readonly string[]).includes(part);
}

/**
 * What a refusal of the automation names for a page, which words it in its
 * own language: what fires, and why that may not be all — the parts the org
 * would not let be read, or nothing read at all. Never the org's own answer,
 * which is English and goes to the refusal's words.
 */
export function automationNamedOf(read: UsersAutomationRead): UsersAutomation | undefined {
  if (read.kind === 'none') return undefined;
  if (read.kind === 'unread') return { fired: [], notDeduced: true };
  const fired = firedOf(read)
    .filter((entry) => entry.name !== '')
    .slice(0, USERS_FIRED_MAX)
    .map(({ kind, name, objectApiName, when }) => ({
      kind,
      name: name.slice(0, 255),
      objectApiName,
      when,
    }));
  const unread = [
    ...new Set(
      automationUnreadOf(read.automation)
        .map(({ part }) => part)
        .filter(hidesWhatFires),
    ),
  ];
  return { fired, ...(unread.length > 0 ? { unread } : {}) };
}

/**
 * Whose words a refusal of the automation names what lifts it in: a command
 * line's, a removal's on a command line, or a page's. A removal is refused by
 * the line alone: the file of its environment may list the resource no
 * longer, whose accept it named all the same.
 */
export type UsersAutomationVoice = 'flags' | 'removal' | 'page';

/**
 * Why a run, or a removal, will not write without its automation accepted:
 * what fires, named, or what could not be read — in words, and by kind, name
 * and object for a page ({@link automationNamedOf}). Nothing when nothing
 * fires and everything was read, or when it is accepted.
 */
export function usersAutomationRefusal(
  read: UsersAutomationRead,
  orgName: string,
  writes: string,
  accepted: boolean,
  voice: UsersAutomationVoice = 'flags',
): UsersRefusal | undefined {
  if (accepted || read.kind === 'none') return undefined;
  const lifted =
    voice === 'page'
      ? 'Nothing was written. Accept it on the page to write all the same, or turn that ' +
        `automation off in ${orgName} first.`
      : voice === 'removal'
        ? 'Nothing was written. Add --accept-automation to put them back all the same, or turn ' +
          `that automation off in ${orgName} first.`
        : 'Nothing was written. Add --accept-automation to write all the same (accept: { automation: ' +
          `true } on the users resource of sandforge.yaml), or turn that automation off in ${orgName} first.`;
  const automation = automationNamedOf(read);
  if (read.kind === 'unread') {
    return {
      code: AUTOMATION_NOT_ACCEPTED,
      message:
        `What ${orgName} runs as ${writes} could not be read (${read.reason}), so what fires is ` +
        `not known. ${lifted}`,
      ...(automation !== undefined ? { automation } : {}),
    };
  }
  const fired = firedOf(read);
  const unread = automationUnreadOf(read.automation);
  if (fired.length === 0 && unread.length === 0) return undefined;
  const parts: string[] = [];
  if (fired.length > 0) {
    parts.push(
      `${orgName} runs automation as ${writes}: ${fired.map(firedEntryWords).join('; ')}.`,
    );
  }
  for (const { part, reason } of unread) {
    parts.push(
      `${unreadPartWords(part)} of ${orgName} could not be read (${reason}), so what fires ` +
        `as ${writes} is not known.`,
    );
  }
  parts.push(lifted);
  return {
    code: AUTOMATION_NOT_ACCEPTED,
    message: parts.join(' '),
    ...(automation !== undefined ? { automation } : {}),
  };
}

/** The requests a read of the automation sent. */
export function automationRequestsOf(read: UsersAutomationRead): number {
  return read.kind === 'read' ? read.automation.requests : 0;
}

/** The objects whose rows a run updates: `User` for a profile, an activation or an address; `UserLogin` for a freeze. */
export function writtenByPlan(plan: UsersPlan): string[] {
  const users = plan.users.some(
    (one) =>
      one.writes.profileId !== undefined ||
      one.writes.isActive !== undefined ||
      one.writes.email !== undefined,
  );
  const logins = plan.users.some((one) => one.writes.isFrozen !== undefined);
  return [...(users ? ['User'] : []), ...(logins ? ['UserLogin'] : [])];
}

/** The objects whose rows a removal of `record` may update, what a call cut short set included. */
export function writtenByRemoval(record: UsersRunRecord): string[] {
  const sets = (record.openCalls ?? []).flatMap((call) => call.sets);
  const users =
    sets.some((set) => set.isActive !== undefined || set.profileId !== undefined) ||
    record.users.some(
      (user) =>
        user.after.isActive !== user.applied.before.isActive ||
        idKey(user.after.profileId) !== idKey(user.applied.before.profileId),
    );
  const logins =
    sets.some((set) => set.isFrozen !== undefined) ||
    record.users.some((user) => user.after.isFrozen !== user.applied.before.isFrozen);
  return [...(users ? ['User'] : []), ...(logins ? ['UserLogin'] : [])];
}

// ─── The deliverability ──────────────────────────────────────────────────────

/** What the plan is told of the probe's reading. */
export function deliverabilityOf(
  read: DeliverabilityRead,
): NonNullable<UsersPlanOptions['deliverability']> {
  const { reading } = read;
  if ('unread' in reading) return 'unread';
  return reading.level === 'all' ? 'open' : 'closed';
}

// ─── The plan ────────────────────────────────────────────────────────────────

/** What a plan behind its gates is given. */
export interface UsersGatedPlanInput {
  /** The connection the deliverability and the automation are read through. */
  conn: Connection;
  /** The port of the same connection, which reads the users. */
  org: UsersOrg;
  /** How the refusals name the org: its alias. */
  orgName: string;
  /** The config's users, each with the defaults it does not override. */
  users: readonly UsersConfigUser[];
  /** The run this one replaces: converge from what it held. */
  previous?: UsersRunRecord;
  /** Asked at each run, never kept. */
  acceptUserEmails: boolean;
  acceptEmails: boolean;
  acceptAutomation: boolean;
  voice?: UsersAutomationVoice;
  now?: Date;
}

/** A plan behind its gates: what a run would change, and what the gates read and refused. */
export interface UsersGatedPlan {
  state: UsersOrgState;
  plan: UsersPlan;
  /**
   * What a run of this plan is given beside the org and the users: the
   * previous run, the acceptances, and the deliverability when read.
   */
  options: UsersPlanOptions;
  /** Read only when an address is asked back. */
  deliverability?: DeliverabilityRead;
  automation: UsersAutomationRead;
  automationRefusal?: UsersRefusal;
  /** What was read of the calls the run it replaces never read the answer of: absent when it had none. */
  notes?: string[];
  /** The same, a sentence each, for a page to word. */
  noted?: string[];
  /** The requests sent outside the users port: the deliverability's and the automation's. */
  outsideRequests: number;
}

/**
 * Plan the users of a config, then read what its writes need read: the
 * deliverability when an address is asked back, which the plan reads again
 * with it — what the org delivers matters to no other write —, and what
 * the org runs on the rows the plan writes.
 */
export async function planUsersGated(input: UsersGatedPlanInput): Promise<UsersGatedPlan> {
  const now = input.now ?? new Date();
  const read = input.previous && (await readOpenCalls(input.org, input.previous, now));
  const previous = read?.record;
  const state = await readUsersState(input.org, input.users, {
    now,
    ...(previous ? { previous } : {}),
  });
  let options: UsersPlanOptions = {
    ...(previous ? { previous } : {}),
    acceptUserEmails: input.acceptUserEmails,
    acceptEmails: input.acceptEmails,
  };
  let plan = planUsers(state, input.users, options);
  let deliverability: DeliverabilityRead | undefined;
  if (plan.emailsToPeople > 0) {
    deliverability = await readEmailDeliverability(input.conn);
    options = { ...options, deliverability: deliverabilityOf(deliverability) };
    plan = planUsers(state, input.users, options);
  }
  const automation = await readUsersAutomation(input.conn, input.orgName, writtenByPlan(plan));
  const refusal = usersAutomationRefusal(
    automation,
    input.orgName,
    'users are written',
    input.acceptAutomation,
    input.voice,
  );
  return {
    state,
    plan,
    options,
    ...(deliverability ? { deliverability } : {}),
    automation,
    ...(refusal ? { automationRefusal: refusal } : {}),
    ...(read?.said !== undefined
      ? { notes: openCallsNotes(read), noted: openCallsSaid(read) }
      : {}),
    outsideRequests: (deliverability?.requests ?? 0) + automationRequestsOf(automation),
  };
}

/**
 * What a plan behind its gates answers: the plan's refusals and the
 * automation's together. An apply sends all the plan sent (`sent`), then
 * reads the users again before its first write, then writes: what the
 * answer says it sends.
 */
export function gatedPlanAnswerOf(
  gated: UsersGatedPlan,
  organization: UsersOrgSummary,
  sent: number,
): UsersPlanAnswer {
  const planned = usersPlanAnswerOf(gated.plan, organization, sent + gated.state.requests);
  const refusals = [
    ...(planned.refusals ?? []),
    ...(gated.automationRefusal ? [gated.automationRefusal] : []),
  ];
  return {
    ...planned,
    ...(refusals.length > 0 ? { refusals } : {}),
    ...(gated.notes ? { notes: gated.notes } : {}),
  };
}

// ─── The users to hand back ──────────────────────────────────────────────────
//
// The users of a sandbox to hand back once it is copied: those whose address
// the copy put under `.invalid`, those frozen (`UserLogin.IsFrozen`), and
// those inactive — what a page lists for its user to tick, before a plan
// says what a run would change.
//
// Only the org's own people who sign in are listed: `UserType` `Standard`,
// as Forge's owner list reads them (`orgUsers.ts`). Every other type is left
// out, and on purpose: the org's own users — the automated process, a
// site's guest, a Chatter Free user —, and the customers and partners of an
// Experience Cloud site (`PowerCustomerSuccess`, `PowerPartner`,
// `CspLitePortal`, `CustomerSuccess`…). In a Partial or Full Copy sandbox
// those are real customers and partners, not testers: handing them back
// would make a real person's address reachable from the sandbox. The user
// connected is left out too: a run refuses to lock it out (`USERS_SELF`).
//
// Reads only, through the port a run reads and writes by (`usersOrg.ts`): the
// users under `.invalid` or inactive, then the logins frozen, then the frozen
// users the first read did not hold. An address is read to tell whether it is
// under `.invalid`, and goes no further: no answer carries an address or a
// person's name, as no run file does.
//
// Listed `USERS_MAX` at most, as a users resource holds: the active ones
// first, a tester being more often one of them than a former employee, then
// by username; the count says how many there are in all.

/** A user to hand back, as the org answered it. */
export interface UserToRestore {
  userId: string;
  /** The org's username, the sandbox's suffix included. */
  username: string;
  /** Its profile's name, when the org gave it. */
  profile?: string;
  /** Whether its address is under the copy's `.invalid`: never the address itself. */
  address: 'invalid' | 'valid';
  active: boolean;
  frozen: boolean;
}

/** The users to hand back, and what reading them cost. */
export interface UsersToRestore {
  /** {@link USERS_MAX} at most, in the order of the section's comment. */
  users: UserToRestore[];
  /** Every user to hand back, those past the bound included. */
  total: number;
  /** The requests the read sent. */
  requests: number;
}

/** The columns read of a user. */
const COLUMNS = 'Id, Username, Email, IsActive, Profile.Name';

/** The org's own people who sign in: neither its system users nor a site's customers and partners. */
const PEOPLE = "UserType = 'Standard'";

/** Ids of an `IN` in one statement. */
const IDS_PER_READ = 200;

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** A user as a row reads, frozen or not; undefined for a row that names no user. */
function userOf(row: UsersRow, frozen: ReadonlySet<string>): UserToRestore | undefined {
  const userId = textOf(row['Id']);
  const username = textOf(row['Username']);
  if (userId === undefined || username === undefined) return undefined;
  const profile = textOf((row['Profile'] as UsersRow | null | undefined)?.['Name']);
  const email = textOf(row['Email']);
  return {
    userId,
    username,
    ...(profile !== undefined ? { profile } : {}),
    address: email !== undefined && addressRestoredOf(email) !== undefined ? 'invalid' : 'valid',
    active: row['IsActive'] === true,
    frozen: frozen.has(idKey(userId)),
  };
}

/** Active users first, then by username whatever its case. */
function inListOrder(a: UserToRestore, b: UserToRestore): number {
  if (a.active !== b.active) return a.active ? -1 : 1;
  const left = a.username.toLowerCase();
  const right = b.username.toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Read the users of the org to hand back: see the section's comment. What the
 * org refuses is thrown, never taken for a sandbox with nobody to hand back.
 *
 * @param options.connectedUserId - The user connected, when the caller read
 *   it already: the org is not asked again.
 */
export async function usersToRestoreOf(
  org: UsersOrg,
  options: { connectedUserId?: string } = {},
): Promise<UsersToRestore> {
  const before = org.requests();
  const connected = idKey(options.connectedUserId ?? (await org.identity()).userId);

  const marked = await org.query(
    `SELECT ${COLUMNS} FROM User WHERE ${PEOPLE} AND (IsActive = false OR Email LIKE '%.invalid')`,
  );
  const frozen = new Set(
    (await org.query('SELECT UserId FROM UserLogin WHERE IsFrozen = true')).flatMap((row) => {
      const userId = textOf(row['UserId']);
      return userId !== undefined ? [idKey(userId)] : [];
    }),
  );

  const byId = new Map<string, UserToRestore>();
  for (const row of marked) {
    const user = userOf(row, frozen);
    if (user !== undefined) byId.set(idKey(user.userId), user);
  }
  const frozenOnly = [...frozen].filter((key) => !byId.has(key) && key !== connected);
  for (const part of inChunks(frozenOnly, IDS_PER_READ)) {
    const rows = await org.query(
      `SELECT ${COLUMNS} FROM User WHERE ${PEOPLE} AND Id IN ${soqlList(part)}`,
    );
    for (const row of rows) {
      const user = userOf(row, frozen);
      if (user !== undefined) byId.set(idKey(user.userId), user);
    }
  }
  byId.delete(connected);

  const users = [...byId.values()].sort(inListOrder);
  return {
    users: users.slice(0, USERS_MAX),
    total: users.length,
    requests: org.requests() - before,
  };
}
