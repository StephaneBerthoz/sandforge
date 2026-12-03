/**
 * What kind of sandbox a sandbox is: Developer, Developer Pro, Partial Copy
 * or Full. The badge names it, Back into service skips the masking of a
 * sandbox that copies none of production's data, and the first thing the
 * launcher offers for one that does is to bring it back into service, not to
 * fill it with demo data.
 *
 * Nothing a sandbox says of itself names its license. Its production org
 * lists it, with its license (`SandboxInfo.LicenseType`), and that is read
 * when the production org is connected too. Otherwise the sandbox's data
 * storage tells it, as Salesforce documents it: 200 MB for a Developer
 * sandbox, 1 GB for a Developer Pro, 5 GB for a Partial Copy, production's own
 * for a Full one. A scratch org was read at 500 MB: its type, not its storage,
 * says what it is, and the storage is never read of one.
 */

import type { SandboxType } from '../types/org.types.js';
import { guardTierOf, registeredOrgType, type OrgTypeAndEdition } from './org-kind.js';

/** The data storage of a Developer sandbox, in MB. */
export const DEVELOPER_SANDBOX_DATA_STORAGE_MB = 200;

/** The data storage of a Developer Pro sandbox, in MB: past it, a sandbox copies production's records. */
export const DEVELOPER_PRO_DATA_STORAGE_MB = 1024;

/** The data storage of a Partial Copy sandbox, in MB: past it, a sandbox is a Full one. */
export const PARTIAL_COPY_DATA_STORAGE_MB = 5120;

/**
 * The kind of a sandbox of `dataStorageMaxMB` (`/limits` `DataStorageMB.Max`),
 * by the storage each license gives.
 */
export function sandboxTypeOfStorage(dataStorageMaxMB: number): SandboxType {
  if (dataStorageMaxMB <= DEVELOPER_SANDBOX_DATA_STORAGE_MB) return 'Developer';
  if (dataStorageMaxMB <= DEVELOPER_PRO_DATA_STORAGE_MB) return 'DeveloperPro';
  if (dataStorageMaxMB <= PARTIAL_COPY_DATA_STORAGE_MB) return 'Partial';
  return 'Full';
}

/**
 * Whether a sandbox of `dataStorageMaxMB` is a Partial Copy or a Full one,
 * which copy production's records: the bound the copy guards refuse by (an
 * emptying of the whole org from a command line, a checkpoint's replay).
 */
export function copiesProductionData(dataStorageMaxMB: number): boolean {
  return dataStorageMaxMB > DEVELOPER_PRO_DATA_STORAGE_MB;
}

/** The kinds by license type, its case and its spaces and underscores left out. */
const LICENSE_TYPES: Readonly<Record<string, SandboxType>> = {
  developer: 'Developer',
  developerpro: 'DeveloperPro',
  partial: 'Partial',
  full: 'Full',
};

/**
 * The kind of a sandbox by the license type its production org lists it with
 * (`SandboxInfo.LicenseType`: `DEVELOPER`, `DEVELOPER_PRO`, `PARTIAL`,
 * `FULL`); undefined for any other value.
 */
export function sandboxTypeOfLicense(licenseType: unknown): SandboxType | undefined {
  if (typeof licenseType !== 'string') return undefined;
  const key = licenseType.toLowerCase().replace(/[\s_]/g, '');
  return Object.prototype.hasOwnProperty.call(LICENSE_TYPES, key) ? LICENSE_TYPES[key] : undefined;
}

/**
 * Whether an org holds a copy of production's records: a Partial Copy or a
 * Full sandbox, or a sandbox marked Staging, whatever its kind. Read of a
 * sandbox alone, as the Staging mark is.
 */
export function holdsProductionCopy(
  org: (OrgTypeAndEdition & { sandboxType?: SandboxType }) | undefined,
): boolean {
  if (registeredOrgType(org?.orgType ?? '', org?.metadata?.edition) !== 'Sandbox') return false;
  if (guardTierOf(org) === 'staging') return true;
  return org?.sandboxType === 'Partial' || org?.sandboxType === 'Full';
}
