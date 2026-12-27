/**
 * Objects a person creates by hand. A record the run's user created in the
 * window of a run, tied to nothing of the run, is taken for hand work on any
 * of them, the run's own objects among them: no sweep deletes it, and the
 * page that sends to a sweep says so of them.
 */
export const HAND_WORK_OBJECTS: readonly string[] = [
  'Account',
  'Contact',
  'Lead',
  'Opportunity',
  'Case',
  'Campaign',
  'Contract',
  'Order',
  'Asset',
  'Product2',
];

/** Whether people make records of `objectApiName` by hand ({@link HAND_WORK_OBJECTS}), its case aside. */
export function isHandWorkObject(objectApiName: string): boolean {
  const name = objectApiName.toLowerCase();
  return HAND_WORK_OBJECTS.some((object) => object.toLowerCase() === name);
}
