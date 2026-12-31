/**
 * Post-load verifier — READ-ONLY, chained after the load. It
 * consumes the counting contract the loader wrote into the sas and checks:
 *
 *   - **counts**: per-object org counts vs the contract (files minus
 *     exclusions);
 *   - **link integrity**: orphans of the graph's MANDATORY lookups, and each
 *     account the target holds as a person account holding the contact the
 *     load linked (sidecar + persisted mapping);
 *   - **presence by key** (ExternalId) for the referential shared with
 *     the org;
 *   - **robustness**: after a heavy DML storm the org can read
 *     transiently inconsistent — measurements repeat until TWO IDENTICAL
 *     snapshots (max 3 attempts, configurable interval); otherwise the
 *     verdict is the explicit `unstable`.
 *
 * The verdict is consigned in the manifest (`controls.dryRunLoad` — the
 * engine-owned extension point — with author and date).
 */

import * as fs from 'node:fs';
import { personContactsOfAccounts } from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  assertSoqlIdentifier,
  sanitizeSoqlValue,
  soqlNumber,
} from '../../core/common/soqlValidator.js';
import { SasPathGuard } from './SasPathGuard.js';
import { readCountingContract, type CountingContract } from './CountingContract.js';
import type { DatasetNotChecked } from './datasetSince.js';
import { parseManifest, serializeManifest } from './manifest.js';
import type { FrozenDataset } from './types.js';
import { checksNotMade, type FrozenObjectVerdict } from '@sandforge/shared';
import type { FrozenLoadProgressEvent, TargetOrgAccess } from './loadTypes.js';

/** Default pause between two measurements (ms). */
export const DEFAULT_MEASUREMENT_INTERVAL_MS = 2_000;
/** Hard cap on measurement attempts. */
export const DEFAULT_MAX_ATTEMPTS = 3;
/** Default orphan sample size per mandatory lookup. */
export const DEFAULT_ORPHAN_SAMPLE_SIZE = 10;

/** What a disk answers a write into a file or a folder that may not be written, or once it is full. */
const NOT_WRITABLE: ReadonlySet<string> = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT']);

/** One verification check outcome. */
export interface PostLoadCheck {
  name: 'stability' | 'counts' | 'load' | 'orphans' | 'personcontact' | 'presence';
  passed: boolean;
  /** Set on a check that was not made: neither passed nor failed (`FrozenPostLoadCheck`). */
  notChecked?: true;
  detail: string;
}

/**
 * Final post-load verdict. `partial` when all that is wrong is that the load
 * did not write part of the dataset — some records of an object refused or
 * held back, none of them whole, or lookups it left empty because the record
 * they name was not loaded — and `failed` when it wrote none of an object, or
 * the org does not hold what the load says it wrote.
 */
export interface PostLoadVerdict {
  status: 'passed' | 'partial' | 'failed' | 'unstable';
  checks: PostLoadCheck[];
  /** Measurements taken (2 identical snapshots stop the loop early). */
  attempts: number;
  measuredAt: string;
  /** Manifest path when the verdict was consigned. */
  manifestPath?: string;
  /** Why the manifest could not be written, when the verdict was to be consigned and was not. */
  manifestNotWritten?: string;
  /**
   * Per object of the counting contract, what the stable reading found of it
   * — the last one when no two agreed: see {@link objectVerdictsOf}.
   */
  objects: FrozenObjectVerdict[];
}

/** Dependencies of {@link PostLoadVerifier}. */
export interface PostLoadVerifierDeps {
  /**
   * Read access to the target. Its describe, when given, says whether the
   * target has person accounts before their contacts are asked about.
   */
  orgAccess: Pick<TargetOrgAccess, 'query' | 'count'> & Partial<Pick<TargetOrgAccess, 'describe'>>;
  sasGuard?: SasPathGuard;
}

/** Options of one verification run. */
export interface PostLoadVerifyOptions {
  orgId: string;
  /** Sas path of the counting contract written by the loader. */
  contractPath: string;
  /** Frozen dataset — required for the PersonContact and presence checks. */
  dataset?: FrozenDataset;
  /** Persisted referenceId→real-ID mapping (loader's mapping store). */
  mapping?: ReadonlyMap<string, string>;
  /** Mandatory lookups of the graph: `ObjectApiName → [lookupField, ...]`. */
  mandatoryLookups?: Record<string, string[]>;
  /**
   * The fields the project leaves out of its dataset, per object: a mandatory
   * lookup among them is empty in every record by choice, and is said rather
   * than looked for.
   */
  excludedFields?: Record<string, string[]>;
  /** Presence-by-key check: `ObjectApiName → key field` (e.g. ExternalId). */
  presenceKeys?: Record<string, string>;
  /**
   * Why the dataset the load wrote cannot be read, so that its presence keys
   * and person accounts go unchecked: each said as the verdict's check of
   * them, not made, which the panel, the command line and `--json` all read.
   * A check the dataset would not have led to — no presence key configured,
   * no person account loaded — is not said at all, as with the dataset.
   */
  datasetNotChecked?: DatasetNotChecked;
  /** Pause between measurements (ms). Default {@link DEFAULT_MEASUREMENT_INTERVAL_MS}. */
  measurementIntervalMs?: number;
  /** Max measurements. Default {@link DEFAULT_MAX_ATTEMPTS}. */
  maxAttempts?: number;
  /** Orphan sample size per mandatory lookup. Default {@link DEFAULT_ORPHAN_SAMPLE_SIZE}. */
  orphanSampleSize?: number;
  /** Manifest to consign the verdict into (`controls.dryRunLoad`). */
  manifestPath?: string;
  /** Author consigned with the verdict. */
  author?: string;
  /** Clock injection for deterministic tests. */
  now?: () => Date;
  /** Sleep injection for deterministic tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Progress sink. */
  onProgress?: (event: FrozenLoadProgressEvent) => void;
}

/** One measurement of the org state (JSON-compared across attempts). */
interface VerificationSnapshot {
  counts: Record<string, number>;
  orphans: Record<string, string[]>;
  personContact: { checked: number; unrestored: string[] };
  presence: Record<string, string[]>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class PostLoadVerifier {
  private readonly sasGuard: SasPathGuard;
  /** Whether each target describes person accounts, asked once: see `describesPersonAccounts`. */
  private readonly personAccounts = new Map<string, Promise<boolean>>();

  constructor(private readonly deps: PostLoadVerifierDeps) {
    this.sasGuard = deps.sasGuard ?? new SasPathGuard();
  }

  /** Run the post-load verification and consign the verdict. */
  async verify(options: PostLoadVerifyOptions): Promise<PostLoadVerdict> {
    const now = options.now ?? (() => new Date());
    const sleep = options.sleep ?? defaultSleep;
    const emit = (event: FrozenLoadProgressEvent): void => options.onProgress?.(event);
    const intervalMs = options.measurementIntervalMs ?? DEFAULT_MEASUREMENT_INTERVAL_MS;
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const contract = readCountingContract(this.sasGuard, options.contractPath);

    emit({ phase: 'verify', status: 'started', progress: 0, message: 'Measuring org state' });
    // Robustness loop: re-measure until TWO IDENTICAL snapshots.
    let previousSerialized: string | null = null;
    let stableSnapshot: VerificationSnapshot | null = null;
    let lastSnapshot: VerificationSnapshot | null = null;
    let attempts = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attempts = attempt;
      lastSnapshot = await this.measure(options, contract);
      const serialized = stableSerialize(lastSnapshot);
      if (previousSerialized !== null && serialized === previousSerialized) {
        stableSnapshot = lastSnapshot;
        break;
      }
      previousSerialized = serialized;
      if (attempt < maxAttempts) {
        await sleep(intervalMs);
      }
    }

    const checks = this.buildChecks(
      options,
      contract,
      stableSnapshot ?? lastSnapshot,
      stableSnapshot !== null,
    );
    const verdict: PostLoadVerdict = {
      status: verdictOf(checks, contract, stableSnapshot),
      checks,
      attempts,
      measuredAt: now().toISOString(),
      objects: objectVerdictsOf(contract, stableSnapshot ?? lastSnapshot),
    };

    if (options.manifestPath) {
      const notWritten = this.consignVerdict(options.manifestPath, verdict, options.author);
      if (notWritten === undefined) {
        verdict.manifestPath = this.sasGuard.assertOutsideRepo(options.manifestPath);
      } else {
        verdict.manifestNotWritten = notWritten;
      }
    }
    emit({
      phase: 'verify',
      status: verdict.status === 'passed' ? 'done' : 'error',
      progress: 100,
      message:
        'Post-load verification: ' +
        (verdict.status === 'passed' && checksNotMade(checks).length > 0
          ? 'not fully checked'
          : verdict.status) +
        ` (${attempts} measurement(s))` +
        (verdict.manifestNotWritten !== undefined
          ? `; the verdict could not be written into the manifest: ${verdict.manifestNotWritten}`
          : ''),
    });
    return verdict;
  }

  /** Take one measurement of the org state. */
  private async measure(
    options: PostLoadVerifyOptions,
    contract: CountingContract,
  ): Promise<VerificationSnapshot> {
    return {
      counts: await this.measureCounts(options, contract),
      orphans: await this.measureOrphans(options, contract),
      personContact: await this.measurePersonContacts(options),
      presence: await this.measurePresence(options, contract),
    };
  }

  /**
   * Per-object counts (`SELECT COUNT()`) for every contract object, of the
   * records this load wrote.
   *
   * Counted among the ids the mapping holds for the object, not across it: a
   * sandbox is seldom empty, and run for real against one, the count of the
   * whole object read 202 accounts where the load had written one — a check
   * that could only pass on an org with nothing in it. Without a mapping there
   * is nothing to scope by, and the whole object is what gets counted.
   */
  private async measureCounts(
    options: PostLoadVerifyOptions,
    contract: CountingContract,
  ): Promise<Record<string, number>> {
    const loaded = options.mapping ? loadedIdsByObject(options.mapping) : undefined;
    const counts: Record<string, number> = {};
    for (const objectApiName of Object.keys(contract.objects).sort()) {
      const from = `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)}`;
      if (!loaded) {
        counts[objectApiName] = await this.deps.orgAccess.count(options.orgId, from);
        continue;
      }
      let total = 0;
      for (const clause of idInClauses(loaded.get(objectApiName) ?? [])) {
        total += await this.deps.orgAccess.count(options.orgId, `${from} WHERE ${clause}`);
      }
      counts[objectApiName] = total;
    }
    return counts;
  }

  /**
   * Sampled orphans per mandatory lookup of the graph — among the records
   * this load wrote when the mapping says which they are, for the reason the
   * counts are: the records already in the org are not this load's to judge.
   * Nor is a record the load wrote without the lookup, which the target
   * refused it on and took once it was left out (`writtenWithout`): the
   * lookup is empty on purpose, and the load report says why.
   */
  private async measureOrphans(
    options: PostLoadVerifyOptions,
    contract: CountingContract,
  ): Promise<Record<string, string[]>> {
    const orphans: Record<string, string[]> = {};
    const sample = options.orphanSampleSize ?? DEFAULT_ORPHAN_SAMPLE_SIZE;
    const loaded = options.mapping ? loadedIdsByObject(options.mapping) : undefined;
    for (const [objectApiName, fields] of Object.entries(options.mandatoryLookups ?? {})) {
      for (const field of fields) {
        if (leftOutOfTheDataset(options, objectApiName, field)) continue;
        // Counted apart, beside the orphans: the load left the lookup empty
        // because the record it names was not loaded, and says so.
        const leftEmpty = new Set(
          [
            ...writtenWithout(contract, objectApiName, field),
            ...namedIn(contract.objects[objectApiName]?.parentNotLoaded, field),
          ].flatMap((referenceId) => {
            const id = options.mapping?.get(referenceId);
            return id === undefined ? [] : [id];
          }),
        );
        const clauses = loaded
          ? idInClauses((loaded.get(objectApiName) ?? []).filter((id) => !leftEmpty.has(id)))
          : [''];
        const found: string[] = [];
        for (const clause of clauses) {
          const soql =
            `SELECT Id FROM ${assertSoqlIdentifier(objectApiName)} ` +
            `WHERE ${assertSoqlIdentifier(field)} = null${clause ? ` AND ${clause}` : ''} ` +
            `ORDER BY Id LIMIT ${sample}`;
          const rows = await this.deps.orgAccess.query(options.orgId, soql);
          found.push(...rows.map((r) => String(r.Id)));
        }
        orphans[`${objectApiName}.${field}`] = found.sort().slice(0, sample);
      }
    }
    return orphans;
  }

  /**
   * Each person account's link to its contact (sidecar + mapping), for the
   * accounts the load has in the target that the target holds as person
   * accounts: the account names, as its `PersonContactId`, the contact the
   * mapping holds for the dataset's — the one the platform wrote with it,
   * which the load linked. One the target holds as a business account names
   * none, and the load sent the dataset's contact as one of its own, which the
   * counts check: it is no person account to judge here. A target that
   * describes no account's lookup at its contact holds no person account, and
   * is not asked: the query names a field it does not have.
   */
  private async measurePersonContacts(
    options: PostLoadVerifyOptions,
  ): Promise<VerificationSnapshot['personContact']> {
    const sidecar = options.dataset?.personContactSidecar ?? [];
    if (sidecar.length === 0 || !options.mapping) {
      return { checked: 0, unrestored: [] };
    }
    const resolvable = sidecar.filter((link) => options.mapping?.has(link.accountReferenceId));
    if (resolvable.length === 0 || !(await this.describesPersonAccounts(options.orgId))) {
      return { checked: 0, unrestored: [] };
    }
    const accountIds = resolvable.map(
      (link) => options.mapping?.get(link.accountReferenceId) as string,
    );
    // Two hundred accounts a statement, as the load reads them: named in one,
    // the accounts of a replay of thousands made a URL the org refuses.
    const personContactByAccount = await personContactsOfAccounts(
      (soql) => this.deps.orgAccess.query(options.orgId, soql),
      accountIds,
    );
    const unrestored: string[] = [];
    let checked = 0;
    for (const link of resolvable) {
      const accountId = options.mapping.get(link.accountReferenceId) as string;
      const contactOfTheAccount = personContactByAccount.get(accountId);
      if (contactOfTheAccount === undefined) continue;
      checked++;
      if (options.mapping.get(link.contactReferenceId) !== contactOfTheAccount) {
        unrestored.push(link.accountReferenceId);
      }
    }
    return { checked, unrestored: unrestored.sort() };
  }

  /**
   * Whether the target describes an account's lookup at its contact, which
   * only an org with person accounts does — asked once per org. A target
   * whose describe cannot be read, or a verifier given none, is asked as one
   * that has them.
   */
  private describesPersonAccounts(orgId: string): Promise<boolean> {
    let known = this.personAccounts.get(orgId);
    if (!known) {
      const describe = this.deps.orgAccess.describe;
      known = describe
        ? describe
            .call(this.deps.orgAccess, orgId, 'Account')
            .then((account) => account.fields.some((f) => f.name === 'PersonContactId'))
            .catch(() => true)
        : Promise.resolve(true);
      this.personAccounts.set(orgId, known);
    }
    return known;
  }

  /**
   * Presence by key (e.g. ExternalId) for the referential shared with the
   * org — but the key of a record the load wrote without it, which the target
   * refused it on and took once it was left out (`writtenWithout`): the
   * record is in the org, its key empty on purpose. With a mapping, only the
   * keys of the records it holds are asked: a pilot is judged on what it
   * loaded. A plain field takes no alias outside a grouped query, so the key
   * is read under its own name. A number is a key as a text is: not asked, a
   * customer number the org lacked was said to be there.
   */
  private async measurePresence(
    options: PostLoadVerifyOptions,
    contract: CountingContract,
  ): Promise<Record<string, string[]>> {
    const presence: Record<string, string[]> = {};
    if (!options.dataset) {
      return presence;
    }
    for (const [objectApiName, keyField] of Object.entries(options.presenceKeys ?? {})) {
      const withoutTheKey = new Set(writtenWithout(contract, objectApiName, keyField));
      const records = (
        options.dataset.objects.find((o) => o.objectApiName === objectApiName)?.records ?? []
      ).filter(
        (r) =>
          !withoutTheKey.has(r.referenceId) &&
          (options.mapping === undefined || options.mapping.has(r.referenceId)),
      );
      const keys = [
        ...new Set(
          records
            .map((r) => r.fields[keyField])
            .filter(
              (v): v is string | number =>
                (typeof v === 'string' && v !== '') || typeof v === 'number',
            ),
        ),
      ].sort((a, b) => (String(a) < String(b) ? -1 : 1));
      if (keys.length === 0) {
        presence[objectApiName] = [];
        continue;
      }
      const found = new Set<string>();
      for (let i = 0; i < keys.length; i += ID_CHUNK) {
        const list = keys
          .slice(i, i + ID_CHUNK)
          .map(presenceLiteral)
          .join(', ');
        const rows = await this.deps.orgAccess.query(
          options.orgId,
          `SELECT ${assertSoqlIdentifier(keyField)} FROM ${assertSoqlIdentifier(objectApiName)} ` +
            `WHERE ${assertSoqlIdentifier(keyField)} IN (${list})`,
        );
        for (const row of rows) found.add(String(row[keyField]));
      }
      presence[objectApiName] = keys.map(String).filter((k) => !found.has(k));
    }
    return presence;
  }

  /** Derive the check list from a snapshot. */
  private buildChecks(
    options: PostLoadVerifyOptions,
    contract: CountingContract,
    snapshot: VerificationSnapshot | null,
    stable: boolean,
  ): PostLoadCheck[] {
    const checks: PostLoadCheck[] = [];
    checks.push({
      name: 'stability',
      passed: stable,
      detail: stable
        ? 'Two identical consecutive measurements — org reads are stable'
        : 'No two identical measurements within the attempt budget — org reads are transiently inconsistent',
    });
    if (!snapshot) {
      return checks;
    }

    const countMismatches = Object.entries(contract.objects)
      .filter(([obj, entry]) => snapshot.counts[obj] !== entry.expected)
      .map(
        ([obj, entry]) => `${obj}: expected ${entry.expected}, got ${snapshot.counts[obj] ?? 0}`,
      );
    checks.push({
      name: 'counts',
      passed: countMismatches.length === 0,
      detail:
        countMismatches.length === 0
          ? 'All object counts match the counting contract'
          : `Count mismatches — ${countMismatches.join('; ')}`,
    });

    // What the load did not write. The counts are of what it wrote, and
    // matched them: run for real, a load that failed a third of the dataset —
    // the accounts refused by a validation rule, every contract for want of
    // its account — was verified PASSED. And what it wrote that the target
    // no longer holds: run for real, the platform deleted an opportunity's
    // two products once the load had written them, and beside the counts
    // that failed, this check said every record had gone in.
    const notLoaded = notLoadedOf(contract);
    const gone = goneOf(contract, snapshot);
    checks.push({
      name: 'load',
      passed: notLoaded.records === 0 && gone.length === 0,
      detail: notLoadedDetail(notLoaded, gone),
    });

    const orphanEntries = Object.entries(snapshot.orphans).filter(([, ids]) => ids.length > 0);
    const withoutParent = parentsNotLoadedOf(contract);
    const orphanParts = [
      ...(orphanEntries.length > 0
        ? [
            `Orphans — ${orphanEntries.map(([edge, ids]) => `${edge} (${ids.length}: ${ids.join(', ')})`).join('; ')}`,
          ]
        : []),
      ...(withoutParent.length > 0
        ? [
            'Lookups the load left empty because the record they name was not loaded — ' +
              withoutParent.map(({ link, count }) => `${link} (${count})`).join('; '),
          ]
        : []),
    ];
    const excluded = Object.entries(options.mandatoryLookups ?? {}).flatMap(([object, fields]) =>
      fields
        .filter((field) => leftOutOfTheDataset(options, object, field))
        .map((field) => `${object}.${field}`),
    );
    const notLookedFor =
      excluded.length === 0
        ? ''
        : `; not looked for, excludedFields leaving it out of the dataset: ${excluded.join(', ')}`;
    checks.push({
      name: 'orphans',
      passed: orphanParts.length === 0,
      detail:
        orphanParts.length === 0
          ? `No orphans on the mandatory lookups of the graph${notLookedFor}`
          : `${orphanParts.join('; ')}${notLookedFor}`,
    });

    const notChecked = options.datasetNotChecked;
    const presenceAsked = Object.keys(options.presenceKeys ?? {}).length > 0;
    if (notChecked?.personAccounts !== undefined) {
      checks.push({
        name: 'personcontact',
        passed: true,
        notChecked: true,
        detail: notChecked.personAccounts,
      });
    } else if ((options.dataset?.personContactSidecar?.length ?? 0) > 0 && options.mapping) {
      checks.push({
        name: 'personcontact',
        passed: snapshot.personContact.unrestored.length === 0,
        detail:
          snapshot.personContact.unrestored.length === 0
            ? `All ${snapshot.personContact.checked} person account(s) hold the contact the load linked`
            : `Person accounts without the contact the load linked — accounts: ${snapshot.personContact.unrestored.join(', ')}`,
      });
    }

    if (notChecked && presenceAsked) {
      checks.push({
        name: 'presence',
        passed: true,
        notChecked: true,
        detail: notChecked.presence,
      });
    } else if (options.dataset && presenceAsked) {
      const missingEntries = Object.entries(snapshot.presence).filter(
        ([, keys]) => keys.length > 0,
      );
      checks.push({
        name: 'presence',
        passed: missingEntries.length === 0,
        detail:
          missingEntries.length === 0
            ? 'All referential keys present in the org'
            : `Missing keys — ${missingEntries.map(([obj, keys]) => `${obj}: ${keys.join(', ')}`).join('; ')}`,
      });
    }
    return checks;
  }

  /**
   * Consign the verdict in the manifest. `DryRunLoadControl.status` is an
   * engine-owned union ('pending' | 'passed' | 'failed') with no 'unstable'
   * value, so an unstable verdict is consigned as 'failed' with the explicit
   * `verdict=unstable` marker in the detail (plus author and date).
   *
   * A manifest its disk does not let be written — a dataset in a folder that
   * is read only, a full disk — leaves the verdict to be said: what was
   * measured holds, and the reason is given back. A manifest inside a
   * repository, or that does not read as one, still ends the verification.
   */
  private consignVerdict(
    manifestPath: string,
    verdict: PostLoadVerdict,
    author?: string,
  ): string | undefined {
    const validated = this.sasGuard.assertOutsideRepo(manifestPath);
    const before = fs.readFileSync(validated, 'utf8');
    const manifest = parseManifest(JSON.parse(before));
    manifest.controls.dryRunLoad = {
      status: verdict.status === 'passed' ? 'passed' : 'failed',
      at: verdict.measuredAt,
      detail:
        `post-load check by ${author ?? 'unknown'}: verdict=${verdict.status}; ` +
        verdict.checks
          .map((c) => `${c.name}=${c.notChecked ? 'not checked' : c.passed ? 'OK' : 'KO'}`)
          .join(', '),
    };
    try {
      fs.writeFileSync(validated, serializeManifest(manifest), 'utf8');
      return undefined;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | null)?.code ?? '';
      if (!NOT_WRITABLE.has(code)) throw err;
      // A disk that filled up emptied the manifest first: the dataset would no longer load.
      if (fs.readFileSync(validated, 'utf8') !== before) {
        fs.writeFileSync(validated, before, 'utf8');
      }
      return extractErrorMessage(err);
    }
  }
}

/** JSON.stringify with recursively sorted object keys (stable comparison). */
function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableSerialize(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Whether the project leaves `field` out of its dataset (`excludedFields`), a
 * dataset extracted before it did excepted: one of its records holds it.
 */
function leftOutOfTheDataset(
  { excludedFields, dataset }: Pick<PostLoadVerifyOptions, 'excludedFields' | 'dataset'>,
  objectApiName: string,
  field: string,
): boolean {
  if (excludedFields?.[objectApiName]?.includes(field) !== true) return false;
  const records = dataset?.objects.find((o) => o.objectApiName === objectApiName)?.records ?? [];
  return !records.some((record) => (record.fields[field] ?? null) !== null);
}

/**
 * The referenceIds of the records of `objectApiName` the load wrote without
 * `field`, as the contract names them: none from a contract written before a
 * refused record was written again, or that names something else there.
 */
function writtenWithout(
  contract: CountingContract,
  objectApiName: string,
  field: string,
): string[] {
  return namedIn(contract.objects[objectApiName]?.writtenWithout, field);
}

/** The referenceIds a contract entry's per-field list names under `field`: none when it names none there. */
function namedIn(byField: Record<string, unknown> | undefined, field: string): string[] {
  const named = byField?.[field];
  return Array.isArray(named)
    ? named.filter((referenceId): referenceId is string => typeof referenceId === 'string')
    : [];
}

/**
 * Why the records the load did not write went unwritten, as its contract
 * counts them: refused by the target, held back for a parent it refused, or a
 * person account's contact whose account it did not write. A duplicate the
 * target skipped is none of them — the target holds it — nor is a record the
 * dataset leaves to the platform or holds for an object `excludedObjects`
 * leaves out: the load said so before it wrote anything.
 *
 * Nor is a record of an object the load could not send — the target lacks
 * it, or takes no insert of it — which the load's plan announced before
 * anything was written, and which no load into that target can write: it is
 * counted apart, and fails nothing. Run for real, a load's verification said
 * FAILED for the history rows and the entitlement process its preview had
 * already called not loadable.
 */
const NOT_LOADED_REASONS = {
  refused: ['dml-failed', 'person-contact-not-sent'],
  heldBack: ['parent-refused'],
  notLoadable: ['object-not-loaded'],
} as const;

/** What a load did not write, per object and in all, from its contract. */
interface NotLoaded {
  /** Objects of which it wrote no record, though it had some to write. */
  whole: Array<{ objectApiName: string; notLoaded: number }>;
  /** Objects of which it wrote part. */
  part: Array<{ objectApiName: string; notLoaded: number; of: number }>;
  /** Records refused. */
  refused: number;
  /** Records held back for a parent it refused. */
  heldBack: number;
  /** Records of each object the load could not send, as its plan said: counted apart. */
  notLoadable: Array<{ objectApiName: string; records: number }>;
  /** Records refused or held back: what fails the check. */
  records: number;
}

/** What the load whose contract this is did not write. */
function notLoadedOf(contract: CountingContract): NotLoaded {
  const notLoaded: NotLoaded = {
    whole: [],
    part: [],
    refused: 0,
    heldBack: 0,
    notLoadable: [],
    records: 0,
  };
  for (const [objectApiName, entry] of Object.entries(contract.objects).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const count = (reasons: readonly string[]): number =>
      reasons.reduce((sum, reason) => sum + (entry.exclusionReasons[reason] ?? 0), 0);
    const notLoadable = count(NOT_LOADED_REASONS.notLoadable);
    if (notLoadable > 0) notLoaded.notLoadable.push({ objectApiName, records: notLoadable });
    const refused = count(NOT_LOADED_REASONS.refused);
    const heldBack = count(NOT_LOADED_REASONS.heldBack);
    const missed = refused + heldBack;
    if (missed === 0) continue;
    notLoaded.refused += refused;
    notLoaded.heldBack += heldBack;
    notLoaded.records += missed;
    if (entry.expected === 0) notLoaded.whole.push({ objectApiName, notLoaded: missed });
    else notLoaded.part.push({ objectApiName, notLoaded: missed, of: missed + entry.expected });
  }
  return notLoaded;
}

/** Of an object, the records the load counted that a reading found fewer of. */
interface Gone {
  objectApiName: string;
  /** How many of them the target no longer holds. */
  gone: number;
  /** How many the contract expects. */
  of: number;
}

/**
 * Per object, the records the load wrote or linked that the target holds
 * fewer of than the contract expects: deleted since, by the platform or by
 * anyone. A reading of more is no record gone, and is the counts' to say.
 */
function goneOf(contract: CountingContract, snapshot: VerificationSnapshot): Gone[] {
  return Object.entries(contract.objects)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([objectApiName, entry]) => {
      const found = snapshot.counts[objectApiName] ?? 0;
      return found < entry.expected
        ? [{ objectApiName, gone: entry.expected - found, of: entry.expected }]
        : [];
    });
}

/** What the `load` check says of what the target no longer holds: `''` when it holds it all. */
function goneDetail(gone: readonly Gone[]): string {
  if (gone.length === 0) return '';
  const records = gone.reduce((sum, o) => sum + o.gone, 0);
  return (
    `${records} record(s) it wrote or linked are no longer in the target — ` +
    gone.map((o) => `${o.objectApiName} (${o.gone} of ${o.of})`).join(', ')
  );
}

/** What the `load` check says of what the load did not write, and of what is gone since. */
function notLoadedDetail(notLoaded: NotLoaded, gone: readonly Gone[] = []): string {
  const loadable = notLoadableDetail(notLoaded);
  const since = goneDetail(gone);
  if (notLoaded.records === 0) {
    return since === ''
      ? `Every record the load had to write went in${loadable}`
      : `The load wrote every record it had to, and ${since}${loadable}`;
  }
  const parts = [
    ...(notLoaded.whole.length > 0
      ? [
          'Objects the load wrote none of — ' +
            notLoaded.whole.map((o) => `${o.objectApiName} (${o.notLoaded} not loaded)`).join(', '),
        ]
      : []),
    ...(notLoaded.part.length > 0
      ? [
          'Objects it wrote part of — ' +
            notLoaded.part
              .map((o) => `${o.objectApiName} (${o.notLoaded} of ${o.of} not loaded)`)
              .join(', '),
        ]
      : []),
  ];
  const why = [
    ...(notLoaded.refused > 0 ? [`${notLoaded.refused} refused by the target org`] : []),
    ...(notLoaded.heldBack > 0
      ? [`${notLoaded.heldBack} held back for a parent the target org refused`]
      : []),
  ];
  return `${notLoaded.records} record(s) not loaded: ${why.join(', ')}. ${parts.join('; ')}${since === '' ? '' : `; ${since}`}${loadable}`;
}

/** The records of objects the load could not send, said apart: `''` when there are none. */
function notLoadableDetail(notLoaded: NotLoaded): string {
  if (notLoaded.notLoadable.length === 0) return '';
  const records = notLoaded.notLoadable.reduce((sum, o) => sum + o.records, 0);
  return (
    `; ${records} record(s) not loadable, as the simulation said — ` +
    notLoaded.notLoadable.map((o) => `${o.objectApiName} (${o.records})`).join(', ')
  );
}

/** Per lookup, how many records the load wrote with it left empty because the record it named was not loaded. */
function parentsNotLoadedOf(contract: CountingContract): Array<{ link: string; count: number }> {
  const links: Array<{ link: string; count: number }> = [];
  for (const [objectApiName, entry] of Object.entries(contract.objects).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    for (const field of Object.keys(entry.parentNotLoaded ?? {}).sort()) {
      const count = namedIn(entry.parentNotLoaded, field).length;
      if (count > 0) links.push({ link: `${objectApiName}.${field}`, count });
    }
  }
  return links;
}

/**
 * The verdict of a verification: `unstable` without two identical readings,
 * `passed` when every check passed, `partial` when all that failed is that
 * the load wrote part of an object or left lookups empty for a parent it did
 * not load — none of an object refused whole, nothing the org was asked about
 * amiss — and `failed` otherwise.
 */
function verdictOf(
  checks: readonly PostLoadCheck[],
  contract: CountingContract,
  stable: VerificationSnapshot | null,
): PostLoadVerdict['status'] {
  if (stable === null) return 'unstable';
  const failing = checks.filter((c) => !c.passed);
  if (failing.length === 0) return 'passed';
  const measuredOrphans = Object.values(stable.orphans).some((ids) => ids.length > 0);
  const partOnly =
    failing.every((c) => c.name === 'load' || c.name === 'orphans') &&
    !measuredOrphans &&
    notLoadedOf(contract).whole.length === 0;
  return partOnly ? 'partial' : 'failed';
}

/**
 * What a reading found of each object of the counting contract, among the
 * records the load wrote: the records of it the org holds against those the
 * contract expects, the records the load had to write and did not, the
 * orphans on its mandatory lookups, its presence keys the org lacks and, for
 * Account, the person accounts not holding the contact the load linked. An
 * object passes when nothing of it is amiss: an environment reads which
 * objects a verification failed, where the checks name them in a sentence.
 * The records of an object the load could not send, as its preview said, fail
 * nothing, as they fail no check.
 */
function objectVerdictsOf(
  contract: CountingContract,
  snapshot: VerificationSnapshot | null,
): FrozenObjectVerdict[] {
  const objectOf = (link: string): string => link.slice(0, link.indexOf('.'));
  return Object.entries(contract.objects)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([objectApiName, entry]) => {
      const notLoaded = [...NOT_LOADED_REASONS.refused, ...NOT_LOADED_REASONS.heldBack].reduce(
        (sum, reason) => sum + (entry.exclusionReasons[reason] ?? 0),
        0,
      );
      const found = snapshot?.counts[objectApiName] ?? 0;
      const orphans = Object.entries(snapshot?.orphans ?? {})
        .filter(([link]) => objectOf(link) === objectApiName)
        .reduce((sum, [, ids]) => sum + ids.length, 0);
      const missingKeys = snapshot?.presence[objectApiName]?.length ?? 0;
      const unlinked =
        objectApiName === 'Account' ? (snapshot?.personContact.unrestored.length ?? 0) : 0;
      const passed =
        snapshot !== null &&
        found === entry.expected &&
        notLoaded === 0 &&
        orphans === 0 &&
        missingKeys === 0 &&
        unlinked === 0;
      return {
        objectApiName,
        status: passed ? 'passed' : 'failed',
        expected: entry.expected,
        found,
        notLoaded,
        orphans,
        missingKeys,
        ...(unlinked > 0 ? { personContactsUnlinked: unlinked } : {}),
      };
    });
}

/** A presence key as a statement compares it: a number bare, as the org's number field takes it. */
function presenceLiteral(key: string | number): string {
  const number = typeof key === 'number' ? soqlNumber(key) : undefined;
  return number ?? `'${sanitizeSoqlValue(String(key))}'`;
}

/** Ids per SOQL `IN` list: short enough for any statement to stay well inside the limit. */
const ID_CHUNK = 200;

/**
 * The target ids the load wrote, per object, from the persisted mapping.
 * Dataset references read `<Object>-<n>`; placeholders read
 * `placeholder:<Object>:<Object.field>`.
 */
function loadedIdsByObject(mapping: ReadonlyMap<string, string>): Map<string, string[]> {
  const byObject = new Map<string, string[]>();
  for (const [referenceId, id] of mapping) {
    const objectApiName = referenceId.startsWith('placeholder:')
      ? referenceId.split(':')[1]
      : referenceId.slice(0, referenceId.lastIndexOf('-'));
    if (!objectApiName) continue;
    const ids = byObject.get(objectApiName) ?? [];
    ids.push(id);
    byObject.set(objectApiName, ids);
  }
  return byObject;
}

/** `Id IN (…)` clauses covering `ids`; none for no id, so nothing is counted. */
function idInClauses(ids: readonly string[]): string[] {
  const clauses: string[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK).map((id) => `'${sanitizeSoqlValue(id)}'`);
    clauses.push(`Id IN (${chunk.join(', ')})`);
  }
  return clauses;
}
