import type { UUID } from '@sandforge/shared';
import { expiredScratchDate } from '@sandforge/shared';
import type { OrgRegistry } from './OrgRegistry';
import type { OrgManager } from './OrgManager';
import { getJsforceConnection, withDeadline } from './ConnectionHelper';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { sandboxTypesThrough, type OpenedOrg } from './sandboxTypes.js';

/**
 * Longest the sweep waits for one org before moving on to the next. The
 * connection path bounds its own CLI calls and identity checks, but a refresh
 * chains several of them; this cap is what guarantees an org that never
 * answers costs the orgs after it at most this long.
 */
const ORG_VALIDATION_DEADLINE_MS = 45_000;

/** Dependencies for {@link validateOrgsOnStartup}. */
export interface StartupValidationDeps {
  orgManager: OrgManager;
  orgRegistry: OrgRegistry;
  log: (message: string) => void;
  /** The current time; a test passes a fixed one. */
  now?: () => Date;
  /**
   * Reads the kind of each sandbox among the orgs the sweep connected,
   * through the connections it opened (`sandboxTypesThrough` by default).
   */
  sandboxTypes?: (opened: OpenedOrg[]) => Promise<void>;
}

/**
 * Proactively validate every registered org once per window, so an expired
 * token is refreshed (via the SF CLI self-heal in getJsforceConnection) BEFORE
 * the user's first operation hits an auth wall mid-run. The activation root
 * runs it when the first SandForge view opens: run at activation, it loaded
 * jsforce and called every org in every VS Code window, SandForge shown or not.
 * A scratch org past its expiration date is marked `expired` without a call.
 *
 * Per-org statuses are updated with the RESULT (`connected` / `expired` /
 * `error`), which feeds the sidebar tree and org pickers through the
 * OrgManager change events. There is deliberately no intermediate
 * `refreshing` flip: flipping every org before its check made connected
 * counters visibly tick down one by one during the sweep.
 *
 * Sequential by design: each check may spawn an `sf org display` CLI call and
 * orgs are few — parallelism would only contend on the CLI's auth store. Each
 * org gets at most ORG_VALIDATION_DEADLINE_MS, after which it is marked
 * `error` and the sweep moves on. A check that succeeds after its deadline
 * marks the org `connected`, unless its status is no longer `error` by then; a
 * late failure leaves `error` in place. The
 * deadline only stops waiting: the abandoned check may still be running its
 * CLI calls (and saving a refreshed token) while the next org is checked, so
 * past a deadline two checks can reach the auth store at once.
 * Never throws: one org's failure must not skip the others, and a startup
 * probe must never break activation.
 *
 * Once every org was checked, the kind of each sandbox connected is read
 * through the connections the sweep opened (`sandboxTypes.ts`): what the
 * badge, Back into service and the launcher read, and what a refresh may
 * have changed since the window before.
 */
export async function validateOrgsOnStartup(deps: StartupValidationDeps): Promise<void> {
  const { orgManager, orgRegistry, log } = deps;
  const orgs = orgManager.getAllOrgs();
  if (orgs.length === 0) {
    return;
  }

  log(`[startup] Validating ${orgs.length} registered org(s) in the background…`);
  const today = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  const opened: OpenedOrg[] = [];
  for (const org of orgs) {
    const orgId = org.id as UUID;
    const expiredOn = expiredScratchDate(org, today);
    if (expiredOn) {
      orgManager.updateStatus(orgId, 'expired');
      log(
        `[startup] Org "${org.alias}" is a scratch org that expired on ${expiredOn}: not checked.`,
      );
      continue;
    }
    // No intermediate 'refreshing' flip: status changes only on a RESULT.
    // Flipping every org to 'refreshing' first made connected-counts tick
    // down one by one during the sweep — the panel looked like orgs were
    // dying in slow motion.
    const deadlineMessage = `validation did not finish within ${ORG_VALIDATION_DEADLINE_MS / 1000} s`;
    const connecting = getJsforceConnection(org.id, orgRegistry, orgManager, { unasked: true });
    try {
      const connection = await withDeadline(
        connecting,
        ORG_VALIDATION_DEADLINE_MS,
        deadlineMessage,
      );
      opened.push({ org, connection });
      orgManager.updateStatus(orgId, 'connected');
      log(`[startup] Org "${org.alias}" connected.`);
    } catch (err: unknown) {
      const message = extractErrorMessage(err);
      // Auth problems are user-actionable (re-login) → 'expired'; anything
      // else (network, breaker open, no answer in time…) is a plain 'error'.
      const authRelated = /^ORG_AUTH_EXPIRED:|No credentials/.test(message);
      orgManager.updateStatus(orgId, authRelated ? 'expired' : 'error');
      log(`[startup] Org "${org.alias}" validation failed: ${message}`);

      // A slow org that does answer would otherwise keep the 'error' set
      // above until something else happened to update it. Only an 'error'
      // is corrected: any other status was set since, by someone who knows
      // more than this sweep.
      if (err instanceof Error && err.message === deadlineMessage) {
        void connecting
          .then(() => {
            if (orgManager.getOrg(orgId)?.status !== 'error') return;
            orgManager.updateStatus(orgId, 'connected');
            log(`[startup] Org "${org.alias}" answered after the deadline: connected.`);
          })
          .catch(() => undefined);
      }
    }
  }

  const sandboxTypes =
    deps.sandboxTypes ?? ((each) => sandboxTypesThrough(each, { orgManager, orgRegistry, log }));
  try {
    await sandboxTypes(opened);
  } catch (err: unknown) {
    log(`[startup] Sandbox kinds not read: ${extractErrorMessage(err)}`);
  }
}
