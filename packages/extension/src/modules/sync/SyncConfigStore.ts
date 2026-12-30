import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { deleteKeysAside, setKeyAside } from '../../core/storage/unreadKept.js';
import type { SyncConfig } from '@sandforge/shared';
import {
  readDeltaState,
  type SyncAwaitedNames,
  type SyncDeltaLoad,
  type SyncDeltaState,
  type SyncDeltaStore,
  type SyncWatermark,
} from './SyncDelta.js';
import {
  readFileMap,
  SYNC_FILE_MAP_MAX,
  type SyncCopiedFile,
  type SyncFileMap,
  type SyncFileMapLoad,
  type SyncFileStore,
} from './SyncFiles.js';
import { awaitedNamesOf } from './namesAwaited.js';
import { asNamedBy, saidBy, withIdsOf } from './keptBetweenOrgs.js';
import { withReplacedOrgs, type OrganizationIds } from './replacedOrgs.js';
import { betweenSameOrgs, mayBeOfRemoval, sameNames, type RunOrgs } from './runOrganization.js';
import {
  areOwnWrites,
  ownWritesNamed,
  readOwnWrites,
  withOwnWrite,
  type SyncOwnWritesStore,
  type OwnWrite,
} from './ownWrites.js';

/** Key prefix for sync config entries in the config store. */
const SYNC_CONFIG_PREFIX = 'sync:config:';

/** Config store category for sync configuration data. */
const SYNC_CONFIG_CATEGORY = 'syncConfigs';

/** Key prefix of a configuration's watermarks, beside the configuration itself. */
const SYNC_DELTA_PREFIX = 'sync:delta:';

/**
 * Category of the watermarks: apart from the configurations', so the list of
 * configurations never reads one as a configuration.
 */
const SYNC_DELTA_CATEGORY = 'syncDelta';

/** Key prefix of the files a configuration copied, beside its watermarks. */
const SYNC_FILES_PREFIX = 'sync:files:';

/** Category of the files a configuration copied. */
const SYNC_FILES_CATEGORY = 'syncFiles';

/** Key prefix of the last writes of a configuration that settles by date. */
const SYNC_WRITES_PREFIX = 'sync:writes:';

/** Category of those writes. */
const SYNC_WRITES_CATEGORY = 'syncWrites';

/**
 * Persists sync configurations to ConfigStore.
 *
 * Thin facade over ConfigStore with a dedicated key prefix (`sync:config:`)
 * and category (`syncConfigs`). Follows the same pattern as AlertStateStore.
 *
 * A delta configuration's watermarks are kept beside it, under its id: see
 * `SyncDelta`. So are the record of the files a configuration copied: see
 * `SyncFiles`; and the dates of its last writes, for one that settles by
 * date: see `ownWrites`. Deleting the configuration deletes them.
 *
 * Each is kept between two orgs, under the names its run gave them and their
 * Organization Ids where the run knew them (`keptBetweenOrgs`): a run of the
 * command line, which names its orgs by aliases, says both to the stores it
 * is given, and finds what a run under other aliases of these orgs kept.
 */
export class SyncConfigStore {
  /** @param configStore - The configuration store backend. */
  constructor(private readonly configStore: ConfigStore) {}

  /**
   * Persist a sync configuration.
   *
   * @param config - The sync configuration to save.
   */
  save(config: SyncConfig): void {
    this.configStore.set(`${SYNC_CONFIG_PREFIX}${config.id}`, config, SYNC_CONFIG_CATEGORY);
  }

  /**
   * Load a sync configuration by ID.
   *
   * @param id - The configuration ID.
   * @returns The stored config, or `undefined` if not found.
   */
  load(id: string): SyncConfig | undefined {
    return this.configStore.get<SyncConfig>(`${SYNC_CONFIG_PREFIX}${id}`);
  }

  /**
   * Whether a configuration is saved under that id: what a removal of one of
   * its runs tells only a saved one (see `SyncRemovalConfigs`).
   *
   * @param id - The configuration ID.
   */
  isSaved(id: string): boolean {
    return this.load(id) !== undefined;
  }

  /**
   * Where a run keeps its watermarks: beside the saved configuration of the
   * same id, and nowhere for one that is not saved. The panel's runs and the
   * command line's runs of a saved configuration keep them here alike.
   *
   * @param run - The orgs of the run, where it names them by aliases.
   */
  deltaStore(run?: RunOrgs): SyncDeltaStore {
    const ids = idsOf(run);
    const before = sourcesBeforeOf(run);
    return {
      load: (configId) =>
        this.isSaved(configId) ? deltaNamedBy(this.loadDelta(configId), run) : null,
      record: (configId, watermark) =>
        this.recordWatermark(configId, withIdsOf(watermark, ids), before),
      awaitNames: (configId, awaited) => this.awaitNames(configId, withIdsOf(awaited, ids), before),
      meetOrgs: (configId, orgs, now) => this.meetOrgs(configId, orgs, now),
      markEmptied: (configId, orgs, objects, at) =>
        this.markEmptied(configId, { ...withIdsOf(orgs, ids), ...before }, objects, at),
      settleTexts: (configId, orgs, objectApiName) =>
        this.settleTexts(configId, { ...withIdsOf(orgs, ids), ...before }, objectApiName),
    };
  }

  /**
   * Where a run keeps the files it copied: beside the saved configuration of
   * the same id, and nowhere for one that is not saved, which copies none.
   *
   * @param run - The orgs of the run, where it names them by aliases.
   */
  fileStore(run?: RunOrgs): SyncFileStore {
    const load = (configId: string): SyncFileMapLoad => {
      const files = this.loadFiles(configId);
      if (!run || files.kind !== 'stored') return files;
      const entries = asNamedBy(files.map.entries, run, {
        keyOf: (entry) => idKey(entry.sourceId),
      });
      return { kind: 'stored', map: { ...files.map, entries } };
    };
    return {
      load: (configId) => (this.isSaved(configId) ? load(configId) : null),
      record: (configId, entry) =>
        this.recordFile(configId, withIdsOf(entry, idsOf(run)), sourcesBeforeOf(run)),
    };
  }

  /**
   * Where a run that settles by date keeps when it wrote: beside the saved
   * configuration of the same id, and nowhere for one that is not saved.
   *
   * @param run - The orgs of the run, where it names them by aliases.
   */
  ownWritesStore(run?: RunOrgs): SyncOwnWritesStore {
    const read = (configId: string) => this.ownWrites(configId);
    return {
      load: (configId) => {
        if (!this.isSaved(configId)) return null;
        return run ? asNamedBy(read(configId), run) : read(configId);
      },
      record: (configId, write) => {
        const key = `${SYNC_WRITES_PREFIX}${configId}`;
        const writes = withOwnWrite(read(configId), withIdsOf(write, idsOf(run)));
        setKeyAside(this.configStore, key, areOwnWrites, ownWritesNamed(key));
        this.configStore.set(key, writes, SYNC_WRITES_CATEGORY);
      },
    };
  }

  /**
   * Say which orgs the two names of a run are, by their Organization Ids, of
   * all a version that kept the names alone kept under them: the run takes it
   * for its own, and another alias of these orgs finds it from then on.
   *
   * @param id - The configuration ID.
   * @param run - The orgs of the run, by the names it was given and their ids.
   */
  sayOrgs(id: string, run: RunOrgs): void {
    const delta = this.loadDelta(id);
    if (delta.kind === 'stored') {
      const { state } = delta;
      const entries = saidBy(state.entries, run);
      const awaited = awaitedNamesOf(state);
      const names = saidBy(awaited, run);
      if (entries !== state.entries || names !== awaited) {
        const said: SyncDeltaState = { ...state, entries: [...entries] };
        delete said.namesAwaited;
        if (names.length > 0) said.awaitedNames = [...names];
        this.keepDelta(id, said);
      }
    }
    const files = this.loadFiles(id);
    if (files.kind === 'stored') {
      const entries = saidBy(files.map.entries, run);
      if (entries !== files.map.entries) {
        const map: SyncFileMap = { version: 1, entries: [...entries] };
        this.configStore.set(`${SYNC_FILES_PREFIX}${id}`, map, SYNC_FILES_CATEGORY);
      }
    }
    const writes = this.ownWrites(id);
    const said = saidBy(writes, run);
    if (said !== writes) {
      this.configStore.set(
        `${SYNC_WRITES_PREFIX}${id}`,
        { version: 1, entries: said },
        SYNC_WRITES_CATEGORY,
      );
    }
  }

  /**
   * List all persisted sync configurations, sorted by `updatedAt` descending.
   *
   * @returns All stored sync configs, newest first.
   */
  list(): SyncConfig[] {
    const byCategory = this.configStore.getByCategory(SYNC_CONFIG_CATEGORY);
    const configs = Object.values(byCategory) as SyncConfig[];
    return configs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** What the runs of a configuration wrote, as the store keeps it. */
  private ownWrites(id: string): OwnWrite[] {
    const key = `${SYNC_WRITES_PREFIX}${id}`;
    return readOwnWrites(this.configStore.get<unknown>(key), key);
  }

  /**
   * Delete a sync configuration by ID, and its watermarks with it.
   *
   * @param id - The configuration ID to delete.
   * @returns `true` if the entry existed and was removed, `false` otherwise.
   */
  delete(id: string): boolean {
    for (const prefix of [SYNC_DELTA_PREFIX, SYNC_FILES_PREFIX, SYNC_WRITES_PREFIX]) {
      this.configStore.delete(`${prefix}${id}`);
      deleteKeysAside(this.configStore, `${prefix}${id}`);
    }
    return this.configStore.delete(`${SYNC_CONFIG_PREFIX}${id}`);
  }

  /**
   * The watermarks of a configuration, read as watermarks or not at all: see
   * `readDeltaState`. The store is a file anyone can edit, and a watermark
   * read wrong would skip records for good.
   *
   * @param id - The configuration ID.
   */
  loadDelta(id: string): SyncDeltaLoad {
    return readDeltaState(this.configStore.get<unknown>(`${SYNC_DELTA_PREFIX}${id}`));
  }

  /** Keep the watermarks of a configuration, those there that do not read set aside. */
  private keepDelta(id: string, state: SyncDeltaState): void {
    const key = `${SYNC_DELTA_PREFIX}${id}`;
    const reads = (value: unknown): boolean => readDeltaState(value).kind !== 'unreadable';
    setKeyAside(this.configStore, key, reads, `Up to when a sync read its source, ${key},`);
    this.configStore.set(key, state, SYNC_DELTA_CATEGORY);
  }

  /**
   * Record one object's watermark, replacing the one it had for the same pair
   * of orgs. Stored data that did not read as watermarks is set aside.
   *
   * @param id - The configuration ID.
   * @param watermark - The object's new watermark.
   * @param before - What the source of its run was before, where known.
   */
  recordWatermark(id: string, watermark: SyncWatermark, before: SourcesBefore = {}): void {
    const current = this.loadDelta(id);
    const entries = current.kind === 'stored' ? current.state.entries : [];
    const orgs = { ...watermark, ...before };
    const kept = entries.filter(
      (e) => !betweenSameOrgs(e, orgs) || e.objectApiName !== watermark.objectApiName,
    );
    const state: SyncDeltaState = {
      ...(current.kind === 'stored' ? current.state : {}),
      version: 1,
      entries: [...kept, watermark],
    };
    this.keepDelta(id, state);
  }

  /**
   * Keep the objects whose names a run could not read and the next one is
   * awaited to, its watermarks left where they were for it, or clear them.
   * Those of another pair of orgs stay: see `awaitedNames`.
   *
   * @param id - The configuration ID.
   * @param awaited - Those objects and the orgs of the run; no object once every name was read.
   * @param before - What the source of the run was before, where known.
   */
  private awaitNames(id: string, awaited: SyncAwaitedNames, before: SourcesBefore): void {
    const current = this.loadDelta(id);
    const state: SyncDeltaState =
      current.kind === 'stored' ? { ...current.state } : { version: 1, entries: [] };
    const kept = awaitedNamesOf(state);
    const orgs = { ...awaited, ...before };
    const others = kept.filter((one) => !betweenSameOrgs(one, orgs));
    if (awaited.objects.length === 0 && others.length === kept.length) return;
    delete state.namesAwaited;
    state.awaitedNames = awaited.objects.length > 0 ? [...others, awaited] : others;
    if (state.awaitedNames.length === 0) delete state.awaitedNames;
    this.keepDelta(id, state);
  }

  /**
   * Forget the texts runs left out of an object's records: one that read it
   * whole, and keeps no watermark, wrote them.
   */
  private settleTexts(id: string, orgs: RunOrgs, objectApiName: string): void {
    const current = this.loadDelta(id);
    if (current.kind !== 'stored') return;
    const settled = (entry: SyncWatermark): boolean =>
      entry.textsOwed !== undefined &&
      betweenSameOrgs(entry, orgs) &&
      entry.objectApiName === objectApiName;
    if (!current.state.entries.some(settled)) return;
    const entries = current.state.entries.map((entry) => {
      if (!settled(entry)) return entry;
      const written = { ...entry };
      delete written.textsOwed;
      return written;
    });
    this.keepDelta(id, { ...current.state, entries });
  }

  /**
   * The files a configuration copied, read as such or not at all: see
   * `readFileMap`. A record read wrong would copy files a second time.
   *
   * @param id - The configuration ID.
   */
  loadFiles(id: string): SyncFileMapLoad {
    return readFileMap(this.configStore.get<unknown>(`${SYNC_FILES_PREFIX}${id}`));
  }

  /**
   * Record one copied file, replacing what was kept of the same source file
   * between the same orgs. Kept as soon as the file exists in the target, so a
   * run stopped right after never copies it again. Once the record is full,
   * the files copied into an org one of its names was given to before make room.
   *
   * @param id - The configuration ID.
   * @param entry - The file as copied.
   * @param before - What the source of its run was before, where known.
   * @throws {Error} When the record holds as many files as it may, or does not read.
   */
  recordFile(id: string, entry: SyncCopiedFile, before: SourcesBefore = {}): void {
    const current = this.loadFiles(id);
    if (current.kind === 'unreadable') {
      throw new Error(`the record of copied files does not read: ${current.issue}`);
    }
    const entries = current.kind === 'stored' ? current.map.entries : [];
    const orgs = { ...entry, ...before };
    let kept = entries.filter((e) => !betweenSameOrgs(e, orgs) || e.sourceId !== entry.sourceId);
    if (kept.length >= SYNC_FILE_MAP_MAX) {
      kept = kept.filter((e) => !sameNames(e, entry) || betweenSameOrgs(e, orgs));
    }
    if (kept.length >= SYNC_FILE_MAP_MAX) {
      throw new Error(`the record of copied files holds ${SYNC_FILE_MAP_MAX} files already`);
    }
    const map: SyncFileMap = { version: 1, entries: [...kept, entry] };
    this.configStore.set(`${SYNC_FILES_PREFIX}${id}`, map, SYNC_FILES_CATEGORY);
  }

  /**
   * Forget the copies a removal deleted from the target: the entries of the
   * files copied between these orgs whose copy is one of `targetIds`. Kept,
   * an entry had the next run take the file as copied and link the records to
   * a copy that is gone; forgotten, the next run that reads the file's record
   * copies it again. Nothing is changed when none is kept.
   *
   * @param id - The configuration ID.
   * @param orgs - The orgs the run copied between.
   * @param targetIds - The copies deleted, by id, whichever length it is written in.
   * @returns The entries forgotten, with the object each was copied for.
   */
  forgetFiles(id: string, orgs: RunOrgs, targetIds: readonly string[]): SyncCopiedFile[] {
    const current = this.loadFiles(id);
    if (current.kind !== 'stored' || targetIds.length === 0) return [];
    const gone = new Set(targetIds.map((targetId) => targetId.slice(0, 15)));
    const forgotten: SyncCopiedFile[] = [];
    const kept = current.map.entries.filter((entry) => {
      const goes = mayBeOfRemoval(entry, orgs) && gone.has(entry.targetId.slice(0, 15));
      if (goes) forgotten.push(entry);
      return !goes;
    });
    if (forgotten.length > 0) {
      const map: SyncFileMap = { version: 1, entries: kept };
      this.configStore.set(`${SYNC_FILES_PREFIX}${id}`, map, SYNC_FILES_CATEGORY);
    }
    return forgotten;
  }

  /**
   * Mark the watermarks of a configuration recorded between two orgs one of
   * which another org answers for now, and forget what it wrote in a target
   * replaced, once: see `replacedOrgs`. What the command line meets a refresh
   * by, and the panel one it did not notice.
   */
  private meetOrgs(
    id: string,
    orgs: Pick<SyncWatermark, 'sourceOrgId' | 'targetOrgId'>,
    now: OrganizationIds,
  ): void {
    const current = this.loadDelta(id);
    if (current.kind !== 'stored') return;
    const met = withReplacedOrgs(current.state, orgs, now, new Date().toISOString());
    if (met.state === current.state) return;
    if (met.targetReplaced) this.forgetWrittenIn(id, orgs.targetOrgId, true);
    this.keepDelta(id, met.state);
  }

  /**
   * Forget the copies of files a configuration made in an org replaced, and when it wrote there.
   *
   * @param unsaid - Those alone that do not say the org's id: an alias may have
   *   been given to another org while the one it named stands, its copies found
   *   again by its id.
   */
  private forgetWrittenIn(id: string, targetOrgId: string, unsaid = false): void {
    const stays = (entry: RunOrgs): boolean =>
      entry.targetOrgId !== targetOrgId || (unsaid && entry.targetOrganizationId !== undefined);
    const writes = this.ownWrites(id);
    const left = writes.filter(stays);
    if (left.length < writes.length) {
      this.configStore.set(
        `${SYNC_WRITES_PREFIX}${id}`,
        { version: 1, entries: left },
        SYNC_WRITES_CATEGORY,
      );
    }
    const current = this.loadFiles(id);
    if (current.kind !== 'stored') return;
    const kept = current.map.entries.filter(stays);
    if (kept.length === current.map.entries.length) return;
    const map: SyncFileMap = { version: 1, entries: kept };
    this.configStore.set(`${SYNC_FILES_PREFIX}${id}`, map, SYNC_FILES_CATEGORY);
  }

  /**
   * Forget what the configurations wrote in an org a sandbox refresh
   * replaced: none of it is in the org that answers now. The copies of files:
   * a run asks the target for those it meets, and those it does not meet took
   * the room of files not copied yet, of the {@link SYNC_FILE_MAP_MAX} kept.
   * And the dates of the last writes, which say nothing of the new org's. The
   * watermarks are marked, not forgotten: read from one, a delta run passed
   * over every record its source had not changed since, none of which the new
   * org holds, and ended in success. Its next run reads each object whole, and
   * looks for what the source deleted since the watermark, which a sandbox
   * refreshed from that source holds still. Of a configuration that reads from
   * the org, its next run reads each object whole too, the records being
   * another org's, and looks for no deletion from a watermark of the org
   * replaced.
   *
   * @param orgId - The registered org that was refreshed.
   */
  forgetOrg(orgId: string): void {
    for (const { id } of this.list()) {
      this.forgetWrittenIn(id, orgId);
      const delta = this.loadDelta(id);
      if (delta.kind !== 'stored') continue;
      const at = new Date().toISOString();
      const marked = delta.state.entries.map((entry) => ({
        ...entry,
        ...(entry.targetOrgId === orgId ? { refreshedAt: at } : {}),
        ...(entry.sourceOrgId === orgId ? { sourceRefreshedAt: at } : {}),
      }));
      const concerned = delta.state.entries.some(
        (entry) => entry.targetOrgId === orgId || entry.sourceOrgId === orgId,
      );
      if (!concerned) continue;
      const state: SyncDeltaState = { ...delta.state, entries: marked };
      this.keepDelta(id, state);
    }
  }

  /**
   * Have the next run read `objects` whole: a removal took back records or
   * files a run had created for them, and a delta read from their watermark
   * would take the copies for still there. Only an object with a watermark
   * between these orgs is marked; one without is read whole anyway.
   *
   * @param id - The configuration ID.
   * @param orgs - The orgs the run copied between.
   * @param objects - The objects whose copies the removal took.
   * @param at - When the removal ended.
   * @returns The objects marked.
   */
  markRemoved(id: string, orgs: RunOrgs, objects: readonly string[], at: string): string[] {
    const current = this.loadDelta(id);
    if (current.kind !== 'stored' || objects.length === 0) return [];
    const marked: string[] = [];
    const entries = current.state.entries.map((entry) => {
      if (!mayBeOfRemoval(entry, orgs) || !objects.includes(entry.objectApiName)) return entry;
      marked.push(entry.objectApiName);
      return { ...entry, removedAt: at };
    });
    if (marked.length > 0) {
      const state: SyncDeltaState = { ...current.state, entries };
      this.keepDelta(id, state);
    }
    return marked;
  }

  /**
   * Have the runs of `objects` read them whole until one ends clean: a run
   * found the target without any record of them. An object without a watermark
   * is read whole anyway.
   */
  private markEmptied(id: string, orgs: RunOrgs, objects: readonly string[], at: string): void {
    const current = this.loadDelta(id);
    if (current.kind !== 'stored') return;
    const isFound = (entry: SyncWatermark): boolean =>
      objects.includes(entry.objectApiName) && betweenSameOrgs(entry, orgs);
    if (!current.state.entries.some(isFound)) return;
    const entries = current.state.entries.map((entry) =>
      isFound(entry) ? { ...entry, emptiedAt: at } : entry,
    );
    this.keepDelta(id, { ...current.state, entries });
  }

  /**
   * "Run full next time": clear every watermark of a configuration, so its
   * next run reads each object whole and says it was asked to. The record of
   * the files it copied stays: a full read copies none of them twice.
   *
   * @param id - The configuration ID.
   * @returns How many watermarks were cleared.
   */
  clearDelta(id: string): number {
    const current = this.loadDelta(id);
    const cleared = current.kind === 'stored' ? current.state.entries.length : 0;
    const state: SyncDeltaState = { version: 1, entries: [], resetAt: new Date().toISOString() };
    this.keepDelta(id, state);
    return cleared;
  }
}

/** The Organization Ids a run knows of its two orgs, where it names them by aliases. */
function idsOf(run: RunOrgs | undefined): OrganizationIds {
  return { source: run?.sourceOrganizationId, target: run?.targetOrganizationId };
}

/** What the source of a run was before, where that is known. */
type SourcesBefore = Pick<RunOrgs, 'sourcesBefore'>;

function sourcesBeforeOf(run: RunOrgs | undefined): SourcesBefore {
  return run?.sourcesBefore ? { sourcesBefore: run.sourcesBefore } : {};
}

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * A configuration's watermarks as a run between `run`'s orgs reads them
 * (`asNamedBy`). One of an org that had a name of theirs stays, marked as one
 * whose org was replaced (`withReplacedOrgs`), unless its object has one of
 * the orgs that answer.
 */
function deltaNamedBy(load: SyncDeltaLoad, run: RunOrgs | undefined): SyncDeltaLoad {
  if (!run || load.kind !== 'stored') return load;
  const state: SyncDeltaState = {
    ...load.state,
    entries: asNamedBy(load.state.entries, run, {
      keyOf: (entry) => entry.objectApiName,
      replaced: true,
    }),
  };
  const awaited = awaitedNamesOf(state);
  if (awaited.length > 0) {
    delete state.namesAwaited;
    state.awaitedNames = asNamedBy(awaited, run, { keyOf: () => 'names' });
  }
  const at = new Date().toISOString();
  return { kind: 'stored', state: withReplacedOrgs(state, run, idsOf(run), at).state };
}
