/**
 * The kind of each registered sandbox — Developer, Developer Pro, Partial
 * Copy or Full —, read as it is connected and each time the first SandForge
 * view of a window checks every org (`startupValidation.ts`), and kept on its
 * entry (`sandboxType`, `sandboxTypeFrom`).
 *
 * Nothing read it before: the badge promised DEV, DEV PRO, PARTIAL and FULL
 * and always read SANDBOX, Back into service asked to mask a Developer
 * sandbox no record of production was ever copied into, and the launcher
 * offered to fill a Full copy holding production's people with demo data, as
 * it does an empty Developer Edition org.
 *
 * A production org lists its sandboxes, with their license
 * (`SandboxInfo.LicenseType`): read when one is connected that the sandbox can
 * belong to, by its My Domain or its username (`isSandboxOf`). Otherwise the
 * sandbox's data storage tells its kind (`sandboxTypeOfStorage`), and the
 * org card says it was deduced. A scratch org, a Developer Edition org and a
 * production org are never asked: their type says what they are.
 *
 * Reads only, of what each org lists of itself; no value of a record. One
 * that fails leaves the kind known before, and says why in the log.
 */

import * as z from 'zod';
import type { Connection } from 'jsforce';
import type { SalesforceOrg, SandboxType, SandboxTypeSource } from '@sandforge/shared';
import { registeredOrgType, sandboxTypeOfLicense, sandboxTypeOfStorage } from '@sandforge/shared';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { isSandboxOf, mayBeSandboxOf } from '../../modules/monitor/SandboxRefreshDetector.js';
import { getJsforceConnection, withDeadline } from './ConnectionHelper.js';
import type { OrgManager } from './OrgManager';
import type { OrgRegistry } from './OrgRegistry';

/** What reading a kind sends through a connection: `/limits`, and a Tooling query. */
export type SandboxTypeConnection = Pick<Connection, 'request' | 'tooling'>;

/** A registered org, and a connection to it that answered its identity check. */
export interface OpenedOrg {
  org: SalesforceOrg;
  connection: SandboxTypeConnection;
}

/** What keeps the kinds read: the registry, and the log that says what was read. */
export interface SandboxTypeDeps {
  orgManager: OrgManager;
  orgRegistry: OrgRegistry;
  log: (message: string) => void;
}

/** A production org's sandboxes are few: past this, the list is cut there. */
const SANDBOX_LIST_BOUND = 500;

/** The sandboxes a production org lists, by name, with their license. */
export const SANDBOX_LIST_SOQL = `SELECT SandboxName, LicenseType FROM SandboxInfo LIMIT ${SANDBOX_LIST_BOUND}`;

/** Longest one read waits: jsforce bounds none, and an org that never answers holds nothing else. */
const READ_TIMEOUT_MS = 15_000;

const sandboxListSchema = z.object({
  records: z.array(z.object({ SandboxName: z.string(), LicenseType: z.unknown() }).loose()),
});

const limitsSchema = z.object({ DataStorageMB: z.object({ Max: z.number() }).loose() }).loose();

/** A sandbox's kind, and where it was read. */
interface Reading {
  sandboxType: SandboxType;
  from: SandboxTypeSource;
  /** The data storage it was deduced from, in MB. */
  dataStorageMaxMB?: number;
}

/** Whether an entry is a sandbox: its type, never its storage, says so. */
function isSandbox(org: SalesforceOrg): boolean {
  return registeredOrgType(org.orgType, org.metadata?.edition) === 'Sandbox';
}

/** Whether an entry is a production org, which lists its sandboxes. */
function isProduction(org: SalesforceOrg): boolean {
  return registeredOrgType(org.orgType, org.metadata?.edition) === 'Production';
}

/** `read`, given up on past {@link READ_TIMEOUT_MS}. */
function bounded<T>(read: PromiseLike<T>, what: string): Promise<T> {
  return withDeadline(
    Promise.resolve(read),
    READ_TIMEOUT_MS,
    `${what} did not answer within ${READ_TIMEOUT_MS / 1000} s`,
  );
}

/** The sandboxes `production` lists, each with its license type as the org gives it. */
async function sandboxListOf(
  production: OpenedOrg,
): Promise<Array<{ name: string; licenseType: unknown }>> {
  const answer = sandboxListSchema.parse(
    await bounded(production.connection.tooling.query(SANDBOX_LIST_SOQL), 'the sandbox list'),
  );
  return answer.records.map((row) => ({ name: row.SandboxName, licenseType: row.LicenseType }));
}

/** The data storage of `sandbox`, in MB, as its `/limits` says it; undefined when they do not. */
async function dataStorageOf(sandbox: OpenedOrg): Promise<number | undefined> {
  const limits = limitsSchema.safeParse(
    await bounded(sandbox.connection.request({ method: 'GET', url: '/limits' }), 'its limits'),
  );
  return limits.success ? limits.data.DataStorageMB.Max : undefined;
}

/**
 * The kind of each sandbox of `sandboxes`, by its entry id: from the list of
 * a production org of `productions` that names it, else from its data
 * storage. A sandbox neither tells is left out.
 */
async function readingsOf(
  sandboxes: readonly OpenedOrg[],
  productions: readonly OpenedOrg[],
  log: (message: string) => void,
): Promise<Map<string, Reading>> {
  const lists: Array<{
    production: SalesforceOrg;
    listed: Array<{ name: string; licenseType: unknown }>;
  }> = [];
  for (const production of productions) {
    try {
      lists.push({ production: production.org, listed: await sandboxListOf(production) });
    } catch (err: unknown) {
      log(
        `[sandbox-type] ${production.org.alias} did not list its sandboxes ` +
          `(${extractErrorMessage(err)}): their data storage tells their kind`,
      );
    }
  }
  const readings = new Map<string, Reading>();
  for (const sandbox of sandboxes) {
    const licensed = lists
      .flatMap(({ production, listed }) =>
        listed.filter((entry) => isSandboxOf(production, sandbox.org, entry.name)),
      )
      .map((entry) => sandboxTypeOfLicense(entry.licenseType))
      .find((kind) => kind !== undefined);
    if (licensed !== undefined) {
      readings.set(sandbox.org.id, { sandboxType: licensed, from: 'license' });
      continue;
    }
    try {
      const mb = await dataStorageOf(sandbox);
      if (mb === undefined) {
        log(`[sandbox-type] ${sandbox.org.alias}: its limits give no data storage, kind not known`);
        continue;
      }
      readings.set(sandbox.org.id, {
        sandboxType: sandboxTypeOfStorage(mb),
        from: 'storage',
        dataStorageMaxMB: mb,
      });
    } catch (err: unknown) {
      log(
        `[sandbox-type] ${sandbox.org.alias}: its data storage could not be read ` +
          `(${extractErrorMessage(err)}), kind not known`,
      );
    }
  }
  return readings;
}

/**
 * Keep each reading on the entry as the registry holds it now. A kind its
 * production org listed stays against the same kind deduced since: the
 * production org was not connected this time. A kind deduced otherwise is
 * taken: the sandbox changed since, a refresh to another license.
 */
function keep(readings: ReadonlyMap<string, Reading>, deps: SandboxTypeDeps): void {
  for (const [entryId, reading] of readings) {
    const current = deps.orgManager.getOrg(entryId);
    if (!current || !isSandbox(current)) continue;
    if (current.sandboxType === reading.sandboxType) {
      if (current.sandboxTypeFrom === reading.from) continue;
      if (current.sandboxTypeFrom === 'license') continue;
    }
    deps.orgRegistry.updateOrgMetadata({
      ...current,
      sandboxType: reading.sandboxType,
      sandboxTypeFrom: reading.from,
    });
    deps.log(
      `[sandbox-type] ${current.alias}: ${reading.sandboxType}, ` +
        (reading.from === 'license'
          ? 'as its production org lists it'
          : `by its data storage (${reading.dataStorageMaxMB} MB)`),
    );
  }
}

/**
 * Read and keep the kind of each sandbox of `opened`, through the
 * connections the caller opened and checked: the production orgs among them
 * that a sandbox can belong to are asked for their list. Never throws.
 */
export async function sandboxTypesThrough(
  opened: readonly OpenedOrg[],
  deps: SandboxTypeDeps,
): Promise<void> {
  try {
    const sandboxes = opened.filter(({ org }) => isSandbox(org));
    if (sandboxes.length === 0) return;
    const productions = opened.filter(
      ({ org }) =>
        isProduction(org) && sandboxes.some((sandbox) => mayBeSandboxOf(org, sandbox.org)),
    );
    keep(await readingsOf(sandboxes, productions, deps.log), deps);
  } catch (err: unknown) {
    deps.log(`[sandbox-type] kinds not read: ${extractErrorMessage(err)}`);
  }
}

/**
 * Read and keep the kind of each connected sandbox of `orgIds`, as an org is
 * connected: a connection is opened to each, and to each connected production
 * org one of them can belong to. Opens nothing when none is a connected
 * sandbox. Never throws.
 *
 * @param connect - Opens a connection to a registered org; `getJsforceConnection` by default.
 */
export async function sandboxTypesOf(
  orgIds: readonly string[],
  deps: SandboxTypeDeps & { connect?: (orgId: string) => Promise<SandboxTypeConnection> },
): Promise<void> {
  try {
    const connect =
      deps.connect ??
      ((orgId: string) => getJsforceConnection(orgId, deps.orgRegistry, deps.orgManager));
    const sandboxes = orgIds
      .map((orgId) => deps.orgManager.getOrg(orgId))
      .filter((org): org is SalesforceOrg => org?.status === 'connected' && isSandbox(org));
    if (sandboxes.length === 0) return;
    const productions = deps.orgManager
      .getAllOrgs()
      .filter(
        (org) =>
          org.status === 'connected' &&
          isProduction(org) &&
          sandboxes.some((sandbox) => mayBeSandboxOf(org, sandbox)),
      );
    const opened: OpenedOrg[] = [];
    for (const org of [...productions, ...sandboxes]) {
      try {
        opened.push({ org, connection: await connect(org.id) });
      } catch (err: unknown) {
        deps.log(`[sandbox-type] ${org.alias} not reached (${extractErrorMessage(err)})`);
      }
    }
    await sandboxTypesThrough(opened, deps);
  } catch (err: unknown) {
    deps.log(`[sandbox-type] kinds not read: ${extractErrorMessage(err)}`);
  }
}
