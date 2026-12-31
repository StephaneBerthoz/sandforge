import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Plug,
  Download,
  Globe,
  Smartphone,
  Key,
  UserCircle,
  Loader2,
  X,
  ChevronDown,
  CheckCircle,
} from 'lucide-react';
import type {
  SalesforceOrg,
  AuthMethod,
  BackupDeleteResult,
  BaseMessage,
  CheckpointDeleteResponse,
  CliOrgChoice,
  OrgDeviceCode,
  OrgFailureFacts,
} from '@sandforge/shared';
import {
  SF_DEVICE_CODE_LIFETIME_MS,
  bannerHintOf,
  holdsProductionCopy,
  parseSalesforceLoginUrl,
  orgDisplayName,
} from '@sandforge/shared';
import type { SalesforceLoginUrlParse } from '@sandforge/shared';
import { cn } from '../../theme';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useLatestRef } from '../../hooks/useLatestRef';
import { useMessageListener } from '../../hooks/useMessageBus';
import { REQUEST_TIMED_OUT } from '../../hooks/useMessageResponse';
import { actStarted, useOutcomeFocus, useWorkFocus } from '../../hooks/useOutcomeFocus';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Select } from '../../components/ui/Select';
import { EmptyState } from '../../components/ui/EmptyState';
import { FreeDeveloperEditionLink } from '../../components/org/FreeDeveloperEditionLink';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { OrgCard } from './OrgCard';
import { OrgEditDialog } from './OrgEditDialog';
import type { OrgEditPayload } from './OrgEditDialog';
import { DeviceCodePanel } from './DeviceCodePanel';
import { BrowserInstead } from './BrowserInstead';
import { BrowserSignInWait } from './BrowserSignInWait';
import { BrowserLoginChoice, LOGIN_PRODUCTION, LOGIN_SANDBOX } from './BrowserLoginChoice';
import { CliStatusNotice } from './CliStatusNotice';
import { useCliStatus } from './useCliStatus';
import {
  BACKUPS_STAY,
  DisconnectBackups,
  DisconnectCheckpoints,
  useKeptListing,
} from './DisconnectBackups';
import { orgFailureWords, saysHowToReachSalesforce } from '../../utils/orgFailure';
import { orgToFill } from '../../utils/orgToFill';
import { FillOrgChoice, useFillChoice } from '../../components/org/FillOrgChoice';
import { scratchExpiredOn } from '../../utils/orgFormatters';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { fillIntentOf } from '../../navigation/heroFor';
import { ErrorExplanation } from '../../components/ui/ErrorExplanation';
import { ConnectionHelp } from '../../components/ui/runReportParts';
import { useRecoveryLeads } from '../Home/useRecoveryLeads';
import { CliOrgPicker, cliOrgChoicesOf } from '../../components/org/CliOrgPicker';
import { useRefusalText } from '../../hooks/useRefusalText';
import { withColon } from '../../i18n/typography';

/** What the inline connect form submits for a new org. */
interface ConnectOrgPayload {
  alias: string;
  authMethod: AuthMethod;
  loginUrl: string;
  username?: string;
  password?: string;
  securityToken?: string;
  /** JWT and device flow: the consumer key of the user's own app. */
  clientId?: string;
  /** JWT: the private key file's path, which the host hands to the CLI unopened. */
  jwtKeyFile?: string;
  /** An import from the CLI: the users whose orgs were ticked, and no other. */
  usernames?: string[];
}

/**
 * How long the page waits on a device sign-in: the code's ten minutes, plus
 * what the host may spend around them, each step bounded there — the CLI
 * check and the code request before, and after an approval given at the last
 * moment, the last poll, the hand-off to the CLI and the import (under three
 * minutes in all).
 */
const DEVICE_SIGN_IN_TIMEOUT_MS = SF_DEVICE_CODE_LIFETIME_MS + 240_000;

/** The device code a host message carries, or null when it carries none that can be shown. */
function readDeviceCode(payload: unknown): OrgDeviceCode | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { userCode, verificationUri, expiresAt } = payload as Record<string, unknown>;
  if (typeof userCode !== 'string' || userCode.length === 0) return null;
  if (typeof verificationUri !== 'string' || typeof expiresAt !== 'number') return null;
  return { userCode, verificationUri, expiresAt };
}

/** What the CLI did, by the code of the connection it stopped. */
const CLI_REFUSALS: Readonly<Record<string, 'missing' | 'timedOut' | undefined>> = {
  SF_CLI_NOT_FOUND: 'missing',
  SF_CLI_TIMED_OUT: 'timedOut',
};

/** Payload shape returned by org:list:response. */
interface OrgListPayload {
  orgs: SalesforceOrg[];
}

/** Payload shape returned by org:statusChanged. */
interface OrgStatusPayload {
  orgId: string;
  status: string;
}

/** What the host answers to `org:open-in-browser`: what the browser did. */
type OrgOpenOutcome = { status: 'opened' } | { status: 'error'; message: string };

/** The Login URL choice under which the page asks for a My Domain URL. */
const LOGIN_CUSTOM = 'custom';

/**
 * The alias a browser sign-in gives an org back, or none. An org renamed here
 * with a space, or going by its username, has no alias the CLI takes: it
 * refused the sign-in for it, before the browser opened.
 */
function cliAliasOf(org: Pick<SalesforceOrg, 'alias'>): string {
  return /^[\w.-]+$/.test(org.alias) ? org.alias : '';
}

/**
 * Where an org's Reconnect signs in: at the org's own URL. Going by its type
 * alone sent it to login.salesforce.com or test.salesforce.com, which an org
 * that blocks both refuses, until its My Domain was typed again. An org on an
 * old instance name has no My Domain to go back to: the shared check refuses
 * that URL, and its type still names the host that serves it.
 */
function reconnectLogin(org: Pick<SalesforceOrg, 'instanceUrl' | 'orgType'>): {
  choice: string;
  myDomain: string;
} {
  const own = parseSalesforceLoginUrl(org.instanceUrl);
  if (!own.ok) {
    const sandbox = org.orgType === 'Sandbox' || org.orgType === 'Scratch';
    return { choice: sandbox ? LOGIN_SANDBOX : LOGIN_PRODUCTION, myDomain: '' };
  }
  return own.origin === LOGIN_PRODUCTION || own.origin === LOGIN_SANDBOX
    ? { choice: own.origin, myDomain: '' }
    : { choice: LOGIN_CUSTOM, myDomain: own.origin };
}

/** Why the page refuses a typed login URL, by the reason the shared check gives. */
const LOGIN_URL_REFUSALS: Record<
  Extract<SalesforceLoginUrlParse, { ok: false }>['reason'],
  string
> = {
  invalid: 'auth.loginUrlRefused.invalid',
  'not-https': 'auth.loginUrlRefused.notHttps',
  'not-origin': 'auth.loginUrlRefused.notOrigin',
  'not-salesforce': 'auth.loginUrlRefused.notSalesforce',
};

/**
 * Above this many orgs the list gets a filter box. Below it every card is
 * on screen at once and a search field would only add noise.
 */
const SEARCH_THRESHOLD = 5;

/** Auth method card definition. */
interface AuthMethodCard {
  method: AuthMethod;
  icon: React.ReactNode;
  labelKey: string;
  descKey: string;
  needsForm: boolean;
  /**
   * Behind "More methods": JWT and the device flow need a connected app of the
   * user's own, and sat at the weight of the two that need nothing, as did
   * Username / Password, where Help names two ways to connect.
   */
  more?: boolean;
}

/** Available auth methods shown in the banner. */
const AUTH_METHODS: AuthMethodCard[] = [
  {
    method: 'sfdx_import',
    icon: <Download className="w-4 h-4" />,
    labelKey: 'auth.sfdxImport',
    descKey: 'auth.sfdxImportDesc',
    needsForm: false,
  },
  {
    method: 'oauth_web',
    icon: <Globe className="w-4 h-4" />,
    labelKey: 'auth.oauthWeb',
    descKey: 'auth.oauthWebDesc',
    needsForm: true,
  },
  {
    method: 'usernamePassword',
    icon: <UserCircle className="w-4 h-4" />,
    labelKey: 'auth.usernamePassword',
    descKey: 'auth.usernamePasswordDesc',
    needsForm: true,
    more: true,
  },
  {
    method: 'jwt',
    icon: <Key className="w-4 h-4" />,
    labelKey: 'auth.jwt',
    descKey: 'auth.jwtDesc',
    needsForm: true,
    more: true,
  },
  {
    method: 'oauth_device',
    icon: <Smartphone className="w-4 h-4" />,
    labelKey: 'auth.oauthDevice',
    descKey: 'auth.oauthDeviceDesc',
    needsForm: true,
    more: true,
  },
];

/** Production first: it is where a mistake costs most, so it is never below the fold. */
const ORG_TYPE_RANK: Record<SalesforceOrg['orgType'], number> = {
  Production: 0,
  Sandbox: 1,
  Developer: 2,
  Scratch: 3,
};

/** Within one type, usable orgs before those that need a reconnect. */
const ORG_STATUS_RANK: Record<SalesforceOrg['status'], number> = {
  connected: 0,
  refreshing: 1,
  expired: 2,
  error: 3,
};

/** Display order of the org list: type, then status, then alias. */
function compareOrgs(a: SalesforceOrg, b: SalesforceOrg): number {
  return (
    (ORG_TYPE_RANK[a.orgType] ?? 9) - (ORG_TYPE_RANK[b.orgType] ?? 9) ||
    (ORG_STATUS_RANK[a.status] ?? 9) - (ORG_STATUS_RANK[b.status] ?? 9) ||
    a.alias.localeCompare(b.alias)
  );
}

/** Props for ConnectedNextStep. */
interface ConnectedNextStepProps {
  /** The org the connection brought in (an import's first). */
  justConnectedId: string;
  onDismiss: () => void;
  /** Opens Back into service on an org, selected first. */
  onBringBack: (org: SalesforceOrg) => void;
}

/**
 * What to do with the org just connected: fill it with demo data, or clone a
 * record into it from another org. Shown after the page's first connection.
 * After an import of several orgs, the fill is of the one the import selected,
 * which the launcher leads with too, unless another is chosen above the
 * buttons. A Dev Hub, which holds the developer's own work, is never offered
 * one, alone or not.
 * A copy of production — a Partial Copy, a Full sandbox, one marked Staging —
 * is brought back into service instead, which masks it: its kind is read
 * after the connection, and the card changes its offer when it comes in.
 */
const ConnectedNextStep: React.FC<ConnectedNextStepProps> = ({
  justConnectedId,
  onDismiss,
  onBringBack,
}) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const navigate = useAppStore((s) => s.navigate);
  const connected = orgs.filter((org) => org.status === 'connected');
  const just: SalesforceOrg | undefined =
    connected.find((org) => org.id === justConnectedId) ?? connected[0];
  const copy = holdsProductionCopy(just);
  // The org selected when it is one to fill, else the one just connected, else
  // another of the import's.
  const selected = connected.find((org) => org.id === selectedOrgId && org.devHub !== true);
  const toFill =
    just === undefined || copy
      ? undefined
      : orgToFill([just, ...connected.filter((org) => org !== just)], selected?.id);
  const choice = useFillChoice(connected, toFill?.devHub === true ? undefined : toFill);
  if (!just) return null;
  const fill = choice.target;
  const name = (org: SalesforceOrg): string => orgDisplayName(org);

  return (
    <section
      className="rounded-lg border border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-3 flex flex-col gap-2"
      aria-labelledby="org-connected-next-title"
      data-testid="org-connected-next"
    >
      <div className="flex items-start gap-2">
        <CheckCircle className="w-4 h-4 text-status-success shrink-0 mt-0.5" aria-hidden="true" />
        <h2
          id="org-connected-next-title"
          className="flex-1 text-sm font-semibold text-text-primary"
        >
          {connected.length > 1
            ? t('org.connectedNext.titleMany', { count: connected.length })
            : t('org.connectedNext.title', { alias: name(just) })}
        </h2>
        <button
          type="button"
          className="text-text-secondary hover:text-text-primary transition-colors"
          onClick={onDismiss}
          aria-label={t('common.close')}
          data-testid="org-connected-next-dismiss"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      {fill && <FillOrgChoice choice={choice} />}
      <div className="flex flex-wrap gap-2">
        {copy && (
          <Button onClick={() => onBringBack(just)} data-testid="org-connected-next-bring-back">
            {t('org.connectedNext.bringBack', { alias: name(just) })}
          </Button>
        )}
        {fill && (
          <Button
            onClick={() => navigate('seed', fillIntentOf(fill.id))}
            data-testid="org-connected-next-fill"
          >
            {t('org.connectedNext.fill', { alias: name(fill) })}
          </Button>
        )}
        <Button
          variant={fill || copy ? 'secondary' : 'primary'}
          onClick={() => navigate('forge')}
          data-testid="org-connected-next-clone"
        >
          {t('org.connectedNext.clone')}
        </Button>
      </div>
    </section>
  );
};

/** OrgManager page — list, connect, edit, disconnect orgs. */
export const OrgManagerPage: React.FC = () => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const connectedOrgs = orgs.filter((o) => o.status === 'connected');
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  // Selection propagates: local store for this panel + `org:select` through
  // the broker so the extension updates the status bar and broadcasts
  // `org:selected` to the sidebar and every other panel.
  const selectOrgLocal = useOrgStore((s) => s.selectOrg);
  const selectOrg = useCallback(
    (id: string | null) => {
      selectOrgLocal(id);
      if (id) sendBridgeMessage('org:select', { orgId: id });
    },
    [selectOrgLocal],
  );
  const removeOrg = useOrgStore((s) => s.removeOrg);
  const navigate = useAppStore((s) => s.navigate);

  /**
   * The sandboxes whose refresh SandForge noticed and whose recovery is not
   * finished, asked of the extension as Home asks: their cards offer Bring
   * back into service, which opens that page on them, selected first.
   */
  const recovery = useRecoveryLeads(orgs);
  const refreshedIds = new Set(recovery.afterRefresh.map((lead) => lead.orgId));
  const handleBringBack = useCallback(
    (org: SalesforceOrg) => {
      if (org.id !== useOrgStore.getState().selectedOrgId) selectOrg(org.id);
      navigate('recovery');
    },
    [navigate, selectOrg],
  );

  const [activeMethod, setActiveMethod] = useState<AuthMethod | null>(null);
  /** Whether JWT and the device flow are shown, folded under "More methods" until asked for. */
  const [moreMethodsOpen, setMoreMethodsOpen] = useState(false);
  /**
   * The org the first connection of this page brought in, for the card that
   * says what to do with it; null once dismissed or before. The form used to
   * collapse on success, and that was all: a list of one card, no next step.
   */
  const [justConnectedId, setJustConnectedId] = useState<string | null>(null);
  /** Whether no org was connected when the attempt under way started. */
  const firstConnectRef = useRef(false);
  const [search, setSearch] = useState('');
  const [editingOrg, setEditingOrg] = useState<SalesforceOrg | null>(null);
  const [orgPendingDisconnect, setOrgPendingDisconnect] = useState<SalesforceOrg | null>(null);
  /** Whether the org's backups on this machine go with it: asked in the dialog, off by default. */
  const [backupsWithOrg, setBackupsWithOrg] = useState(BACKUPS_STAY);
  /** The org's checkpoints on this machine that go with it: asked in the dialog, none by default. */
  const [checkpointsWithOrg, setCheckpointsWithOrg] = useState<string[]>([]);
  /** The number of the disconnection asked now: what its lists report is read against it. */
  const [disconnectAsked, setDisconnectAsked] = useState(0);
  /**
   * The orgs of the CLI to tick before an import, as the host listed them in
   * answer to one that named none; null when no list is open.
   */
  const [cliChoice, setCliChoice] = useState<CliOrgChoice[] | null>(null);
  /** The CLI import button: the focus goes back to it when the list is cancelled. */
  const importButtonRef = useRef<HTMLButtonElement>(null);

  // Inline form state
  const [alias, setAlias] = useState('');
  /**
   * The Login URL choice: one of the two Salesforce login hosts, or a My
   * Domain typed in. The page offered the two hosts alone, so an org that
   * blocks both and wants its My Domain could not be connected from it, by
   * any of the four methods the field serves, though the host accepts one.
   * Null until one is picked: the browser sign-in then asks which, and the
   * other methods show production in their list.
   */
  const [loginChoice, setLoginChoice] = useState<string | null>(null);
  /** The login page the browser was last opened on, from one of its two buttons. */
  const [webStarted, setWebStarted] = useState<string | null>(null);
  const [customLoginUrl, setCustomLoginUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [securityToken, setSecurityToken] = useState('');
  const [clientId, setClientId] = useState('');
  const [jwtKeyFile, setJwtKeyFile] = useState('');
  // The code of a device sign-in, kept with the request it answers so a code
  // from an earlier attempt is never shown for the current one.
  const [deviceCode, setDeviceCode] = useState<{ requestId: string; code: OrgDeviceCode } | null>(
    null,
  );
  const submitRef = useRef<HTMLButtonElement>(null);
  const myDomainRef = useRef<HTMLInputElement>(null);
  /** What takes the focus once the form has changed: what was clicked may be gone, or far below. */
  const focusNext = useRef<React.RefObject<HTMLElement | null> | null>(null);
  useEffect(() => {
    focusNext.current?.current?.focus();
    focusNext.current = null;
  }, [activeMethod, loginChoice]);

  const loginUrlOptions = [
    { value: LOGIN_PRODUCTION, label: t('auth.loginProduction') },
    { value: LOGIN_SANDBOX, label: t('auth.loginSandbox') },
    { value: LOGIN_CUSTOM, label: t('auth.loginCustom') },
  ];
  // A My Domain is checked as it is typed, by the rule the host applies again
  // before anything leaves it, and sent as the origin that rule keeps.
  const customLogin =
    loginChoice === LOGIN_CUSTOM ? parseSalesforceLoginUrl(customLoginUrl.trim()) : null;
  const pickedLogin = loginChoice ?? LOGIN_PRODUCTION;
  const loginUrl = customLogin ? (customLogin.ok ? customLogin.origin : '') : pickedLogin;
  const customLoginError =
    customLogin && !customLogin.ok && customLoginUrl.trim().length > 0
      ? t(LOGIN_URL_REFUSALS[customLogin.reason])
      : undefined;

  // Fetch org list on mount via bridge
  const orgListQuery = useBridgeQuery<OrgListPayload>('org:list');

  useEffect(() => {
    if (orgListQuery.data) {
      useOrgStore.getState().setOrgs(orgListQuery.data.orgs);
    }
  }, [orgListQuery.data]);
  const orgsListed = Boolean(orgListQuery.data);

  const connectMutation = useBridgeMutation<OrgStatusPayload>('org:connect', {
    responseType: 'org:statusChanged',
    // `oauth_web` shells out to `sf org login web`, which SfdxBridge allows
    // 120 s for the browser round trip. The 30 s default expired while the
    // user was still logging in: the form collapsed mid-login and the typed
    // credentials were wiped.
    timeoutMs: 180_000,
  });

  // A device sign-in waits for the user to approve a code in the browser, for
  // up to ten minutes: far past what any other method may take before the
  // page should call it lost, so it runs on a request of its own.
  const deviceMutation = useBridgeMutation<OrgStatusPayload>('org:connect', {
    responseType: 'org:statusChanged',
    timeoutMs: DEVICE_SIGN_IN_TIMEOUT_MS,
  });

  const disconnectMutation = useBridgeMutation<OrgStatusPayload>('org:disconnect', {
    responseType: 'org:statusChanged',
  });
  // What a disconnection deletes from this machine with the org: no page
  // lists it once the org is gone, so what stays is said here.
  const backupsDeletion = useBridgeMutation<BackupDeleteResult['payload']>('backup:delete', {
    responseType: 'backup:delete:result',
    errorType: 'dataops:error',
  });
  const checkpointsDeletion =
    useBridgeMutation<CheckpointDeleteResponse['payload']>('checkpoint:delete');
  /** The org last disconnected, by the name its card had. */
  const [disconnectedAlias, setDisconnectedAlias] = useState('');

  // The host saves an edit to the org registry and answers with the saved
  // list. The card changes only then: an edit applied to this panel's copy
  // alone was put back by the next org list and lost on reload.
  const updateMutation = useBridgeMutation<OrgListPayload>('org:update', {
    responseType: 'org:list:response',
  });

  useEffect(() => {
    if (updateMutation.data) {
      useOrgStore.getState().setOrgs(updateMutation.data.orgs);
    }
  }, [updateMutation.data]);

  // VS Code may ask before opening an external site, and the host answers
  // once the user has decided: the 30 s default would call a page that did
  // open a failure.
  const openMutation = useBridgeMutation<OrgOpenOutcome>('org:open-in-browser', {
    timeoutMs: 300_000,
  });
  const [openingOrg, setOpeningOrg] = useState<SalesforceOrg | null>(null);

  const isConnecting = connectMutation.loading || deviceMutation.loading;
  // A connection the CLI did not answer for: the notice on the CLI says it,
  // with what to do, in place of a red error above it.
  const cliRefusal = CLI_REFUSALS[connectMutation.errorCode ?? deviceMutation.errorCode ?? ''];
  // Whether the CLI answers, asked as the page opens: two of the ways to
  // connect run on it, and its absence was found only after a click.
  const cli = useCliStatus(cliRefusal !== undefined, () => {
    if (cliRefusal === undefined) return;
    connectMutation.reset();
    deviceMutation.reset();
  });
  const cliTrouble = cliRefusal ?? (cli.state === 'found' ? undefined : cli.state);
  const cliHoldsNoOrg = cli.state === 'found' && cli.orgCount === 0;
  const connectError =
    cliRefusal === undefined ? (connectMutation.error ?? deviceMutation.error) : null;
  const connectErrorCode = connectMutation.error
    ? connectMutation.errorCode
    : deviceMutation.errorCode;
  // The host's message stays what the hint and the report read their signs in.
  const connectFacts: OrgFailureFacts =
    (connectMutation.error ? connectMutation : deviceMutation).errorPayload ?? {};
  const connectErrorSaid = orgFailureWords(connectFacts, t) ?? connectError;
  /** The way in last tried: a report of its failure names its button. */
  const [triedMethod, setTriedMethod] = useState<AuthMethod | null>(null);
  const passwordFailed = Boolean(connectError) && triedMethod === 'usernamePassword';
  const readHint = connectError ? bannerHintOf(connectError, connectErrorCode) : null;
  // The catalogue reads this code as an operation an object refuses: of a
  // login, it would send the person looking for an object. One of a call that
  // did not reach Salesforce ends on what to do already.
  const connectHint =
    (passwordFailed && readHint?.code === 'INVALID_OPERATION') ||
    saysHowToReachSalesforce(connectFacts)
      ? null
      : readHint;
  /** The org whose Reconnect asked the CLI for it again, last. */
  const [reconnecting, setReconnecting] = useState<SalesforceOrg | null>(null);

  const connectMutate = connectMutation.mutate;
  const connectReset = connectMutation.reset;
  const deviceMutate = deviceMutation.mutate;
  const deviceReset = deviceMutation.reset;
  const deviceLoading = deviceMutation.loading;
  const deviceRequestId = deviceMutation.requestId;

  /**
   * End the device sign-in on this page: the host is told to stop waiting
   * when one is still in flight, and the request's state is cleared either way.
   */
  const stopDeviceSignIn = useCallback(() => {
    if (deviceLoading && deviceRequestId) {
      sendBridgeMessage('org:connect:cancel', { requestId: deviceRequestId });
    }
    deviceReset();
    setDeviceCode(null);
  }, [deviceLoading, deviceRequestId, deviceReset]);

  const connectLoading = connectMutation.loading;
  const prevConnecting = useRef(connectLoading);
  /** Whether the browser sign-in is waiting for its page to be filled in. */
  const browserWaiting = connectLoading && triedMethod === 'oauth_web';
  const connectRequestId = connectMutation.requestId;
  /**
   * Stop a browser sign-in: the host ends the `sf` that waits for it, which
   * frees its port, and the form is there again to start another.
   */
  const stopBrowserSignIn = useCallback(() => {
    if (connectRequestId) sendBridgeMessage('org:connect:cancel', { requestId: connectRequestId });
    // It ends without an error, which is how a connection that worked ends.
    prevConnecting.current = false;
    connectReset();
  }, [connectRequestId, connectReset]);

  const handleConnect = useCallback(
    (payload: ConnectOrgPayload) => {
      const message = {
        orgId: '',
        authMethod: payload.authMethod,
        alias: payload.alias,
        loginUrl: payload.loginUrl,
        username: payload.username,
        password: payload.password,
        securityToken: payload.securityToken,
        clientId: payload.clientId,
        jwtKeyFile: payload.jwtKeyFile,
        ...(payload.usernames !== undefined ? { usernames: payload.usernames } : {}),
      };
      // Import turns off while the CLI answers, and a list's Import goes with it.
      if (payload.authMethod === 'sfdx_import') actStarted();
      // A list to choose from is let go once anything else starts.
      setCliChoice(null);
      firstConnectRef.current = useOrgStore
        .getState()
        .orgs.every((org) => org.status !== 'connected');
      setJustConnectedId(null);
      setTriedMethod(payload.authMethod);
      setReconnecting(null);
      // The request that is not starting is cleared, so an earlier failure of
      // one method never sits in the banner above an attempt with the other —
      // and a sign-in still waiting (the empty state and Reconnect can start
      // an import meanwhile) is stopped rather than left to finish unseen: a
      // browser one would keep its `sf` waiting, and the port the next needs.
      if (browserWaiting) stopBrowserSignIn();
      if (payload.authMethod === 'oauth_device') {
        connectReset();
        deviceMutate(message);
      } else {
        stopDeviceSignIn();
        connectMutate(message);
      }
    },
    [
      browserWaiting,
      connectMutate,
      connectReset,
      deviceMutate,
      stopBrowserSignIn,
      stopDeviceSignIn,
    ],
  );

  // Collapse inline form when the connect mutation completes *successfully*.
  // On failure the form used to close silently: the typed credentials were
  // wiped and the user was left believing the org had been added. Keep the
  // form and its input open so the error can be read and the attempt retried.
  const connectFailure = connectMutation.error;
  const connectedOrgId = connectMutation.data?.orgId;
  useEffect(() => {
    if (prevConnecting.current && !connectLoading && !connectFailure) {
      setActiveMethod(null);
      resetForm();
      if (firstConnectRef.current && connectedOrgId) setJustConnectedId(connectedOrgId);
    }
    prevConnecting.current = connectLoading;
  }, [connectLoading, connectFailure, connectedOrgId]);

  // A device sign-in collapses the form on its answer alone: a cancelled one
  // also stops loading without an error, and must leave the form open.
  const deviceSignedIn = deviceMutation.data;
  useEffect(() => {
    if (deviceSignedIn) {
      setActiveMethod(null);
      resetForm();
      if (firstConnectRef.current) setJustConnectedId(deviceSignedIn.orgId);
    }
  }, [deviceSignedIn]);

  // An import that found no org in the CLI opens the browser sign-in, the
  // way that needs none: it answered with a terminal command, on the page
  // whose Log in with your browser button runs it.
  const noCliOrgs = connectMutation.errorCode === 'NO_CLI_ORGS';
  useEffect(() => {
    if (noCliOrgs) setActiveMethod('oauth_web');
  }, [noCliOrgs]);

  // A Reconnect whose login the CLI can no longer renew opens the same
  // sign-in, on the org's own login page and under its alias: it ended on a
  // red error that named a command to type.
  const cliLoginEnded = connectMutation.errorCode === 'CLI_LOGIN_ENDED';
  useEffect(() => {
    if (!cliLoginEnded) return;
    focusNext.current = submitRef;
    setActiveMethod('oauth_web');
    if (!reconnecting) return;
    const login = reconnectLogin(reconnecting);
    setLoginChoice(login.choice);
    setCustomLoginUrl(login.myDomain);
    setAlias(cliAliasOf(reconnecting));
  }, [cliLoginEnded, reconnecting]);

  useMessageListener('org:device-code', (message: BaseMessage) => {
    if (!deviceRequestId || message.correlationId !== deviceRequestId) return;
    const code = readDeviceCode((message as BaseMessage & { payload?: unknown }).payload);
    if (code) setDeviceCode({ requestId: deviceRequestId, code });
  });
  const shownDeviceCode =
    deviceLoading && deviceCode !== null && deviceCode.requestId === deviceRequestId
      ? deviceCode.code
      : null;

  // An import that named no org, from a CLI that holds more than one, is
  // answered with the list to tick: nothing was imported, and the request
  // ends here. Only the answer to this page's own request opens it.
  useMessageListener('org:cli-orgs', (message: BaseMessage) => {
    if (!connectRequestId || message.correlationId !== connectRequestId) return;
    const listed = cliOrgChoicesOf((message as BaseMessage & { payload?: unknown }).payload);
    if (!listed) return;
    connectReset();
    setCliChoice(listed);
  });

  // What a sign-in shows while it waits replaces the form, the button with
  // focus included; when it goes — cancelled, refused or expired — focus
  // returns to the button that starts a new attempt instead of falling to the
  // page.
  const signInShown = shownDeviceCode !== null || browserWaiting;
  const hadSignInShown = useRef(false);
  useEffect(() => {
    if (hadSignInShown.current && !signInShown) submitRef.current?.focus();
    hadSignInShown.current = signInShown;
  }, [signInShown]);

  const resetForm = (): void => {
    setAlias('');
    setLoginChoice(null);
    setCustomLoginUrl('');
    setUsername('');
    setPassword('');
    setSecurityToken('');
    setClientId('');
    setJwtKeyFile('');
  };

  /** Close the method panel, stopping a sign-in still waiting in it. */
  const closeMethodPanel = (): void => {
    if (deviceLoading) stopDeviceSignIn();
    if (browserWaiting) stopBrowserSignIn();
    setActiveMethod(null);
    resetForm();
  };

  /** Handle clicking an auth method button. */
  const handleMethodClick = useCallback(
    (card: AuthMethodCard) => {
      if (card.method === activeMethod) {
        setActiveMethod(null);
        resetForm();
        return;
      }
      resetForm();
      setCliChoice(null);

      // Methods that trigger immediately
      if (card.method === 'sfdx_import') {
        handleConnect({ alias: '', authMethod: 'sfdx_import', loginUrl: '' });
        return;
      }

      setActiveMethod(card.method);
    },
    [activeMethod, handleConnect],
  );

  /** Submit the inline form. */
  const handleInlineSubmit = useCallback(() => {
    if (!activeMethod) return;
    handleConnect({
      alias: alias.trim(),
      authMethod: activeMethod,
      loginUrl,
      ...(activeMethod === 'usernamePassword'
        ? { username: username.trim(), password, securityToken: securityToken.trim() }
        : {}),
      ...(activeMethod === 'jwt'
        ? { username: username.trim(), clientId: clientId.trim(), jwtKeyFile: jwtKeyFile.trim() }
        : {}),
      ...(activeMethod === 'oauth_device' ? { clientId: clientId.trim() } : {}),
    });
  }, [
    activeMethod,
    alias,
    loginUrl,
    username,
    password,
    securityToken,
    clientId,
    jwtKeyFile,
    handleConnect,
  ]);

  /** The browser sign-in in place of the password form: the login page and the alias stay. */
  const browserInstead = (): void => {
    focusNext.current = submitRef;
    connectReset();
    setPassword('');
    setSecurityToken('');
    setActiveMethod('oauth_web');
  };

  const askMyDomain = (): void => {
    focusNext.current = myDomainRef;
    setLoginChoice(LOGIN_CUSTOM);
  };

  /** Open the browser on the login page of the kind of org clicked. */
  const handleWebStart = (url: string): void => {
    setWebStarted(url);
    handleConnect({ alias: alias.trim(), authMethod: 'oauth_web', loginUrl: url });
  };

  const hasAlias = alias.trim().length > 0;
  // `sf org login web` names the org itself when given no alias: the alias is
  // optional there, and the browser login could not start until one was typed.
  // A My Domain the check refuses, or none typed, starts nothing.
  const canSubmit =
    loginUrl === ''
      ? false
      : activeMethod === 'oauth_web'
        ? true
        : activeMethod === 'usernamePassword'
          ? hasAlias && username.trim().length > 0 && password.length > 0
          : activeMethod === 'jwt'
            ? hasAlias &&
              username.trim().length > 0 &&
              clientId.trim().length > 0 &&
              jwtKeyFile.trim().length > 0
            : activeMethod === 'oauth_device'
              ? hasAlias && clientId.trim().length > 0
              : false;

  const submitLabel =
    activeMethod === 'oauth_web'
      ? t('auth.openBrowser')
      : activeMethod === 'oauth_device'
        ? t('auth.deviceStart')
        : t('org.connect');

  // An expired or failed org used to show its badge and nothing else. Reconnect
  // replays the method it was added with: a CLI import of that org, a browser
  // or password login reopens its form with the alias — and the username —
  // filled in. The password is never kept, so it is typed again. The import
  // brought in every org of the CLI to reconnect one: it names that org's user.
  const handleReconnect = useCallback(
    (org: SalesforceOrg) => {
      if (org.authMethod === 'sfdx_import') {
        handleConnect({
          alias: '',
          authMethod: 'sfdx_import',
          loginUrl: '',
          usernames: [org.username],
        });
        setReconnecting(org);
        return;
      }
      // The form it reopens replaces a sign-in still waiting, if any.
      if (deviceLoading) stopDeviceSignIn();
      if (browserWaiting) stopBrowserSignIn();
      resetForm();
      setActiveMethod(org.authMethod);
      setAlias(org.authMethod === 'oauth_web' ? cliAliasOf(org) : org.alias);
      const login = reconnectLogin(org);
      setLoginChoice(login.choice);
      setCustomLoginUrl(login.myDomain);
      if (org.authMethod === 'usernamePassword') setUsername(org.username);
    },
    [handleConnect, deviceLoading, stopDeviceSignIn, browserWaiting, stopBrowserSignIn],
  );

  // What this page was opened to start: an import from the CLI or the browser
  // sign-in, from the launcher's first card, or the Reconnect of an org, from
  // its hero, Home's, or a run its session ended in. Read from the store, as it
  // arrives after a new panel's first render, and cleared once done.
  const navigationIntent = useAppStore((s) => s.navigationIntent);
  const clearNavigationIntent = useAppStore((s) => s.clearNavigationIntent);
  useEffect(() => {
    if (navigationIntent?.route !== 'orgs') return;
    if (navigationIntent.orgAction === 'import-cli') {
      clearNavigationIntent();
      handleConnect({ alias: '', authMethod: 'sfdx_import', loginUrl: '' });
    } else if (navigationIntent.orgAction === 'login-web') {
      clearNavigationIntent();
      setActiveMethod('oauth_web');
    } else if (navigationIntent.reconnectOrgId) {
      const org = useOrgStore
        .getState()
        .orgs.find((candidate) => candidate.id === navigationIntent.reconnectOrgId);
      // Not listed yet: it waits for the list. Not in it: the page opens as it
      // always does, and an org added later is not reconnected for it.
      if (!org && !orgsListed) return;
      clearNavigationIntent();
      // A scratch org past its date is gone: its card says so.
      if (org && !scratchExpiredOn(org)) handleReconnect(org);
    }
  }, [navigationIntent, clearNavigationIntent, handleConnect, handleReconnect, orgs, orgsListed]);

  const handleEdit = useCallback((org: SalesforceOrg) => {
    setEditingOrg(org);
  }, []);

  const updateMutate = updateMutation.mutate;
  const handleSave = useCallback(
    (orgId: string, payload: OrgEditPayload) => {
      updateMutate({
        orgId,
        alias: payload.alias,
        color: payload.color,
        tags: payload.tags,
        ...(payload.staging !== undefined ? { staging: payload.staging } : {}),
      });
      setEditingOrg(null);
    },
    [updateMutate],
  );

  // The card names the org and nothing else: the host opens the org's own
  // stored instance URL, never an address from this page.
  const openMutate = openMutation.mutate;
  const handleOpenInBrowser = useCallback(
    (org: SalesforceOrg) => {
      setOpeningOrg(org);
      openMutate({ orgId: org.id });
    },
    [openMutate],
  );
  // A refusal answers on `org:error` with a code, a browser that did not open
  // answers `status: 'error'`; the host words both in English, for its log.
  const openOutcome = openMutation.data;
  const openAlias = orgDisplayName(openingOrg, '');
  const notOpened = useRefusalText(openOutcome?.status === 'error' ? openOutcome.message : '');
  const openError =
    openMutation.errorCode === 'INVALID_INSTANCE_URL'
      ? t('org.openRefusedUrl', { alias: openAlias })
      : openMutation.errorCode === 'ORG_NOT_FOUND'
        ? t('org.openNotFound', { alias: openAlias })
        : (openMutation.error ??
          (openOutcome?.status === 'error'
            ? t('org.openFailed', { alias: openAlias, reason: notOpened })
            : null));

  const disconnectMutate = disconnectMutation.mutate;
  const { mutate: deleteBackups, reset: resetBackupsDeletion } = backupsDeletion;
  const { mutate: deleteCheckpoints, reset: resetCheckpointsDeletion } = checkpointsDeletion;

  // Disconnect drops the registry entry host-side, so the alias, tags, colour
  // and Staging mark set here are gone for good — a re-connect starts from
  // defaults. Too destructive for a bare click, hence the question.
  const handleDisconnect = useCallback(
    (orgId: string) => {
      setBackupsWithOrg(BACKUPS_STAY);
      setCheckpointsWithOrg([]);
      setDisconnectAsked((asked) => asked + 1);
      setOrgPendingDisconnect(orgs.find((o) => o.id === orgId) ?? null);
    },
    [orgs],
  );

  // Its card gone, and with it the button that asked: the keyboard goes to the
  // page's title, over the orgs left.
  const [disconnected, setDisconnected] = useState<string | null>(null);
  const pageHeading = useOutcomeFocus<HTMLHeadingElement>(disconnected);
  // An import holds the title too, until it says how it went.
  useWorkFocus(connectMutation.loading ? 'connecting' : null, pageHeading);
  useOutcomeFocus(connectMutation.data, pageHeading);
  const noOrgSaid = useOutcomeFocus<HTMLDivElement>(noCliOrgs ? connectError : null);
  const connectRefusal = connectError && !noCliOrgs && !cliLoginEnded ? connectError : null;
  const refusalSaid = useOutcomeFocus<HTMLDivElement>(connectRefusal);

  const confirmDisconnect = useCallback(() => {
    if (!orgPendingDisconnect) return;
    // Its backups first, while the request still names an org the page knows:
    // they stayed on this machine, in clear, once nothing listed them. Its
    // checkpoints likewise: the Checkpoints page lists those of a connected
    // org only.
    resetBackupsDeletion();
    resetCheckpointsDeletion();
    if (backupsWithOrg.going) {
      const { acceptWaitingMasking } = backupsWithOrg;
      deleteBackups({
        orgId: orgPendingDisconnect.id,
        ...(acceptWaitingMasking ? { acceptWaitingMasking } : {}),
      });
    }
    if (checkpointsWithOrg.length > 0) deleteCheckpoints({ checkpointIds: checkpointsWithOrg });
    setDisconnectedAlias(orgDisplayName(orgPendingDisconnect, ''));
    disconnectMutate({ orgId: orgPendingDisconnect.id });
    removeOrg(orgPendingDisconnect.id);
    setDisconnected(orgPendingDisconnect.id);
    setOrgPendingDisconnect(null);
  }, [
    orgPendingDisconnect,
    backupsWithOrg,
    checkpointsWithOrg,
    disconnectMutate,
    deleteBackups,
    deleteCheckpoints,
    resetBackupsDeletion,
    resetCheckpointsDeletion,
    removeOrg,
  ]);

  // The card left with the click. An org the extension could not take off its
  // list is still connected: the list is read again, and its card comes back.
  const disconnectError = disconnectMutation.error;
  const relist = useLatestRef(() => orgListQuery.refetch());
  useEffect(() => {
    if (disconnectError) relist.current();
  }, [disconnectError, relist]);
  // Of a request nothing answered, nobody knows whether it was done. A
  // checkpoint that was gone already is in no list of the answer, and is not
  // said to stay.
  const said = { alias: disconnectedAlias };
  const checkpointsBusy =
    checkpointsDeletion.errorCode === 'RUN_WRITING' ||
    (checkpointsDeletion.data?.busy ?? []).length > 0;
  const disconnectFailures = [
    ...(disconnectError
      ? [
          disconnectMutation.errorCode === REQUEST_TIMED_OUT
            ? t('org.disconnectNotKnown', said)
            : t('org.disconnectFailed', { ...said, reason: disconnectError }),
        ]
      : []),
    ...(backupsDeletion.error
      ? [
          backupsDeletion.errorCode === REQUEST_TIMED_OUT
            ? t('org.backupsNotKnown', said)
            : t('org.backupsKept', { ...said, reason: backupsDeletion.error }),
        ]
      : []),
    ...(checkpointsBusy
      ? [t('org.checkpointsKept', { ...said, reason: t('org.checkpointsKeptBusy') })]
      : checkpointsDeletion.error
        ? [
            checkpointsDeletion.errorCode === REQUEST_TIMED_OUT
              ? t('org.checkpointsNotKnown', said)
              : t('org.checkpointsKept', { ...said, reason: checkpointsDeletion.error }),
          ]
        : []),
  ];
  /** The org the disconnection asks about, as its question names it. */
  const disconnectName = orgDisplayName(orgPendingDisconnect, '');
  const [backupsListing, onBackupsListing] = useKeptListing(disconnectAsked);
  const [checkpointsListing, onCheckpointsListing] = useKeptListing(disconnectAsked);
  // The word that arms a disconnection that deletes what is kept here, or
  // whose lists could not be read: the org's name. An org with no name of its
  // own — an older entry known by its username alone — named nothing, and an
  // empty field armed the button: it asks for the word on its title.
  const disconnectWord = disconnectName || t('org.disconnect');
  const disconnectAsksWord =
    backupsWithOrg.going ||
    checkpointsWithOrg.length > 0 ||
    backupsListing === 'unread' ||
    checkpointsListing === 'unread';
  const disconnectHeld =
    backupsListing === 'reading' || checkpointsListing === 'reading'
      ? t('orgManager.disconnect.reading')
      : backupsWithOrg.held === 'writing'
        ? t('orgManager.disconnect.awaitedWriting')
        : backupsWithOrg.held === 'awaited'
          ? t('orgManager.disconnect.awaitedHeld')
          : undefined;

  // Filtering only appears once the list stops fitting on screen. The query is
  // ignored while the field is hidden, so disconnecting down to a short list
  // can never leave cards filtered out by a box the user can no longer see.
  const showSearch = orgs.length > SEARCH_THRESHOLD;
  const searchTerm = showSearch ? search.trim().toLowerCase() : '';
  const visibleOrgs = (
    searchTerm
      ? orgs.filter((o) =>
          [o.alias, o.username, o.instanceUrl, o.orgType, o.tags.join(' ')].some((field) =>
            field.toLowerCase().includes(searchTerm),
          ),
        )
      : [...orgs]
  ).sort(compareOrgs);

  // Fetching the registry, or importing from the CLI, used to paint nothing at
  // all: `orgs` is still empty, so the grid rendered zero cards and the empty
  // state was suppressed. A first-time user saw a blank panel and no way to
  // tell the import from a dead extension. A device sign-in waiting for its
  // approval is not a load: the panel above already says what it waits for.
  const isLoadingOrgs = (orgListQuery.loading || connectMutation.loading) && orgs.length === 0;

  return (
    <div className="flex flex-col gap-4" data-testid="org-manager-page">
      {/* Banner with integrated auth methods */}
      <div
        className="rounded-lg border border-(--sf-border) bg-(--sf-bg-primary) overflow-hidden"
        data-testid="org-connect-banner"
      >
        {/* Header row */}
        <div className="flex items-center gap-3 px-4 py-3">
          <Plug className="w-5 h-5 text-text-secondary shrink-0" />
          <div className="flex-1 min-w-0">
            <h1 ref={pageHeading} tabIndex={-1} className="text-sm font-semibold text-text-primary">
              {t('org.title')}
            </h1>
            <p className="text-xs text-text-secondary mt-0.5">
              {orgs.length > 0
                ? t('org.bannerConnected', { count: connectedOrgs.length, total: orgs.length })
                : t('org.bannerEmpty')}
            </p>
          </div>
        </div>

        {/* Auth method buttons row */}
        <div className="flex items-center gap-2 px-4 pb-3 flex-wrap" data-testid="org-auth-methods">
          {AUTH_METHODS.filter(
            (card) => !card.more || moreMethodsOpen || activeMethod === card.method,
          ).map((card) => {
            const isActive = activeMethod === card.method;
            return (
              <button
                key={card.method}
                ref={card.method === 'sfdx_import' ? importButtonRef : undefined}
                className={cn(
                  'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium',
                  'border transition-all',
                  isActive
                    ? 'bg-(--sf-button-bg) text-(--sf-button-fg) border-(--sf-button-bg)'
                    : 'bg-(--sf-button-secondary-bg) text-(--sf-button-secondary-fg) border-(--sf-button-secondary-border) hover:bg-(--sf-button-secondary-hover)',
                  'disabled:pointer-events-none disabled:opacity-60',
                )}
                onClick={() => handleMethodClick(card)}
                disabled={isConnecting}
                title={t(card.descKey)}
                data-testid={`org-auth-${card.method}`}
              >
                {card.method === 'sfdx_import' && connectMutation.loading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  card.icon
                )}
                <span>{t(card.labelKey)}</span>
              </button>
            );
          })}
          <button
            type="button"
            className="flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-(--sf-text-link) hover:underline"
            onClick={() => setMoreMethodsOpen((open) => !open)}
            aria-expanded={moreMethodsOpen}
            data-testid="org-auth-more"
          >
            <ChevronDown
              className={cn('w-3.5 h-3.5 transition-transform', moreMethodsOpen && 'rotate-180')}
              aria-hidden="true"
            />
            {t('org.moreMethods')}
          </button>
        </div>

        {cliTrouble && (
          <CliStatusNotice
            state={cliTrouble}
            checking={cli.checking}
            stillMissing={cli.checkedAgain || cliRefusal !== undefined}
            onCheck={cli.check}
          >
            {/* Of a CLI that is not found, only once the person asked again: a
                first click, or a look back at the page, is of someone who has
                yet to install it, and has nothing to report. */}
            {(cliTrouble === 'timedOut'
              ? cli.checkedAgain || cliRefusal !== undefined
              : cli.askedAgain) &&
              !cli.checking && (
                <ConnectionHelp
                  code={cliTrouble === 'timedOut' ? 'SF_CLI_TIMED_OUT' : 'SF_CLI_NOT_FOUND'}
                  method={triedMethod}
                  testId="org-cli-help"
                />
              )}
          </CliStatusNotice>
        )}
        {/* A CLI holding no org is how a first run starts, not a failure:
            said as information, before a click when the CLI already said
            so, and after an import that found none, where it read as a red
            "Connection error" with the browser sign-in opened under it. */}
        {(noCliOrgs || (cliHoldsNoOrg && orgs.length === 0)) && (
          <div
            ref={noOrgSaid}
            tabIndex={-1}
            className="border-t border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-2 text-xs text-text-secondary focus:outline-hidden"
            role="status"
            data-testid="org-cli-empty"
          >
            {t('errors.noCliOrgs.explanation')} {t('errors.noCliOrgs.action')}
          </div>
        )}

        {cliLoginEnded && (
          <div
            className="border-t border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-2 text-xs text-text-primary"
            role="status"
            data-testid="org-cli-login-ended"
          >
            {reconnecting && (
              <span className="font-semibold">{withColon(orgDisplayName(reconnecting))} </span>
            )}
            {t('errors.cliLoginEnded.explanation')} {t('errors.cliLoginEnded.action')}
          </div>
        )}

        {disconnectFailures.length > 0 && (
          <div
            className="flex flex-col gap-1 border-t border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-2 text-xs text-status-error"
            role="alert"
            data-testid="org-disconnect-error"
          >
            {disconnectFailures.map((failure) => (
              <p key={failure}>{withoutItsStatement(failure)}</p>
            ))}
          </div>
        )}

        {updateMutation.error && (
          <div
            className="border-t border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-2 text-xs text-status-error"
            role="alert"
            data-testid="org-update-error"
          >
            {updateMutation.error}
          </div>
        )}

        {openError && (
          <div
            className="border-t border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-2 text-xs text-status-error"
            role="alert"
            data-testid="org-open-error"
          >
            {openError}
          </div>
        )}

        {/* Connect failure — surfaced in the banner so it is visible for the
            form-less methods (sfdx_import) too. `mutate` clears it on retry. */}
        {connectRefusal !== null && (
          <div
            ref={refusalSaid}
            tabIndex={-1}
            className="border-t border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-2 text-xs text-status-error focus:outline-hidden"
            role="alert"
            data-testid="org-connect-error"
          >
            <span className="font-semibold">{t('common.orgStatus_error')}</span> —{' '}
            {connectErrorSaid}
            {/* An org whose edition has no API, or a user without API
                Enabled, is refused as soon as SandForge calls it: said by
                the error catalogue, with what to do. */}
            {connectHint && <ErrorExplanation hint={connectHint} className="mt-1.5" />}
            {passwordFailed && (
              <BrowserInstead
                onBrowser={browserInstead}
                disabled={isConnecting}
                className="mt-1.5"
              />
            )}
            <ConnectionHelp
              message={connectRefusal}
              code={connectErrorCode}
              method={triedMethod}
              testId="org-connect-help"
              className="mt-1.5"
            />
          </div>
        )}

        {/* Inline form — expands when a method with form is selected */}
        {/* The CLI's orgs to tick: an import named none, and the CLI holds
            more than one. Nothing is imported before Import. */}
        {cliChoice && (
          <CliOrgPicker
            orgs={cliChoice}
            onImport={(usernames) =>
              handleConnect({ alias: '', authMethod: 'sfdx_import', loginUrl: '', usernames })
            }
            onCancel={() => {
              setCliChoice(null);
              importButtonRef.current?.focus();
            }}
          />
        )}

        {activeMethod && activeMethod !== 'sfdx_import' && (
          <div
            className="border-t border-(--sf-border) bg-(--sf-bg-secondary) px-4 py-3"
            data-testid="org-inline-form"
          >
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold text-text-primary">
                {t(AUTH_METHODS.find((m) => m.method === activeMethod)?.labelKey ?? '')}
              </span>
              <button
                type="button"
                className="text-text-secondary hover:text-text-primary transition-colors"
                onClick={closeMethodPanel}
                aria-label={t('common.close')}
                data-testid="org-inline-close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {shownDeviceCode ? (
              <DeviceCodePanel code={shownDeviceCode} onCancel={stopDeviceSignIn} />
            ) : browserWaiting ? (
              <BrowserSignInWait onCancel={stopBrowserSignIn} />
            ) : activeMethod === 'oauth_web' && loginChoice === null ? (
              <BrowserLoginChoice
                alias={alias}
                onAlias={setAlias}
                onStart={handleWebStart}
                onCustom={askMyDomain}
                onCancel={closeMethodPanel}
                disabled={isConnecting}
                lastStarted={webStarted}
                startRef={submitRef}
              />
            ) : (
              <div className="grid gap-3 max-w-lg">
                {activeMethod === 'usernamePassword' && !passwordFailed && (
                  <BrowserInstead onBrowser={browserInstead} disabled={isConnecting} />
                )}
                {activeMethod === 'jwt' && (
                  <p className="text-xs text-text-secondary">{t('auth.jwtHelp')}</p>
                )}
                {activeMethod === 'oauth_device' && (
                  <p className="text-xs text-text-secondary">{t('auth.deviceHelp')}</p>
                )}

                <Select
                  label={t('auth.loginUrl')}
                  options={loginUrlOptions}
                  value={pickedLogin}
                  onChange={(e) => setLoginChoice(e.target.value)}
                  data-testid="inline-login-url-select"
                />

                {loginChoice === LOGIN_CUSTOM && (
                  <Input
                    ref={myDomainRef}
                    label={t('auth.myDomainUrl')}
                    value={customLoginUrl}
                    onChange={(e) => setCustomLoginUrl(e.target.value)}
                    placeholder={t('auth.myDomainPlaceholder')}
                    hint={t('auth.myDomainHint')}
                    error={customLoginError}
                    type="url"
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="inline-my-domain-input"
                  />
                )}

                <Input
                  label={t('org.alias')}
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  placeholder={t('org.aliasPlaceholder')}
                  hint={activeMethod === 'oauth_web' ? t('org.aliasOptionalHint') : undefined}
                  data-testid="inline-alias-input"
                />

                {(activeMethod === 'usernamePassword' || activeMethod === 'jwt') && (
                  <Input
                    label={t('auth.username')}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={t('auth.usernamePlaceholder')}
                    data-testid="inline-username-input"
                  />
                )}

                {activeMethod === 'usernamePassword' && (
                  <>
                    <Input
                      label={t('auth.password')}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      type="password"
                      data-testid="inline-password-input"
                    />
                    <Input
                      label={t('auth.securityToken')}
                      value={securityToken}
                      onChange={(e) => setSecurityToken(e.target.value)}
                      placeholder={t('auth.securityTokenHint')}
                      data-testid="inline-token-input"
                    />
                  </>
                )}

                {(activeMethod === 'jwt' || activeMethod === 'oauth_device') && (
                  <Input
                    label={t('auth.clientId')}
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="inline-client-id-input"
                  />
                )}

                {activeMethod === 'jwt' && (
                  <Input
                    label={t('auth.jwtKeyFile')}
                    value={jwtKeyFile}
                    onChange={(e) => setJwtKeyFile(e.target.value)}
                    placeholder={t('auth.jwtKeyFilePlaceholder')}
                    hint={t('auth.jwtKeyFileHint')}
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="inline-key-file-input"
                  />
                )}

                <div className="flex items-center gap-2 pt-1">
                  <Button
                    ref={submitRef}
                    onClick={handleInlineSubmit}
                    loading={isConnecting}
                    disabled={!canSubmit}
                    data-testid="org-inline-connect"
                  >
                    {submitLabel}
                  </Button>
                  <Button variant="ghost" onClick={closeMethodPanel}>
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {orgListQuery.error && (
        <div className="text-status-error" data-testid="org-list-error">
          {orgListQuery.error}
        </div>
      )}

      {justConnectedId && (
        <ConnectedNextStep
          justConnectedId={justConnectedId}
          onDismiss={() => setJustConnectedId(null)}
          onBringBack={handleBringBack}
        />
      )}

      {isLoadingOrgs ? (
        <div
          className="flex items-center justify-center gap-2 py-12 text-xs text-text-secondary"
          role="status"
          aria-live="polite"
          data-testid="org-list-loading"
        >
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          <span>{t('common.loading')}</span>
        </div>
      ) : orgs.length === 0 ? (
        // The empty state repeated the instruction "import from Salesforce CLI"
        // without offering it: the button lived in the banner, one of five.
        // With a CLI that holds no org, the import could only fail: the
        // browser sign-in is offered instead.
        cliHoldsNoOrg ? (
          <EmptyState
            title={t('org.noOrgs')}
            description={t('org.bannerEmpty')}
            actionLabel={t('auth.oauthWeb')}
            onAction={() => setActiveMethod('oauth_web')}
            action={<FreeDeveloperEditionLink testId="org-empty-free" />}
          />
        ) : (
          <EmptyState
            title={t('org.noOrgs')}
            description={t('org.bannerEmpty')}
            actionLabel={t('auth.sfdxImport')}
            onAction={() => handleConnect({ alias: '', authMethod: 'sfdx_import', loginUrl: '' })}
            action={<FreeDeveloperEditionLink testId="org-empty-free" />}
          />
        )
      ) : (
        <div className="flex flex-col gap-3">
          {showSearch && (
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('common.search')}
              aria-label={t('common.search')}
              data-testid="org-search-input"
            />
          )}

          {visibleOrgs.length === 0 ? (
            <p
              className="py-8 text-center text-xs text-text-secondary"
              data-testid="org-search-empty"
            >
              {t('common.noData')}
            </p>
          ) : (
            <div className="grid gap-3">
              {visibleOrgs.map((org) => (
                <OrgCard
                  key={org.id}
                  org={org}
                  selected={org.id === selectedOrgId}
                  onSelect={selectOrg}
                  onEdit={handleEdit}
                  onDisconnect={handleDisconnect}
                  onReconnect={handleReconnect}
                  onOpenInBrowser={handleOpenInBrowser}
                  onBringBack={refreshedIds.has(org.id) ? handleBringBack : undefined}
                />
              ))}
            </div>
          )}
        </div>
      )}

      <OrgEditDialog
        org={editingOrg}
        open={editingOrg !== null}
        onClose={() => setEditingOrg(null)}
        onSave={handleSave}
      />

      {/* A plain question whose button names the org. It asked to type the
          word Disconnect — 切断 in Japanese, typed through an input method —
          for what deletes nothing kept here. The org's name is typed once a
          box that deletes its backups or checkpoints on this machine is
          ticked, they holding its records' values and the way back, or once
          their list could not be read. The button waits for both lists: the
          boxes come with them. Each opening draws its parts anew (`key`), so
          no list of an org asked before stands for this one. */}
      <DangerConfirm
        open={orgPendingDisconnect !== null}
        onClose={() => setOrgPendingDisconnect(null)}
        onConfirm={confirmDisconnect}
        title={t('org.disconnect')}
        description={t('org.disconnectConfirm', { alias: disconnectName })}
        confirmLabel={
          disconnectName
            ? t('orgManager.disconnect.confirm', { alias: disconnectName })
            : t('org.disconnect')
        }
        held={disconnectHeld}
        {...(disconnectAsksWord ? { confirmText: disconnectWord } : {})}
      >
        {orgPendingDisconnect && (
          <DisconnectBackups
            key={`backups-${String(disconnectAsked)}`}
            orgId={orgPendingDisconnect.id}
            going={backupsWithOrg}
            onChange={setBackupsWithOrg}
            onListing={onBackupsListing}
          />
        )}
        {orgPendingDisconnect && (
          <DisconnectCheckpoints
            key={`checkpoints-${String(disconnectAsked)}`}
            orgId={orgPendingDisconnect.id}
            checked={checkpointsWithOrg}
            onChange={setCheckpointsWithOrg}
            onListing={onCheckpointsListing}
          />
        )}
      </DangerConfirm>
    </div>
  );
};
