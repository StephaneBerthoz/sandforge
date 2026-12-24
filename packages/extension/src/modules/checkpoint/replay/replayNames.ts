/**
 * The names a masking replay reads its free text for in the mode
 * `everything`, besides those of each record: the people and the companies of
 * the records it replays, each by the name it writes on their own record, as
 * a Forge clone does (`NamesOfTheRun`).
 *
 * The replay holds every record before it writes one, and no more of them
 * than the names kept (`REPLAY_MAX_RECORDS`): nothing more is read, and no
 * name is past the bound.
 */
import type { NamesAround } from '../../dataops/textRedaction.js';
import type { ForgeAnonymizer, PIIFieldInfo } from '../../forge/ForgeAnonymizer.js';
import { NamesOfTheRun, type AnonymizedAs } from '../../forge/namesOfTheRun.js';

/** The records of an object a replay masks, as the checkpoint holds them. */
export interface ReplayNamed {
  objectApiName: string;
  /** The fields it masks. */
  fields: PIIFieldInfo[];
  records: ReadonlyArray<{
    /** The key the replay sets the record up under: its object, a dash, its Id. */
    referenceId: string;
    /** Its fields before anything was masked, a lookup holding the key of what it points at. */
    fields: Readonly<Record<string, unknown>>;
  }>;
}

/** The Id a record's key ends with (`replayReferenceIdOf`). */
const idOf = (referenceId: string): string => referenceId.slice(referenceId.lastIndexOf('-') + 1);

/**
 * What the free text of each record is read for.
 *
 * @param anonymizer - The replay's own: a name in a text is the one it writes on the record.
 * @returns The names around a record of an object, by its place in the list given.
 */
export function replayNamesOf(
  anonymizer: Pick<ForgeAnonymizer, 'anonymize'>,
  objects: readonly ReplayNamed[],
): (object: ReplayNamed) => (row: number) => NamesAround | undefined {
  const keys = new Set(
    objects.flatMap(({ records }) => records.map(({ referenceId }) => referenceId)),
  );
  const names = new NamesOfTheRun((request) =>
    anonymizer.anonymize({
      ...request,
      // The persona of a record is drawn by its key.
      sourceIds: request.sourceIds.map((id) => `${request.objectApiName}-${id}`),
    }),
  );
  const asOf = ({ objectApiName, fields }: ReplayNamed): AnonymizedAs => ({
    objectApiName,
    selected: fields.map(({ name }) => name),
    fields,
    methods: {},
  });
  const sources = new Map(
    objects.map((object) => [
      object,
      object.records.map(({ referenceId, fields }) => ({
        ...Object.fromEntries(
          Object.entries(fields).map(([name, value]) => [
            name,
            typeof value === 'string' && keys.has(value) ? idOf(value) : value,
          ]),
        ),
        Id: idOf(referenceId),
      })),
    ]),
  );
  for (const [object, rows] of sources) names.take(asOf(object), rows);
  // What each record points at is noted for them all before the first text is read.
  const around = new Map(
    [...sources].map(([object, rows]) => [object, names.of(asOf(object), rows)]),
  );
  return (object) => around.get(object) ?? (() => undefined);
}
