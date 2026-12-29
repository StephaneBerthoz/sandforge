import type { SalesforceOrg, ConnectionConfig, OrgStatus, UUID } from '@sandforge/shared';
import {
  PRODUCTION_ORG_COLOR,
  guardTierOf,
  isDevelopmentOrg,
  orgRegistrationOf,
  registeredOrgType,
} from '@sandforge/shared';
import type { ConfigStore } from '../storage/ConfigStore';
import type { SecretVault } from '../storage/SecretVault';
import type { OrgManager } from './OrgManager';
import { logger } from '../../logger.js';

/** Key prefix for org metadata in ConfigStore */
const ORG_KEY_PREFIX = 'org.';
/** Key prefix for org credentials in SecretVault */
const CRED_KEY_PREFIX = 'org-cred.';
/** ConfigStore category for orgs */
const ORG_CATEGORY = 'orgs';

/**
 * Deadline for a single SecretStorage read, in ms.
 *
 * Startup validation (`validateOrgsOnStartup`) walks every registered org
 * SEQUENTIALLY, and each org's check begins with this read — it is the first
 * `await` in `getJsforceConnection`. VS Code backs SecretStorage with the OS
 * keyring (libsecret/gnome-keyring on Linux, and the same path over Remote-SSH
 * or in a container), which does not always answer: with no keyring daemon
 * running, or a keyring whose unlock dialog nothing can display, the promise
 * simply never settles. Unbounded, that single read ends the sweep on org 1 —
 * orgs 2..n are never validated for the rest of the session and their status
 * stays whatever it was when the window opened.
 *
 * 10 s is deliberately generous: a locked keyring that DOES show an unlock
 * prompt must have time to be answered, and a read that is merely slow must
 * still return its token rather than be cut off. It bounds a hang, it does not
 * try to be a latency budget.
 */
const VAULT_READ_TIMEOUT_MS = 10_000;

/**
 * Persistence layer for orgs.
 * Metadata is stored in ConfigStore, credentials in SecretVault.
 * On startup, loadAll() populates OrgManager from ConfigStore.
 */
/**
 * Give a stored org the shape its type promises.
 *
 * `getByCategory` returns JSON parsed with no shape check, and entries written
 * by older builds are missing fields the type declares as required —
 * `saveOrg` has said so in a comment for as long as it has guarded against it.
 * Nothing guarded the read, so such an entry reached the webview with
 * `tags: undefined`, and the Organizations page — the first page most people
 * open — read it without a guard and crashed into its error boundary. The org
 * list is untrusted input; this is where it stops being one.
 */
export function healStoredOrg(org: SalesforceOrg): SalesforceOrg {
  const healed: SalesforceOrg = {
    ...org,
    tags: Array.isArray(org.tags) ? org.tags : [],
    appearance: {
      color: org.appearance?.color ?? '#4a9eff',
      icon: org.appearance?.icon ?? 'cloud',
      position: org.appearance?.position ?? 0,
    },
  };
  return retypedDeveloperEdition(healed);
}

/**
 * A Developer Edition org an earlier build registered as a production org,
 * read as the `Developer` org it is (`registeredOrgType`): its badge, the
 * banners and every guard read the type. Its safety tier goes with the type,
 * and so does the production red it was given — a colour the user picked is
 * kept. Any other org comes back as it is.
 */
function retypedDeveloperEdition(org: SalesforceOrg): SalesforceOrg {
  if (org.orgType === registeredOrgType(org.orgType, org.metadata?.edition)) return org;
  const { safetyTier, color } = orgRegistrationOf('Developer');
  return {
    ...org,
    orgType: 'Developer',
    safetyTier,
    appearance: {
      ...org.appearance,
      color: org.appearance.color === PRODUCTION_ORG_COLOR ? color : org.appearance.color,
    },
  };
}

/**
 * The kind read of a stored sandbox, kept when the same sandbox is saved again
 * without one: nothing when the incoming org gives its own, or is no sandbox.
 */
function keptSandboxType(
  stored: SalesforceOrg,
  incoming: SalesforceOrg,
): Pick<SalesforceOrg, 'sandboxType' | 'sandboxTypeFrom'> {
  if (incoming.sandboxType !== undefined || incoming.orgType !== 'Sandbox') return {};
  if (stored.orgType !== 'Sandbox' || stored.sandboxType === undefined) return {};
  return {
    sandboxType: stored.sandboxType,
    ...(stored.sandboxTypeFrom !== undefined ? { sandboxTypeFrom: stored.sandboxTypeFrom } : {}),
  };
}

/**
 * The status of an org loaded again: the one it has here when a call to it said
 * so, and the stored one otherwise. The stored one is of the day the org was
 * connected: taken over an org whose session ended, it put its card back on
 * Connected, without Reconnect, as the next panel opened. An org a call only
 * did not reach is shown as stored, as it was before.
 */
function statusKept(here: SalesforceOrg | undefined, stored: SalesforceOrg): OrgStatus {
  return here?.status === 'expired' || here?.status === 'connected' ? here.status : stored.status;
}

export class OrgRegistry {
  constructor(
    private configStore: ConfigStore,
    private secretVault: SecretVault,
    private orgManager: OrgManager,
  ) {}

  /**
   * Load all persisted orgs into OrgManager. Called at extension startup.
   *
   * Self-healing: entries are deduped by their Salesforce `orgId` field, not
   * by storage key. Builds from before the `orgId`-as-id scheme wrote entries
   * under different keys for the same org — such ghost copies carry stale (or
   * no) credentials, show up as duplicates in every org list, and their
   * failed auth attempts keep the "authentication expired" loop alive. The
   * canonical survivor is the entry whose key matches its orgId; the others
   * are pruned from ConfigStore and SecretVault.
   *
   * Every panel opened loads them again: an org already here keeps the status
   * its last call gave it ({@link statusKept}).
   */
  loadAll(): void {
    const entries = this.configStore.getByCategory(ORG_CATEGORY);
    const byOrgId = new Map<string, { key: string; org: SalesforceOrg }>();
    const staleKeys: string[] = [];

    for (const [key, value] of Object.entries(entries)) {
      if (!key.startsWith(ORG_KEY_PREFIX)) continue;
      const org = healStoredOrg(value as SalesforceOrg);
      const identity = org.orgId ?? org.id;
      const entryId = key.slice(ORG_KEY_PREFIX.length);

      const existing = byOrgId.get(identity);
      if (!existing) {
        byOrgId.set(identity, { key, org });
        continue;
      }
      // Duplicate identity: keep the entry whose key matches the identity
      // (canonical scheme). If neither matches, keep the first deterministically.
      if (entryId === identity) {
        staleKeys.push(existing.key);
        byOrgId.set(identity, { key, org });
      } else {
        staleKeys.push(key);
      }
    }

    for (const key of staleKeys) {
      this.configStore.delete(key);
      const ghostId = key.slice(ORG_KEY_PREFIX.length);
      this.secretVault.deleteSecret(`${CRED_KEY_PREFIX}${ghostId}`).catch(() => undefined);
      this.orgManager.removeOrg(ghostId as UUID);
      logger.warn('Pruned duplicate org entry (same orgId as a canonical entry)', { key });
    }

    for (const { org } of byOrgId.values()) {
      this.orgManager.addOrg({ ...org, status: statusKept(this.orgManager.getOrg(org.id), org) });
    }
  }

  /**
   * Persist org metadata and optional credentials.
   *
   * A CLI re-import and a reconnect build the org afresh, with a default
   * alias, colour, icon and no tags. Saving that over a stored org used to
   * wipe what the user set in the edit dialog. When the org is already
   * stored, those four keep their stored values, and so does its Staging
   * mark, which Production Guard reads, the kind read of a sandbox, which
   * the import does not read (`sandboxTypes.ts`), and its Dev Hub mark;
   * everything Salesforce owns (status, instance URL, type, safety tier,
   * metadata) is taken from the incoming org. The production red an org stored
   * as a production org was given goes with that type, as it does at load:
   * retyped since, imported again or reconnected, a Developer Edition org kept
   * it beside its new badge.
   */
  async saveOrg(org: SalesforceOrg, credentials?: ConnectionConfig): Promise<void> {
    const key = `${ORG_KEY_PREFIX}${org.id}`;
    const stored = this.configStore.get<SalesforceOrg>(key);
    // The stored entry is JSON parsed without a shape check, and entries
    // written by older builds can be missing `appearance` or `tags`. Each
    // borrowed field falls back to the incoming org so such an entry is
    // overwritten rather than turning the save into a failure.
    const retypedFromProduction =
      stored !== undefined && guardTierOf(stored) === 'production' && isDevelopmentOrg(org);
    const storedColor =
      retypedFromProduction && stored.appearance?.color === PRODUCTION_ORG_COLOR
        ? undefined
        : stored?.appearance?.color;
    const merged: SalesforceOrg = stored
      ? {
          ...org,
          alias: stored.alias ?? org.alias,
          appearance: {
            ...org.appearance,
            color: storedColor ?? org.appearance.color,
            icon: stored.appearance?.icon ?? org.appearance.icon,
          },
          tags: stored.tags ?? org.tags,
          ...(stored.staging !== undefined ? { staging: stored.staging } : {}),
          ...keptSandboxType(stored, org),
          // An import that did not read the org's name keeps the one read before.
          ...(org.organizationName === undefined && stored.organizationName !== undefined
            ? { organizationName: stored.organizationName }
            : {}),
          // A Dev Hub stays one: a sign-in that reads no file of the CLI keeps the mark.
          ...(org.devHub === undefined && stored.devHub === true ? { devHub: true as const } : {}),
        }
      : org;
    this.configStore.set(key, merged, ORG_CATEGORY);
    this.orgManager.addOrg(merged);

    if (credentials) {
      await this.secretVault.storeObject(`${CRED_KEY_PREFIX}${org.id}`, credentials);
    }
  }

  /**
   * Remove org from both stores and OrgManager. Its credentials go first: a
   * keyring that does not let them go leaves the org whole, to be removed
   * again, where one off the list left its token behind with nothing to
   * delete it by.
   */
  async removeOrg(orgId: string): Promise<void> {
    await this.secretVault.deleteSecret(`${CRED_KEY_PREFIX}${orgId}`);
    this.configStore.delete(`${ORG_KEY_PREFIX}${orgId}`);
    this.orgManager.removeOrg(orgId);
  }

  /**
   * Retrieve stored credentials for an org.
   *
   * Bounded by {@link VAULT_READ_TIMEOUT_MS}: an unreachable keyring must fail
   * the org, not the activation. It REJECTS on the deadline instead of
   * resolving `undefined`, because `undefined` reads as "no credentials
   * stored" — the caller would tell the user to reconnect an org whose token
   * is perfectly fine, and the startup sweep would mark it `expired` instead
   * of `error`.
   */
  async getCredentials(orgId: string): Promise<ConnectionConfig | undefined> {
    const pending = this.secretVault.getObject<ConnectionConfig>(`${CRED_KEY_PREFIX}${orgId}`);
    // Once the deadline wins the race nothing is listening to `pending` any
    // more; a late rejection would land as an unhandled rejection in the host.
    void pending.catch(() => undefined);

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                `Secret storage did not answer within ${VAULT_READ_TIMEOUT_MS} ms for org "${orgId}" — the OS keyring may be locked or unavailable.`,
              ),
            );
          }, VAULT_READ_TIMEOUT_MS);
        }),
      ]);
    } finally {
      // Always clear it: a 10 s timer left armed on every credential read
      // would keep the host's event loop busy for nothing.
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Update only the metadata (no credential change). */
  updateOrgMetadata(org: SalesforceOrg): void {
    this.configStore.set(`${ORG_KEY_PREFIX}${org.id}`, org, ORG_CATEGORY);
    this.orgManager.addOrg(org);
  }
}
