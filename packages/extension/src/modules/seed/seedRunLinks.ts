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

import type { SeedTemplate } from '@sandforge/shared';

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
 * it besides.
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
  for (const object of template.objects) {
    for (const rule of object.fieldRules ?? []) {
      const parentObject = rule.config.referenceObject;
      if (rule.ruleType !== 'reference' || !parentObject) continue;
      add({
        objectApiName: object.objectApiName,
        field: rule.fieldApiName,
        parentObject,
        parents: written.has(nameKey(parentObject)) ? 'run' : 'org',
      });
    }
  }
  return links;
}
