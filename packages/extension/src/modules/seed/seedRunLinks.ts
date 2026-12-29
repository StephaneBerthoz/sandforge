/**
 * The lookups a Seed run fills, as its template declares them before its
 * first write: what the verification of the run checks each lookup against,
 * where a Forge or a Sync run reads the source record it copied. A seed has
 * no source: what a lookup was to point at is said by where its parents come
 * from — the records the run writes, the org's own, or records named by id.
 *
 * Kept in the first line of the run's file (`SeedRunStart.links`): object and
 * field names, and the ids of parents named by id, which the template holds
 * already. No value, and no id the run drew.
 */

import type { SeedObjectConfig, SeedTemplate } from '@sandforge/shared';
import { seedEntriesByObject } from '@sandforge/shared';

/** Where a lookup's parents come from: the run's records, the org's own, or records named by id. */
export type SeedRunLinkParents = 'run' | 'org' | 'ids';

/** One lookup a Seed run fills, as its first line keeps it. */
export interface SeedRunLink {
  /** The object whose records the lookup is on. */
  objectApiName: string;
  /** The lookup, by its API name. */
  field: string;
  /** The object it points at. */
  parentObject: string;
  parents: SeedRunLinkParents;
  /** The parents named by id, for `ids` alone. */
  ids?: string[];
  /**
   * The other objects it points at, where the template gives the object more
   * than once and another entry points the lookup elsewhere: a task under an
   * account, another under an opportunity.
   */
  orObjects?: string[];
  /** Set where an entry of the object leaves the lookup empty, and another fills it. */
  mayBeEmpty?: true;
}

/** An API name as Salesforce matches one, whatever its case. */
function nameKey(name: string): string {
  return name.toLowerCase();
}

/**
 * The lookups `template` fills, each once: a relation's — from the records
 * the run writes of its parent object (`generated`, or placed by key), from
 * the org's own (`existing`), or from records named by id (`records`) —, then
 * a reference rule's, which takes a record the run wrote of the object it
 * names, or, an object the run does not write, the org's own (the standard
 * price book). A relation of an object the template does not write fills
 * nothing. A lookup a relation fills is the relation's, whatever rule names
 * it besides. The entries of an object given more than once are said
 * together: what any of them may leave in the lookup holds.
 */
export function seedRunLinksOf(
  template: Pick<SeedTemplate, 'objects' | 'relations'>,
): SeedRunLink[] {
  const written = new Set(template.objects.map((object) => nameKey(object.objectApiName)));
  const links: SeedRunLink[] = [];
  const seen = new Set<string>();
  const add = (link: SeedRunLink): void => {
    const key = `${nameKey(link.objectApiName)}.${nameKey(link.field)}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push(link);
  };
  for (const relation of template.relations ?? []) {
    if (!written.has(nameKey(relation.childObject))) continue;
    const { parents } = relation;
    add({
      objectApiName: relation.childObject,
      field: relation.lookupField,
      parentObject: relation.parentObject,
      ...(parents.kind === 'records'
        ? { parents: 'ids' as const, ids: [...parents.ids] }
        : { parents: parents.kind === 'existing' ? ('org' as const) : ('run' as const) }),
    });
  }
  for (const [objectApiName, entries] of seedEntriesByObject(template.objects)) {
    for (const rule of entries.flatMap((entry) => entry.fieldRules ?? [])) {
      const parentObject = rule.config.referenceObject;
      if (rule.ruleType !== 'reference' || !parentObject) continue;
      const field = rule.fieldApiName;
      const others = entries.map((entry) => fillOf(entry, field));
      const orObjects = others.flatMap((fill) =>
        typeof fill === 'object' && nameKey(fill.object) !== nameKey(parentObject)
          ? [fill.object]
          : [],
      );
      const fromTheOrg =
        others.includes('value') ||
        [parentObject, ...orObjects].some((name) => !written.has(nameKey(name)));
      add({
        objectApiName,
        field,
        parentObject,
        parents: fromTheOrg ? 'org' : 'run',
        ...(orObjects.length > 0 ? { orObjects: [...new Set(orObjects)] } : {}),
        ...(others.includes('empty') ? { mayBeEmpty: true as const } : {}),
      });
    }
  }
  return links;
}

/** What an entry leaves in a lookup: a record of an object, a value it gives itself, or nothing. */
function fillOf(entry: SeedObjectConfig, field: string): { object: string } | 'value' | 'empty' {
  const same = (name: string): boolean => nameKey(name) === nameKey(field);
  const rule = (entry.fieldRules ?? []).find((one) => same(one.fieldApiName));
  if (rule?.ruleType === 'reference' && rule.config.referenceObject) {
    return { object: rule.config.referenceObject };
  }
  const given = entry.rows?.some((row) => Object.keys(row.values).some(same)) === true;
  return rule || given ? 'value' : 'empty';
}
