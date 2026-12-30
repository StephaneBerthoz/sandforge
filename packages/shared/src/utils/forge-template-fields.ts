import type { ForgeGraphNode, ForgeTemplate, ForgeTemplateFields } from '../types/forge.types.js';
import type { RunAnonymizationMode } from './anonymization-mode.js';
import { contactPointOf } from './contact-points.js';

/** What of a template says which personal fields a run of it anonymizes. */
type ListedFields = {
  config: Pick<ForgeTemplate['config'], 'anonymizePII' | 'anonymizationMode'>;
  anonymization?: Pick<NonNullable<ForgeTemplate['anonymization']>, 'fields'>;
};

/**
 * Whether the fields a template lists were chosen among all the mode
 * `everything` finds: saved from a run in it, whose lists say what that run
 * copied as it was. One saved in it before 1.96.0 says nothing of these: its
 * run may have been held to the fields of a standard one, and nobody had left
 * the others.
 */
export function forgeTemplateChoseAmongAll({ config, anonymization }: ListedFields): boolean {
  const fields = anonymization?.fields ?? [];
  return (
    config.anonymizePII &&
    config.anonymizationMode === 'everything' &&
    fields.length > 0 &&
    fields.every(({ asRead }) => asRead !== undefined)
  );
}

/** What a discovery named personal on an object, before the org's classification is read. */
type FoundPersonal = Pick<ForgeGraphNode, 'objectApiName' | 'fieldCount' | 'piiFields'>;

/** The fields a person's or an account's name goes in, on any object. */
const NAME_FIELD = /^(First|Middle|Last)?Name$/;

/**
 * Whether the lists of a template name no personal field at all, and nobody
 * is said to have taken one out. Before 1.96.0, a run that anonymized could
 * start from the graph of one that did not, which selected none, and a
 * template saved from it holds a list of nothing for each of its objects.
 *
 * With what a discovery `found`, so are lists whose only fields are none
 * SandForge recognizes: Review ticked those the org classifies as they were
 * read, and the template of such a run names them alone. One field recognized
 * is a choice, by its name where the object does not hold it, or was not
 * described: a template goes from one org to another. So is a list that leaves
 * nothing out.
 *
 * @param found - The objects as discovery describes them, the org's
 *   classification not read yet.
 */
export function forgeTemplateNamesNone(
  fields: readonly ForgeTemplateFields[] | null | undefined,
  found?: readonly FoundPersonal[],
): boolean {
  if (!fields || fields.length === 0 || fields.some(({ asRead }) => asRead?.length)) return false;
  if (fields.every(({ fieldNames }) => fieldNames.length === 0)) return true;
  if (!found) return false;
  const personalOn = new Map(
    found
      .filter(({ fieldCount, piiFields }) => fieldCount > 0 || piiFields.length > 0)
      .map(({ objectApiName, piiFields }) => [objectApiName, new Set(piiFields)]),
  );
  const recognized = ({ objectApiName, fieldNames }: ForgeTemplateFields): boolean =>
    fieldNames.some(
      (field) =>
        personalOn.get(objectApiName)?.has(field) === true ||
        NAME_FIELD.test(field) ||
        contactPointOf(field, 'string') !== undefined,
    );
  return (
    !fields.some(recognized) &&
    fields.some(({ objectApiName }) => personalOn.get(objectApiName)?.size !== 0)
  );
}

/**
 * The objects whose list of personal fields a run sets aside, of the template
 * it takes: in the mode `everything`, all of a template that did not choose
 * among what the mode finds ({@link forgeTemplateChoseAmongAll}); in either,
 * all of one that names none ({@link forgeTemplateNamesNone}).
 *
 * A template saved in `standard` lists the fields `standard` found: held to
 * it, a run asked for everything copied every other personal field of those
 * objects as it is, the name of each account among them.
 */
export function forgeTemplateObjectsSetAside(
  template: ListedFields,
  mode: RunAnonymizationMode,
): string[] {
  const fields = template.anonymization?.fields ?? [];
  const setAside =
    (mode === 'everything' && !forgeTemplateChoseAmongAll(template)) ||
    forgeTemplateNamesNone(fields);
  return setAside ? [...new Set(fields.map((entry) => entry.objectApiName))] : [];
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
 * In the mode `everything`, all but those its run copied as they were: held to
 * its list, a field found personal since — an admin added it, or SandForge
 * names it now — was copied as the source holds it by a run asked for
 * everything. A template that does not say what its run copied leaves none.
 *
 * @param found - The personal fields the run finds on the object.
 */
export function forgeTemplateSelection(
  found: readonly string[],
  { fieldNames, asRead }: Pick<ForgeTemplateFields, 'fieldNames' | 'asRead'>,
  mode: RunAnonymizationMode | undefined,
): string[] {
  if (mode === 'everything') {
    const left = new Set(asRead ?? []);
    return found.filter((field) => !left.has(field));
  }
  const personal = new Set(found);
  return fieldNames.filter((field) => personal.has(field));
}
