import { create } from 'zustand';
import type { PayloadOf, SyncHistoryEntry } from '@sandforge/shared';
import { sayHandlerError } from '../hooks/useMessageResponse';
import { saveRefusedWords } from '../utils/saveRefused';
import { isExtensionMessage } from '../bridge/extensionMessage';
import { sendBridgeMessage } from '../bridge/sendBridgeMessage';
import i18n from '../i18n';
import { useNotificationStore } from './useNotificationStore';

/** Export format for history data. */
export type SyncExportFormat = 'csv' | 'json';

/** State and actions for the sync history panel. */
export interface SyncHistoryState {
  /** List of history entries, newest first. */
  entries: SyncHistoryEntry[];
  /** Currently selected entry for the detail view. */
  selectedEntry: SyncHistoryEntry | null;
  /** Whether a fetch operation is in progress. */
  loading: boolean;
  /** Last error message, if any. */
  error: string | null;
  /** Id of the `file:save` request whose answer has not arrived yet, if any. */
  pendingSaveId: string | null;
  /** Fetch the full list of sync history entries. */
  fetchHistory: () => void;
  /** Fetch details for a single history entry. */
  fetchDetail: (entryId: string) => void;
  /** The run whose entry opens once the list holds it, by its operation id; null when none. */
  pendingRun: string | null;
  /**
   * Fetch the list and open the entry of the run of `operationId` in it: the
   * way from a run's results to its history entry.
   */
  openRun: (operationId: string) => void;
  /** Clear the currently selected entry. */
  clearSelection: () => void;
  /** Re-run a sync from a history entry's config snapshot. */
  rerun: (entryId: string) => void;
  /** Export history data as CSV or JSON. */
  exportHistory: (format: SyncExportFormat, entryIds?: string[]) => void;
  /** Handle incoming messages from the extension host. */
  handleMessage: (message: unknown) => void;
}

/**
 * Ask the extension host to save an export.
 *
 * This used to build a Blob and click a detached anchor from module scope. A
 * webview is sandboxed without `allow-downloads`, so that frequently wrote
 * nothing, and a store cannot use the `useFileSave` hook the components use —
 * but it can send the same message, through the sender it already uses.
 *
 * @param data - The file content string.
 * @param filename - The suggested filename.
 * @param extension - Extension offered by the dialog filter, without the dot.
 * @returns The id of the request; the host's `file:save:response` carries it.
 */
function requestSave(data: string, filename: string, extension: string): string {
  return sendBridgeMessage('file:save', {
    suggestedName: filename,
    content: data,
    extensions: [extension],
  });
}

/**
 * Say what became of a save, the way `useFileSave` does for components: where
 * the file went, or why it was not written. A dismissed dialog is not news.
 *
 * This store used to rely on "whichever `useFileSave` is mounted" to announce
 * it, but a hook only takes answers to its own requests, so a history export
 * ended in silence — saved, refused or never written alike.
 */
function announceSave(outcome: PayloadOf<'file:save:response'> | undefined): void {
  const { addNotification } = useNotificationStore.getState();
  if (outcome?.status === 'saved') {
    addNotification({
      level: 'success',
      title: i18n.t('common.export'),
      message: i18n.t('common.exportSaved', { path: outcome.path }),
      autoDismissMs: 4000,
    });
    return;
  }
  if (outcome?.status === 'error') {
    addNotification({
      level: 'error',
      title: i18n.t('common.export'),
      message: saveRefusedWords(outcome, (key, vars) => i18n.t(key, vars)),
    });
  }
}

/** Zustand store for managing sync execution history. */
export const useSyncHistoryStore = create<SyncHistoryState>((set, get) => ({
  entries: [],
  selectedEntry: null,
  loading: false,
  error: null,
  pendingSaveId: null,
  pendingRun: null,

  openRun(operationId: string): void {
    set({ pendingRun: operationId });
    get().fetchHistory();
  },

  fetchHistory(): void {
    set({ loading: true, error: null });
    sendBridgeMessage('sync:history:list');
  },

  fetchDetail(entryId: string): void {
    set({ loading: true, error: null });
    sendBridgeMessage('sync:history:detail', { entryId });
  },

  clearSelection(): void {
    set({ selectedEntry: null });
  },

  rerun(entryId: string): void {
    sendBridgeMessage('sync:history:rerun', { entryId });
  },

  exportHistory(format: SyncExportFormat, entryIds?: string[]): void {
    sendBridgeMessage('sync:history:export', { format, entryIds });
  },

  handleMessage(message: unknown): void {
    if (!isExtensionMessage(message)) return;

    switch (message.type) {
      case 'sync:history:list:response': {
        const entries = message.payload?.entries ?? [];
        // The run a results page asked to open: its entry, once listed. One
        // the history does not hold leaves the list on screen.
        const pendingRun = get().pendingRun;
        const opened =
          pendingRun === null
            ? undefined
            : entries.find((entry) => entry.result.operationId === pendingRun);
        set({
          entries,
          loading: false,
          error: null,
          ...(pendingRun !== null ? { pendingRun: null } : {}),
          ...(opened ? { selectedEntry: opened } : {}),
        });
        break;
      }
      case 'sync:history:detail:response': {
        set({ selectedEntry: message.payload?.entry ?? null, loading: false, error: null });
        break;
      }
      case 'sync:history:export:response': {
        // Read as the extension sends it, which names no file: the store
        // names it from the format.
        const exported = message.payload;
        if (exported?.data) {
          const ext = exported.format === 'csv' ? 'csv' : 'json';
          set({ pendingSaveId: requestSave(exported.data, `sync-history.${ext}`, ext) });
        }
        break;
      }
      case 'file:save:response': {
        // Every save's answer reaches every listener: only the one answering
        // this store's own request is announced here, and only once.
        const pendingSaveId = get().pendingSaveId;
        if (pendingSaveId === null || message.correlationId !== pendingSaveId) break;
        set({ pendingSaveId: null });
        announceSave(message.payload);
        break;
      }
      case 'sync:history:error': {
        const { payload } = message;
        set({ loading: false, error: payload?.message ?? 'Unknown error' });
        // A run whose configuration a run refuses is said why in the language of the page.
        sayHandlerError('sync:history:rerun', 'sync:history:error', payload, (error) => {
          set((now) => (now.error === payload?.message ? { error } : {}));
        });
        break;
      }
      default:
        break;
    }
  },
}));
