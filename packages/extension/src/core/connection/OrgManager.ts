import type { SalesforceOrg, OrgStatus, UUID } from '@sandforge/shared';
import { logger } from '../../logger.js';
import { extractErrorMessage } from '../common/extractErrorMessage.js';

/** Event emitted when org state changes */
export interface OrgManagerEvent {
  /** `sessionEnded` is a status change too: the org refused its session while an operation used it. */
  type: 'added' | 'removed' | 'updated' | 'statusChanged' | 'sessionEnded';
  orgId: UUID;
  org?: SalesforceOrg;
}

/** Listener function type */
export type OrgManagerListener = (event: OrgManagerEvent) => void;

/**
 * Manages the lifecycle of Salesforce org connections.
 * Acts as the central registry for all connected orgs.
 */
export class OrgManager {
  private orgs: Map<UUID, SalesforceOrg> = new Map();
  private listeners: Set<OrgManagerListener> = new Set();
  /** The orgs marked expired while whoever met the refusal asks for their session again. */
  private readonly renewing: Set<UUID> = new Set();

  /**
   * Register a listener for org change events.
   * @returns An unsubscribe function removing the listener.
   */
  onOrgChange(listener: OrgManagerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Remove a listener */
  offOrgChange(listener: OrgManagerListener): void {
    this.listeners.delete(listener);
  }

  private emit(event: OrgManagerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        logger.warn('OrgManager listener threw', {
          error: extractErrorMessage(err),
        });
      }
    }
  }

  /** Add or update an org */
  addOrg(org: SalesforceOrg): void {
    const existing = this.orgs.has(org.id);
    this.orgs.set(org.id, org);
    if (org.status !== 'expired') this.renewing.delete(org.id);
    this.emit({ type: existing ? 'updated' : 'added', orgId: org.id, org });
  }

  /** Remove an org by ID */
  removeOrg(orgId: UUID): boolean {
    const existed = this.orgs.delete(orgId);
    this.renewing.delete(orgId);
    if (existed) {
      this.emit({ type: 'removed', orgId });
    }
    return existed;
  }

  /** Get an org by ID */
  getOrg(orgId: UUID): SalesforceOrg | undefined {
    return this.orgs.get(orgId);
  }

  /** Get all orgs */
  getAllOrgs(): SalesforceOrg[] {
    return Array.from(this.orgs.values());
  }

  /** Update org status */
  updateStatus(orgId: UUID, status: OrgStatus): boolean {
    return this.setStatus(orgId, status, 'statusChanged');
  }

  /**
   * An org refused its session in the middle of an operation: it is expired
   * from here on, and whoever offers its Reconnect is told so. Said once: the
   * calls of the same operation are each refused.
   *
   * @param options.renewing - The operation asks for the session again, which
   *   renews it: the org is marked expired, and its Reconnect is offered only
   *   once the session is said ended without this, the renewal having failed.
   */
  endSession(orgId: UUID, { renewing = false }: { renewing?: boolean } = {}): boolean {
    const expired = this.orgs.get(orgId)?.status === 'expired';
    if (renewing) {
      if (expired || !this.setStatus(orgId, 'expired', 'statusChanged')) return false;
      this.renewing.add(orgId);
      return true;
    }
    if (expired && !this.renewing.delete(orgId)) return false;
    return this.setStatus(orgId, 'expired', 'sessionEnded');
  }

  private setStatus(orgId: UUID, status: OrgStatus, type: OrgManagerEvent['type']): boolean {
    const org = this.orgs.get(orgId);
    if (!org) return false;
    const updated = { ...org, status };
    this.orgs.set(orgId, updated);
    if (status !== 'expired') this.renewing.delete(orgId);
    this.emit({ type, orgId, org: updated });
    return true;
  }

  /** Find orgs by tag */
  findByTag(tag: string): SalesforceOrg[] {
    return this.getAllOrgs().filter((org) => org.tags.includes(tag));
  }

  /** Get the number of connected orgs */
  get connectedCount(): number {
    return this.getAllOrgs().filter((org) => org.status === 'connected').length;
  }

  /** Clear all orgs */
  clear(): void {
    const orgIds = Array.from(this.orgs.keys());
    this.orgs.clear();
    this.renewing.clear();
    for (const orgId of orgIds) {
      this.emit({ type: 'removed', orgId });
    }
  }

  /** Dispose the manager */
  dispose(): void {
    this.listeners.clear();
    this.orgs.clear();
  }
}
