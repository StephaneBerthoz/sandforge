import type {
  AlertCondition,
  AlertDefinition,
  AlertInstance,
  AlertStatus,
} from '@sandforge/shared';

/** Callback invoked when an alert is triggered */
export type AlertNotifyFn = (alert: AlertInstance) => void;

/**
 * Evaluates metric values against alert definitions and manages alert lifecycle.
 * One condition of one org is one alert: raised when it starts, kept at the
 * value last read while it lasts, resolved when it ends. Supports cooldown
 * periods to prevent alert storms, and provides methods for acknowledging,
 * resolving, and dismissing alerts.
 */
export class AlertEngine {
  private readonly onNotify: AlertNotifyFn;
  private readonly definitions: Map<string, AlertDefinition> = new Map();
  /**
   * The last alert of each definition, per org (`<definitionId>:<orgId>`): one
   * engine serves every org of the window, and a cooldown kept per definition
   * let a breach in one org hide the same breach in the next org refreshed.
   */
  private readonly alerts: Map<string, AlertInstance> = new Map();
  /** When each definition last notified, per org, under the same key. */
  private readonly lastTriggered: Map<string, number> = new Map();
  /** The alerts raised, or whose status changed, since `takeChanged` was last asked. */
  private changed: Set<AlertInstance> = new Set();

  constructor(onNotify: AlertNotifyFn) {
    this.onNotify = onNotify;
  }

  /** Register a new alert definition */
  addDefinition(def: AlertDefinition): void {
    this.definitions.set(def.id, def);
  }

  /** Remove an alert definition by ID */
  removeDefinition(id: string): void {
    this.definitions.delete(id);
  }

  /** Return all registered alert definitions */
  getDefinitions(): AlertDefinition[] {
    return [...this.definitions.values()];
  }

  /**
   * Evaluate a metric value against all matching alert definitions.
   *
   * A condition that holds keeps its open alert, at the value read, and
   * notifies again once its cooldown is over, unless the user acknowledged it.
   * A condition that holds no more resolves its alert.
   *
   * @returns The first alert notified, or null when none is.
   */
  evaluate(metric: string, value: number, orgId: string): AlertInstance | null {
    let notified: AlertInstance | null = null;
    for (const def of this.definitions.values()) {
      if (!def.enabled || def.metric !== metric) {
        continue;
      }
      const alert = this.evaluateDefinition(def, value, orgId);
      if (alert) {
        this.lastTriggered.set(keyOf(def.id, orgId), Date.now());
        this.onNotify(alert);
        notified ??= alert;
      }
    }

    return notified;
  }

  /** What a value makes of a definition's alert: the alert to notify, or null. */
  private evaluateDefinition(
    def: AlertDefinition,
    value: number,
    orgId: string,
  ): AlertInstance | null {
    const key = keyOf(def.id, orgId);
    const last = this.alerts.get(key);
    const inCooldown = this.isInCooldown(def, key);

    if (!evaluateCondition(def.condition, value)) {
      if (last && isOpen(last)) this.changeStatus(last, 'resolved');
      return null;
    }

    if (last && (isOpen(last) || (last.status === 'resolved' && inCooldown))) {
      // Back over its threshold within the cooldown, it is the same alert: a
      // value that swings around the threshold would raise one at each read.
      if (!isOpen(last)) {
        delete last.resolvedAt;
        this.changeStatus(last, last.acknowledgedAt ? 'acknowledged' : 'active');
      }
      last.currentValue = value;
      last.message = messageOf(def, value);
      return inCooldown || last.status === 'acknowledged' ? null : last;
    }
    // Dismissed: out of the page until its cooldown is over.
    if (inCooldown) return null;

    const alert = this.createAlert(def, value, orgId);
    this.alerts.set(key, alert);
    this.changed.add(alert);
    return alert;
  }

  /**
   * The alerts raised, acknowledged, dismissed, resolved or opened again since
   * the last call, as they stand now: what the history has to write.
   */
  takeChanged(): AlertInstance[] {
    const changed = [...this.changed];
    this.changed = new Set();
    return changed;
  }

  /** Return all alerts that have not been resolved or dismissed */
  getActiveAlerts(): AlertInstance[] {
    return [...this.alerts.values()].filter(isOpen);
  }

  /** Mark an alert as acknowledged */
  acknowledgeAlert(id: string): void {
    this.changeStatusOf(id, 'acknowledged');
  }

  /** Mark an alert as resolved */
  resolveAlert(id: string): void {
    this.changeStatusOf(id, 'resolved');
  }

  /**
   * Restore previously persisted alerts into the engine.
   *
   * Only alerts with status `active` or `acknowledged` are restored;
   * resolved/dismissed alerts are skipped since they no longer need tracking.
   * Of several for one definition and org, which earlier versions raised one
   * after each cooldown, the latest is kept.
   *
   * @param alerts - The alert instances to restore from persistence.
   */
  restoreAlerts(alerts: AlertInstance[]): void {
    for (const alert of alerts) {
      if (!isOpen(alert)) continue;
      const key = keyOf(alert.definitionId, alert.orgId);
      const triggeredAt = Date.parse(alert.triggeredAt);
      const kept = this.alerts.get(key);
      if (kept && !(triggeredAt > Date.parse(kept.triggeredAt))) continue;
      this.alerts.set(key, alert);
      // Its cooldown carries over, as it would have had the session gone
      // on: without it every restart raised each open alert a second time.
      if (!Number.isNaN(triggeredAt) && triggeredAt > (this.lastTriggered.get(key) ?? 0)) {
        this.lastTriggered.set(key, triggeredAt);
      }
    }
  }

  /** Mark an alert as dismissed */
  dismissAlert(id: string): void {
    this.changeStatusOf(id, 'dismissed');
  }

  private changeStatusOf(id: string, status: AlertStatus): void {
    const alert = [...this.alerts.values()].find((a) => a.id === id);
    if (alert) this.changeStatus(alert, status);
  }

  private changeStatus(alert: AlertInstance, status: AlertStatus): void {
    alert.status = status;
    if (status === 'acknowledged') alert.acknowledgedAt ??= new Date().toISOString();
    if (status === 'resolved') alert.resolvedAt = new Date().toISOString();
    this.changed.add(alert);
  }

  private isInCooldown(def: AlertDefinition, key: string): boolean {
    const lastTime = this.lastTriggered.get(key);
    if (lastTime === undefined) {
      return false;
    }
    const cooldownMs = def.cooldownMinutes * 60 * 1000;
    return Date.now() - lastTime < cooldownMs;
  }

  private createAlert(def: AlertDefinition, value: number, orgId: string): AlertInstance {
    return {
      // Unique across sessions, not a count from 1: restored alerts keep their
      // ids, and a new alert-1 replaced the restored one in the active list
      // and in the history.
      id: `alert-${globalThis.crypto.randomUUID()}`,
      definitionId: def.id,
      severity: def.severity,
      status: 'active' as AlertStatus,
      message: messageOf(def, value),
      currentValue: value,
      threshold: def.condition.threshold,
      orgId,
      triggeredAt: new Date().toISOString(),
    };
  }
}

/** A definition's alert in an org. */
function keyOf(definitionId: string, orgId: string): string {
  return `${definitionId}:${orgId}`;
}

/** Whether an alert is still on the page. */
function isOpen(alert: AlertInstance): boolean {
  return alert.status === 'active' || alert.status === 'acknowledged';
}

/** What an alert says of the value read. */
function messageOf(def: AlertDefinition, value: number): string {
  return `${def.name}: ${def.metric} is ${value} (threshold: ${def.condition.threshold})`;
}

/** Evaluate whether a value satisfies an alert condition */
function evaluateCondition(condition: AlertCondition, value: number): boolean {
  switch (condition.operator) {
    case 'gt':
      return value > condition.threshold;
    case 'gte':
      return value >= condition.threshold;
    case 'lt':
      return value < condition.threshold;
    case 'lte':
      return value <= condition.threshold;
    case 'eq':
      return value === condition.threshold;
    case 'neq':
      return value !== condition.threshold;
  }
}
