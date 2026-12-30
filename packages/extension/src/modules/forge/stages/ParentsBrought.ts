/**
 * The parents a clone from records reads by id because a record under its
 * root cannot be written without them.
 *
 * A record under the root — a deal's contact role — is one the user asked
 * for. Its other required lookup can name a record no read took: the contact
 * of another account. That contact is read by its id, last and with nothing
 * under it (`ForgeExecutor.readParentsOutsideTheGraph`), and the role is
 * written on it.
 */

import { isRequiredLookup, isSettableField, type ForgeGraph } from '@sandforge/shared';
import { ACCOUNT_CONTACT_RELATION } from '../../../core/common/platformRecords.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import type { RecordScopeCache } from '../RecordScopeCache.js';
import type { ScopedSoqlBuilder } from '../ScopedSoqlBuilder.js';
import type { ForgeStageConfig } from './ForgeStageConfig.js';

/** Of a run's state, what says which objects it reads by id for the rows that need them. */
export interface ReadsOfARun {
  readonly config: Pick<
    ForgeStageConfig,
    'rootObjectApiName' | 'referenceFallback' | 'referenceDataObjects'
  >;
  /** The objects the run reads. */
  readonly readObjects: ReadonlySet<string>;
  readonly failedObjects: ReadonlySet<string>;
  readonly notCreatable: ReadonlySet<string>;
}

/** Of a run's configuration, what tells which records its filters keep out of it. */
type FiltersOfARun = Pick<ForgeStageConfig, 'referenceFallback'> &
  Partial<Pick<ForgeStageConfig, 'objectSoqlFilters' | 'expandOrphanParents'>>;

/** Of a run's state, what every scoped read of it is built from. */
export interface ScopeOfARun extends ReadsOfARun {
  readonly config: ReadsOfARun['config'] &
    Pick<ForgeStageConfig, 'rootRecordId' | 'owners'> &
    FiltersOfARun;
  readonly graph: Pick<ForgeGraph, 'edges'>;
  readonly scopedBuilder: ScopedSoqlBuilder | null;
  readonly scopeCache: RecordScopeCache | null;
  /** The records the run starts from, of a clone from several. */
  readonly roots?: { readonly ids: ReadonlySet<string> };
}

/**
 * The objects whose records are read by id for the rows under the root: those
 * the run reads, but the root's, read by the root's id alone, one mapped by
 * name, and one that failed or that the target takes no record of.
 *
 * None from a run that keeps the source's ids, which name the target's own
 * records there, nor from a root of the catalog: a product is under every
 * sale it was ever part of, and each would bring its own order.
 */
export function objectsBroughtById(
  { config, readObjects, failedObjects, notCreatable }: ReadsOfARun,
  catalog: ReadonlySet<string>,
): ReadonlySet<string> {
  const root = config.rootObjectApiName;
  if (root === undefined || catalog.has(root) || config.referenceFallback !== 'nullify') {
    return new Set();
  }
  return new Set(
    [...readObjects].filter(
      (object) =>
        object !== root &&
        !catalog.has(object) &&
        !config.referenceDataObjects.has(object) &&
        !failedObjects.has(object) &&
        !notCreatable.has(object),
    ),
  );
}

/** What every scoped read of a run is told, whichever node it reads (`buildNodeQuery`). */
export function scopeOfTheRun(run: ScopeOfARun, catalog: ReadonlySet<string>) {
  return {
    edges: run.graph.edges,
    scopedBuilder: run.scopedBuilder,
    scopeCache: run.scopeCache,
    rootObjectApiName: run.config.rootObjectApiName,
    rootRecordId: run.config.rootRecordId,
    rootRecordIds: run.roots?.ids,
    readObjects: run.readObjects,
    catalog,
    broughtById: objectsBroughtById(run, catalog),
    usersToo: run.config.owners === 'same',
    filtered: objectsFiltered(run.config),
  };
}

/**
 * The objects a filter of the user's keeps records of out of a run, where it
 * brings none of those all the same: undefined of a run that copies the
 * parents its rows miss (`expandOrphanParents`), whatever the filters, and of
 * one whose lookups keep the ids of the source.
 */
export function objectsFiltered({
  referenceFallback,
  objectSoqlFilters,
  expandOrphanParents,
}: FiltersOfARun): ReadonlySet<string> | undefined {
  if (expandOrphanParents || referenceFallback !== 'nullify') return undefined;
  return new Set(
    Object.entries(objectSoqlFilters ?? {}).flatMap(([object, filter]) => (filter ? [object] : [])),
  );
}

/** Of what a scoped read is built from, what {@link lookupsHeldToTheRead} goes by. */
interface FilteredReads {
  readonly filtered?: ReadonlySet<string>;
  readonly readObjects?: ReadonlySet<string>;
  readonly catalog?: ReadonlySet<string>;
}

/**
 * The lookups of `objectApiName` whose rows are held to the records the run
 * read of their object, be that none (`ScopedSoqlBuildOpts.heldToTheRead`): of
 * an object a filter keeps records of out, whose others no read by id brings.
 *
 * An account whose contacts a filter all kept out had its relations read, and
 * sent without their contact, for the target to refuse.
 */
export function lookupsHeldToTheRead(
  objectApiName: string,
  lookups: readonly { readonly name: string; readonly referenceTo: readonly string[] }[],
  { filtered, readObjects, catalog }: FilteredReads,
): ReadonlySet<string> {
  const held = new Set<string>();
  if (!filtered) return held;
  for (const { name, referenceTo } of lookups) {
    const targets = referenceTo.filter((target) => readObjects?.has(target));
    const isHeld = (target: string): boolean =>
      filtered.has(target) && target !== objectApiName && !catalog?.has(target);
    if (targets.length > 0 && targets.every(isHeld)) held.add(name);
  }
  return held;
}

/**
 * The lookups of `objectApiName` that bring the record they name: each may not
 * be left empty and names one object, of `objects`.
 *
 * Not the contact of an account's relation: the platform takes no relation of
 * a contact that has no account of its own, and that contact's own account is
 * another than the one cloned, which stays out.
 */
export function lookupsBroughtById(
  objectApiName: string,
  fieldInfos: readonly FieldInfo[],
  objects: ReadonlySet<string> | undefined,
  leftOut?: readonly string[],
): ReadonlySet<string> {
  const brought = new Set<string>();
  if (objects === undefined || objects.size === 0) return brought;
  for (const field of fieldInfos) {
    const [target, ...others] = field.referenceTo ?? [];
    if (
      field.isReference &&
      others.length === 0 &&
      objects.has(target) &&
      target !== objectApiName &&
      !(objectApiName === ACCOUNT_CONTACT_RELATION && target === 'Contact') &&
      !leftOut?.includes(field.name) &&
      isSettableField(field) &&
      isRequiredLookup(objectApiName, field.name, field.nillable)
    ) {
      brought.add(field.name);
    }
  }
  return brought;
}

/**
 * Whether a lookup of a row of `objectApiName` brings its record alone: the
 * row was found under a root, which it names, and the lookup is one of
 * `lookupsBroughtById`. That record is read once every other is, and brings
 * nothing under it — read as a parent met on the way is, the contact of
 * another account came with its cases and its roles.
 */
export function bringsItsParentAlone(
  run: ReadsOfARun & Pick<ScopeOfARun, 'scopeCache'>,
  objectApiName: string,
  fieldInfos: readonly FieldInfo[],
  catalog: ReadonlySet<string>,
): (row: Readonly<Record<string, unknown>>, field: string) => boolean {
  const root = run.config.rootObjectApiName;
  const reached = run.scopeCache?.reachedOf(objectApiName);
  const roots = root === undefined ? undefined : run.scopeCache?.reachedOf(root);
  const brought = lookupsBroughtById(objectApiName, fieldInfos, objectsBroughtById(run, catalog));
  if (root === undefined || !reached || !roots || brought.size === 0) return () => false;
  const atTheRoot = fieldInfos.filter((f) => f.isReference && f.referenceTo?.includes(root));
  return (row, field) =>
    brought.has(field) &&
    typeof row['Id'] === 'string' &&
    reached.has(row['Id']) &&
    atTheRoot.some((f) => {
      const named = row[f.name];
      return typeof named === 'string' && roots.has(named);
    });
}
