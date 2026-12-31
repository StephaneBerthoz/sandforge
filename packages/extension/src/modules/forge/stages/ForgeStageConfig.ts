/**
 * Stage-facing execution configuration for the Forge pipeline.
 *
 * The public {@link ExecuteOptions} bag (kept unchanged for back-compat) is
 * resolved once per `execute()` call into this normalized form so each
 * pipeline stage reads a single source of truth instead of re-applying
 * inline defaults (`?? false`, `?? 20`, …) throughout the executor.
 */

import {
  BYTES_PER_MB,
  FILE_COPY_CEILING_MB,
  FILE_COPY_DEFAULT_MAX_MB,
  FORGE_ROOTS_DEFAULT,
} from '@sandforge/shared';
import type { ForgeRecordTypeMapping } from '@sandforge/shared';
import type {
  ExecuteOptions,
  ForgeSampleStream,
  ForgeStreamCheckpoint,
  ForgeStreamPage,
} from '../ForgeExecutor.js';
import { asId18 } from '../../../core/common/salesforceId.js';
import type { RecordTypeMapping } from '../../sync/RecordTypeMapper.js';
import type { ForgeRunAnonymization } from '../ForgeAnonymizer.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { RunRetried } from '../runRetried.js';
import { RunDecisions } from './RunDecisions.js';
import { rootsCapOf, rootsReadTotalOf, type ForgeRootsOptions } from './QueryRoots.js';

/** The characters of an id that say which object it is of. */
const KEY_PREFIX_LENGTH = 3;

/**
 * What the runs this one retries or resumes wrote: the mappings the run
 * retried handed over, and what an earlier part of the journal the run goes
 * on in registered. A row found here is linked to and never written again.
 * Iterated, it gives the mappings handed over alone: an earlier part's are
 * in the journal the run writes to already.
 */
export class WrittenBefore implements Iterable<[string, string]> {
  private readonly heldBefore: ReadonlySet<string>;
  /** By key prefix, once asked: see {@link handedOver}. */
  private handedByPrefix?: Map<string, string[]>;

  constructor(
    private readonly given: ReadonlyMap<string, string>,
    private readonly store?: ForgeRunStore,
    private readonly left?: RunRetried,
  ) {
    this.heldBefore = new Set(left?.linkedOnly ?? []);
  }

  has(sourceId: string): boolean {
    return this.given.has(sourceId) || this.store?.mapping(sourceId)?.earlier === true;
  }

  /** Whether the run this one retries wrote `sourceId`, as handed over: not an earlier part of this run. */
  retried(sourceId: string): boolean {
    return this.given.has(sourceId);
  }

  /**
   * Whether `sourceId` maps onto a record the target held before the clone:
   * linked to and never written, by the run retried or by an earlier part of
   * this one, whose journal names the object of a row it linked. No later
   * write is owed to it either: a retry gave it a lookup of the clone in
   * place of its own.
   */
  linkedOnly(sourceId: string): boolean {
    if (this.heldBefore.has(sourceId)) return true;
    if (this.given.has(sourceId)) return false;
    const stored = this.store?.mapping(sourceId);
    return (
      stored?.earlier === true && stored.kind === 'existing' && stored.objectApiName !== undefined
    );
  }

  /**
   * Whether the run this one retries wrote `sourceId`: handed over, or, once
   * the retry itself was stopped and taken up, registered in its journal as
   * it was handed over, without its object.
   */
  byTheRunRetried(sourceId: string): boolean {
    if (this.linkedOnly(sourceId)) return false;
    if (this.given.has(sourceId)) return true;
    const stored = this.store?.mapping(sourceId);
    return stored?.earlier === true && stored.kind === 'existing';
  }

  /**
   * Whether a lookup between two records the run retried wrote may be empty
   * in the target: its second pass was refused some, or never ran
   * (`RunRetried.lookupsFilledIn`).
   */
  get lookupsMayBeEmpty(): boolean {
    return this.left?.lookupsFilledIn !== true;
  }

  /** Whether some were written by a run this one retries: see {@link byTheRunRetried}. */
  get ofARunRetried(): boolean {
    return this.handsSomeOver || this.left !== undefined;
  }

  /** Whether the run retried handed some over: see {@link handedOver}. */
  get handsSomeOver(): boolean {
    return this.given.size > 0 || this.store?.handedRecordsOver === true;
  }

  /** Whether some may be of a run no longer in the history: see {@link perhapsOfARunGone}. */
  get someOfARunGone(): boolean {
    return this.left?.lineCut === true;
  }

  /**
   * Whether `sourceId` is linked to as one the target held before, though a
   * run no longer in the history may have written it (`RunRetried.lineCut`).
   */
  perhapsOfARunGone(sourceId: string): boolean {
    return this.someOfARunGone && this.heldBefore.has(sourceId);
  }

  get(sourceId: string): string | undefined {
    const given = this.given.get(sourceId);
    if (given !== undefined) return given;
    const stored = this.store?.mapping(sourceId);
    return stored?.earlier ? stored.targetId : undefined;
  }

  /**
   * Where the rows written before come from, as a node's line says it: the
   * run retried, which handed them over, or the earlier parts of the run this
   * one takes up where it stopped, its journal holding them.
   */
  get from(): 'retry' | 'resume' {
    return this.given.size === 0 && (this.store?.earlierMapped ?? 0) > 0 ? 'resume' : 'retry';
  }

  /** Records written before: those handed over, and those earlier parts of the journal mapped. */
  get size(): number {
    return this.given.size + (this.store?.earlierMapped ?? 0);
  }

  /**
   * The source ids handed over by the run retried whose key starts with
   * `prefix`: to this run, or to the retry it takes up, whose journal keeps
   * them without their object. Counted from what was handed to this run alone,
   * a retry taken up said it would write again all that the run retried had.
   */
  handedOver(prefix: string): readonly string[] {
    if (!this.handedByPrefix) {
      this.handedByPrefix = new Map();
      for (const sourceId of this.given.keys()) this.keepHanded(sourceId);
      if (this.store?.handedRecordsOver) {
        for (const { sourceId, objectApiName, earlier } of this.store.mappings()) {
          if (earlier && objectApiName === undefined && !this.given.has(sourceId)) {
            this.keepHanded(sourceId);
          }
        }
      }
    }
    return this.handedByPrefix.get(prefix) ?? [];
  }

  private keepHanded(sourceId: string): void {
    const prefix = sourceId.slice(0, KEY_PREFIX_LENGTH);
    const kept = this.handedByPrefix?.get(prefix);
    if (kept) kept.push(sourceId);
    else this.handedByPrefix?.set(prefix, [sourceId]);
  }

  [Symbol.iterator](): IterableIterator<[string, string]> {
    return this.given.entries();
  }
}

/** Normalized configuration consumed by the execution stages. */
export interface ForgeStageConfig {
  /**
   * Record-scoped mode: a root object, and the record the run starts from
   * (`rootRecordId`) or the records a query chose (`roots`).
   */
  readonly isScoped: boolean;
  /** A simulation: every stage a real run goes through, with a writer that writes nothing. */
  readonly dryRun: boolean;
  /**
   * Orphan-FK handling — `'nullify'` replaces unmapped references with
   * `null`, `'keep'` preserves the source-org ID. Defaults to `'nullify'`
   * in scoped mode, `'keep'` otherwise.
   */
  readonly referenceFallback: 'nullify' | 'keep';
  /** Root record ID supplied by the user (scoped mode only). */
  readonly rootRecordId?: string;
  /** API name of the root object (scoped mode only). */
  readonly rootObjectApiName?: string;
  /**
   * The records a query chose, or records named one by one, as the run's
   * roots (`ExecuteOptions.roots`), their cap held to 1 … `FORGE_ROOTS_MAX`
   * and their read total set. Absent from a clone of one record, and from a
   * run of whole tables.
   */
  readonly roots?: ForgeRootsOptions & { readonly readTotal: number };
  /** Cross-org RecordType ID translations (matched by `developerName`). */
  readonly recordTypeMappings?: RecordTypeMapping[];
  /** Per-object hard cap on records to clone (appended as `LIMIT N`). */
  readonly maxRecordsPerObject?: number;
  /**
   * Object API names whose rows are *mapped* to existing target records
   * (matched on `Name` / `DeveloperName`) instead of inserted.
   */
  readonly referenceDataObjects: ReadonlySet<string>;
  /** Single-hop orphan parent expansion toggle. */
  readonly expandOrphanParents: boolean;
  /** Cap on orphan parent expansions per `execute()` call. */
  readonly maxOrphanParentExpansions: number;
  /** Insert vs upsert behaviour — `'auto'` upserts via external Id when available. */
  readonly upsertMode: 'auto' | 'off';
  /**
   * How the run writes its rows: `'auto'` sends a write a job takes as a Bulk
   * API job, `'rest'` — anything else asked — by REST calls, as runs always
   * did. See `ExecuteOptions.writeApi`.
   */
  readonly writeApi: 'rest' | 'auto';
  /** Per-object field exclusions (stripped before insert even when createable). */
  readonly fieldExclusions: Record<string, string[]>;
  /** Objects the run leaves out by name, whether discovery reached them or not. */
  readonly excludedObjects: ReadonlySet<string>;
  /** Per-object owner remap (source `OwnerId` → target `OwnerId`). */
  readonly ownerMappings: Record<string, string>;
  /**
   * Whose the records go in as past `ownerMappings` (`ExecuteOptions.owners`):
   * as asked, else `me` for a run that does not carry ids as read and `same`
   * for one that does — what each always did.
   */
  readonly owners: 'same' | 'me';
  /** Per-object extra WHERE fragment appended to the scope-derived clause. */
  readonly objectSoqlFilters?: Record<string, string>;
  /** Per-object source→target field rename map. */
  readonly fieldMappings: Record<string, Record<string, string>>;
  /** Fields to anonymize per object and the method per PII category; absent, none. */
  readonly anonymization?: ForgeRunAnonymization;
  /** Write email addresses and phone numbers as read; false neutralizes them, the default. */
  readonly keepContactPoints: boolean;
  /**
   * Copy the files of the records the run clones; absent, no file is read. The
   * size is held to what one call carries, whatever the caller asked.
   */
  readonly files?: { readonly maxFileBytes: number; readonly acceptedAsIs: boolean };
  /**
   * Source id to target id of every record the run this one retries left in
   * the target; empty for a run that retries none.
   */
  readonly writtenBefore: WrittenBefore;
  /** Handed every row before the first is written; absent, nothing looks at them first. */
  readonly beforeWrite?: ExecuteOptions['beforeWrite'];
  /**
   * How a run of whole tables is read and written page by page, when it is
   * asked to be; absent, every node is read whole. A run read from a record
   * is read whole all the same, through the cursor in pages when `pageSize`
   * is given, to the ceiling. See `ExecuteOptions.stream`.
   */
  readonly stream?: {
    readonly pageSize?: number;
    readonly ceiling?: number;
    /**
     * Per object, where the run this one resumes stopped: given, or, for a run
     * that goes on in the journal of the one it resumes, read from it.
     */
    readonly resumeAfter: ReadonlyMap<string, ForgeStreamCheckpoint & { done?: true }>;
    readonly onPage?: (page: ForgeStreamPage) => void | Promise<void>;
    /** The store of the run's journal: see `ExecuteOptions.stream.store`. */
    readonly store?: ForgeRunStore;
    /** Mappings past which the summary leaves the ids in the journal. */
    readonly summaryBound?: number;
    /** Lookups the second pass takes from the journal at a time. */
    readonly secondPassPageSize?: number;
    /** Rows of an object the run writes at a time: see `ExecuteOptions.stream.writeWindow`. */
    readonly writeWindow?: number;
    /** The run copies the whole org: see `ExecuteOptions.stream.everything`. */
    readonly everything?: true;
    /** The most rows of a node a clone of the whole org reads whole: see `ExecuteOptions.stream.wholeReadBound`. */
    readonly wholeReadBound?: number;
    /** A sample of the whole org rather than every record: see `ExecuteOptions.stream.sample`. */
    readonly sample?: ForgeSampleStream;
  };
  /** The user's decisions about the rows, applied before they are written. */
  readonly decisions: RunDecisions;
  /**
   * The record type decision each source record type is under, by its id:
   * its rows go in with the target record type it names, or, `to: null`,
   * without `RecordTypeId`. Filled once the decisions are resolved against
   * both orgs' record types; empty before.
   */
  readonly recordTypeDecisions: ReadonlyMap<string, ForgeRecordTypeMapping>;
}

/** A count given as a positive whole number, floored; undefined for anything else. */
function positiveWhole(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;
}

/**
 * Normalize the public {@link ExecuteOptions} into stage configuration.
 * Pure — no I/O, no side effects.
 */
export function resolveStageConfig(options: ExecuteOptions | undefined): ForgeStageConfig {
  const roots = options?.roots;
  const rootObjectApiName = options?.rootObjectApiName ?? roots?.objectApiName;
  const isScoped = !!(rootObjectApiName && (options?.rootRecordId || roots));
  const referenceFallback = options?.referenceFallback ?? (isScoped ? 'nullify' : 'keep');
  return {
    isScoped,
    dryRun: options?.dryRun ?? false,
    referenceFallback,
    // A run that does not carry ids as read always gave its records the user
    // it writes as, "what seeding a sandbox wants"; one that does always kept
    // the owners the target holds under their Id. Neither changes unasked.
    owners: options?.owners ?? (referenceFallback === 'nullify' ? 'me' : 'same'),
    rootRecordId: options?.rootRecordId,
    rootObjectApiName,
    ...(roots && rootObjectApiName
      ? {
          roots: {
            ...roots,
            objectApiName: rootObjectApiName,
            ...(roots.ids ? { ids: roots.ids.map(asId18) } : {}),
            cap: rootsCapOf(roots.cap, FORGE_ROOTS_DEFAULT),
            readTotal: rootsReadTotalOf(roots.readTotal),
          },
        }
      : {}),
    recordTypeMappings: options?.recordTypeMappings,
    maxRecordsPerObject: options?.maxRecordsPerObject,
    referenceDataObjects: new Set(
      options?.referenceDataObjects ?? ['BusinessHours', 'OperatingHours'],
    ),
    expandOrphanParents: options?.expandOrphanParents ?? false,
    maxOrphanParentExpansions: options?.maxOrphanParentExpansions ?? 20,
    upsertMode: options?.upsertMode === 'auto' ? 'auto' : 'off',
    writeApi: options?.writeApi === 'auto' ? 'auto' : 'rest',
    fieldExclusions: options?.fieldExclusions ?? {},
    excludedObjects: new Set(options?.excludedObjects ?? []),
    // By the ids the rows read hold: an owner mapped by its 15 characters was
    // found under none, and its records went to the user running the clone.
    ownerMappings: Object.fromEntries(
      Object.entries(options?.ownerMappings ?? {}).map(([from, to]) => [asId18(from), to]),
    ),
    objectSoqlFilters: options?.objectSoqlFilters,
    fieldMappings: options?.fieldMappings ?? {},
    anonymization: options?.anonymization,
    keepContactPoints: options?.keepContactPoints === true,
    files: options?.files
      ? {
          maxFileBytes: Math.min(
            options.files.maxFileBytes > 0
              ? options.files.maxFileBytes
              : FILE_COPY_DEFAULT_MAX_MB * BYTES_PER_MB,
            FILE_COPY_CEILING_MB * BYTES_PER_MB,
          ),
          acceptedAsIs: options.files.acceptedAsIs === true,
        }
      : undefined,
    writtenBefore: new WrittenBefore(
      new Map(Object.entries(options?.writtenBefore ?? {})),
      options?.stream?.store,
      options?.retried,
    ),
    beforeWrite: options?.beforeWrite,
    stream: options?.stream
      ? {
          pageSize: positiveWhole(options.stream.pageSize),
          ceiling: positiveWhole(options.stream.ceiling),
          resumeAfter: options.stream.resumeAfter
            ? new Map(Object.entries(options.stream.resumeAfter))
            : (options.stream.store?.checkpoints() ?? new Map()),
          onPage: options.stream.onPage,
          ...(options.stream.store ? { store: options.stream.store } : {}),
          ...(options.stream.summaryBound !== undefined
            ? { summaryBound: Math.max(0, Math.floor(options.stream.summaryBound)) }
            : {}),
          ...(positiveWhole(options.stream.secondPassPageSize) !== undefined
            ? { secondPassPageSize: positiveWhole(options.stream.secondPassPageSize) }
            : {}),
          ...(positiveWhole(options.stream.writeWindow) !== undefined
            ? { writeWindow: positiveWhole(options.stream.writeWindow) }
            : {}),
          // Set or absent, never false: every test of it reads `=== true`.
          ...(options.stream.everything === true ? { everything: true as const } : {}),
          ...(positiveWhole(options.stream.wholeReadBound) !== undefined
            ? { wholeReadBound: positiveWhole(options.stream.wholeReadBound) }
            : {}),
          // A sample is of the whole org alone: asked of any other run, it is none.
          ...(options.stream.sample && options.stream.everything === true
            ? { sample: options.stream.sample }
            : {}),
        }
      : undefined,
    decisions: new RunDecisions(options?.decisions, options?.anonymization?.everything === true),
    recordTypeDecisions: new Map<string, ForgeRecordTypeMapping>(),
  };
}
