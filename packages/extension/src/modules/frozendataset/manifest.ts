/**
 * Frozen dataset manifest: the versioned identity card of a frozen
 * dataset. Contains NO source data — only the salt FINGERPRINT,
 * volumetry, and control outcomes.
 */

import type {
  FrozenArchivedActivities,
  FrozenExclusionCost,
  FrozenRowsOfDrafts,
  FrozenLeftToThePlatform,
  FrozenPeopleNotRead,
  FrozenRootsNotRead,
  FrozenValuesNotKept,
} from '@sandforge/shared';
import { leftToThePlatformNote, type RowsLeftOut } from '../../core/common/platformRecords.js';
import type { NonReidentificationReport } from './NonReidentificationControl.js';

/** Source-org identity recorded in the manifest. */
export interface ManifestSource {
  /** Source org ID. */
  orgId: string;
  /** Source org alias, when known. */
  orgAlias?: string;
  /** Date the coverage selection was decided (ISO). */
  decisionDate: string;
}

/** Volumetry section: the ceiling plus what was actually measured. */
export interface ManifestVolumetry {
  /** Configured budget ceiling (records). */
  budgetMax: number;
  /** Measured record counts per object. */
  measured: Record<string, number>;
  /** ISO timestamp of the measurement. */
  measuredAt: string;
}

/**
 * EXTENSION POINT for the load phase: the dry-run load outcome is filled
 * by the load phase; the core engine always writes `null`.
 */
export interface DryRunLoadControl {
  status: 'pending' | 'passed' | 'failed';
  at?: string;
  detail?: string;
}

/** Controls section of the manifest. */
export interface ManifestControls {
  /** Four-point non-reidentification gate report. */
  nonReidentification: NonReidentificationReport;
  /** Dry-run load outcome — null until the load phase runs. */
  dryRunLoad: DryRunLoadControl | null;
  /** Who froze the dataset. */
  author: string;
  /** When the controls were consigned (ISO). */
  date: string;
}

/**
 * What the extraction reached. A dataset is only as complete as the graph it
 * was read through, and a frozen one is used as a reference: one read through
 * a graph cut short at its object cap has to say so where it is described.
 */
export interface ManifestCoverage {
  /** Objects discovery reached. */
  objects: number;
  /** Discovery stopped at one of its limits: objects further out were never read. */
  truncated: boolean;
  /** The object cap discovery ran with. */
  maxNodes: number;
  /** The objects it had examined, empty ones included, when that is the limit it met (`ForgeGraph.examined`). */
  examined?: number;
  /**
   * Root records of the selection the dataset goes without: deleted since, or
   * no longer seen by the source's user. Absent when none is, and from
   * manifests written before it was recorded.
   */
  rootsNotRead?: FrozenRootsNotRead;
  /** Objects read without `CreatedDate <= asOf`, having no such field. */
  unboundedObjects: string[];
  /** Objects left out because they carry files, whose bytes an extraction does not read. */
  filesLeftOut: string[];
  /**
   * Records left out because the platform writes them, or what they depend
   * on, itself — see {@link leftToThePlatformCoverage}. Absent when none was,
   * and from manifests written before it was recorded.
   */
  leftToThePlatform?: FrozenLeftToThePlatform[];
  /**
   * Records held that cannot be loaded as they are, for an object
   * `excludedObjects` leaves out. Absent when none is, and from manifests
   * written before it was recorded.
   */
  exclusionCosts?: FrozenExclusionCost[];
  /**
   * The records under one in Draft, of an object discovery stopped before,
   * which the dataset does not hold. Absent when there are none, and from
   * manifests written before it was recorded.
   */
  rowsOfDrafts?: FrozenRowsOfDrafts[];
  /**
   * The fields, as `Object.Field`, the source requires and the rules leave
   * empty, on one record or more: a load of the dataset asks a value for each,
   * or gives a picklist one of the target's list. Absent when none
   * is, and from manifests written before it was recorded.
   */
  requiredLeftEmpty?: string[];
  /**
   * The fields, as `Object.Field`, kept in clear text though the rules declare
   * no generator for them: the platform's own words — a time zone, a week's
   * hours, a restricted picklist's value. Absent when none is, and from
   * manifests written before it was recorded.
   */
  keptWithoutARule?: string[];
  /**
   * The values of fields kept without a rule that are neither the platform's
   * words nor listed by the source for their picklist, or that reach someone:
   * held empty, counted by field. Empty when there is none. Absent from
   * manifests written before it was recorded, whose datasets may hold them:
   * see `contactPointsKept`.
   */
  valuesNotKept?: FrozenValuesNotKept[];
  /**
   * The fields, as `Object.Field`, the rules have no rule for and the dataset
   * holds empty for it, with how many values each held. Absent when none is,
   * and from manifests written before it was recorded.
   */
  clearedWithoutARule?: FrozenValuesNotKept[];
  /**
   * The fields, as `Object.Field`, whose text was cut to the length they take
   * once it was redacted, its end left out, with how many texts of each. Absent
   * when none was, and from manifests written before it was recorded.
   */
  textsCut?: FrozenValuesNotKept[];
  /**
   * The fields, as `Object.Field`, a draft of the rules proposed keeping and
   * no one approved, which records held a value in: cleared. Absent when none
   * is, and from manifests written before it was recorded.
   */
  proposedKeepsCleared?: string[];
  /**
   * The fields, as `Object.Field`, not kept: classic encrypted fields the
   * user the source was read as reads masked, lacking View Encrypted Data,
   * which the dataset would have held as their masks. Empty when none is.
   * Absent from manifests written before it was recorded, whose datasets may
   * hold the masks — and from those of 1.66.0 that named none: a load of
   * such a dataset leaves out the fields the target encrypts unless told to
   * write them (`FrozenLoadOptions.writeEncrypted`).
   */
  encryptedNotKept?: string[];
  /** Why the source would not say whether its user views encrypted data, when it would not. */
  encryptedUnread?: string;
  /**
   * The first and last names of people, as `Object.Field`, the user the source
   * was read as does not see: not in the dataset, and looked for in no text of
   * it. Absent when none is, and from manifests written before it was recorded.
   */
  hiddenNames?: string[];
  /**
   * The people the records with a redacted text point at, whom the dataset
   * does not hold and whose name the source did not give: such a text may
   * still say them. Absent when none is, and from manifests written before it
   * was recorded.
   */
  peopleNotRead?: FrozenPeopleNotRead[];
  /**
   * The tasks and events the source archived, per object read: how many the
   * dataset holds, or left out, none included. Absent when it read neither
   * object, and from manifests written before it was recorded.
   */
  archivedActivities?: FrozenArchivedActivities[];
}

/**
 * What a manifest says of the records an extraction left to the platform:
 * per object and reason, how many, and why in words.
 */
export function leftToThePlatformCoverage(
  counts: readonly RowsLeftOut[],
): FrozenLeftToThePlatform[] {
  return counts.map(({ objectApiName, why, count }) => ({
    objectApiName,
    count,
    note: leftToThePlatformNote(count, why),
    ...(why.untied ? { untied: why.untied } : {}),
  }));
}

/** The frozen dataset manifest. */
export interface FrozenManifest {
  /** Human semver of the dataset content. */
  version: string;
  status: 'frozen';
  /** ISO timestamp of the freeze. */
  frozenAt: string;
  source: ManifestSource;
  /** SHA-256 fingerprint (12 hex) of the salt — never the salt itself. */
  saltFingerprint: string;
  /** Semver of the pseudonymization rules file used. */
  rulesVersion: string;
  volumetry: ManifestVolumetry;
  controls: ManifestControls;
  /** Absent from manifests written before coverage was recorded. */
  coverage?: ManifestCoverage;
}

const SEMVER_REGEX = /^\d+\.\d+\.\d+$/;
const FINGERPRINT_REGEX = /^[0-9a-f]{12}$/;

/** Inputs required to build a manifest. */
export interface BuildManifestInput {
  version: string;
  source: ManifestSource;
  saltFingerprint: string;
  rulesVersion: string;
  volumetry: ManifestVolumetry;
  nonReidentification: NonReidentificationReport;
  author: string;
  coverage?: ManifestCoverage;
  /** Clock injection for deterministic tests. */
  now?: () => Date;
}

/** Error thrown for invalid manifest content. */
export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestError';
  }
}

/** Build and validate a manifest. `dryRunLoad` starts null (load phase). */
export function buildFrozenManifest(input: BuildManifestInput): FrozenManifest {
  const now = (input.now?.() ?? new Date()).toISOString();
  const manifest: FrozenManifest = {
    version: input.version,
    status: 'frozen',
    frozenAt: now,
    source: input.source,
    saltFingerprint: input.saltFingerprint,
    rulesVersion: input.rulesVersion,
    volumetry: input.volumetry,
    controls: {
      nonReidentification: input.nonReidentification,
      dryRunLoad: null,
      author: input.author,
      date: now,
    },
    ...(input.coverage ? { coverage: input.coverage } : {}),
  };
  validateManifest(manifest);
  return manifest;
}

/** Validate the required fields of a manifest (throws {@link ManifestError}). */
export function validateManifest(manifest: FrozenManifest): void {
  if (!SEMVER_REGEX.test(manifest.version)) {
    throw new ManifestError(`version must be semver, got ${JSON.stringify(manifest.version)}`);
  }
  if (manifest.status !== 'frozen') {
    throw new ManifestError(`status must be "frozen", got ${JSON.stringify(manifest.status)}`);
  }
  if (!manifest.frozenAt) {
    throw new ManifestError('frozenAt is required');
  }
  if (!manifest.source?.orgId || !manifest.source.decisionDate) {
    throw new ManifestError('source.orgId and source.decisionDate are required');
  }
  if (!FINGERPRINT_REGEX.test(manifest.saltFingerprint)) {
    throw new ManifestError('saltFingerprint must be 12 lowercase hex chars of the salt SHA-256');
  }
  if (!SEMVER_REGEX.test(manifest.rulesVersion)) {
    throw new ManifestError(
      `rulesVersion must be semver, got ${JSON.stringify(manifest.rulesVersion)}`,
    );
  }
  if (typeof manifest.volumetry?.budgetMax !== 'number' || !manifest.volumetry.measured) {
    throw new ManifestError('volumetry.budgetMax and volumetry.measured are required');
  }
  if (!manifest.controls?.nonReidentification) {
    throw new ManifestError('controls.nonReidentification is required');
  }
  if (!manifest.controls.author || !manifest.controls.date) {
    throw new ManifestError('controls.author and controls.date are required');
  }
  const coverage = manifest.coverage;
  if (
    coverage !== undefined &&
    (typeof coverage.objects !== 'number' ||
      typeof coverage.truncated !== 'boolean' ||
      typeof coverage.maxNodes !== 'number' ||
      !Array.isArray(coverage.unboundedObjects) ||
      !Array.isArray(coverage.filesLeftOut) ||
      (coverage.rootsNotRead !== undefined && typeof coverage.rootsNotRead?.missing !== 'number') ||
      (coverage.leftToThePlatform !== undefined && !Array.isArray(coverage.leftToThePlatform)) ||
      (coverage.exclusionCosts !== undefined && !Array.isArray(coverage.exclusionCosts)) ||
      (coverage.rowsOfDrafts !== undefined && !Array.isArray(coverage.rowsOfDrafts)) ||
      (coverage.requiredLeftEmpty !== undefined && !Array.isArray(coverage.requiredLeftEmpty)) ||
      (coverage.keptWithoutARule !== undefined && !Array.isArray(coverage.keptWithoutARule)) ||
      (coverage.valuesNotKept !== undefined && !Array.isArray(coverage.valuesNotKept)) ||
      (coverage.clearedWithoutARule !== undefined &&
        !Array.isArray(coverage.clearedWithoutARule)) ||
      (coverage.textsCut !== undefined && !Array.isArray(coverage.textsCut)) ||
      (coverage.proposedKeepsCleared !== undefined &&
        !Array.isArray(coverage.proposedKeepsCleared)) ||
      (coverage.encryptedNotKept !== undefined && !Array.isArray(coverage.encryptedNotKept)) ||
      (coverage.hiddenNames !== undefined && !Array.isArray(coverage.hiddenNames)) ||
      (coverage.peopleNotRead !== undefined && !Array.isArray(coverage.peopleNotRead)) ||
      (coverage.archivedActivities !== undefined && !Array.isArray(coverage.archivedActivities)))
  ) {
    throw new ManifestError(
      'coverage, when present, needs objects, truncated, maxNodes, unboundedObjects and ' +
        'filesLeftOut, a count of the roots it did not read, if any, and a list of what it left ' +
        'to the platform, of what its exclusions cost, of the required fields the rules leave ' +
        'empty, of the fields kept without a rule, of the values of theirs it did not keep, ' +
        'of the fields emptied without one, of the texts cut to their length, ' +
        'of the proposed keeps it cleared, of the encrypted fields not kept, of the names ' +
        'hidden from its user, of the people whose name it did not read, or of the archived ' +
        'activities, if it names any',
    );
  }
}

/** Serialize a manifest to stable pretty JSON. */
export function serializeManifest(manifest: FrozenManifest): string {
  validateManifest(manifest);
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Parse a manifest from JSON, validating required fields. */
export function parseManifest(payload: unknown): FrozenManifest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new ManifestError('Manifest must be a JSON object');
  }
  const manifest = payload as FrozenManifest;
  validateManifest(manifest);
  return manifest;
}
