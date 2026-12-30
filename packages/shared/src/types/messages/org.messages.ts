import type { SalesforceOrg } from '../org.types.js';
import type { BaseMessage } from './base.messages.js';

/** Org management messages */
export interface OrgListRequest extends BaseMessage {
  type: 'org:list';
}

/**
 * Response containing the list of registered Salesforce orgs.
 *
 * `selectedOrgId` carries the extension-side selection so a surface that lost
 * its own state — the sidebar view, which VS Code recreates on hide/show —
 * restores the org every other surface is on. It is absent when the sender has
 * no selection to offer, and `null` when nothing is selected.
 */
export interface OrgListResponse extends BaseMessage {
  type: 'org:list:response';
  payload: { orgs: SalesforceOrg[]; selectedOrgId?: string | null };
}

/** Request to connect (authenticate) a Salesforce org */
export interface OrgConnectRequest extends BaseMessage {
  type: 'org:connect';
  payload: {
    orgId: string;
    authMethod: string;
    alias?: string;
    loginUrl?: string;
    username?: string;
    password?: string;
    securityToken?: string;
    /** JWT and device flow: the consumer key of the app the user signs in through. */
    clientId?: string;
    /**
     * JWT: the path of the private key file. The host hands the path to
     * `sf org login jwt` and never opens the file.
     */
    jwtKeyFile?: string;
    /**
     * An import from the CLI: the users whose orgs to import, and no other.
     * Without it, a CLI that holds more than one org is not imported from: the
     * host answers with `org:cli-orgs`, the list to choose from.
     */
    usernames?: string[];
  };
}

/**
 * What an org the Salesforce CLI holds is taken for before SandForge asks it:
 * read from the CLI's file of the org and the shape of its host. Production
 * when neither says otherwise. Only the box an import starts ticked follows
 * it; the type the org is registered with is read from the org itself.
 */
export type CliOrgPresumedKind = 'scratch' | 'sandbox' | 'developer' | 'production';

/** One org of the Salesforce CLI, as an import from it lists it to choose from. */
export interface CliOrgChoice {
  /** The user the import signs in as: one per org. */
  username: string;
  /** The CLI's alias of that user, when it has one. */
  alias?: string;
  /** The host of the org's instance, bare: no scheme, path or query. */
  host: string;
  presumed: CliOrgPresumedKind;
  /** Whether SandForge already holds the org, by its Organization Id or this username. */
  registered: boolean;
}

/**
 * The answer, correlated to it, of an `org:connect` import from a CLI that
 * holds more than one org and was not told which: nothing is imported, and the
 * page lists these to choose from. Every org the CLI holds a file for, a
 * scratch org past its date left out. An import used to bring in every org of
 * the CLI at one click, production orgs included.
 */
export interface OrgCliOrgsMessage extends BaseMessage {
  type: 'org:cli-orgs';
  payload: { orgs: CliOrgChoice[] };
}

/** Why one org was left out of an import, in words of SandForge's own: what stands in brackets after its name. */
export type OrgReasonCode =
  | 'scratchExpired'
  | 'scratchExpiredUndated'
  | 'scratchStatus'
  | 'scratchNoStatus'
  | 'cliStatus'
  | 'notSaidConnected'
  | 'userGone'
  | 'cliTimedOut'
  | 'cliSilent'
  | 'cliUnreadable'
  | 'cliNoReason'
  | 'noToken'
  /** The CLI could not renew the session, and its org refuses it. */
  | 'loginEnded'
  /** The same, and the network did not reach the org to ask it: `why` is the network's word. */
  | 'notReached'
  /** The same, and Salesforce answered HTTP 420 at the address of a scratch org: it was deleted. */
  | 'scratchGone'
  /** The same of another org: deleted, or its address changed. */
  | 'orgGone'
  /** The same, and the org answered something else: `said` is what it did. */
  | 'orgAnswered'
  /** What answered for the org did so under a certificate this machine does not know. */
  | 'certificateNotTrusted'
  /** The same, its certificate past its date, or not there yet, by the clock of this machine. */
  | 'certificateExpired'
  /** The same, its certificate being one of another address. */
  | 'certificateWrongName'
  /** What answered for the org does not speak TLS. */
  | 'tlsFailed'
  /** Nothing answered: `why` is the network's word. */
  | 'networkFailed'
  /** The proxy of the machine refused the call: `status` is what it answered. */
  | 'proxyRefused';

/** Why an org is not there: SandForge's own words under a code, or an answer as it came. */
export interface OrgReason {
  /** In English when it has a code, else in the words of the CLI, Salesforce or the network. */
  text: string;
  /** The code the panel words it by, in the interface language. */
  code?: OrgReasonCode;
  /** What that wording says of this one: a date (`YYYY-MM-DD`), a status, seconds. */
  params?: Record<string, string | number>;
}

/** What brings in an org an import left out. */
export type OrgLeftOutNext =
  /** Its login ended, or the CLI does not reach it. */
  | 'logIn'
  /** The CLI gave no answer or no token, which says nothing of the login. */
  | 'importAgain'
  /** The network failed: a login goes through it too. */
  | 'checkNetwork'
  /** A certificate this machine does not know: its root is to be added first. */
  | 'trustCertificate'
  /** A scratch org that expired or was deleted: no login brings it back. */
  | 'createNew';

/** An org an import from the CLI left out. */
export interface OrgLeftOut {
  /** The org, as SandForge calls it. */
  org: string;
  reason: OrgReason;
  next: OrgLeftOutNext;
}

/** Why an import or a sign-in failed, in a sentence of SandForge's own. */
export type OrgFailureCode =
  | 'cliMissing'
  | 'cliTimedOut'
  /** Nothing of Salesforce was reached: `reason` says what kept it from being. */
  | 'salesforceNotReached'
  | 'signInTimedOut'
  | 'signInOrgUnsaid'
  | 'signInNoReason'
  /** The sign-in went through, and the org was not added: `reason` says why. */
  | 'notAdded'
  /** The same, the user not let to read the org's Organization record: `reason` is the org's own. */
  | 'recordRefused'
  /** The same of a sign-in the CLI keeps, which an import then brings in. */
  | 'notAddedCliHolds'
  | 'aliasRefused'
  /** The launcher imports one org at a time, and waits for it so long. */
  | 'importRunning'
  | 'importTimedOut'
  | 'deviceCodeExpired'
  | 'deviceNoRefreshToken'
  | 'deviceRefused'
  | 'deviceAnsweredPage'
  | 'deviceAnswerUnusable';

/** A failure the panel words in the interface language, by its code. */
export interface OrgFailure {
  code: OrgFailureCode;
  /** What that wording says of this one: seconds, an HTTP status, Salesforce's refusal. */
  params?: Record<string, string | number>;
  reason?: OrgReason;
}

/**
 * What a notification or an `org:error` says of an import or a sign-in beside
 * its English message, for the panel to say it in the interface language.
 * Neither is there when the message is what the CLI or Salesforce answered.
 */
export interface OrgFailureFacts {
  failure?: OrgFailure;
  leftOut?: OrgLeftOut[];
}

/**
 * What a device-flow sign-in shows while it waits for approval: the code to
 * type, the Salesforce page to type it on, and when the code stops working.
 */
export interface OrgDeviceCode {
  /** The code the user enters on the verification page. */
  userCode: string;
  /** Salesforce's verification page, on a Salesforce login host. */
  verificationUri: string;
  /** When Salesforce stops accepting the code, in epoch milliseconds. */
  expiresAt: number;
}

/**
 * Posted, correlated to its `org:connect` request, once Salesforce has issued a
 * device code. The request itself ends later, on `org:statusChanged` or
 * `org:error`, when the sign-in is approved, refused, expired or cancelled.
 */
export interface OrgDeviceCodeMessage extends BaseMessage {
  type: 'org:device-code';
  payload: OrgDeviceCode;
}

/**
 * Stop the sign-in an `org:connect` request started and is still waiting on.
 * That request then ends on `org:error` with code `CANCELLED`.
 */
export interface OrgConnectCancelRequest extends BaseMessage {
  type: 'org:connect:cancel';
  payload: { requestId: string };
}

/** Request to disconnect a Salesforce org */
export interface OrgDisconnectRequest extends BaseMessage {
  type: 'org:disconnect';
  payload: { orgId: string };
}

/** Request to select the active org (posted by panel org pickers). */
export interface OrgSelectRequest extends BaseMessage {
  type: 'org:select';
  payload: { orgId: string };
}

/**
 * Request to save what the edit dialog changes on a registered org: its alias,
 * its colour, its tags, and for a sandbox whether it is marked Staging. The
 * host writes them to the org registry and answers with a correlated
 * `org:list:response` carrying the saved list. The safety tier is not part of
 * it: the production guard reads the org type, and the Staging mark of a
 * sandbox, never a tier typed here.
 */
export interface OrgUpdateRequest extends BaseMessage {
  type: 'org:update';
  payload: { orgId: string; alias: string; color: string; tags: string[]; staging?: boolean };
}

/**
 * Open the org in the system browser, from its card on the Organizations
 * page. The page names the org and nothing else: the extension opens the
 * org's stored instance URL, bare, behind the HTTPS gate the
 * `sandforge.openOrgInBrowser` command uses, and its payload schema refuses
 * any other key. No session token goes into the address, so none lands in the
 * browser's history: the browser's own Salesforce session signs the user in,
 * or the login page asks.
 */
export interface OrgOpenInBrowserRequest extends BaseMessage {
  type: 'org:open-in-browser';
  payload: { orgId: string };
}

/**
 * What the browser did. A refused request (an unknown org, an instance URL
 * that is not HTTPS) is answered on `org:error` instead, correlated to the
 * request, with code `ORG_NOT_FOUND` or `INVALID_INSTANCE_URL`.
 */
export interface OrgOpenInBrowserResponse extends BaseMessage {
  type: 'org:open-in-browser:response';
  payload: { status: 'opened' } | { status: 'error'; message: string };
}

/**
 * Asked by the Organizations page as it opens: whether the Salesforce CLI is
 * installed, and how many orgs it holds. Two of the ways to connect run on the
 * CLI, and its absence was found only after a click on one of them.
 */
export interface OrgCliStatusRequest extends BaseMessage {
  type: 'org:cli-status';
}

/**
 * What asking `sf` its version came to: it answered, no `sf` was found, or one
 * that was did not answer in its time. The last two used to read the same, and
 * told a person whose CLI was slow to install the one they had.
 */
export type SfCliState = 'found' | 'missing' | 'timedOut';

/** Whether `sf` answers, and how many orgs an import from it would bring in. */
export interface OrgCliStatusResponse extends BaseMessage {
  type: 'org:cli-status:response';
  payload: { available: boolean; cli: SfCliState; orgCount: number };
}

/**
 * Asked by a page that offers to mute the target's automation and reads none
 * of it before the run (Sync's Run, Quick Sync, Autopilot's review, a Frozen
 * load, a Seed run's removal, a checkpoint's Undo and replay, an emptying's
 * resume): whether the user SandForge writes to the org as may assign
 * permission sets, which muting does for the run. Such a page offered the box
 * to a user who could not, and the run it started was refused, nothing
 * written. Read by the statement the run's lease asks it with.
 */
export interface OrgAssignRightRequest extends BaseMessage {
  type: 'org:assign-right';
  payload: { orgId: string };
}

/**
 * `cannotAssign` when the org said its user has neither Assign Permission
 * Sets nor Manage Users. An org that would not say, or could not be reached,
 * is answered without it: the box is offered, and the run's lease asks again
 * as it starts and says why it refuses.
 */
export interface OrgAssignRightResponse extends BaseMessage {
  type: 'org:assign-right:response';
  payload: { orgId: string; cannotAssign?: true };
}

/** Notification that an org's connection status has changed */
export interface OrgStatusChanged extends BaseMessage {
  type: 'org:statusChanged';
  payload: { orgId: string; status: string };
}

/** Notification that the user selected an org in the sidebar (posted by extension.ts) */
export interface OrgSelected extends BaseMessage {
  type: 'org:selected';
  payload: { orgId: string };
}

/** Error response for org connect/disconnect failures (emitted via sendHandlerError). */
export interface OrgErrorResponse extends BaseMessage {
  type: 'org:error';
  payload: { message: string; code: string; retryable: boolean } & OrgFailureFacts;
}
