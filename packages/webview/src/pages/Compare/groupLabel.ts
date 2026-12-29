import type { TFunction } from 'i18next';

/** The key each group of changes is worded by, the one its category is under where there is one. */
const GROUP_KEYS: Readonly<Record<string, string>> = {
  'Data Model': 'compareParts.catDataModel',
  'Apex Code': 'compareParts.catApexCode',
  Lightning: 'compareParts.catLightning',
  Automation: 'compareParts.catAutomation',
  Security: 'compareParts.catSecurity',
  Configuration: 'compareParts.catConfiguration',
  Content: 'compareParts.catContent',
  Other: 'compareParts.catOther',
};

/**
 * What a group of changes is called, in the words its category is picked by:
 * the groups of the differences read "Automation" where the categories of the
 * same page said "Automatisation".
 *
 * @param group - The group as `groupOf` names it, which is also its id.
 */
export function groupLabel(t: TFunction, group: string): string {
  const key = GROUP_KEYS[group];
  return key === undefined ? group : t(key);
}
