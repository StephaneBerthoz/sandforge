/**
 * What Compare's Org overview says of the records of two orgs, in its Data
 * section and from `sandforge compare --op data`: counts and names, never a
 * value read from either org.
 *
 * Compare read the two orgs' metadata, their objects, the names of their
 * permission sets and five fields of their Organization, and none of their
 * records: a developer sandbox with no record, none of the record types the
 * source's records use, its custom settings empty and person accounts off
 * came out alike on everything that fails a test there.
 */

/**
 * How long the page waits for the data of two orgs, and the command line
 * with it: the counts of each org, then a count for each object one holds
 * records of and the other none, a grouping of the source's records by
 * record type for each object that has them, and a count for each custom
 * setting.
 */
export const COMPARE_DATA_TIMEOUT_MS = 180_000;

/**
 * How far a comparison of the data reads: the objects the source holds
 * records of and the target none that it counts again in both, the most
 * records first; the objects whose records the source groups by record type;
 * the custom settings it counts, by name.
 */
export const COMPARE_DATA_BOUNDS = {
  recounted: 25,
  groupedByRecordType: 25,
  customSettings: 50,
} as const;

/**
 * The reads asked of each org whatever it holds: its global describe, its
 * record counts, Account's describe, its record types and its currencies.
 */
const FIXED_READS_PER_ORG = 5;

/**
 * The most requests a comparison of the data sends to the two orgs: the
 * fixed reads of each, two counts of each object counted again, a grouping
 * in the source of each object grouped, and two counts of each custom
 * setting.
 */
export const COMPARE_DATA_MAX_REQUESTS =
  2 * FIXED_READS_PER_ORG +
  2 * COMPARE_DATA_BOUNDS.recounted +
  COMPARE_DATA_BOUNDS.groupedByRecordType +
  2 * COMPARE_DATA_BOUNDS.customSettings;

/** Whether an org has a feature on, or `unread` when it would not say. */
export type CompareDataFeatureState = 'on' | 'off' | 'unread';

/** A feature, in each org. */
export interface CompareDataFeature {
  source: CompareDataFeatureState;
  target: CompareDataFeatureState;
}

/** The features of an org that decide whether a record of the other can go in. */
export const COMPARE_DATA_FEATURES = [
  'personAccounts',
  'multiCurrency',
  'stateCountryPicklists',
] as const;

/** One of {@link COMPARE_DATA_FEATURES}. */
export type CompareDataFeatureName = (typeof COMPARE_DATA_FEATURES)[number];

/** The features of both orgs, and the currencies one holds active and the other does not. */
export interface CompareDataTraits {
  personAccounts: CompareDataFeature;
  multiCurrency: CompareDataFeature;
  stateCountryPicklists: CompareDataFeature;
  /**
   * The currencies the source holds active and the target does not, by ISO
   * code, when both hold several; `null` when that was not read: an org of
   * one currency, or a read the org refused.
   */
  currenciesInactiveInTarget: string[] | null;
}

/**
 * One object both orgs hold that a clone of the whole org writes, and that
 * holds records in either.
 */
export interface CompareDataObject {
  objectApiName: string;
  /** The source's records of it. */
  source: number;
  /** The target's records of it. */
  target: number;
  /**
   * Both figures were counted now (`SELECT COUNT()`). Otherwise they are each
   * org's own approximation (`/limits/recordCount`), which may lag behind a
   * write.
   */
  counted: boolean;
}

/** A record type the source's records use, which the target lacks or holds inactive. */
export interface CompareDataRecordType {
  objectApiName: string;
  /** Its developer name, after its package's namespace and `__` when it has one. */
  recordType: string;
  /** The source's records of the object that have it. */
  sourceRecords: number;
  inTarget: 'absent' | 'inactive';
}

/** A custom setting the source holds rows of, and what the target holds of it. */
export interface CompareDataCustomSetting {
  objectApiName: string;
  /** The source's rows of it. */
  source: number;
  /** The target's rows of it; `absent` when it has no such custom setting, `unread` when it would not count them. */
  target: number | 'absent' | 'unread';
}

/** What `compare:data` answers: both orgs' records, compared without a value. */
export interface CompareDataComparison {
  /**
   * The objects holding records in either org: first those the source holds
   * records of and the target none, then the rest, each by the source's
   * records, most first.
   */
  objects: CompareDataObject[];
  /**
   * Of the objects the source holds records of and the target none, by the
   * orgs' approximations, those left uncounted: past the bound of counts, or
   * a count either org refused.
   */
  notRecounted: number;
  traits: CompareDataTraits;
  /**
   * The record types the source's records use that the target lacks or holds
   * inactive, by object; `null` when either org's record types could not be
   * read.
   */
  recordTypes: CompareDataRecordType[] | null;
  /** The objects whose records the source did not group by record type: past the bound, or refused. */
  recordTypesUnread: string[];
  /** The custom settings the source holds rows of: those the target lacks or holds none of first. */
  customSettings: CompareDataCustomSetting[];
  /** The source's custom settings left uncounted: past the bound, or a count it refused. */
  customSettingsUncounted: number;
  /** When the two orgs were read, ISO 8601. */
  readAt: string;
}

/** What the target lacks of the source's data, as counts: what `--fail-on-drift` reads. */
export interface CompareDataGaps {
  /** Objects the source holds records of and the target none. */
  emptyObjects: number;
  /** Features the target lacks for the source's records ({@link featureMissing}). */
  features: number;
  /** Currencies active in the source and not in the target. */
  currencies: number;
  /** Record types the source's records use that the target lacks or holds inactive. */
  recordTypes: number;
  /** Custom settings the source holds rows of and the target lacks or holds none of. */
  customSettings: number;
  /** All of them. */
  total: number;
}

/** Whether the source holds records of an object the target holds none of. */
export function isEmptyInTarget(object: CompareDataObject): boolean {
  return object.source > 0 && object.target === 0;
}

/**
 * Whether the target lacks a feature the source's records need. Person
 * accounts and several currencies are missed when the source has them on
 * and the target off. State and country picklists either way: on in the
 * target alone, it takes only the names of its lists; on in the source
 * alone, it is given the names and none of the codes.
 */
export function featureMissing(name: CompareDataFeatureName, feature: CompareDataFeature): boolean {
  if (feature.source === 'unread' || feature.target === 'unread') return false;
  if (name === 'stateCountryPicklists') return feature.source !== feature.target;
  return feature.source === 'on' && feature.target === 'off';
}

/** Whether the target lacks a custom setting the source holds rows of, or holds none of its rows. */
export function isSettingMissing(setting: CompareDataCustomSetting): boolean {
  return setting.source > 0 && (setting.target === 'absent' || setting.target === 0);
}

/** What the target lacks of the source's data, counted. */
export function compareDataGaps(data: CompareDataComparison): CompareDataGaps {
  const emptyObjects = data.objects.filter(isEmptyInTarget).length;
  const features = COMPARE_DATA_FEATURES.filter((name) =>
    featureMissing(name, data.traits[name]),
  ).length;
  const currencies = data.traits.currenciesInactiveInTarget?.length ?? 0;
  const recordTypes = data.recordTypes?.length ?? 0;
  const customSettings = data.customSettings.filter(isSettingMissing).length;
  return {
    emptyObjects,
    features,
    currencies,
    recordTypes,
    customSettings,
    total: emptyObjects + features + currencies + recordTypes + customSettings,
  };
}
