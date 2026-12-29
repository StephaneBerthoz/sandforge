/**
 * The personal fields a Sync run that does not anonymize writes as its source
 * holds them, named before it writes: those a run that anonymizes replaces
 * (`syncAnonymizedFieldsOf`), the fields the source org classifies in Setup
 * among them, and those it leaves, the fields it matches on and the unique
 * ones. The emails and phone numbers the run makes unreachable are left out:
 * it does not write them as held.
 *
 * Such a run said what it did to nobody but whoever read the target
 * afterwards: a clone that anonymizes names each field it leaves, and a sync
 * that copied them all named none.
 *
 * Reads only: the describes of both orgs and the source's classification. A
 * read refused stops nothing, and is said.
 */

import { syncMatchKeyOf } from '@sandforge/shared';
import type { PiiClassification, SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import type { OrgClassificationRead } from '../../core/precheck/readOrgClassification.js';
import { contactPointFieldsOf } from '../forge/stages/ContactPointNeutralizer.js';
import { MOVES_ITS_SOURCE, notSentAsRead } from './FieldMapping.js';
import { classifiedTargetsOf, syncAnonymizedFieldsOf, syncMatchedOn } from './syncAnonymization.js';
import type { TargetWriteFields } from './targetWriteFields.js';
import { withFieldsOfItsQuery } from './targetWriteFields.js';

/** The personal fields a run copies as they are, and what was not read of them. */
export interface SyncCopiedAsHeld {
  /** By object, the fields by the name the target gives them; an object with none is left out. */
  fields: Record<string, string[]>;
  /** The objects whose classification the source did not give: a field it alone classifies is not named. */
  classificationUnread?: string[];
  /** The objects an org did not describe: none of their fields was looked at. */
  undescribed?: string[];
}

/** What {@link syncCopiedAsHeldOf} reads the two orgs through. */
export interface CopiedAsHeldReads {
  describeTarget: (objectApiName: string) => Promise<TargetWriteFields>;
  describeSource: (
    objectApiName: string,
  ) => Promise<{ fields: ReadonlyArray<{ readonly name: string }> }>;
  /** How the source org classifies the fields of the objects (`readOrgClassification`). */
  classify: (objectApiNames: readonly string[]) => Promise<OrgClassificationRead>;
}

/** Objects described at once, each in both orgs. */
const AT_ONCE = 5;

/**
 * Whether the write of an object sends a target field a value of the source:
 * under its own name, or through a mapping that takes a field to it. A field
 * the target alone has is written by nothing, and names no copy.
 */
function sentFromSource(
  objectConfig: Pick<SyncObjectConfig, 'fieldMappings' | 'excludedFields'>,
  source: ReadonlySet<string>,
): (targetField: string) => boolean {
  const moved = notSentAsRead(objectConfig.fieldMappings, objectConfig.excludedFields);
  const mapped = new Set(
    objectConfig.fieldMappings
      .filter((m) => MOVES_ITS_SOURCE.has(m.type) && source.has(m.sourceField.toLowerCase()))
      .map((m) => m.targetField.toLowerCase()),
  );
  return (name) => {
    const key = name.toLowerCase();
    return mapped.has(key) || (source.has(key) && !moved.has(key));
  };
}

/** The personal fields of one object the run writes as the source holds them. */
function fieldsAsHeld(
  config: Pick<SyncConfig, 'keepContactPoints'>,
  given: SyncObjectConfig,
  target: TargetWriteFields,
  source: ReadonlySet<string>,
  classified: ReadonlyMap<string, PiiClassification>,
): string[] {
  const objectConfig = withFieldsOfItsQuery(given, target);
  const { fields, matchedAsRead, keysAsRead } = syncAnonymizedFieldsOf(
    objectConfig,
    target,
    classifiedTargetsOf(objectConfig, classified),
    syncMatchedOn(objectConfig),
  );
  // Written unreachable, but for its key, which the write leaves as read
  // whatever it does of its records: `neutralizeSyncRows`.
  const key = syncMatchKeyOf(objectConfig) ?? objectConfig.externalIdField ?? [];
  const matched = new Set([key].flat().map((name) => name.toLowerCase()));
  const unreachable = new Set(
    config.keepContactPoints === true
      ? []
      : contactPointFieldsOf(target.fields ?? [])
          .map(({ name }) => name.toLowerCase())
          .filter((name) => !matched.has(name)),
  );
  const sent = sentFromSource(objectConfig, source);
  return [...fields.map(({ name }) => name), ...(matchedAsRead ?? []), ...(keysAsRead ?? [])]
    .filter((name) => sent(name) && !unreachable.has(name.toLowerCase()))
    .sort();
}

/**
 * The personal fields a run of `config` that does not anonymize copies as the
 * source holds them. An object it deletes the records of writes no field, and
 * is not read.
 */
export async function syncCopiedAsHeldOf(
  config: Pick<SyncConfig, 'objects' | 'keepContactPoints'>,
  reads: CopiedAsHeldReads,
): Promise<SyncCopiedAsHeld> {
  const written = config.objects.filter((object) => object.operation !== 'delete');
  if (written.length === 0) return { fields: {} };
  const names = [...new Set(written.map((object) => object.objectApiName))];
  const classification = await reads.classify(names).catch((): undefined => undefined);
  const fields: Record<string, string[]> = {};
  const undescribed = new Set<string>();
  for (let from = 0; from < written.length; from += AT_ONCE) {
    await Promise.all(
      written.slice(from, from + AT_ONCE).map(async (objectConfig) => {
        const { objectApiName } = objectConfig;
        const [target, source] = await Promise.all([
          reads.describeTarget(objectApiName).catch((): undefined => undefined),
          reads.describeSource(objectApiName).catch((): undefined => undefined),
        ]);
        if (!target?.fields || !source) {
          undescribed.add(objectApiName);
          return;
        }
        const read = classification?.objects.get(objectApiName);
        const found = fieldsAsHeld(
          config,
          objectConfig,
          target,
          new Set(source.fields.map(({ name }) => name.toLowerCase())),
          new Map(
            [...(read?.fields ?? [])].map(([name, field]) => [
              name,
              field.classification.classification,
            ]),
          ),
        );
        if (found.length > 0) {
          fields[objectApiName] = [...new Set([...(fields[objectApiName] ?? []), ...found])].sort();
        }
      }),
    );
  }
  const unread = names.filter((name) => {
    const read = classification?.objects.get(name);
    return !read || read.refused !== undefined;
  });
  return {
    fields,
    ...(unread.length > 0 ? { classificationUnread: unread } : {}),
    ...(undescribed.size > 0 ? { undescribed: names.filter((name) => undescribed.has(name)) } : {}),
  };
}
