import * as z from 'zod';
import type {
  CliOrgChoice,
  OrgFailureFacts,
  OrgLeftOutNext,
  OrgReason,
  SalesforceOrg,
  OrgConnectRequest,
  SfCliState,
  UUID,
} from '@sandforge/shared';
import {
  SF_CLI_INSTALL_URL,
  SF_CLI_MISSING_MESSAGE,
  SF_CLI_TIMED_OUT_MESSAGE,
  SF_LIMITS,
  orgDisplayName,
  orgRegistrationOf,
  orgTypeOf,
  parseSalesforceLoginUrl,
} from '@sandforge/shared';
import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendNotification, sendHandlerError } from './HandlerTypes.js';
import {
  validatePayload,
  orgAssignRightPayloadSchema,
  orgConnectCancelPayloadSchema,
  orgConnectPayloadSchema,
  orgDeviceConnectPayloadSchema,
  orgDisconnectPayloadSchema,
  orgJwtConnectPayloadSchema,
  orgOpenInBrowserPayloadSchema,
  orgSelectPayloadSchema,
  orgUpdatePayloadSchema,
} from '../validatePayload.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  getConnectionPool,
  getJsforceConnection,
  sessionConnection,
  withDeadline,
} from '../../core/connection/ConnectionHelper.js';
import { cannotAssignPermissionSets } from '../../modules/forge/AutomationMuteLease.js';
import { organizationRead, OrgUntypedError, typeTarget } from '../../core/precheck/orgKindLive.js';
import { parseHttpsUrl } from '../../core/common/parseHttpsUrl.js';
import { TRUST_IT } from '../../core/common/tlsNotOpened.js';
import { DeviceLogin } from '../../core/connection/DeviceLogin.js';
import type {
  CliLogin,
  SfdxImportResult,
  SfdxUnreadableOrg,
} from '../../core/connection/SfdxBridge.js';
import { ExternalBrowserAdapter } from '../../adapters/browser/ExternalBrowserAdapter.js';
import { cliLoginEnded } from '../../core/connection/cliLoginEnded.js';
import {
  PanelWordedError,
  networkFailed,
  nextOf,
  orgFailureOf,
  orgReasonOf,
} from '../../core/connection/orgFailure.js';
import { isDevHubOnFile } from '../../core/connection/devHubMarks.js';
import { countCliOrgs, registeredIn, type CliOrgOnFile } from '../../core/connection/sfCliOrgs.js';
import { sandboxTypesOf } from '../../core/connection/sandboxTypes.js';
import { homedir } from 'node:os';
import type { Connection } from 'jsforce';

/** Message types handled by OrgHandler. */
const ORG_TYPES = new Set([
  'org:list',
  'org:connect',
  'org:connect:cancel',
  'org:disconnect',
  'org:select',
  'org:update',
  'org:open-in-browser',
  'org:cli-status',
  'org:assign-right',
]);

/** What OrgHandler reaches outside the extension through; tests pass stand-ins. */
export interface OrgHandlerServices {
  /** Opens the device flow's verification page. */
  browser?: ExternalBrowserAdapter;
  /** Speaks the device flow to Salesforce. */
  deviceLogin?: DeviceLogin;
  /** How many orgs the CLI holds, read from its files; the user's own by default. */
  countCliOrgs?: () => Promise<number>;
  /** The orgs the CLI holds, read from its files; the bridge's `listOrgsOnFile` by default. */
  listCliOrgs?: () => Promise<CliOrgOnFile[]>;
  /**
   * A connection to an org the import is about to save, through the token
   * the CLI gave for it: what an org the CLI could not type is asked what it
   * is through.
   */
  connectTo?: (session: {
    instanceUrl: string;
    accessToken: string;
    version?: string;
  }) => Promise<Pick<Connection, 'query'>>;
  /**
   * Reads and keeps the kind of the sandboxes among the orgs just saved
   * (`sandboxTypesOf`); never throws.
   */
  readSandboxTypes?: (orgIds: readonly string[]) => Promise<void>;
}

/**
 * Longest an import waits for an org to say what it is: jsforce sets no
 * timeout of its own, and an org that accepts the connection and never
 * answers would hold the whole import.
 */
const TYPE_ON_IMPORT_TIMEOUT_MS = 15_000;

/**
 * Longest the launcher's import of one org waits for the CLI to give it: its
 * display and its token read, each process of the CLI bounded at 45 s, and the
 * org's own answer, at 15 s. Past it the line says so, and nothing is saved.
 */
const CLI_IMPORT_ONE_TIMEOUT_MS = 120_000;

const CLI_IMPORT_ONE_LATE_MESSAGE = `the Salesforce CLI did not give the org within ${CLI_IMPORT_ONE_TIMEOUT_MS / 1000} s; nothing was imported`;

/**
 * What an import that found nothing says. It named a terminal command, on the
 * page whose Log in with your browser button runs that very command; the page
 * opens the browser sign-in on this code. A CLI with no org yet is how a first
 * run starts, so it is said as information, not as a connection error.
 */
export const NO_CLI_ORGS_MESSAGE =
  'The Salesforce CLI holds no connected org yet. Use Log in with your browser on the Organizations page: it opens the Salesforce login page.';

/** What an import of one org says when the CLI can no longer renew its login. */
export const CLI_LOGIN_ENDED_MESSAGE =
  "The Salesforce CLI's login for this org has ended. Log in again with your browser.";

/**
 * The users an import from the CLI is told to bring in: written as the CLI
 * writes a username (`sfUsernameSchema`'s characters), none twice over, and
 * no more than a list to choose from can hold.
 */
const importUsernamesSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[\w.@+-]+$/, 'a username is written like an email address')
      .refine((username) => !username.startsWith('-'), 'a username never starts with a dash'),
  )
  .min(1)
  .max(200)
  .transform((usernames) => [...new Set(usernames)]);

/** What an import of one org of the CLI ended on: the org saved, or why none was. */
export type CliOrgImport = { org: SalesforceOrg } | ({ error: string } & OrgFailureFacts);

/**
 * An org an import left out, named as the CLI's files name it when the CLI's
 * answer named it by nothing the user reads: a user it no longer holds comes
 * back with neither alias nor Organization Id.
 */
function namedFromFiles(
  org: SfdxUnreadableOrg,
  onFile: readonly CliOrgOnFile[],
): SfdxUnreadableOrg {
  if (org.alias || org.orgId) return org;
  const file = onFile.find((entry) => entry.username.toLowerCase() === org.username.toLowerCase());
  if (!file) return org;
  return { ...org, orgId: file.orgId, ...(file.alias !== undefined ? { alias: file.alias } : {}) };
}

/** A sign-in the CLI keeps, whose org was not added: `reason` is what the panel says of why. */
function signedInNotAdded(message: string, reason: OrgReason): PanelWordedError {
  return new PanelWordedError(message, { failure: { code: 'notAddedCliHolds', reason } });
}

/**
 * An imported org, marked a Dev Hub when a file of the CLI says it is one
 * ({@link isDevHubOnFile}).
 */
function markedDevHub(
  imported: SfdxImportResult,
  onFile: readonly CliOrgOnFile[],
): SfdxImportResult {
  if (!isDevHubOnFile(imported.org, onFile)) return imported;
  return { ...imported, org: { ...imported.org, devHub: true } };
}

/**
 * Domain handler for org-related webview-to-extension messages.
 *
 * Routes org:* message types to org listing, connection (sfdx import,
 * username/password, OAuth web, JWT bearer, OAuth device flow), metadata edits
 * and disconnection operations.
 */
export class OrgHandler implements DomainHandler {
  private readonly browser: ExternalBrowserAdapter;
  private readonly deviceLogin: DeviceLogin;
  private readonly countCliOrgs: () => Promise<number>;
  private readonly listCliOrgs: () => Promise<CliOrgOnFile[]>;
  private readonly connectTo: NonNullable<OrgHandlerServices['connectTo']>;
  private readonly readSandboxTypes: NonNullable<OrgHandlerServices['readSandboxTypes']>;

  /**
   * Browser and device sign-ins still waiting, by the id of the `org:connect`
   * request that started them, so `org:connect:cancel` can stop one.
   */
  private readonly pendingSignIns = new Map<string, AbortController>();

  /**
   * @param deps - Injected handler dependencies.
   * @param services - Stand-ins for the browser and the device flow; the real ones by default.
   */
  constructor(
    private readonly deps: HandlerDeps,
    services: OrgHandlerServices = {},
  ) {
    this.browser = services.browser ?? new ExternalBrowserAdapter();
    this.deviceLogin = services.deviceLogin ?? new DeviceLogin();
    this.countCliOrgs = services.countCliOrgs ?? (() => countCliOrgs(homedir()));
    this.listCliOrgs = services.listCliOrgs ?? (async () => deps.sfdxBridge.listOrgsOnFile());
    this.connectTo = services.connectTo ?? ((session) => sessionConnection(session));
    this.readSandboxTypes =
      services.readSandboxTypes ??
      ((orgIds) =>
        sandboxTypesOf(orgIds, {
          orgManager: deps.orgManager,
          orgRegistry: deps.orgRegistry,
          log: deps.log,
        }));
  }

  /**
   * Read the kind of each sandbox among the orgs just saved, after the
   * request is answered: the badge, Back into service and the launcher read
   * it once it is in, and a connection does not wait on it.
   */
  private readKindsOf(orgIds: readonly string[]): void {
    void this.readSandboxTypes(orgIds).catch((err: unknown) => {
      this.deps.log(`[WARN] org:sandbox-type: ${extractErrorMessage(err)}`);
    });
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!ORG_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'org:list':
        this.handleOrgList(msg);
        return true;
      case 'org:connect':
        await this.handleOrgConnect(msg);
        return true;
      case 'org:connect:cancel':
        this.handleConnectCancel(msg);
        return true;
      case 'org:disconnect':
        await this.handleOrgDisconnect(msg);
        return true;
      case 'org:select':
        this.handleOrgSelect(msg);
        return true;
      case 'org:update':
        this.handleOrgUpdate(msg);
        return true;
      case 'org:open-in-browser':
        await this.handleOpenInBrowser(msg);
        return true;
      case 'org:cli-status':
        await this.handleCliStatus(msg);
        return true;
      case 'org:assign-right':
        await this.handleAssignRight(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * Whether the Salesforce CLI answers, and how many orgs it holds, asked by
   * the Organizations page as it opens and again by its Check again: the CLI's
   * absence was found only after a click on one of the two ways to connect
   * that run on it.
   */
  private async handleCliStatus(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const [available, orgCount] = await Promise.all([
      this.deps.sfdxBridge.isCliAvailable().catch(() => false),
      this.countCliOrgs().catch(() => 0),
    ]);
    const cli: SfCliState = available
      ? 'found'
      : this.deps.sfdxBridge.cliTimedOut()
        ? 'timedOut'
        : 'missing';
    const response = buildResponse(this.deps, msg, 'org:cli-status:response', {
      available,
      cli,
      orgCount,
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  /**
   * Whether the user SandForge writes to the org as may assign permission
   * sets, asked by a page that offers to mute the target's automation and
   * reads none of it before the run: offered there to a user who could not,
   * the box started a run its lease refused, nothing written. One request,
   * the lease's own statement. An org that would not say, or that could not
   * be reached, is answered without `cannotAssign`: the box stays, and the
   * lease asks again as the run starts.
   */
  private async handleAssignRight(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(orgAssignRightPayloadSchema, msg, 'org:error', this.deps);
    if (!parsed) return;
    let cannotAssign = false;
    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      cannotAssign = await cannotAssignPermissionSets({
        query: async (soql) => conn.query<Record<string, unknown>>(soql),
      });
    } catch (err: unknown) {
      this.deps.log(`[WARN] org:assign-right: not read: ${extractErrorMessage(err)}`);
    }
    const response = buildResponse(this.deps, msg, 'org:assign-right:response', {
      orgId: parsed.orgId,
      ...(cannotAssign ? { cannotAssign: true as const } : {}),
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  private handleOrgList(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    this.answerWithOrgs(msg);
  }

  /**
   * Answer with the registered orgs and the org chosen among them: a page
   * opened since takes the org chosen from here, and the first connected one
   * only when none was.
   */
  private answerWithOrgs(msg: InboundRequest): void {
    const response = buildResponse(this.deps, msg, 'org:list:response', {
      orgs: this.deps.orgManager.getAllOrgs(),
      selectedOrgId: this.deps.stateSync.getState?.().selectedOrgId ?? null,
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  private async handleOrgConnect(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(orgConnectPayloadSchema, msg, 'org:error', this.deps);
    if (!parsed) return;
    const payload: OrgConnectRequest['payload'] = parsed;

    switch (payload.authMethod) {
      case 'sfdx_import':
        await this.handleSfdxImport(msg, (parsed as { usernames?: unknown }).usernames);
        break;
      case 'usernamePassword':
        await this.handleUsernamePassword(msg, payload);
        break;
      case 'oauth_web':
        await this.handleOAuthWeb(msg, payload);
        break;
      case 'jwt':
        await this.handleJwt(msg);
        break;
      case 'oauth_device':
        await this.handleOAuthDevice(msg);
        break;
      default:
        sendNotification(
          this.deps,
          'warning',
          'Auth Method',
          `${payload.authMethod} is not yet supported.`,
          { code: 'ORG_SIGN_IN_FAILED' },
        );
        this.failConnect(msg, `${payload.authMethod} is not yet supported.`, 'UNSUPPORTED_AUTH');
        break;
    }

    this.syncOrgState();
  }

  /**
   * Terminate an `org:connect` round trip on the failure channel.
   *
   * Every branch of the connect flow has to answer the request the webview
   * correlated on. Without it the OrgManager mutation only ends on its own
   * 30 s timeout, and until then every auth button stays disabled — a toast
   * is not an answer, because `useMessageResponse` correlates on the request
   * id and ignores anything else.
   *
   * @param facts - What the page words the message by, when it is SandForge's own.
   */
  private failConnect(
    request: InboundRequest,
    message: string,
    code: string,
    facts: OrgFailureFacts = {},
  ): void {
    sendHandlerError(this.deps, 'org:connect', 'org:error', request, new Error(message), {
      code,
      retryable: false,
      extraPayload: { ...facts },
    });
  }

  /**
   * Tell the user the CLI is missing, and where to get it.
   *
   * A missing `sf` is the first-run blocker: two of the three working auth
   * methods go through it. The toast used to dismiss itself after five
   * seconds with an install URL nobody could click: it carries the link as an
   * action. A CLI that is there and slow is said so, with nothing to install.
   *
   * @param why - What the CLI was needed for, appended to the message.
   */
  private notifyCliMissing(why: string): void {
    if (this.deps.sfdxBridge.cliTimedOut()) {
      sendNotification(this.deps, 'error', 'Salesforce CLI', `${SF_CLI_TIMED_OUT_MESSAGE} ${why}`, {
        code: 'SF_CLI_TIMED_OUT',
      });
      return;
    }
    sendNotification(this.deps, 'error', 'Salesforce CLI', `${SF_CLI_MISSING_MESSAGE} ${why}`, {
      actions: [{ label: 'Install the CLI', command: 'sf-cli-install', url: SF_CLI_INSTALL_URL }],
      code: 'SF_CLI_NOT_FOUND',
    });
  }

  /** Terminate an `org:connect` round trip on the success channel. */
  private ackConnect(request: InboundRequest, orgId: string): void {
    const statusMsg = buildResponse(this.deps, request, 'org:statusChanged', {
      orgId,
      status: 'connected',
    });
    this.deps.broker.postToWebview(statusMsg);
    this.deps.log(`[TX] ${statusMsg.type} id=${statusMsg.id}`);
  }

  /**
   * Import orgs from the CLI: those of `usernames` when the page names them,
   * else every org it lists — but only while it holds one org or none.
   *
   * One click brought in every org of the CLI, production orgs included,
   * which the first view then called one by one. A CLI that holds more than
   * one org is answered instead with the list to choose from (`org:cli-orgs`,
   * read from its files: no process, no org called), and nothing is imported
   * until the page names the orgs ticked. Those are found with an `sf org
   * display` each, which calls that org and no other. One org named, as a
   * Reconnect names it, whose login the CLI can no longer renew is answered
   * under a code of its own (`CLI_LOGIN_ENDED`).
   */
  private async handleSfdxImport(msg: InboundRequest, usernames: unknown): Promise<void> {
    let chosen: string[] | undefined;
    if (usernames !== undefined) {
      const parsed = importUsernamesSchema.safeParse(usernames);
      if (!parsed.success) {
        this.failConnect(
          msg,
          `The orgs to import are not usernames: ${parsed.error.issues[0]?.message ?? 'invalid'}.`,
          'INVALID_PAYLOAD',
        );
        return;
      }
      chosen = parsed.data;
    }
    try {
      const onFile = await this.listCliOrgs().catch((): CliOrgOnFile[] => []);
      if (chosen === undefined && onFile.length > 1) {
        this.askWhichCliOrgs(msg, onFile);
        return;
      }

      if (!(await this.requireCli(msg, 'Importing orgs from the CLI needs it.'))) return;

      const unreadable: SfdxUnreadableOrg[] = [];
      const leftOut = (org: SfdxUnreadableOrg): void => {
        unreadable.push(namedFromFiles(org, onFile));
      };
      const results =
        chosen === undefined
          ? await this.deps.sfdxBridge.listOrgs(leftOut)
          : await this.deps.sfdxBridge.findOrgs(chosen, leftOut);
      if (results.length === 0 && unreadable.length > 0) {
        const { message, facts } = this.reportUnreadable(unreadable);
        // One org whose login ended is no failure of the import: the page opens
        // the browser sign-in on it and says why, where a red error named the
        // command to type.
        const ended = ({ said, reason }: SfdxUnreadableOrg): boolean =>
          said?.code === 'loginEnded' || cliLoginEnded(reason);
        if (chosen?.length === 1 && unreadable.every(ended)) {
          this.failConnect(msg, CLI_LOGIN_ENDED_MESSAGE, 'CLI_LOGIN_ENDED');
          return;
        }
        sendNotification(this.deps, 'error', 'Import Failed', message, {
          code: 'ORGS_NOT_IMPORTED',
          facts,
        });
        this.failConnect(msg, message, 'SFDX_IMPORT_FAILED', facts);
        return;
      }
      if (results.length === 0) {
        // Something to do before trying again, so the toast stays until it is
        // dismissed, and the banner that outlives it carries the same step: it
        // used to stop at "No connected orgs found in SF CLI.", then named a
        // terminal command. The page opens the browser sign-in on the code, and
        // the code words the toast in the panel's language.
        sendNotification(this.deps, 'info', 'Import', NO_CLI_ORGS_MESSAGE, {
          autoDismissMs: null,
          code: 'NO_CLI_ORGS',
        });
        this.failConnect(msg, NO_CLI_ORGS_MESSAGE, 'NO_CLI_ORGS');
        return;
      }

      const savedIds = await this.saveImported(results, onFile);
      if (savedIds.length > 1) this.selectOneToFill(msg, savedIds);

      this.answerWithOrgs(msg);

      sendNotification(
        this.deps,
        'success',
        'Import',
        `Imported ${results.length} org(s) from SF CLI.`,
        { code: 'ORGS_IMPORTED', params: { count: results.length } },
      );
      if (unreadable.length > 0) {
        // It stays up: it names orgs the user expected, and why they are missing.
        const { message, facts } = this.reportUnreadable(unreadable);
        sendNotification(this.deps, 'warning', 'Import', message, {
          code: 'ORGS_NOT_IMPORTED',
          facts,
          autoDismissMs: null,
        });
      }
      // The org:list:response above is not correlated to this request — the
      // mutation listens on org:statusChanged, so this is what ends it.
      this.ackConnect(msg, savedIds[0]);
    } catch (err: unknown) {
      const message = extractErrorMessage(err);
      this.deps.log(`[ERR] org:sfdx-import: ${message}`);
      const facts = orgFailureOf(err);
      sendNotification(this.deps, 'error', 'Import Failed', message, {
        code: 'ORG_IMPORT_FAILED',
        facts,
      });
      this.failConnect(msg, message, 'SFDX_IMPORT_FAILED', facts);
    }
  }

  /**
   * Select, when no org is, the first scratch org of an import of several
   * orgs, else its first Developer Edition that is no Dev Hub: what the
   * launcher, Home and the tour then offer to fill. With none selected they
   * led with Forge, and the empty org the import brought in was never offered
   * its fill. Nothing is selected over a choice already made, unless its org
   * was removed since, nor among sandboxes, production orgs and Dev Hubs alone.
   */
  private selectOneToFill(msg: InboundRequest, savedIds: readonly string[]): void {
    const chosen = this.deps.stateSync.getState?.().selectedOrgId;
    if (chosen && this.deps.orgManager.getOrg(chosen as UUID)) return;
    const saved = savedIds.flatMap((id) => this.deps.orgManager.getOrg(id as UUID) ?? []);
    const ownEmpty = (kind: SalesforceOrg['orgType']) => (org: SalesforceOrg) =>
      org.status === 'connected' && org.orgType === kind && org.devHub !== true;
    const toFill = saved.find(ownEmpty('Scratch')) ?? saved.find(ownEmpty('Developer'));
    if (!toFill) return;
    this.deps.onOrgSelected?.(toFill.id);
    const selectedMsg = buildResponse(this.deps, msg, 'org:selected', { orgId: toFill.id });
    this.deps.broker.postToWebview(selectedMsg);
    this.deps.log(`[TX] ${selectedMsg.type} id=${selectedMsg.id} after the import`);
  }

  /**
   * Answer an import the page named no org for, from a CLI that holds more
   * than one, with the orgs to choose from: nothing is imported.
   */
  private askWhichCliOrgs(msg: InboundRequest, onFile: readonly CliOrgOnFile[]): void {
    const held = registeredIn(this.deps.orgManager.getAllOrgs());
    const orgs: CliOrgChoice[] = onFile.map((org) => ({
      username: org.username,
      ...(org.alias !== undefined ? { alias: org.alias } : {}),
      host: org.host,
      presumed: org.presumed,
      registered: held(org),
    }));
    this.deps.log(
      `[INFO] org:import: the Salesforce CLI holds ${orgs.length} orgs; asked which to import`,
    );
    const response = buildResponse(this.deps, msg, 'org:cli-orgs', { orgs });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  /**
   * Import the org of one user of the CLI, and no other, for the launcher's
   * "New in your CLI" line, which only its click starts: found with an `sf
   * org display` of that user, saved as an import saves one, the panels told.
   *
   * The search is given {@link CLI_IMPORT_ONE_TIMEOUT_MS}: past it, the line
   * is told why and nothing is saved, whatever the search finds later. An org
   * left out is named as the CLI's files name it, as the page's import does.
   *
   * @returns The org as saved — typed by what it says it is — or why none was.
   */
  async importCliOrg(username: string): Promise<CliOrgImport> {
    const parsed = importUsernamesSchema.safeParse([username]);
    if (!parsed.success) return { error: `Not a username: "${username}".` };
    try {
      if (!(await this.deps.sfdxBridge.isCliAvailable())) {
        return this.deps.sfdxBridge.cliTimedOut()
          ? { error: SF_CLI_TIMED_OUT_MESSAGE, failure: { code: 'cliTimedOut' } }
          : { error: SF_CLI_MISSING_MESSAGE, failure: { code: 'cliMissing' } };
      }
      const onFile = await this.listCliOrgs().catch((): CliOrgOnFile[] => []);
      const unreadable: SfdxUnreadableOrg[] = [];
      const [found] = await withDeadline(
        this.deps.sfdxBridge.findOrgs(parsed.data, (org) => {
          unreadable.push(namedFromFiles(org, onFile));
        }),
        CLI_IMPORT_ONE_TIMEOUT_MS,
        CLI_IMPORT_ONE_LATE_MESSAGE,
      );
      if (!found) {
        if (unreadable.length === 0) return { error: 'The Salesforce CLI did not show this org.' };
        const { message, facts } = this.reportUnreadable(unreadable);
        return { error: message, ...facts };
      }
      const [savedId] = await this.saveImported([found]);
      this.syncOrgState();
      this.deps.log(`[INFO] org:import: ${orgDisplayName(found.org)} imported from the launcher`);
      return { org: this.deps.orgManager.getOrg(savedId as UUID) ?? found.org };
    } catch (err: unknown) {
      const message = extractErrorMessage(err);
      this.deps.log(`[ERR] org:import: ${message}`);
      return message === CLI_IMPORT_ONE_LATE_MESSAGE
        ? {
            error: message,
            failure: {
              code: 'importTimedOut',
              params: { seconds: CLI_IMPORT_ONE_TIMEOUT_MS / 1000 },
            },
          }
        : { error: message, ...orgFailureOf(err) };
    }
  }

  /**
   * Log each org an import left out because the CLI gave no access token for
   * it, and word them for the user.
   *
   * @returns Which orgs, why, and what brings each in: in English, and as the
   *   panel says it.
   */
  private reportUnreadable(unreadable: readonly SfdxUnreadableOrg[]): {
    message: string;
    facts: OrgFailureFacts;
  } {
    for (const org of unreadable) {
      this.deps.log(
        `[WARN] org:import: ${org.why === 'notConnected' ? 'not connected' : 'no access token for'} ` +
          `${org.alias ?? org.username}: ${org.reason}`,
      );
    }
    // What the user reads names an org by its alias, else its Organization
    // Id: never the username, which the log above alone keeps.
    const named = (orgs: readonly SfdxUnreadableOrg[]): string =>
      orgs.map((org) => `${orgDisplayName(org)} (${org.reason})`).join('; ');
    // Nor does a login bring back a scratch org that was deleted.
    const next = (org: SfdxUnreadableOrg): OrgLeftOutNext =>
      nextOf(org.reason, org.said, org.why === 'notConnected');
    const untrusted = unreadable.filter((org) => next(org) === 'trustCertificate');
    const others = unreadable.filter((org) => !untrusted.includes(org));
    const noToken = others.filter((org) => org.why !== 'notConnected');
    const left = others.filter((org) => org.why === 'notConnected');
    // A login goes through the network that failed: none is asked for.
    const noWay = left.filter((org) => networkFailed(org.reason, org.said));
    const gone = left.filter((org) => next(org) === 'createNew');
    const notConnected = left.filter((org) => !noWay.includes(org) && !gone.includes(org));
    const message = [
      ...(untrusted.length > 0
        ? [
            'A company proxy or an antivirus probably opens the connection to these orgs, so they ' +
              `were not imported: ${named(untrusted)}. ${TRUST_IT} Then import them again.`,
          ]
        : []),
      ...(noWay.length > 0
        ? [
            `The Salesforce CLI found no way to these orgs, so they were not imported: ` +
              `${named(noWay)}. Check the network of this machine, or the proxy HTTPS_PROXY ` +
              'names, then import them again.',
          ]
        : []),
      ...(gone.length > 0
        ? [
            `These scratch orgs are no longer there, so they were not imported: ${named(gone)}. ` +
              'Create a new one, then import it.',
          ]
        : []),
      ...(notConnected.length > 0
        ? [
            `The Salesforce CLI cannot reach these orgs, so they were not imported: ` +
              `${named(notConnected)}. Log in to each again with the CLI, or use Log in with ` +
              'your browser; a scratch org past its date is gone, create a new one.',
          ]
        : []),
      ...(noToken.length > 0
        ? [`No access token from the Salesforce CLI, so not imported: ${named(noToken)}`]
        : []),
    ].join(' ');
    const leftOut = [...untrusted, ...noWay, ...gone, ...notConnected, ...noToken].map((org) => ({
      org: orgDisplayName(org),
      reason: org.said ?? { text: org.reason },
      next: next(org),
    }));
    return { message, facts: { leftOut } };
  }

  /**
   * Say an org is connected, by the name SandForge calls it.
   *
   * @param title - The title of a panel that words the notification by no code.
   */
  private notifyConnected(title: string, org: SalesforceOrg): void {
    const name = orgDisplayName(org);
    sendNotification(this.deps, 'success', title, `${name} connected.`, {
      code: 'ORG_CONNECTED',
      params: { org: name },
    });
  }

  /**
   * Save the orgs the CLI listed, each under the entry it belongs to.
   *
   * An imported org's SandForge id is its org id, and a refresh gives a
   * sandbox a new one: imported again, a refreshed sandbox came in as a second
   * entry beside the one the user had set up, which still reached the same org
   * through the same username. When the refresh detector says an entry with
   * that username was refreshed into the org being imported, that entry is
   * updated instead, and its alias, colour, tags and everything kept under its
   * id stay. A username alone is not taken as proof: without the refresh on
   * record, the import is saved as it comes.
   *
   * An org the CLI typed as production for want of an edition is asked what
   * it is first ({@link typedImport}). The kind of each sandbox saved is read
   * afterwards ({@link readKindsOf}). One that `onFile`, the CLI's files,
   * says is a Dev Hub is saved marked as one ({@link markedDevHub}).
   *
   * @returns The id each listed org was saved under, in the CLI's order.
   */
  private async saveImported(
    results: SfdxImportResult[],
    onFile: readonly CliOrgOnFile[] = [],
  ): Promise<string[]> {
    const typed = await Promise.all(
      results.map(async (result) => markedDevHub(await this.typedImport(result), onFile)),
    );
    const savedIds: string[] = [];
    for (const { org, credentials } of typed) {
      const entry = this.refreshedEntryFor(org);
      if (entry) {
        this.deps.log(
          `[INFO] org:import: ${entry.alias} was refreshed into org ${org.orgId}; its entry is updated`,
        );
      }
      const target = entry ? { ...org, id: entry.id } : org;
      await this.deps.orgRegistry.saveOrg(target, credentials);
      savedIds.push(target.id);
    }
    this.readKindsOf(savedIds);
    return savedIds;
  }

  /**
   * `imported`, typed by the org itself when the CLI could not type it.
   *
   * The CLI types an org by the edition its auth file holds, which
   * `@salesforce/core` writes only once it has read the org's own record:
   * an older auth file holds none, and the org came in as a production org —
   * a Developer Edition org asked about before every write and refused every
   * cleanup — until it was reconnected. Such an org is asked here, through
   * the token the CLI gave, whether it is a sandbox and which edition it is
   * (`typeTarget`), and saved as what it says, its edition kept for the
   * registry. One that does not answer stays a production org, the safe
   * reading; every other org is saved as the CLI typed it.
   */
  private async typedImport(imported: SfdxImportResult): Promise<SfdxImportResult> {
    const { org, credentials } = imported;
    if (org.orgType !== 'Production' || (org.metadata.edition ?? '') !== '') return imported;
    const { accessToken, instanceUrl } = credentials;
    if (!accessToken || !instanceUrl) return imported;
    try {
      const said = await withDeadline(
        this.connectTo({ instanceUrl, accessToken, version: org.metadata.apiVersion }).then(
          (connection) => organizationRead(org.alias, () => typeTarget(connection)),
        ),
        TYPE_ON_IMPORT_TIMEOUT_MS,
        `the org did not answer within ${TYPE_ON_IMPORT_TIMEOUT_MS / 1000} s`,
      );
      const orgType = orgTypeOf({ isSandbox: said.sandbox, edition: said.edition });
      const { safetyTier, color } = orgRegistrationOf(orgType);
      if (orgType !== org.orgType) {
        this.deps.log(
          `[INFO] org:import: ${org.alias} says it is ${said.edition ?? (said.sandbox ? 'a sandbox' : 'no edition')}; typed ${orgType}`,
        );
      }
      return {
        credentials,
        org: {
          ...org,
          orgType,
          safetyTier,
          appearance: { ...org.appearance, color },
          metadata: { ...org.metadata, edition: said.edition ?? '' },
        },
      };
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] org:import: ${org.alias} gave no edition and could not be asked what it is ` +
          `(${extractErrorMessage(err)}): typed Production until it is reconnected`,
      );
      return imported;
    }
  }

  /** The registered entry an imported org is, after a refresh gave it a new org id. */
  private refreshedEntryFor(imported: SalesforceOrg): SalesforceOrg | undefined {
    const detector = this.deps.sandboxRefreshes;
    // An org already registered under its own id is updated there, as before.
    if (!detector || this.deps.orgManager.getOrg(imported.id)) return undefined;
    const username = imported.username.toLowerCase();
    return this.deps.orgManager
      .getAllOrgs()
      .find(
        (entry) =>
          entry.username.toLowerCase() === username &&
          detector.wasRefreshedTo(entry.id, imported.orgId),
      );
  }

  private async handleUsernamePassword(
    msg: InboundRequest,
    payload: OrgConnectRequest['payload'],
  ): Promise<void> {
    if (!payload.username || !payload.password) {
      sendNotification(this.deps, 'error', 'Auth', 'Username and password are required.', {
        code: 'ORG_SIGN_IN_FAILED',
      });
      this.failConnect(msg, 'Username and password are required.', 'MISSING_CREDENTIALS');
      return;
    }

    // The username, password and token go to whatever host this names, so it
    // is checked against the Salesforce login hosts and reduced to its origin.
    const loginUrl = this.resolveLoginUrl(msg, payload);
    if (!loginUrl) return;

    const authResult = await this.deps.authProvider.authenticate({
      method: 'usernamePassword',
      loginUrl,
      username: payload.username,
      password: payload.password,
      securityToken: payload.securityToken,
    });

    if (!authResult.success || !authResult.accessToken || !authResult.instanceUrl) {
      const failed = authResult.error ?? 'Authentication failed';
      const facts = orgFailureOf(authResult.cause);
      sendNotification(this.deps, 'error', 'Auth Failed', failed, {
        code: 'ORG_SIGN_IN_FAILED',
        facts,
      });
      this.failConnect(msg, failed, 'AUTH_FAILED', facts);
      return;
    }

    try {
      const { accessToken, instanceUrl } = authResult;
      const identity = await organizationRead(payload.alias ?? payload.username ?? 'The org', () =>
        this.deps.authProvider.validateConnection(accessToken, instanceUrl),
      );

      // Typed as an org imported from the CLI is (`orgTypeOf`): a Developer
      // Edition org, which says IsSandbox false, is no production org.
      const orgType = orgTypeOf({ isSandbox: identity.isSandbox, edition: identity.orgType });
      const { safetyTier, color } = orgRegistrationOf(orgType);
      const org: SalesforceOrg = {
        id: identity.orgId,
        alias: payload.alias ?? payload.username ?? identity.username,
        username: identity.username,
        // What names the org when it has no alias of its own, in place of
        // the username the alias then holds.
        ...(identity.orgName ? { organizationName: identity.orgName } : {}),
        instanceUrl: authResult.instanceUrl,
        orgId: identity.orgId,
        orgType,
        authMethod: 'usernamePassword',
        safetyTier,
        appearance: {
          color,
          icon: 'cloud',
          position: 0,
        },
        metadata: {
          apiVersion: SF_LIMITS.DEFAULT_API_VERSION,
          edition: identity.orgType,
        },
        status: 'connected',
        lastConnected: new Date().toISOString(),
        tags: [],
      };

      const connectionConfig = this.deps.authProvider.buildConnectionConfig(
        {
          method: 'usernamePassword',
          loginUrl,
          username: payload.username,
          password: payload.password,
          securityToken: payload.securityToken,
        },
        authResult,
      );

      await this.deps.orgRegistry.saveOrg(org, connectionConfig);
      this.readKindsOf([org.id]);

      const statusMsg = buildResponse(this.deps, msg, 'org:statusChanged', {
        orgId: org.id,
        status: 'connected',
      });
      this.deps.broker.postToWebview(statusMsg);
      this.deps.log(`[TX] ${statusMsg.type} id=${statusMsg.id}`);

      this.notifyConnected('Connected', org);
    } catch (err: unknown) {
      const untyped = err instanceof OrgUntypedError;
      const message = untyped
        ? `${err.message} The org was not added.`
        : `Auth succeeded but org validation failed: ${extractErrorMessage(err)}`;
      this.deps.log(`[ERR] org:username-password: ${message}`);
      const facts: OrgFailureFacts = {
        failure: untyped
          ? { code: 'recordRefused', params: { org: err.orgName }, reason: orgReasonOf(err.cause) }
          : { code: 'notAdded', reason: orgReasonOf(err) },
      };
      sendNotification(this.deps, 'error', 'Validation Failed', message, {
        code: 'ORG_UNREADABLE',
        facts,
      });
      this.failConnect(msg, message, untyped ? err.code : 'ORG_VALIDATION_FAILED', facts);
    }
  }

  /**
   * The login URL of a connect request, checked and reduced to its origin.
   *
   * Answers the request on `org:error` with `INVALID_LOGIN_URL` and returns
   * `undefined` when the URL is not an `https:` Salesforce login host with
   * nothing after it.
   */
  private resolveLoginUrl(
    msg: InboundRequest,
    payload: Pick<OrgConnectRequest['payload'], 'loginUrl'>,
  ): string | undefined {
    const loginUrl = payload.loginUrl ?? 'https://login.salesforce.com';
    const parsed = parseSalesforceLoginUrl(loginUrl);
    if (parsed.ok) return parsed.origin;
    const reason =
      parsed.reason === 'not-https'
        ? 'Login URL must use HTTPS.'
        : parsed.reason === 'not-salesforce'
          ? `Login URL must be a Salesforce login host (login.salesforce.com, test.salesforce.com or a My Domain): "${loginUrl}". For an org on another Salesforce cloud, log in with "sf org login web --instance-url <url>", then add it with Import from Salesforce CLI.`
          : parsed.reason === 'not-origin'
            ? `Login URL must name a host only, with no path, query or credentials: "${loginUrl}".`
            : `Invalid login URL: "${loginUrl}".`;
    sendNotification(this.deps, 'error', 'Auth', reason, { code: 'ORG_SIGN_IN_FAILED' });
    this.failConnect(msg, reason, 'INVALID_LOGIN_URL');
    return undefined;
  }

  private async handleOAuthWeb(
    msg: InboundRequest,
    payload: OrgConnectRequest['payload'],
  ): Promise<void> {
    // Checked before the CLI runs: the URL goes into an `sf org login web`
    // command line, which on Windows is a shell string.
    const loginUrl = this.resolveLoginUrl(msg, payload);
    if (!loginUrl) return;

    const controller = new AbortController();
    this.pendingSignIns.set(msg.id, controller);
    try {
      if (!(await this.requireCli(msg, 'OAuth web login runs through it.'))) return;

      const alias = payload.alias ?? '';
      const login = await this.deps.sfdxBridge.loginWeb(alias, loginUrl, controller.signal);
      // The org signed in to alone, as a JWT or device sign-in registers it.
      // Read back from `sf org list`, a browser sign-in called every org the
      // CLI holds — client and production orgs among them — and registered
      // each one.
      await this.importSignedInOrg(msg, login, 'OAuth', controller.signal);
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        this.deps.log(`[INFO] org:oauth-web cancelled id=${msg.id}`);
        this.failConnect(msg, 'Sign-in cancelled.', 'CANCELLED');
        return;
      }
      const message = extractErrorMessage(err);
      this.deps.log(`[ERR] org:oauth-web: ${message}`);
      const facts = orgFailureOf(err);
      sendNotification(this.deps, 'error', 'OAuth Failed', message, {
        code: 'ORG_SIGN_IN_FAILED',
        facts,
      });
      this.failConnect(msg, message, 'OAUTH_WEB_FAILED', facts);
    } finally {
      this.pendingSignIns.delete(msg.id);
    }
  }

  /**
   * Sign in with the JWT bearer flow, through `sf org login jwt`.
   *
   * The private key never passes through SandForge: the webview sends the
   * file's path, the path reaches the CLI as one argv entry, and the CLI reads
   * the key. Nothing here opens, copies, logs or stores the file.
   */
  private async handleJwt(msg: InboundRequest): Promise<void> {
    const input = validatePayload(orgJwtConnectPayloadSchema, msg, 'org:error', this.deps);
    if (!input) return;
    const loginUrl = this.resolveLoginUrl(msg, input);
    if (!loginUrl) return;

    try {
      if (!(await this.requireCli(msg, 'JWT sign-in runs through it.'))) return;
      const login = await this.deps.sfdxBridge.loginJwt({
        username: input.username,
        clientId: input.clientId,
        keyFile: input.jwtKeyFile,
        loginUrl,
        alias: input.alias || undefined,
      });
      await this.importSignedInOrg(msg, login, 'JWT');
    } catch (err: unknown) {
      const message = extractErrorMessage(err);
      this.deps.log(`[ERR] org:jwt: ${message}`);
      const facts = orgFailureOf(err);
      sendNotification(this.deps, 'error', 'JWT Sign-in Failed', message, {
        code: 'ORG_SIGN_IN_FAILED',
        facts,
      });
      this.failConnect(msg, message, 'JWT_LOGIN_FAILED', facts);
    }
  }

  /**
   * Sign in with the OAuth device flow: show a code, let the user approve it
   * in the browser, then hand the session to the CLI and import the org.
   *
   * The CLI has no device command left (see DeviceLogin), so the code is
   * asked for and the approval awaited here; `sf org login sfdx-url` then
   * takes the session, and from there the org is the CLI's like any other.
   * The wait ends when the code is approved, refused or expires — ten minutes
   * at most — or when `org:connect:cancel` names this request.
   */
  private async handleOAuthDevice(msg: InboundRequest): Promise<void> {
    const input = validatePayload(orgDeviceConnectPayloadSchema, msg, 'org:error', this.deps);
    if (!input) return;
    const loginUrl = this.resolveLoginUrl(msg, input);
    if (!loginUrl) return;

    const controller = new AbortController();
    this.pendingSignIns.set(msg.id, controller);
    try {
      // Checked before any code is issued: the approval is lost if the CLI
      // that has to keep the session turns out to be missing afterwards.
      if (!(await this.requireCli(msg, 'The device sign-in hands its session to it.'))) return;

      const authorization = await this.deviceLogin.authorize(
        loginUrl,
        input.clientId,
        controller.signal,
      );
      const codeMsg = buildResponse(this.deps, msg, 'org:device-code', {
        userCode: authorization.userCode,
        verificationUri: authorization.verificationUri,
        expiresAt: authorization.expiresAt,
      });
      this.deps.broker.postToWebview(codeMsg);
      this.deps.log(`[TX] ${codeMsg.type} id=${codeMsg.id}`);

      // The page shows the link as well, so a browser that did not open
      // costs the user one click, not the sign-in.
      const opened = await this.browser.open(authorization.verificationUri);
      if (opened.status === 'error') {
        this.deps.log(`[WARN] org:oauth-device: verification page not opened: ${opened.message}`);
      }

      const approval = await this.deviceLogin.awaitApproval(
        loginUrl,
        input.clientId,
        authorization,
        controller.signal,
      );
      // A cancel that lands after the approval still wins: nothing has been
      // handed to the CLI yet.
      if (controller.signal.aborted) throw new Error('Sign-in cancelled.');

      const login = await this.deps.sfdxBridge.loginWithRefreshToken({
        clientId: input.clientId,
        refreshToken: approval.refreshToken,
        instanceUrl: approval.instanceUrl,
        alias: input.alias || undefined,
      });
      await this.importSignedInOrg(msg, login, 'Device Sign-in', controller.signal);
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        this.deps.log(`[INFO] org:oauth-device cancelled id=${msg.id}`);
        this.failConnect(msg, 'Sign-in cancelled.', 'CANCELLED');
        return;
      }
      const message = extractErrorMessage(err);
      this.deps.log(`[ERR] org:oauth-device: ${message}`);
      const facts = orgFailureOf(err);
      sendNotification(this.deps, 'error', 'Device Sign-in Failed', message, {
        code: 'ORG_SIGN_IN_FAILED',
        facts,
      });
      this.failConnect(msg, message, 'OAUTH_DEVICE_FAILED', facts);
    } finally {
      this.pendingSignIns.delete(msg.id);
    }
  }

  /**
   * Stop the browser or device sign-in an `org:connect` request is waiting
   * on, and the `sf` it started. That request answers for itself, on
   * `org:error` with `CANCELLED`; one that has already finished is left as it
   * ended.
   */
  private handleConnectCancel(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(orgConnectCancelPayloadSchema, msg, 'org:error', this.deps);
    if (!parsed) return;
    this.pendingSignIns.get(parsed.requestId)?.abort();
  }

  /**
   * Stop every sign-in still waiting, and the `sf` each started, as the window
   * closes or reloads. The `sf` of a browser sign-in heads a process group of
   * its own, and its time limit is kept here: it outlived the window, holding
   * the port the sign-in waits on (1717), and the next one could not start.
   */
  stopSignIns(): void {
    for (const signIn of this.pendingSignIns.values()) signIn.abort();
  }

  /**
   * Whether the CLI answers. When it does not, says why — not found, with the
   * install link, or out of time — and answers the request.
   *
   * @param why - What the CLI is needed for, appended to the message.
   */
  private async requireCli(msg: InboundRequest, why: string): Promise<boolean> {
    if (await this.deps.sfdxBridge.isCliAvailable()) return true;
    this.notifyCliMissing(why);
    if (this.deps.sfdxBridge.cliTimedOut())
      this.failConnect(msg, SF_CLI_TIMED_OUT_MESSAGE, 'SF_CLI_TIMED_OUT');
    else this.failConnect(msg, SF_CLI_MISSING_MESSAGE, 'SF_CLI_NOT_FOUND');
    return false;
  }

  /**
   * Register the org a CLI sign-in just authorized, the way an SFDX import
   * registers it: read back from `sf org display`, which calls that org alone
   * where `sf org list` calls every org the CLI holds; typed and tiered from
   * what the org says it is; and left to the CLI to refresh, which is also
   * why it is recorded as an SFDX import, so Reconnect imports it again. Only
   * this org is saved; the other orgs the CLI holds wait for an import the
   * user asks for.
   *
   * @param via - The sign-in's name, for the success toast title.
   * @param signal - The cancel of a sign-in that can be: one that lands as the
   *   org is read still wins, and no org is added.
   */
  private async importSignedInOrg(
    msg: InboundRequest,
    login: CliLogin,
    via: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const stopIfCancelled = (): void => {
      if (signal?.aborted) throw new Error('Sign-in cancelled.');
    };
    stopIfCancelled();
    const imported = await this.deps.sfdxBridge.findOrg(login.username).catch((err: unknown) => {
      throw signedInNotAdded(extractErrorMessage(err), orgReasonOf(err));
    });
    stopIfCancelled();
    if (!imported) {
      throw signedInNotAdded(
        `Signed in as ${login.username}, but "sf org display" does not show that org as connected.`,
        { text: 'the CLI did not say it is connected', code: 'notSaidConnected' },
      );
    }
    // A sandbox signed into again after a refresh keeps its entry, as an
    // SFDX import of it does; a Dev Hub is marked from the file the sign-in
    // wrote.
    const onFile = await this.listCliOrgs().catch((): CliOrgOnFile[] => []);
    stopIfCancelled();
    const [savedId] = await this.saveImported([imported], onFile);
    this.notifyConnected(via, imported.org);
    this.ackConnect(msg, savedId ?? imported.org.id);
  }

  private async handleOrgDisconnect(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(orgDisconnectPayloadSchema, msg, 'org:error', this.deps);
    if (!parsed) return;
    const payload = parsed;

    // Drop the pooled entry FIRST: it caches the org's access token in memory
    // and `removeOrg` only clears the config store, the vault and OrgManager.
    // Without this the revoked org's token stayed live in the pool until the
    // extension host restarted, and any code path holding its UUID could still
    // build a working Connection from it. Done before the store removal so a
    // failing `removeOrg` cannot leave the credential behind either.
    getConnectionPool().remove(payload.orgId as UUID);

    try {
      await this.deps.orgRegistry.removeOrg(payload.orgId);
    } catch (err: unknown) {
      // Said with why, and the list given as it still is: the page had taken
      // the org's card off with the click.
      sendHandlerError(this.deps, 'org:disconnect', 'org:error', msg, err, {
        code: 'ORG_DISCONNECT_FAILED',
        retryable: true,
      });
      this.syncOrgState();
      return;
    }

    const statusMsg = buildResponse(this.deps, msg, 'org:statusChanged', {
      orgId: payload.orgId,
      status: 'disconnected',
    });
    this.deps.broker.postToWebview(statusMsg);
    this.deps.log(`[TX] ${statusMsg.type} id=${statusMsg.id}`);

    this.syncOrgState();
  }

  /**
   * Select the active org from a panel org picker. Replays the same contract
   * as the sidebar's raw `sidebar:selectOrg` path: the late-injected callback
   * updates the status bar, and `org:selected` is broadcast so every webview
   * (sidebar included) syncs its store.
   */
  private handleOrgSelect(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(orgSelectPayloadSchema, msg, 'org:error', this.deps);
    if (!parsed) return;
    const { orgId } = parsed;

    if (!this.deps.orgManager.getOrg(orgId as UUID)) {
      sendNotification(this.deps, 'warning', 'Orgs', `Unknown org: ${orgId}`, {
        code: 'ORG_UNKNOWN',
      });
      return;
    }

    this.deps.onOrgSelected?.(orgId);

    const selectedMsg = buildResponse(this.deps, msg, 'org:selected', { orgId });
    this.deps.broker.postToWebview(selectedMsg);
    this.deps.log(`[TX] ${selectedMsg.type} id=${selectedMsg.id}`);
  }

  /**
   * Save the alias, colour and tags typed in the org edit dialog, and the
   * Staging mark of a sandbox: Production Guard takes a sandbox so marked for
   * a staging org, and asks before every delete there.
   *
   * The dialog used to change only the panel's own copy of the org: the next
   * org list from the host put the old values back, and a reload lost them.
   * Everything else on the org — its type, safety tier and credentials — stays
   * as the host last saved it. The reply is the saved list, correlated to the
   * request, so the page shows what the registry now holds.
   */
  private handleOrgUpdate(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(orgUpdatePayloadSchema, msg, 'org:error', this.deps);
    if (!parsed) return;

    const org = this.deps.orgManager.getOrg(parsed.orgId as UUID);
    if (!org) {
      sendHandlerError(
        this.deps,
        'org:update',
        'org:error',
        msg,
        new Error(`Unknown org: ${parsed.orgId}`),
        { code: 'ORG_NOT_FOUND', retryable: false },
      );
      return;
    }

    try {
      this.deps.orgRegistry.updateOrgMetadata({
        ...org,
        alias: parsed.alias,
        appearance: { ...org.appearance, color: parsed.color },
        tags: parsed.tags,
        ...(parsed.staging !== undefined ? { staging: parsed.staging } : {}),
      });
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'org:update', 'org:error', msg, err, {
        code: 'ORG_UPDATE_FAILED',
        retryable: true,
      });
      return;
    }

    this.answerWithOrgs(msg);

    this.syncOrgState();
  }

  /**
   * Open an org in the system browser, from its card.
   *
   * The command `sandforge.openOrgInBrowser` did this from the sidebar and the
   * Command Palette only; the Organizations page, where each org has a card,
   * had no way to. The page names the org and nothing else: the address is
   * the org's stored instance URL, bare, behind the same HTTPS gate as the
   * command's. A frontdoor URL would carry the session token into the
   * browser's history; the bare URL lets the browser's own Salesforce session
   * sign the user in, or the login page ask. Refusals leave on `org:error`
   * with a code; the response carries what the browser did.
   */
  private async handleOpenInBrowser(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(orgOpenInBrowserPayloadSchema, msg, 'org:error', this.deps);
    if (!parsed) return;

    const org = this.deps.orgManager.getOrg(parsed.orgId as UUID);
    if (!org) {
      sendHandlerError(
        this.deps,
        'org:open-in-browser',
        'org:error',
        msg,
        new Error(`No registered org has the id "${parsed.orgId}".`),
        { code: 'ORG_NOT_FOUND', retryable: false },
      );
      return;
    }

    const target = parseHttpsUrl(org.instanceUrl);
    if (!target.ok) {
      const why =
        target.reason === 'not-https'
          ? `its instance URL must use HTTPS, got "${target.protocol}"`
          : 'its instance URL is not a valid URL';
      sendHandlerError(
        this.deps,
        'org:open-in-browser',
        'org:error',
        msg,
        new Error(`Cannot open "${orgDisplayName(org)}": ${why}.`),
        { code: 'INVALID_INSTANCE_URL', retryable: false },
      );
      return;
    }

    // The URL that passed the gate, as parsed, not the stored string.
    const outcome = await this.browser.open(target.url.toString());
    if (outcome.status === 'error') {
      this.deps.log(`[WARN] org:open-in-browser: not opened: ${outcome.message}`);
    }
    const response = buildResponse(this.deps, msg, 'org:open-in-browser:response', outcome);
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} status=${outcome.status}`);
  }

  private syncOrgState(): void {
    const orgs = this.deps.orgManager.getAllOrgs();
    this.deps.stateSync.updateState({
      orgs: orgs as unknown as Record<string, unknown>[],
    });
  }
}
