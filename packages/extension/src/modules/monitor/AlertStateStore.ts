import { asOneChange, type ConfigStore } from '../../core/storage/ConfigStore.js';
import type { AlertDefinition, AlertInstance } from '@sandforge/shared';

/** Key prefix for alert state entries in the config store. */
const ALERT_PREFIX = 'alert:state:';

/** Config store category for alert data. */
const ALERT_CATEGORY = 'alerts';

/** Maximum number of history entries retained (FIFO). */
const MAX_HISTORY_SIZE = 500;

/**
 * Persists alert state (active alerts, definitions, and history) to ConfigStore.
 *
 * A thin facade over ConfigStore with a dedicated key prefix and category.
 */
export class AlertStateStore {
  /** @param configStore - The configuration store backend. */
  constructor(private readonly configStore: ConfigStore) {}

  /**
   * Persist the current active alerts array.
   *
   * @param alerts - The active alert instances to persist.
   */
  saveAlerts(alerts: AlertInstance[]): void {
    this.configStore.set(`${ALERT_PREFIX}active`, alerts, ALERT_CATEGORY);
  }

  /**
   * Load persisted active alerts.
   *
   * @returns The stored alert instances, or an empty array if nothing is persisted.
   */
  loadAlerts(): AlertInstance[] {
    const raw = this.configStore.get<AlertInstance[]>(`${ALERT_PREFIX}active`);
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw;
  }

  /**
   * Persist alert definitions.
   *
   * @param definitions - The alert definitions to persist.
   */
  saveDefinitions(definitions: AlertDefinition[]): void {
    this.configStore.set(`${ALERT_PREFIX}definitions`, definitions, ALERT_CATEGORY);
  }

  /**
   * Load persisted alert definitions.
   *
   * @returns The stored definitions, or an empty array if nothing is persisted.
   */
  loadDefinitions(): AlertDefinition[] {
    const raw = this.configStore.get<AlertDefinition[]>(`${ALERT_PREFIX}definitions`);
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw;
  }

  /**
   * Write alerts to the history: an alert it holds already is replaced in its
   * place, as what became of it (acknowledged, dismissed, resolved) is part of
   * the history; the others are appended (capped at 500 FIFO).
   *
   * @param alerts - The alerts raised or changed.
   */
  saveHistory(alerts: AlertInstance[]): void {
    if (alerts.length === 0) return;
    asOneChange(this.configStore, () => this.addToHistory(alerts));
  }

  private addToHistory(alerts: AlertInstance[]): void {
    const existing = this.loadHistory();
    const changed = new Map(alerts.map((a) => [a.id, a]));
    const replaced = existing.map((a) => changed.get(a.id) ?? a);
    const existingIds = new Set(existing.map((a) => a.id));
    const newEntries = [...changed.values()].filter((a) => !existingIds.has(a.id));
    if (newEntries.length === 0 && JSON.stringify(replaced) === JSON.stringify(existing)) {
      return;
    }

    const combined = [...replaced, ...newEntries];
    const trimmed =
      combined.length > MAX_HISTORY_SIZE
        ? combined.slice(combined.length - MAX_HISTORY_SIZE)
        : combined;

    this.configStore.set(`${ALERT_PREFIX}history`, trimmed, ALERT_CATEGORY);
  }

  /**
   * Close the entries the history holds as open that are open no more. Earlier
   * versions wrote an alert there when it was raised and never again: it read
   * active for good. Which of its two ends it had is not known; "dismissed"
   * claims no date, where "resolved" would, and `endUnknown` marks it as an
   * alert nobody is known to have dismissed.
   *
   * @param openIds - The alerts still open.
   */
  closeHistory(openIds: ReadonlySet<string>): void {
    const existing = this.loadHistory();
    const isStale = (a: AlertInstance): boolean =>
      (a.status === 'active' || a.status === 'acknowledged') && !openIds.has(a.id);
    if (!existing.some(isStale)) return;
    this.configStore.set(
      `${ALERT_PREFIX}history`,
      existing.map((a) =>
        isStale(a) ? { ...a, status: 'dismissed' as const, endUnknown: true as const } : a,
      ),
      ALERT_CATEGORY,
    );
  }

  /**
   * Load the full alert history.
   *
   * @returns The stored history array, or an empty array if nothing is persisted.
   */
  loadHistory(): AlertInstance[] {
    const raw = this.configStore.get<AlertInstance[]>(`${ALERT_PREFIX}history`);
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw;
  }
}
