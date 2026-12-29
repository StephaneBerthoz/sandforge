/**
 * The tasks of a load's emails, linked to those the platform writes itself
 * (`core/common/emailTaskLinks.ts`).
 *
 * The platform writes the task of an email related to a record as it takes
 * the email, and writes the tasks of an email again as a relation ties it to a
 * contact: the one the email names is deleted, and one is made a contact. So a
 * tied email goes in before its tasks, without the one it names, then its
 * relations, and the dataset's tasks are linked to those the platform made,
 * each given by an update what the dataset's holds.
 */

import type { LinkedWithoutField } from '@sandforge/shared';
import { TIED_TO } from '../../core/common/emailRelations.js';
import { EMAIL_IS_ON, EMAIL_TASK_FIELD, isEmailTask } from '../../core/common/emailTasks.js';
import { EmailTaskLinks } from '../../core/common/emailTaskLinks.js';
import { EMAIL_MESSAGE, TASK, type SoqlQuery } from '../../core/common/platformRecords.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { inTheTarget, type LoadRecord, type OwedLookup } from './loadDirectRelations.js';

/** The emails, by referenceId, that a relation ties to a record `held` has. */
export function emailsTiedBy(
  relations: readonly LoadRecord[],
  held: { has(referenceId: string): boolean },
): Set<string> {
  const tied = new Set<string>();
  for (const { fields } of relations) {
    const { EmailMessageId: email, [TIED_TO]: named } = fields;
    if (typeof email === 'string' && typeof named === 'string' && held.has(named)) tied.add(email);
  }
  return tied;
}

/** Rows of emails, those `tied` without the task they name: the platform writes their tasks. */
export function withoutTheTaskOfTheTied<T extends LoadRecord>(
  emails: readonly T[],
  tied: ReadonlySet<string>,
): T[] {
  return emails.map((email) => {
    if (!tied.has(email.referenceId) || !(EMAIL_TASK_FIELD in email.fields)) return email;
    const fields = { ...email.fields };
    delete fields[EMAIL_TASK_FIELD];
    return { ...email, fields };
  });
}

/**
 * The tasks of a load that the platform writes as its relations tie its
 * emails, each with its email, by referenceId: one a contact an email is tied
 * to, the dataset's task of that contact on the record the email is on, or
 * else the one the email names.
 */
export function tasksOfTheTied(
  tasks: readonly LoadRecord[],
  emails: readonly LoadRecord[],
  relations: readonly LoadRecord[],
  held: { has(referenceId: string): boolean },
): Map<string, string> {
  /** The contacts of each tied email whose task is not told yet. */
  const left = new Map<string, Set<unknown>>();
  for (const { fields } of relations) {
    const { EmailMessageId: email, [TIED_TO]: named } = fields;
    if (typeof email !== 'string' || typeof named !== 'string' || !held.has(named)) continue;
    left.set(email, (left.get(email) ?? new Set()).add(named));
  }
  const tied = emails.filter(({ referenceId }) => left.has(referenceId));
  const taskOf = new Map(tasks.map((task) => [task.referenceId, task]));
  const emailOf = new Map<string, string>();
  const take = (task: LoadRecord, email: LoadRecord, person: unknown): void => {
    if (left.get(email.referenceId)?.delete(person))
      emailOf.set(task.referenceId, email.referenceId);
  };
  /** The dataset's task each tied email names, with the email. */
  const named = tied.flatMap((email) => {
    const task = taskOf.get(String(email.fields[EMAIL_TASK_FIELD]));
    return task ? [{ task, email }] : [];
  });
  for (const { task, email } of named) take(task, email, task.fields['WhoId']);
  for (const task of tasks) {
    const { WhoId: person, WhatId: record } = task.fields;
    if (emailOf.has(task.referenceId) || !isEmailTask(task.fields) || !person) continue;
    const email = tied.find(
      ({ referenceId, fields }) =>
        left.get(referenceId)?.has(person) && EMAIL_IS_ON.some((field) => fields[field] === record),
    );
    if (email) take(task, email, person);
  }
  for (const { task, email } of named) {
    const [person] = left.get(email.referenceId) ?? [];
    if (!emailOf.has(task.referenceId) && person !== undefined) take(task, email, person);
  }
  return emailOf;
}

/** What {@link linkEmailTasksOfTheLoad} is asked. */
export interface EmailTasksOfTheLoad {
  readonly tasks: readonly LoadRecord[];
  readonly emails: readonly LoadRecord[];
  readonly relations: readonly LoadRecord[];
  readonly refIndex: ReadonlyMap<string, string>;
  readonly mapping: Map<string, string>;
  readonly reused: Set<string>;
  readonly withTheirRecord: Map<string, string>;
  readonly pendingFk: OwedLookup[];
  /** The task's fields no update can set, as the target describes it. */
  readonly fixedAtInsert: ReadonlySet<string>;
  /** When the load began: no task of its emails is older. */
  readonly began: Date;
  readonly query: SoqlQuery;
  /** Has Production Guard judge an update of so many tasks: its refusal ends the load. */
  readonly judge: (records: number) => Promise<void>;
  readonly update: (records: Record<string, unknown>[]) => Promise<OperationOutcome[]>;
  readonly cancelled: () => boolean;
}

/**
 * Link each task of the dataset the platform wrote with an email this load
 * wrote, or as it tied one, to the task it wrote, and give it what the
 * dataset's holds. A task it did not write — its email related to no record,
 * not loaded, or found in the target — is inserted as any other.
 *
 * @returns The fields some went without, and why; nothing when none did.
 * @throws What the target answered a read it refused, or Production Guard an update.
 */
export async function linkEmailTasksOfTheLoad(
  load: EmailTasksOfTheLoad,
): Promise<LinkedWithoutField[] | undefined> {
  const { tasks, emails, relations, refIndex, mapping, reused } = load;
  const links = new EmailTaskLinks(load.began);
  links.take(mapping.values());
  links.read(
    emails.map(({ referenceId, fields }) => ({ ...fields, Id: referenceId })),
    undefined,
    (id) => refIndex.get(id),
  );
  /** What ends the load, through a rule that takes a failure for a task left as it is. */
  let ended: { cause: unknown } | undefined;
  const ending = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (cause: unknown) {
      ended ??= { cause };
      throw cause;
    }
  };
  const owed = new Map<string, OwedLookup[]>();
  const toWrite = tasks
    .filter(({ referenceId }) => !reused.has(referenceId))
    .map((task) => {
      const { payload, waiting } = inTheTarget(TASK, task, load);
      owed.set(task.referenceId, waiting);
      return {
        id: task.referenceId,
        source: task.fields,
        payload,
        owed: new Set(waiting.map(({ field }) => field)),
      };
    });
  const { linked, without, withoutTheirs } = await links.link(toWrite, {
    ties: emailsTiedBy(relations, mapping).size > 0,
    query: (soql) => ending(async () => load.query(soql)),
    updatable: (field) => !load.fixedAtInsert.has(field),
    update: async (records) => {
      if (ended) throw ended.cause;
      await ending(() => load.judge(records.length));
      return load.update(records);
    },
    stopped: load.cancelled,
    writtenAs: (email) => (reused.has(email) ? undefined : mapping.get(email)),
  });
  if (ended) throw ended.cause;

  const emailOf = tasksOfTheTied(tasks, emails, relations, mapping);
  const tiedTo = new Map(
    relations.map(({ fields }) => [fields[TIED_TO], fields['EmailMessageId']]),
  );
  for (const { referenceId, fields } of emails) {
    const task = fields[EMAIL_TASK_FIELD];
    if (typeof task === 'string' && !emailOf.has(task)) emailOf.set(task, referenceId);
  }
  const whoOf = new Map(tasks.map(({ referenceId, fields }) => [referenceId, fields['WhoId']]));
  for (const [task, id] of linked) {
    mapping.set(task, id);
    reused.add(task);
    // Gone with its email: "Deleting an EmailMessage record automatically
    // deletes the associated Task" (Salesforce Help, article 000384885).
    const email = emailOf.get(task) ?? tiedTo.get(whoOf.get(task));
    if (typeof email === 'string') load.withTheirRecord.set(task, email);
    load.pendingFk.push(...(owed.get(task) ?? []));
  }
  // An email on a case that went in without its task, and was given none, is
  // owed the one the dataset names, which the pass after the inserts sets or
  // says it could not.
  for (const [task, email] of withoutTheirs) {
    load.pendingFk.push({
      objectApiName: EMAIL_MESSAGE,
      referenceId: email.source,
      field: EMAIL_TASK_FIELD,
      targetReferenceId: task,
    });
  }
  return without.length > 0 ? without : undefined;
}
