/**
 * The records a load leaves out for what the dataset lacks, and what it says
 * of them: those that cannot go in without a record of an object
 * `excludedObjects` leaves out, and the feed items whose type the dataset
 * does not carry.
 */

import { isRequiredLookup, type FrozenLeftToThePlatform } from '@sandforge/shared';
import { calendarFlags, withoutItsSeries } from '../../core/common/calendarRows.js';
import type {
  LeftToThePlatform,
  PlatformWrittenRows,
  RowsLeftOut,
  RowsLeftToThePlatform,
} from '../../core/common/platformRecords.js';
import { leftEmpty } from './keyedLookup.js';
import type { FrozenLoadConfig, TargetObjectDescribe } from './loadTypes.js';
import type { FrozenDataset } from './types.js';

/** A lookup of an object's records the target will not take empty, at an object the configuration excludes. */
export interface ExcludedParentLookup {
  field: string;
  excludedObject: string;
}

/**
 * The lookups of `objectApiName` the target will not take empty — required
 * as its describe says, or as the platform has it (`isRequiredLookup`) —
 * that name only objects `excludedObjects` leaves out, and for which no
 * placeholder is declared: a declared one is the configuration offering it.
 */
export function lookupsAtExcludedObjects(
  objectApiName: string,
  describe: TargetObjectDescribe,
  config: FrozenLoadConfig,
): ExcludedParentLookup[] {
  const excluded = new Set(config.excludedObjects ?? []);
  if (excluded.size === 0) return [];
  const lookups: ExcludedParentLookup[] = [];
  for (const field of describe.fields) {
    const targets = field.referenceTo ?? [];
    if (targets.length === 0 || !targets.every((target) => excluded.has(target))) continue;
    if (!field.createable || field.defaultedOnCreate) continue;
    if (!isRequiredLookup(objectApiName, field.name, field.nillable)) continue;
    if (config.requiredLookupPlaceholders?.[`${objectApiName}.${field.name}`]) continue;
    lookups.push({ field: field.name, excludedObject: targets[0] });
  }
  return lookups;
}

/**
 * The rows a load leaves out for a parent the configuration excludes: a row
 * that leaves empty a lookup of {@link lookupsAtExcludedObjects} — the
 * dataset holds no record of an excluded object, so every such lookup is
 * empty. The rows' `noun` names the object excluded.
 */
export function heldForAnExcludedParent(
  lookups: ReadonlyMap<string, readonly ExcludedParentLookup[]>,
): (objectApiName: string, row: Record<string, unknown>) => PlatformWrittenRows | undefined {
  return (objectApiName, row) => {
    for (const { field, excludedObject } of lookups.get(objectApiName) ?? []) {
      if (leftEmpty(row[field])) return { field, value: '', noun: excludedObject };
    }
    return undefined;
  };
}

/**
 * What a load says of `count` records of one object it left out for a parent
 * the configuration excludes: `3 left out: InsurancePolicyId names an
 * InsurancePolicy record, which excludedObjects leaves out — declare a
 * placeholder …`, or for records that hang from those, `1 left out: ParentId
 * names a record left out for the InsurancePolicy excludedObjects leaves out`.
 */
export function heldForExclusionNote(count: number, why: LeftToThePlatform): string {
  if (why.through) {
    return `${count} left out: ${why.through} names a record left out for the ${why.rows.noun} excludedObjects leaves out`;
  }
  return `${count} left out: ${why.rows.field ?? 'a lookup'} names ${/^[AEIOU]/i.test(why.rows.noun) ? 'an' : 'a'} ${why.rows.noun} record, which excludedObjects leaves out — declare a placeholder in requiredLookupPlaceholders to load them`;
}

/** The records a load left out for a parent the configuration excludes, per object and reason, as its report says them. */
export function heldForExcludedParentsOf(
  counts: readonly RowsLeftOut[],
): FrozenLeftToThePlatform[] {
  return counts.map(({ objectApiName, why, count }) => ({
    objectApiName,
    count,
    note: heldForExclusionNote(count, why),
  }));
}

/**
 * Feed items whose type the dataset does not carry.
 *
 * An extraction cleared every field its rules named no generator for, the
 * type of a feed item among them, and until 1.38.2 it kept the tracked
 * changes. A load of such a dataset cannot tell a tracked change, which the
 * platform writes itself, from a post: sent untyped, a feed item goes in as a
 * post, and run for real, a tracked change was refused as one — "Required
 * fields are missing: [Body]". Left out, with what hangs from them, and the
 * report says to extract the dataset again.
 */
const UNTYPED_FEED_ITEMS: PlatformWrittenRows = {
  field: 'Type',
  value: '',
  noun: 'feed item whose type the dataset does not carry',
};

/** {@link UNTYPED_FEED_ITEMS} when `row` is one of them. */
export function untypedFeedItem(
  objectApiName: string,
  row: Record<string, unknown>,
): PlatformWrittenRows | undefined {
  if (objectApiName !== 'FeedItem') return undefined;
  const type = row['Type'];
  return typeof type === 'string' && type !== '' ? undefined : UNTYPED_FEED_ITEMS;
}

/**
 * What a load report says of `count` records of one object it left out for a
 * feed item whose type the dataset does not carry.
 */
export function untypedFeedItemNote(count: number, why: LeftToThePlatform): string {
  const again = 'extract the dataset again, with rules that keep FeedItem.Type';
  if (why.through) {
    return `${count} left out: ${why.through} names a feed item whose type the dataset does not carry — ${again}`;
  }
  return (
    `${count} feed item${count === 1 ? '' : 's'} left out: the dataset does not carry ` +
    `${count === 1 ? 'its' : 'their'} type, and a tracked change cannot be told from a post — ${again}`
  );
}

/** What an event or a task may be, by the flag that says so, in words. */
const TOLD_BY: Readonly<Record<string, string>> = {
  IsChild: "a copy in an invitee's calendar",
  IsRecurrence: 'a series beside its occurrences',
};

/**
 * What a load says of the events or the tasks of a dataset whose rules cleared
 * the flags that tell a copy in an invitee's calendar, or a series, from a
 * record someone made: extractions kept such rows, and cleared the flags,
 * until 1.96.0. They are loaded, as most are what they look like, and any that
 * is not goes in as a record of its own.
 */
export function clearedFlagsNote(
  objectApiName: string,
  dataset: Pick<FrozenDataset, 'objects'>,
): string[] {
  const records =
    dataset.objects.find((data) => data.objectApiName === objectApiName)?.records ?? [];
  const flags = calendarFlags(objectApiName).filter((flag) =>
    records.some(({ fields }) => fields[flag] === ''),
  );
  if (flags.length === 0) return [];
  const untold = records.filter(({ fields }) => flags.some((flag) => fields[flag] === '')).length;
  return [
    `${untold} sent, any of which may be ${flags.map((flag) => TOLD_BY[flag]).join(' or ')}: ` +
      `the rules that extracted the dataset cleared ${flags.join(' and ')} — extract it again to ` +
      'leave those out',
  ];
}

/** What a load says of the records of an object whose dataset does not say what they are. */
export function untoldNotes(
  objectApiName: string,
  untypedFeedItems: Pick<RowsLeftToThePlatform, 'counts'>,
  dataset: Pick<FrozenDataset, 'objects'>,
): string[] {
  return [
    ...untypedFeedItems
      .counts(objectApiName)
      .map(({ why, count }) => untypedFeedItemNote(count, why)),
    ...clearedFlagsNote(objectApiName, dataset),
  ];
}

/** The dataset as a load sends it: no event carries the pattern its whole series would be made from. */
export function sentAlone(dataset: FrozenDataset): FrozenDataset {
  return {
    ...dataset,
    objects: dataset.objects.map((data) => ({
      ...data,
      records: data.records.map((record) => {
        const fields = withoutItsSeries(data.objectApiName, record.fields);
        return fields === record.fields ? record : { ...record, fields };
      }),
    })),
  };
}
