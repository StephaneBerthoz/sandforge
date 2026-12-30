/**
 * What ties the records of an org, as its describes say it: what the records
 * of an object name, and what names them. A write that goes to a record, a
 * delete above all, dates anew some of those it is tied to.
 */

import * as z from 'zod';

/**
 * What a lookup names that no write under it dates anew: the users, queues and
 * settings of the org.
 */
const SETTINGS: ReadonlySet<string> = new Set([
  'User',
  'Group',
  'RecordType',
  'Profile',
  'UserRole',
  'Organization',
  'BusinessHours',
  'Network',
  'PermissionSet',
]);

/**
 * The lookups of standard objects the platform sums a record through though
 * its describe does not say so: an account its opportunities, an opportunity
 * the quote it is synced with. Of a custom object, the describe names its
 * masters.
 */
export const SUMMED_THROUGH: Readonly<Record<string, readonly string[]>> = {
  Opportunity: ['AccountId'],
  Quote: ['OpportunityId'],
  QuoteLineItem: ['QuoteId'],
  OpportunityLineItem: ['OpportunityId'],
  OrderItem: ['OrderId'],
  WorkOrderLineItem: ['WorkOrderId'],
};

const describedSchema = z
  .object({
    fields: z
      .array(
        z
          .object({
            name: z.string(),
            type: z.string().optional(),
            referenceTo: z.array(z.string()).nullish(),
            relationshipName: z.string().nullish(),
            relationshipOrder: z.number().nullish(),
            cascadeDelete: z.boolean().nullish(),
            polymorphicForeignKey: z.boolean().nullish(),
          })
          .loose(),
      )
      .nullish(),
    childRelationships: z
      .array(
        z
          .object({
            childSObject: z.string(),
            field: z.string().nullish(),
            cascadeDelete: z.boolean().nullish(),
            restrictedDelete: z.boolean().nullish(),
          })
          .loose(),
      )
      .nullish(),
  })
  .loose();

/** A lookup of an object, as its describe gives it. */
export interface Lookup {
  name: string;
  to: readonly string[];
  /** Whether it names a master, which may sum the object. */
  master: boolean;
  /** The relation the record it names is read through, where the describe says it: see {@link relationOf}. */
  relation?: string;
  /** Set when it may name records of several objects, though its describe lists one: the org reads no date through it. */
  several?: true;
}

/** What an object's describe says of what its records name, and of what names them. */
export interface Ties {
  lookups: Lookup[];
  /** The lookups a delete of one of its records clears, by the object that holds them. */
  cleared: Map<string, string[]>;
  /** The lookups by which a record goes with the one of its own it names. */
  along: Map<string, string[]>;
}

export const NO_TIES: Ties = { lookups: [], cleared: new Map(), along: new Map() };

/** What a describe says an object's records name, and what names them. */
export function tiesIn(described: unknown): Ties {
  const read = describedSchema.safeParse(described);
  if (!read.success) return NO_TIES;
  const lookups = (read.data.fields ?? []).flatMap(
    ({
      name,
      type,
      referenceTo,
      relationshipName,
      relationshipOrder,
      cascadeDelete,
      polymorphicForeignKey,
    }) => {
      const to = (referenceTo ?? []).filter((object) => !SETTINGS.has(object));
      if (type !== 'reference' || to.length === 0) return [];
      return [
        {
          name,
          to,
          master: typeof relationshipOrder === 'number' || cascadeDelete === true,
          ...(relationshipName ? { relation: relationshipName } : {}),
          ...(polymorphicForeignKey ? { several: true as const } : {}),
        },
      ];
    },
  );
  const cleared = new Map<string, string[]>();
  const along = new Map<string, string[]>();
  for (const child of read.data.childRelationships ?? []) {
    const { childSObject, field, cascadeDelete, restrictedDelete } = child;
    if (!field || (restrictedDelete && !cascadeDelete)) continue;
    const into = cascadeDelete ? along : cleared;
    into.set(childSObject, [...(into.get(childSObject) ?? []), field]);
  }
  return { lookups, cleared, along };
}

/** The relation a lookup is read through: `Account` of `AccountId`, `Site__r` of `Site__c`, unless its describe says another. */
export function relationOf({ name, relation }: Pick<Lookup, 'name' | 'relation'>): string {
  return relation ?? name.replace(/__c$/i, '__r').replace(/Id$/, '');
}
