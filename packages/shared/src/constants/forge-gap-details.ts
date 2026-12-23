/**
 * Every entry a Forge gap's detail may hold, and how Review says it: under a
 * label of its own (`label`), its value after it; as a sentence that says its
 * value, true or false (`sentence`); or in a part of its own, never in the
 * detail (`apart`).
 *
 * The tab printed any entry it had no label for under its code name:
 * `notLinked true`, `linkedToTheRecordItNames true`, `filterOptional false`
 * reached someone who had installed SandForge ten minutes before. A read that
 * gives a gap a new entry adds it here, and the extension's test of the
 * readers fails until it does.
 */
export const FORGE_GAP_DETAIL_KEYS = {
  accountsToAdd: 'label',
  action: 'label',
  alert: 'sentence',
  allowed: 'label',
  allowedValues: 'label',
  amountsAsRead: 'sentence',
  amountsConverted: 'label',
  assign: 'apart',
  budgetRead: 'sentence',
  bypasses: 'label',
  calls: 'label',
  colliding: 'label',
  contactPointDrawn: 'sentence',
  controllingField: 'label',
  developerName: 'label',
  digits: 'label',
  editOn: 'label',
  estimate: 'label',
  fields: 'label',
  filterOptional: 'sentence',
  formula: 'label',
  heldBypasses: 'label',
  ignored: 'sentence',
  length: 'label',
  linkedIfMatchedAsRead: 'sentence',
  linkedToTheRecordItNames: 'sentence',
  longest: 'label',
  mapTo: 'label',
  max: 'label',
  message: 'label',
  notLinked: 'sentence',
  optional: 'sentence',
  precision: 'label',
  reads: 'label',
  readsUnreachable: 'label',
  reason: 'label',
  referenceTo: 'label',
  remaining: 'label',
  replacement: 'label',
  report: 'sentence',
  rowsOfTheRun: 'label',
  rule: 'label',
  sameDeveloperName: 'apart',
  scale: 'label',
  statusCode: 'label',
  targetContactsWithoutAccount: 'label',
  targetRecordTypes: 'label',
  type: 'label',
  valueLength: 'label',
  values: 'label',
  writes: 'label',
  writtenWithoutTheField: 'sentence',
} as const satisfies Readonly<Record<string, ForgeGapDetailShown>>;

/** How Review says an entry of a gap's detail: see {@link FORGE_GAP_DETAIL_KEYS}. */
export type ForgeGapDetailShown = 'label' | 'sentence' | 'apart';

/** An entry a gap's detail may hold. */
export type ForgeGapDetailKey = keyof typeof FORGE_GAP_DETAIL_KEYS;

/** How Review says `key`, or undefined for an entry no read gives. */
export function forgeGapDetailShown(key: string): ForgeGapDetailShown | undefined {
  return Object.prototype.hasOwnProperty.call(FORGE_GAP_DETAIL_KEYS, key)
    ? FORGE_GAP_DETAIL_KEYS[key as ForgeGapDetailKey]
    : undefined;
}
