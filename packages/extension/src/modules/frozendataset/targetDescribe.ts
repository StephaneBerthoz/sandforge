/**
 * An object of the target as the load phase reads it, from what jsforce's
 * describe answers: what tells the load which of its fields go, which records
 * a purge takes along, and which record types the user may give.
 */

import type { Connection } from 'jsforce';
import { checkboxLabelOf, numberRoomOf } from '../forge/describeBounds.js';
import type { TargetFieldDescribe, TargetObjectDescribe } from './loadTypes.js';
import { deleteTies } from './undeletableHold.js';

type ObjectDescribe = Awaited<ReturnType<Connection['describe']>>;
type FieldDescribe = ObjectDescribe['fields'][number];
type RecordTypeDescribe = NonNullable<ObjectDescribe['recordTypeInfos']>[number];

/** A field of the target as the load reads it. */
function fieldOf(f: FieldDescribe): TargetFieldDescribe {
  return {
    name: f.name,
    type: f.type,
    // What a mask, or a made up address, is held to: past it, the target
    // refuses the record.
    ...(typeof f.length === 'number' && f.length > 0 ? { length: f.length } : {}),
    createable: f.createable ?? false,
    nillable: f.nillable ?? true,
    defaultedOnCreate: f.defaultedOnCreate ?? false,
    referenceTo: f.referenceTo ?? [],
    restrictedPicklist: f.restrictedPicklist ?? false,
    picklistValues: (f.picklistValues ?? []).map((p) => ({
      value: p.value,
      active: p.active ?? true,
    })),
    // What a flag given back to a relation the load linked to reads.
    updateable: f.updateable !== false,
    // What tells a default to give each record a value of its own.
    unique: f.unique === true,
    ...(f.externalId === true ? { externalId: true as const } : {}),
    nameField: f.nameField === true,
    ...(f.compoundFieldName ? { compoundFieldName: f.compoundFieldName } : {}),
    ...checkboxLabelOf(f),
    ...numberRoomOf(f),
    // What a preview names and cannot check: the lookup's filter, read
    // as Forge's pre-flight reads it (`TargetGapReader.lookupFilterOf`).
    ...(typeof f.filteredLookupInfo === 'object' && f.filteredLookupInfo !== null
      ? {
          lookupFilter: {
            optional:
              (f.filteredLookupInfo as { optionalFilter?: unknown }).optionalFilter === true,
          },
        }
      : {}),
  };
}

/**
 * A record type as the load reads it: none for one the describe gives no
 * developer name. The REST describe carries that name and whether the record
 * type is active; jsforce's type for it leaves both out. The rest tells what
 * the target gives a record sent without one.
 */
function recordTypeOf(
  rt: RecordTypeDescribe,
): NonNullable<TargetObjectDescribe['recordTypeInfos']> {
  const { developerName, active } = rt as typeof rt & { developerName?: string; active?: boolean };
  return developerName
    ? [
        {
          developerName,
          recordTypeId: rt.recordTypeId,
          available: rt.available,
          name: rt.name,
          master: rt.master,
          defaultRecordTypeMapping: rt.defaultRecordTypeMapping,
          ...(active === undefined ? {} : { active }),
        },
      ]
    : [];
}

/** The object as the load phase reads it, from its describe. */
export function targetDescribeOf(meta: ObjectDescribe): TargetObjectDescribe {
  return {
    name: meta.name,
    // What the load reads to leave out an object the target takes no
    // insert of, instead of sending its records to be refused.
    createable: meta.createable,
    // What a reload's purge of one of its records takes along, or is refused over.
    ...deleteTies(meta.childRelationships),
    fields: meta.fields.map(fieldOf),
    recordTypeInfos: (meta.recordTypeInfos ?? []).flatMap(recordTypeOf),
  };
}
