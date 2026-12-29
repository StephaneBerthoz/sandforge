/**
 * The records the platform writes itself with a record of a sample, and how a
 * read tells them from the ones a user wrote: what a sample must not go up
 * from.
 *
 * A relation of a contact to an account is a detail of both, and an account
 * comes with every detail. In an org with Contacts to Multiple Accounts each
 * contact has one to its own account, which the platform writes with it: read
 * as the others, those of an account brought every contact of it as a parent.
 * On a real org a sample asked for forty children a record kept a hundred and
 * fifty contacts of each account, and said it had left them. A contact role is
 * the same detail of an opportunity and of its contact, the primary one
 * written with the opportunity that names the contact; and so is the relation
 * of a task or of an event to its what.
 *
 * Such a record follows the one it is written with (`SampleRow.writtenWith`):
 * it comes under it as any detail does, and, reached from its other record,
 * enters once the one it is written with is in the sample, never bringing it.
 * The relations a user wrote — a contact's to another account, the role of
 * another contact — bring their record as they did.
 */

import {
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  CONTACT_FIELD,
  OPPORTUNITY_CONTACT_ROLE,
} from '../../../core/common/platformRecords.js';
import type { SampleLinks } from './sampleLinks.js';

/** The records of an object the platform writes with a record of another. */
interface WrittenWith {
  /** The field of theirs that is true on them, and on no other of their object. */
  told: string;
  /** Their lookup at the record they are written with. */
  ownField: string;
  /** What the platform writes them from: that record's object, and its lookup. */
  from: { objectApiName: string; field: string };
}

/** Per object, those the platform writes, where its lookup alone brings them in. */
const WRITTEN_WITH: ReadonlyMap<string, WrittenWith> = new Map([
  [
    ACCOUNT_CONTACT_RELATION,
    {
      told: 'IsDirect',
      ownField: CONTACT_FIELD,
      from: { objectApiName: CONTACT, field: 'AccountId' },
    },
  ],
  [
    OPPORTUNITY_CONTACT_ROLE,
    {
      told: 'IsPrimary',
      ownField: 'OpportunityId',
      from: { objectApiName: 'Opportunity', field: CONTACT_FIELD },
    },
  ],
  [
    'TaskRelation',
    {
      told: 'IsWhat',
      ownField: 'TaskId',
      from: { objectApiName: 'Task', field: 'WhatId' },
    },
  ],
  [
    'EventRelation',
    {
      told: 'IsWhat',
      ownField: 'EventId',
      from: { objectApiName: 'Event', field: 'WhatId' },
    },
  ],
]);

/**
 * How a read of `objectApiName` tells the records the platform writes with
 * another of the run, and their lookup at that one. Nothing for an object
 * that has none, and where the run does not send the lookup they are written
 * from: the platform then writes none, and the record they name is reached
 * through them alone.
 */
export function writtenWithOf(
  links: SampleLinks,
  objectApiName: string,
): Pick<WrittenWith, 'told' | 'ownField'> | undefined {
  const written = WRITTEN_WITH.get(objectApiName);
  if (!written) return undefined;
  const { objectApiName: from, field } = written.from;
  return (links.linksOf.get(from) ?? []).some((link) => link.field === field) ? written : undefined;
}
