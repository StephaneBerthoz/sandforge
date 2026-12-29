import type { ForgeTemplate, ForgeTemplateFields } from '../types/forge.types.js';
import type { RunAnonymizationMode } from './anonymization-mode.js';

/**
 * The objects whose list of personal fields a run sets aside, of the template
 * it takes: none but in the mode `everything`, and none of a template saved in
 * that mode, whose author chose among all the mode finds.
 *
 * A template saved in `standard` lists the fields `standard` found: held to
 * it, a run asked for everything copied every other personal field of those
 * objects as it is, the name of each account among them.
 */
export function forgeTemplateObjectsSetAside(
  template: {
    config: Pick<ForgeTemplate['config'], 'anonymizePII' | 'anonymizationMode'>;
    anonymization?: Pick<NonNullable<ForgeTemplate['anonymization']>, 'fields'>;
  },
  mode: RunAnonymizationMode,
): string[] {
  const { anonymizePII, anonymizationMode } = template.config;
  if (mode !== 'everything' || (anonymizePII && anonymizationMode === 'everything')) return [];
  return [...new Set((template.anonymization?.fields ?? []).map((entry) => entry.objectApiName))];
}

/**
 * The personal fields the run of a template copied as they were, by object,
 * as the choices file of a clone of the whole org names them; undefined when
 * it names none.
 */
export function forgeTemplateFieldsAsRead(
  fields: readonly ForgeTemplateFields[] | null | undefined,
): Record<string, string[]> | undefined {
  const kept = (fields ?? []).flatMap(({ objectApiName, asRead }): Array<[string, string[]]> =>
    asRead !== undefined && asRead.length > 0 ? [[objectApiName, asRead]] : [],
  );
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}
