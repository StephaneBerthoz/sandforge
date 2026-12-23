import type { FieldMapping } from '@sandforge/shared';
import type { AutoFieldMapper, AutoMapFieldInfo } from './AutoFieldMapper.js';

/** One field of a describe, as far as Quick Sync reads it. */
export interface QuickSyncField {
  name: string;
  label: string;
  type: string;
  createable: boolean;
  custom?: boolean;
  calculated?: boolean;
  autoNumber?: boolean;
}

/** What becomes of an object's fields in a Quick Sync, which shows no mapping. */
export interface QuickSyncFieldMap {
  /** Each field copied into the target's field of its own name. */
  fieldMappings: FieldMapping[];
  /** The source's fields with nowhere to go in the target, by name. */
  notCopied: string[];
}

function forMapper(fields: readonly QuickSyncField[]): AutoMapFieldInfo[] {
  return fields
    .filter((field) => field.createable)
    .map((field) => ({ apiName: field.name, label: field.label, type: field.type }));
}

/** The types of a field written through its parts, which the describe lists beside it. */
const COMPOUND_TYPES: ReadonlySet<string> = new Set(['address', 'location']);

/**
 * Whether a source field holds a value of its own: one a user can set, or a
 * custom one its reader may only read. A formula, an auto-number and what the
 * platform stamps are worked out in the target, and nobody expects them there.
 * An address or a geolocation is said by its parts: read-only as a whole, it
 * was named among the fields not copied while each part of it was.
 */
function holdsAValue(field: QuickSyncField): boolean {
  if (COMPOUND_TYPES.has(field.type)) return false;
  return (
    field.createable ||
    (field.custom === true && field.calculated !== true && field.autoNumber !== true)
  );
}

/**
 * The fields of one object a Quick Sync copies, and those it leaves out: the
 * target has no field of their name, or its user may not set it. The run
 * dropped them without a word, and the copies went in short of them.
 *
 * @param mapper - What pairs the fields by name.
 * @param source - The object's fields in the source.
 * @param target - Its fields in the target.
 */
export function quickSyncFieldsOf(
  mapper: AutoFieldMapper,
  source: readonly QuickSyncField[],
  target: readonly QuickSyncField[],
): QuickSyncFieldMap {
  const fieldMappings = mapper.toMappings(mapper.suggest(forMapper(source), forMapper(target)));
  const mapped = new Set(fieldMappings.map((mapping) => mapping.sourceField));
  const taken = new Set(target.filter((field) => field.createable).map((field) => field.name));
  return {
    fieldMappings,
    notCopied: source
      .filter((field) => holdsAValue(field) && !mapped.has(field.name) && !taken.has(field.name))
      .map((field) => field.name)
      .sort((a, b) => a.localeCompare(b)),
  };
}
