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

/**
 * The fields of an object a run of a template anonymizes, of those it finds
 * personal there: those the template lists.
 *
 * In the mode `everything`, all but those its run copied as they were, once
 * the template names them: held to its list, a field found personal since — an
 * admin added it, or SandForge names it now — was copied as the source holds
 * it by a run asked for everything.
 *
 * @param found - The personal fields the run finds on the object.
 */
export function forgeTemplateSelection(
  found: readonly string[],
  { fieldNames, asRead }: Pick<ForgeTemplateFields, 'fieldNames' | 'asRead'>,
  mode: RunAnonymizationMode | undefined,
): string[] {
  if (mode === 'everything' && asRead !== undefined) {
    const left = new Set(asRead);
    return found.filter((field) => !left.has(field));
  }
  const personal = new Set(found);
  return fieldNames.filter((field) => personal.has(field));
}
