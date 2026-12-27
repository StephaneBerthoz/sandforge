import { create } from 'zustand';
import type { SyncScheduleEntry } from '@sandforge/shared';
import { isExtensionMessage } from '../bridge/extensionMessage';
import { isRequestFromHere, sendBridgeMessage } from '../bridge/sendBridgeMessage';

/** Fields required to create or update a schedule (server computes nextRunAt, lastRunAt, lastResult). */
export type SyncScheduleUpsertPayload = Omit<
  SyncScheduleEntry,
  'nextRunAt' | 'lastRunAt' | 'lastResult'
>;

/** State and actions for the sync schedule management panel. */
export interface SyncScheduleState {
  /** List of all sync schedules. */
  schedules: SyncScheduleEntry[];
  /** Whether a fetch operation is in progress. */
  loading: boolean;
  /** Last error message, if any. */
  error: string | null;
  /** Fetch all sync schedules from the extension. */
  fetchSchedules: () => void;
  /** Create or update a schedule. */
  upsertSchedule: (schedule: SyncScheduleUpsertPayload) => void;
  /** Toggle a schedule between enabled and paused. */
  toggleSchedule: (scheduleId: string, enabled: boolean) => void;
  /** Delete a schedule permanently. */
  deleteSchedule: (scheduleId: string) => void;
  /** Handle incoming messages from the extension host. */
  handleMessage: (message: unknown) => void;
}

/** Zustand store for managing sync schedules. */
export const useSyncScheduleStore = create<SyncScheduleState>((set) => ({
  schedules: [],
  loading: false,
  error: null,

  fetchSchedules(): void {
    set({ loading: true, error: null });
    sendBridgeMessage('sync:schedule:list');
  },

  upsertSchedule(schedule: SyncScheduleUpsertPayload): void {
    set({ loading: true, error: null });
    sendBridgeMessage('sync:schedule:upsert', { schedule });
  },

  toggleSchedule(scheduleId: string, enabled: boolean): void {
    sendBridgeMessage('sync:schedule:toggle', { scheduleId, enabled });
  },

  deleteSchedule(scheduleId: string): void {
    sendBridgeMessage('sync:schedule:delete', { scheduleId });
  },

  handleMessage(message: unknown): void {
    if (!isExtensionMessage(message)) return;

    switch (message.type) {
      case 'sync:schedule:list:response': {
        set({ schedules: message.payload?.schedules ?? [], loading: false, error: null });
        break;
      }
      case 'sync:schedule:upsert:response': {
        const schedule = message.payload?.schedule;
        if (schedule) {
          set((state) => {
            const exists = state.schedules.some((s) => s.id === schedule.id);
            const schedules = exists
              ? state.schedules.map((s) => (s.id === schedule.id ? schedule : s))
              : [...state.schedules, schedule];
            return { schedules, loading: false, error: null };
          });
        }
        break;
      }
      case 'sync:schedule:toggle:response': {
        const toggledId = message.payload?.scheduleId;
        const enabled = message.payload?.enabled;
        if (toggledId !== undefined && enabled !== undefined) {
          set((state) => ({
            schedules: state.schedules.map((s) => (s.id === toggledId ? { ...s, enabled } : s)),
            error: null,
          }));
        }
        break;
      }
      case 'sync:schedule:delete:response': {
        const deletedId = message.payload?.scheduleId;
        if (deletedId) {
          set((state) => ({
            schedules: state.schedules.filter((s) => s.id !== deletedId),
            error: null,
          }));
        }
        break;
      }
      case 'sync:schedule:error': {
        // Every open panel receives the refusal; only the one that sent the
        // request shows it.
        const { correlationId, payload } = message;
        if (correlationId !== undefined && !isRequestFromHere(correlationId)) break;
        set({ loading: false, error: payload?.message ?? 'Unknown error' });
        break;
      }
      default:
        break;
    }
  },
}));
