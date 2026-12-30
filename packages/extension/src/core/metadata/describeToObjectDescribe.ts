import type { ObjectDescribe } from './describeTypes.js';

/**
 * Convert a jsforce DescribeSObjectResult to the ObjectDescribe shape
 * expected by CrudFlsGuard.
 */
export function describeToObjectDescribe(desc: Record<string, unknown>): ObjectDescribe {
  const fields = desc.fields as Array<Record<string, unknown>>;
  return {
    name: desc.name as string,
    label: desc.label as string,
    labelPlural: (desc.labelPlural as string) ?? '',
    keyPrefix: (desc.keyPrefix as string | null) ?? null,
    custom: (desc.custom as boolean) ?? false,
    createable: desc.createable as boolean,
    updateable: desc.updateable as boolean,
    deletable: desc.deletable as boolean,
    queryable: desc.queryable as boolean,
    fields: fields.map((f) => ({
      name: f.name as string,
      label: f.label as string,
      type: f.type as string,
      length: (f.length as number) ?? 0,
      nillable: (f.nillable as boolean) ?? false,
      createable: f.createable as boolean,
      updateable: f.updateable as boolean,
      externalId: (f.externalId as boolean) ?? false,
      referenceTo: (f.referenceTo as string[]) ?? [],
      relationshipName: (f.relationshipName as string | null) ?? null,
      picklistValues:
        (f.picklistValues as Array<{
          value: string;
          label: string;
          active: boolean;
          defaultValue: boolean;
        }>) ?? [],
      defaultValue: f.defaultValue ?? null,
      calculated: (f.calculated as boolean) ?? false,
      autoNumber: (f.autoNumber as boolean) ?? false,
      unique: (f.unique as boolean) ?? false,
      permissionable: (f.permissionable as boolean) ?? true,
    })),
    recordTypeInfos:
      (desc.recordTypeInfos as Array<{
        recordTypeId: string;
        name: string;
        developerName: string;
        active: boolean;
        defaultRecordTypeMapping: boolean;
      }>) ?? [],
    childRelationships:
      (desc.childRelationships as Array<{
        childSObject: string;
        field: string;
        relationshipName: string | null;
        cascadeDelete: boolean;
      }>) ?? [],
  };
}
