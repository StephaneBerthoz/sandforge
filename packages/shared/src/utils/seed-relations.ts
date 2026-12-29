import type {
  SeedObjectConfig,
  SeedRelation,
  SeedRelationCountedDistribution,
} from '../types/seed.types.js';

/**
 * Bounds of a seed relation, shared by the schema that admits one, the editor
 * that builds one and the run that honours one.
 */
export const SEED_RELATION_LIMITS = {
  /** Most children one parent receives, whatever the mode. */
  maxPerParent: 1_000,
  /** Most parent records a relation reads from the org. */
  maxExistingParents: 2_000,
  /** Smallest average: one child for every hundred parents. */
  minRatio: 0.01,
} as const;

/**
 * Bounds of an object's rows (`SeedObjectConfig.rows`), shared by the schema
 * that admits them and the run that writes them.
 */
export const SEED_ROW_LIMITS = {
  /** Longest key a row is named by, which a result names a row by too. */
  maxKeyLength: 255,
  /** Longest text a row gives a field: the most a long or rich text area holds. */
  maxTextLength: 131_072,
} as const;

/**
 * A ratio in hundredths, the precision it is spread at. Counted in whole
 * hundredths so that 100 parents at 0.29 get 29 children, not the 28 that
 * `Math.floor(100 * 0.29)` gives in floating point.
 */
function ratioInHundredths(ratio: number): number {
  return Math.round(ratio * 100);
}

/**
 * How many children each of `parentCount` parents receives, in parent order.
 *
 * A ratio is spread evenly: the i-th parent receives what brings the running
 * total to `floor((i + 1) * ratio)`, so no parent has two more than another,
 * and 0.5 gives a child to every other parent rather than to the first half.
 *
 * @param random - draws the range; `Math.random` unless a caller fixes it.
 */
export function childrenPerParent(
  distribution: SeedRelationCountedDistribution,
  parentCount: number,
  random: () => number = Math.random,
): number[] {
  const parents = Math.max(0, Math.floor(parentCount));
  switch (distribution.mode) {
    case 'perParent':
      return Array.from({ length: parents }, () => distribution.count);
    case 'range': {
      const span = distribution.max - distribution.min + 1;
      return Array.from(
        { length: parents },
        () => distribution.min + Math.min(span - 1, Math.floor(random() * span)),
      );
    }
    case 'ratio': {
      const hundredths = ratioInHundredths(distribution.ratio);
      return Array.from(
        { length: parents },
        (_, i) => Math.floor(((i + 1) * hundredths) / 100) - Math.floor((i * hundredths) / 100),
      );
    }
  }
}

/**
 * The most children `distribution` gives `parentCount` parents: exact for a
 * fixed count and for a ratio, the ceiling of a range. It is the child
 * object's record count, the figure a run is planned and confirmed on. A
 * relation placed by key has none to give: its children are the child's
 * rows, however many parents there are.
 */
export function plannedChildCount(
  distribution: SeedRelationCountedDistribution,
  parentCount: number,
): number {
  const parents = Math.max(0, Math.floor(parentCount));
  switch (distribution.mode) {
    case 'perParent':
      return parents * distribution.count;
    case 'range':
      return parents * distribution.max;
    case 'ratio':
      return Math.floor((parents * ratioInHundredths(distribution.ratio)) / 100);
  }
}

/** The relation that fills a lookup of `objectApiName`, if any. */
export function relationFor(
  objectApiName: string,
  relations: readonly SeedRelation[] | undefined,
): SeedRelation | undefined {
  return relations?.find((relation) => relation.childObject === objectApiName);
}

/** A lookup of an object to seed that its run fills from records it writes. */
export interface SeedLookup {
  readonly fieldApiName: string;
  /** The object whose records it names: written first. */
  readonly parentObject: string;
}

/**
 * The lookups of `obj` filled from records of the same run: its `reference`
 * rules, and its relation when the run writes the parents. A rule on the
 * lookup a relation fills is the relation's to answer, so its target is no
 * dependency: a relation to records already in the org depends on nothing the
 * run writes.
 */
export function seedLookups(
  obj: Pick<SeedObjectConfig, 'objectApiName' | 'fieldRules'>,
  relations: readonly SeedRelation[] | undefined,
): SeedLookup[] {
  const relation = relationFor(obj.objectApiName, relations);
  const lookups: SeedLookup[] = [];
  for (const { ruleType, fieldApiName, config } of obj.fieldRules) {
    if (ruleType !== 'reference') continue;
    if (relation && fieldApiName === relation.lookupField) continue;
    const target = config.referenceObject;
    if (typeof target === 'string' && target) lookups.push({ fieldApiName, parentObject: target });
  }
  if (relation?.parents.kind === 'generated') {
    lookups.push({ fieldApiName: relation.lookupField, parentObject: relation.parentObject });
  }
  return lookups;
}

/** The objects `obj` has to be written after, each once: see {@link seedLookups}. */
export function seedDependencies(
  obj: Pick<SeedObjectConfig, 'objectApiName' | 'fieldRules'>,
  relations: readonly SeedRelation[] | undefined,
): string[] {
  return [...new Set(seedLookups(obj, relations).map(({ parentObject }) => parentObject))];
}
