import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  BaseMessage,
  BridgeErrorMessage,
  SalesforceOrg,
  AIStatusResponse,
  NavigationIntentMessage,
  MaskingEndedShort,
  RestoreEndedShort,
  OrgFailureFacts,
  WhatsNewShowMessage,
} from '@sandforge/shared';
import { useSendMessage, useMessageListener } from '../hooks/useMessageBus';
import { useRecentOpsFeed } from '../hooks/useRecentOpsFeed';
import { useReconnectOffers } from '../hooks/useReconnectOffers';
import { useOrgStore } from '../stores/useOrgStore';
import { ALL_ROUTES, useAppStore } from '../stores/useAppStore';
import type { ModuleRoute } from '../stores/useAppStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import type { NotificationAction } from '../stores/useNotificationStore';
import { useGrappeStore } from '../stores/useGrappeStore';
import { useForgeViewStore } from '../stores/useForgeViewStore';
import { useAnonymizationModeStore } from '../stores/useAnonymizationModeStore';
import { importLanguageFromSettings } from '../i18n';
import { backToOwnPage } from './backToOwnPage';
import { followLink } from './followLink';
import { offerReconnect } from './offerReconnect';
import { buildMessage } from './messageHelpers';
import { formatNumber } from '../utils/formatters';
import { firstConnected, orgToOpenOn } from './orgToOpenOn';
import { LIMIT_ALERT_KEYS } from '../utils/limitAlerts';
import { maskingEndedShortWords } from '../utils/maskingStopped';
import { restoreEndedWords } from '../utils/restoreEnded';
import { orgFailureWords } from '../utils/orgFailure';
import { isRequestFromHere } from './sendBridgeMessage';

/**
 * How each reason the broker drops a request for is told. The toast used to
 * read "Bridge error" over the broker's own code — "invalid-payload: payload:
 * Expected object" — in English whatever the language. What was wrong in
 * detail stays in the SandForge output channel, where the broker writes it.
 */
const DROP_REASON_KEYS: Readonly<Record<string, string>> = {
  'invalid-payload': 'bridge.dropped.unreadable',
  'rate-limited': 'bridge.dropped.rateLimited',
  'unhandled-type': 'bridge.dropped.unhandled',
};

/**
 * The host notifications said in the interface language, by the code they
 * carry: their message, with the figures and names they come with, and their
 * title where it is more than a module's name. A failed import or sign-in has
 * a title alone here: why it failed is worded by the facts it carries
 * (`orgFailureWords`). One that carries none is shown as it came, in English:
 * what Salesforce, the CLI or the network answered, or what an `sf` that
 * printed nothing is, for a bug report. A notification with a code not listed
 * here shows the host's words, which are English — the first extraction's salt
 * was titled "Frozen dataset salt" in every language over a translated message.
 * The keys are in `common`, which every panel starts with: any panel can be the
 * one the notification reaches, and Frozen's namespace comes only with its page.
 */
const NOTIFICATION_CODE_KEYS: Readonly<Record<string, { message?: string; title?: string }>> = {
  AUTOPILOT_NOT_READY: { message: 'common.refusal.autopilotNotReady' },
  BACKUP_CANCELLED: {
    message: 'common.backupToasts.cancelled',
    title: 'common.backupToasts.title',
  },
  BACKUP_READ_TOO_HEAVY: {
    message: 'common.backupToasts.tooHeavy',
    title: 'common.backupToasts.title',
  },
  BACKUP_SLICE_NOT_TAKEN: {
    message: 'common.backupToasts.notTaken',
    title: 'common.backupToasts.title',
  },
  BACKUP_TOO_MANY_ROWS: {
    message: 'common.backupToasts.tooManyRows',
    title: 'common.backupToasts.title',
  },
  DUPLICATE_ITEMS_WRITTEN: { message: 'common.masking.duplicateItems', title: 'nav.dataops' },
  DUPLICATE_SETS_WRITTEN: { message: 'common.masking.duplicateSets', title: 'nav.dataops' },
  DUPLICATES_UNREAD: { message: 'common.masking.duplicatesUnread', title: 'nav.dataops' },
  FROZEN_SALT_CREATED: {
    message: 'common.frozenSalt.created',
    title: 'common.frozenSalt.createdTitle',
  },
  FROZEN_SAS_IN_HOME_REPOSITORY: {
    message: 'common.frozenSas.homeVersioned',
    title: 'common.frozenSas.homeVersionedTitle',
  },
  HOME_IN_REPOSITORY: {
    message: 'common.homeInGit.message',
    title: 'common.homeInGit.title',
  },
  // What a rewind, its undo or the removal of a Sync run told a masking left stopped.
  MASKING_SET_MASKS_AGAIN: {
    message: 'common.stoppedMasking.masksAgain',
    title: 'common.stoppedMasking.title',
  },
  MASKING_SET_NEVER_READ: {
    message: 'common.stoppedMasking.neverRead',
    title: 'common.stoppedMasking.title',
  },
  MASKING_SET_READS_AGAIN: {
    message: 'common.stoppedMasking.readsAgain',
    title: 'common.stoppedMasking.title',
  },
  MASKING_STARTS_OVER: {
    message: 'common.stoppedMasking.startsOver',
    title: 'common.stoppedMasking.title',
  },
  NO_CLI_ORGS: { message: 'common.noCliOrgs.message', title: 'common.noCliOrgs.title' },
  ORG_CONNECTED: {
    message: 'common.orgToasts.connected',
    title: 'common.orgToasts.connectedTitle',
  },
  ORG_IMPORT_FAILED: { title: 'common.orgToasts.importFailedTitle' },
  ORG_SIGN_IN_FAILED: { title: 'common.orgToasts.signInFailedTitle' },
  ORG_UNKNOWN: { message: 'common.orgToasts.unknown', title: 'common.orgToasts.unknownTitle' },
  ORG_UNREADABLE: { title: 'common.orgToasts.unreadableTitle' },
  ORGS_IMPORTED: { message: 'common.orgToasts.imported', title: 'common.orgToasts.importTitle' },
  ORGS_NOT_IMPORTED: { title: 'common.orgToasts.notImportedTitle' },
  QUICK_SYNC_STARTING: {
    message: 'common.syncToasts.quickSyncStarting',
    title: 'common.syncToasts.quickSyncTitle',
  },
  RECORDS_BROUGHT_BACK: {
    message: 'common.restoreToasts.broughtBack',
    title: 'common.restoreToasts.title',
  },
  RECORDS_BROUGHT_BACK_AT_LEAST: {
    message: 'common.restoreToasts.broughtBackAtLeast',
    title: 'common.restoreToasts.title',
  },
  SF_CLI_NOT_FOUND: { message: 'common.orgToasts.cliMissing' },
  SF_CLI_TIMED_OUT: { message: 'common.orgToasts.cliTimedOut' },
  SYNC_READ_CUT: { message: 'common.syncToasts.readCut' },
  SYNC_READ_CUT_AT_MOST: { message: 'common.syncToasts.readCutAtMost' },
  // The alert of a limit over its threshold, by the limit it watches.
  ...Object.fromEntries(
    Object.entries(LIMIT_ALERT_KEYS).map(([definition, message]) => [
      definition,
      { message, title: 'common.limitAlerts.title' },
    ]),
  ),
};

/** The buttons of a host notification, by the command each carries: their label is the host's English. */
const NOTIFICATION_ACTION_KEYS: Readonly<Record<string, string>> = {
  'sf-cli-install': 'common.orgToasts.installCli',
};

/** What a notification's wording is filled with, its numbers as the page writes them: i18next writes `count` itself. */
function writtenParams(params: Record<string, string | number> = {}): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => [
      name,
      name !== 'count' && typeof value === 'number' ? formatNumber(value) : value,
    ]),
  );
}

/** What a notification adds to its own words, each in those of the notification that says it alone. */
function noticesWords(
  notices: RestoreEndedShort['notices'] = [],
  t: (key: string, options?: Record<string, unknown>) => string,
): string[] {
  return notices.flatMap(({ code, params }) => {
    const words = NOTIFICATION_CODE_KEYS[code]?.message;
    return words ? [t(words, writtenParams(params))] : [];
  });
}

/** Props for BridgeProvider. */
export interface BridgeProviderProps {
  children: React.ReactNode;
}

/**
 * React wrapper that initializes the extension<->webview bridge.
 * On mount, sends initial requests (org:list, settings:get).
 * Listens for state:sync, org:list:response, org:statusChanged,
 * notification, and operation lifecycle messages.
 */
export const BridgeProvider: React.FC<BridgeProviderProps> = ({ children }) => {
  const { t } = useTranslation();
  const sendMessage = useSendMessage();
  const initialSent = useRef(false);

  // Feed the recent-operations store from operation lifecycle messages
  useRecentOpsFeed();

  // Offer Reconnect on an org whose session ended, whichever page met it
  useReconnectOffers();

  // Send initial requests on mount
  useEffect(() => {
    if (initialSent.current) {
      return;
    }
    initialSent.current = true;

    sendMessage(buildMessage('org:list'));
    sendMessage(buildMessage('settings:get'));
    sendMessage(buildMessage('ai:status'));
  }, [sendMessage]);

  /** The org this page took for want of a choice: the one chosen since takes its place. */
  const takenUnchosen = useRef<string | null>(null);

  /**
   * Take the orgs registered, and put the page on the org chosen in SandForge,
   * whichever message says it first: a page opened after the choice took the
   * first connected org of the list instead, and wrote to that one.
   *
   * @param first - The org to take when none was ever chosen.
   */
  const takeOrgs = (
    orgs: SalesforceOrg[],
    chosen: string | null | undefined,
    first: string | null = null,
  ): void => {
    const { selectedOrgId } = useOrgStore.getState();
    const unchosen = selectedOrgId !== null && selectedOrgId === takenUnchosen.current;
    const to = orgToOpenOn({ orgs, held: unchosen ? null : selectedOrgId, chosen });
    const kept = unchosen && orgs.some((org) => org.id === selectedOrgId) ? selectedOrgId : first;
    takenUnchosen.current = to === undefined ? kept : null;
    // In one change: between the two, a page would draw itself with no org.
    useOrgStore.setState({ orgs, selectedOrgId: to === undefined ? kept : to });
  };

  // Listen for org:list:response → the orgs, and the org the page opens on
  useMessageListener<
    BaseMessage & { payload: { orgs: SalesforceOrg[]; selectedOrgId?: string | null } }
  >('org:list:response', (msg) => {
    takeOrgs(msg.payload.orgs, msg.payload.selectedOrgId, firstConnected(msg.payload.orgs));
  });

  // Listen for state:sync → update orgs + extensionReady + selected org
  useMessageListener<
    BaseMessage & {
      payload: {
        orgs?: SalesforceOrg[];
        extensionReady?: boolean;
        selectedOrgId?: string | null;
      };
    }
  >('state:sync', (msg) => {
    if (msg.payload.orgs) {
      takeOrgs(msg.payload.orgs, msg.payload.selectedOrgId);
      useOrgStore.getState().setConnecting(false);
    }
    if (msg.payload.extensionReady !== undefined) {
      useAppStore.getState().setExtensionReady(msg.payload.extensionReady);
    }
  });

  // Listen for org:statusChanged → updateOrg
  useMessageListener<BaseMessage & { payload: { orgId: string; status: string } }>(
    'org:statusChanged',
    (msg) => {
      useOrgStore.getState().updateOrg(msg.payload.orgId, {
        status: msg.payload.status as SalesforceOrg['status'],
      });
      useOrgStore.getState().setConnecting(false);
    },
  );

  // The extension says when VS Code hides or shows this panel.
  useMessageListener<BaseMessage & { payload: { visible: boolean } }>('panel:visibility', (msg) => {
    useAppStore.getState().setPanelVisible(msg.payload.visible);
  });

  // Listen for org:selected (from sidebar) → selectOrg
  useMessageListener<BaseMessage & { payload: { orgId: string } }>('org:selected', (msg) => {
    useOrgStore.getState().selectOrg(msg.payload.orgId);
  });

  // Listen for notifications → addNotification
  useMessageListener<
    BaseMessage & {
      payload: OrgFailureFacts & {
        level: 'info' | 'success' | 'warning' | 'error';
        title: string;
        message: string;
        autoDismissMs?: number;
        actions?: NotificationAction[];
        code?: string;
        params?: Record<string, string | number>;
        maskingEnded?: MaskingEndedShort;
        restoreEnded?: RestoreEndedShort;
      };
    }
  >('notification', (msg) => {
    // An org refused its session in the middle of an operation: said by the
    // button that renews it, and once with the operation's own error.
    if (msg.payload.code === 'ORG_SESSION_ENDED') {
      offerReconnect({ orgId: msg.payload.params?.orgId, sessionEnded: true });
      return;
    }
    const { maskingEnded, restoreEnded } = msg.payload;
    const ended = maskingEnded
      ? maskingEndedShortWords(maskingEnded, t)
      : restoreEnded && restoreEndedWords(restoreEnded, t, noticesWords(restoreEnded.notices, t));
    const key =
      msg.payload.code !== undefined ? NOTIFICATION_CODE_KEYS[msg.payload.code] : undefined;
    useNotificationStore.getState().addNotification({
      level: msg.payload.level,
      title: key?.title ? t(key.title) : ended ? t('nav.dataops') : msg.payload.title,
      message: key?.message
        ? t(key.message, writtenParams(msg.payload.params))
        : (ended ?? orgFailureWords(msg.payload, t) ?? msg.payload.message),
      autoDismissMs: msg.payload.autoDismissMs,
      // Dropped until now: a host notification could carry buttons and the
      // toast rendered none of them.
      actions: msg.payload.actions?.map((action) => {
        const label = NOTIFICATION_ACTION_KEYS[action.command];
        return label ? { ...action, label: t(label) } : action;
      }),
    });
    if (msg.payload.level === 'error' || msg.payload.level === 'success') {
      useOrgStore.getState().setConnecting(false);
    }
  });

  // Listen for bridge:error → surface the drop.
  // The broker replies on this channel when an inbound envelope fails Zod
  // validation, and then discards the message: no handler runs, no domain
  // error comes back, and the sender only learns about it 30 s later as a
  // generic timeout. A rejected message has to be visible while it is still
  // attached to the action that caused it.
  //
  // `bridge:error` is broadcast to every open panel. A refusal that carries a
  // correlationId is raised here only when this panel sent that request:
  // another panel's request is not this panel's to report. It is raised even
  // when a request hook is waiting on it, since many screens never render
  // their hook's error. An uncorrelated drop answers no request, so every
  // panel raises it.
  useMessageListener<BridgeErrorMessage>('bridge:error', (msg) => {
    if (msg.correlationId && !isRequestFromHere(msg.correlationId)) return;
    useNotificationStore.getState().addNotification({
      level: 'error',
      title: t('bridge.dropped.title'),
      message: t(DROP_REASON_KEYS[msg.payload.reason] ?? 'bridge.dropped.other'),
    });
  });

  // Listen for operation lifecycle → setLoading
  useMessageListener<BaseMessage>('operation:started', () => {
    useAppStore.getState().setLoading(true);
  });

  useMessageListener<BaseMessage>('operation:completed', () => {
    useAppStore.getState().setLoading(false);
  });

  // `operation:failed` is broadcast to every open panel, and each one mounts
  // this provider — so a panel must not act on the failure beyond its own UI.
  // Asking the assistant from here cost one request, one org error text sent
  // out and one toast per open panel, for a single failed operation. The
  // extension resolves the failure once where it raises it
  // (`sendOperationFailed`), and shows the suggestion once as a VS Code
  // notification: a toast here would repeat it in every open panel.
  useMessageListener<BaseMessage>('operation:failed', () => {
    useAppStore.getState().setLoading(false);
  });

  // Listen for ai:status:response to track AI availability.
  // Extension payload field is `enabled` (see AIStatusResponse in shared) — the
  // earlier `available` read was a silent contract drift that left aiAvailable
  // stuck at false even with a valid API key configured.
  useMessageListener<AIStatusResponse>('ai:status:response', (msg) => {
    useAppStore.getState().setAiAvailable(msg.payload.enabled);
  });

  // Listen for onboarding:show → display welcome overlay
  useMessageListener<BaseMessage>('onboarding:show', () => {
    useAppStore.getState().setShowWelcome(true);
  });

  // One-shot language recovery: the webview state (per-document) may have
  // lost the persisted language while the extension-side settings blob still
  // carries it — adopt the blob value once (see importLanguageFromSettings).
  // The same answer carries `sandforge.forge.graphView`, taken whenever it
  // comes: the extension sends it again when the setting changes.
  // So does `sandforge.anonymization.mode`: what a run started here anonymizes by default.
  useMessageListener<
    BaseMessage & {
      payload: { settings?: unknown; forgeGraphView?: unknown; anonymizationMode?: unknown };
    }
  >('settings:response', (msg) => {
    importLanguageFromSettings(msg.payload?.settings);
    useForgeViewStore.getState().adoptSetting(msg.payload?.forgeGraphView);
    useAnonymizationModeStore.getState().adoptSetting(msg.payload?.anonymizationMode);
  });

  // What the command that opened this panel asked its page to start: the
  // launcher's first card opens Organizations on an import from the CLI or on
  // the browser sign-in, and its hero opens Seed on the fill of the one org to
  // fill, or Organizations on the Reconnect of one whose session ended. The page reads it from the store, whenever it mounts.
  useMessageListener<NavigationIntentMessage>('navigation:intent', (msg) => {
    const {
      route,
      orgAction,
      reconnectOrgId,
      seedMode,
      targetOrgId,
      fillAgain,
      seedSection,
      fromLink,
      seedTemplateId,
    } = msg.payload;
    if (!(ALL_ROUTES as readonly string[]).includes(route)) return;
    if (fromLink === true) {
      followLink(route as ModuleRoute, seedTemplateId);
      return;
    }
    // Back to the panel's own page, with nothing to start: a visit like any
    // other, unless the page shown holds a run or an edit. Seed takes a
    // start, even an empty one, over the template a link named while no org
    // was connected.
    if (Object.keys(msg.payload).length === 1) {
      backToOwnPage(route as ModuleRoute);
      return;
    }
    useAppStore.getState().navigate(route as ModuleRoute, {
      ...(orgAction ? { orgAction } : {}),
      ...(reconnectOrgId ? { reconnectOrgId } : {}),
      ...(seedMode === 'fill' && targetOrgId
        ? { seedMode, targetOrgId, ...(fillAgain === true ? { fillAgain } : {}) }
        : {}),
      ...(seedSection ? { seedSection } : {}),
    });
  });

  // Listen for whats-new:show → display what's new overlay, from the version
  // last opened when the extension sends it.
  useMessageListener<WhatsNewShowMessage>('whats-new:show', (msg) => {
    useAppStore.getState().setShowWhatsNew(true, msg.payload.version, msg.payload.since);
  });

  // ─── Grappe (cluster) message listeners ───────────────────────────────────
  useMessageListener<
    BaseMessage & {
      payload: { operationId: string; totalPartitions: number; totalRecords: number };
    }
  >('grappe:started', (msg) => {
    useGrappeStore
      .getState()
      .start(msg.payload.operationId, msg.payload.totalPartitions, msg.payload.totalRecords);
  });

  useMessageListener<
    BaseMessage & { payload: { grappeId: string; percentage: number; processedRecords: number } }
  >('grappe:partitionProgress', (msg) => {
    useGrappeStore
      .getState()
      .updatePartition(msg.payload.grappeId, msg.payload.percentage, msg.payload.processedRecords);
  });

  useMessageListener<
    BaseMessage & { payload: { operationId: string; totalProcessed: number; totalFailed: number } }
  >('grappe:completed', (msg) => {
    useGrappeStore.getState().complete(msg.payload.totalProcessed, msg.payload.totalFailed);
  });

  return <>{children}</>;
};
