/**
 * Counting contract: written by the loader into the sas at load time, consumed by the PostLoadVerifier. Per object, the expected count
 * is « files minus exclusions » — dataset records considered for load,
 * minus every listed exclusion (duplicate skips, DML failures). Reused
 * reference records stay in the expected count: they ARE in the org, and so
 * does a record written again without the fields the target refused it on.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { SasPathGuard, orgFileKey } from './SasPathGuard.js';
import { SAS_FILE_WRITE, makeSasFolderSync } from './sasFolder.js';

/** File name of the counting contract of the last load into one registered org. */
export function countingContractFileName(orgId: string): string {
  return `counting-contract.${orgFileKey(orgId)}.json`;
}

/** Per-object entry of the counting contract. */
export interface CountingContractEntry {
  /** Records considered for load (dataset files, pilot scope applied). */
  fromFiles: number;
  /** Records NOT loaded, by listed reason (e.g. `duplicate-skipped`, `dml-failed`). */
  exclusionReasons: Record<string, number>;
  /** Total excluded records (sum of exclusionReasons). */
  excluded: number;
  /** Records added beyond the dataset (technical placeholders). */
  added: number;
  /** Expected record count in the org: fromFiles − excluded + added. */
  expected: number;
  /**
   * Per field, the referenceIds of the records the target refused on it and
   * took once written again without it: loaded, and counted in `expected`, the
   * field left empty on purpose — which the verification does not take for an
   * orphan, or for a key missing from the org. Absent when there were none,
   * and from contracts written before a refused record was written again.
   */
  writtenWithout?: Record<string, string[]>;
  /**
   * Per lookup, the referenceIds of the records the load wrote with it left
   * empty because the record it names was not loaded — refused, skipped or
   * left out: in the target without that parent, which the verification
   * counts beside the orphans of the mandatory lookups. Absent when there
   * were none, and from contracts written before it was recorded.
   */
  parentNotLoaded?: Record<string, string[]>;
}

/** The counting contract consumed by the PostLoadVerifier. */
export interface CountingContract {
  version: 1;
  orgId: string;
  datasetVersion: string;
  writtenAt: string;
  /**
   * When the load that wrote the contract began, as its mapping records it
   * (`RecordedLoad.startedAt`): the load the contract counts. Absent from
   * contracts written before it was recorded.
   */
  loadStartedAt?: string;
  objects: Record<string, CountingContractEntry>;
}

/**
 * Absolute path of the contract of the loads into `orgId` inside `sasDir`
 * (repo-containment checked).
 */
export function countingContractPath(guard: SasPathGuard, sasDir: string, orgId: string): string {
  return guard.assertOutsideRepo(path.join(sasDir, countingContractFileName(orgId)));
}

/** Persist the counting contract in the sas, in the file of the org it counts a load into. */
export function writeCountingContract(
  guard: SasPathGuard,
  sasDir: string,
  contract: CountingContract,
): string {
  const filePath = countingContractPath(guard, sasDir, contract.orgId);
  makeSasFolderSync(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(contract, null, 2)}\n`, SAS_FILE_WRITE);
  return filePath;
}

/** Read a counting contract previously written by the loader. */
export function readCountingContract(guard: SasPathGuard, contractPath: string): CountingContract {
  const validated = guard.assertOutsideRepo(contractPath);
  const payload = JSON.parse(fs.readFileSync(validated, 'utf8')) as CountingContract;
  if (payload.version !== 1 || typeof payload.objects !== 'object' || payload.objects === null) {
    throw new Error(`Invalid counting contract at ${validated}: version 1 with objects expected`);
  }
  return payload;
}

/**
 * Whether a contract counts the load a mapping names as its last: the one
 * whose records a verification would count against it.
 *
 * Every load keeps its mapping, one that stopped part way included, and only
 * a load that ended writes a contract: after a cancel, the contract in the sas
 * counted the load before, and a verification judged the stopped load's
 * records by it — the verdict written into the manifest. A contract names its
 * load by when it began, as the mapping does. One written before contracts
 * named their load counts the mapping's when it was written once that load
 * had ended: a load writes its contract right after its mapping, and a load
 * that stopped later wrote a mapping after it.
 *
 * @param load - The last load the mapping names: when it began, when the
 *   mapping says, and when it wrote its last record.
 */
export function contractCountsLoad(
  contract: Pick<CountingContract, 'loadStartedAt' | 'writtenAt'>,
  load: { startedAt?: string; endedAt: string },
): boolean {
  if (contract.loadStartedAt !== undefined) return contract.loadStartedAt === load.startedAt;
  const written = Date.parse(contract.writtenAt);
  const ended = Date.parse(load.endedAt);
  return Number.isFinite(written) && Number.isFinite(ended) && written >= ended;
}

/**
 * The contract that counts a load, of those of one sas: `contractPath`, or
 * the one another Id of its org names. A sandbox refreshed since it was
 * registered is known to the page by the Id it had and to the command line by
 * the one it answers with, and each names its contract after its own: the last
 * load being the other's, a verification said it had stopped part way.
 *
 * @returns Undefined when none counts it: a load that stopped part way wrote none.
 */
export function contractOfLoad(
  guard: SasPathGuard,
  contractPath: string,
  load: { startedAt?: string; endedAt: string },
): string | undefined {
  if (contractCountsLoad(readCountingContract(guard, contractPath), load)) return contractPath;
  const dir = path.dirname(contractPath);
  return fs
    .readdirSync(dir)
    .filter((name) => /^counting-contract\..+\.json$/.test(name))
    .map((name) => path.join(dir, name))
    .find((other) => {
      try {
        const { loadStartedAt } = readCountingContract(guard, other);
        return loadStartedAt !== undefined && loadStartedAt === load.startedAt;
      } catch {
        // Another org's, that does not read: it is none of this load.
        return false;
      }
    });
}
