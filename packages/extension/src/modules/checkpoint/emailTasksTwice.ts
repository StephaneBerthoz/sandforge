/**
 * The tasks Salesforce writes beside those there as a rewind ties an email to
 * its contacts, which the rewind's second pass deletes: its undo leaves them
 * in the recycle bin.
 *
 * A task a contact is written each time an email is tied, whether the contact
 * has the email's already or not. The org did not hold them before the rewind,
 * so an undo that brought back all the rewind deleted left each contact the
 * email twice. Only a task that stands beside another of the same contact, on
 * the same record, with the same subject, is told so: any other created while
 * the rewind ran may be someone's, and comes back.
 */

import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import { TASK_SUBTYPE } from '../../core/common/emailTasks.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { TASK } from '../../core/common/platformRecords.js';
import type { RunRecords } from '../forge/ForgeRunRemoval.js';
import type { OrgRow } from './compositeQueries.js';
import { byIds } from './emailsMadeAgain.js';
import { soqlInstant } from './orgStreams.js';
import type { RewindJournalDid } from './rewindJournal.js';
import { allRowsOf, type PlatformRecordsOrg } from './rewindPlatformRecords.js';
import type { RewindPlan } from './rewindPlan.js';
import { RecordKeySet, type IdSpool } from './spooledRunRecords.js';

/** Whom a task of an email is of, on which record, under which subject. */
const theEmail = (row: OrgRow): string => JSON.stringify([row.WhoId, row.WhatId, row.Subject]);

/** The reads of the org, its recycle bin among them when asked. */
interface ReadsTheBinToo extends PlatformRecordsOrg {
  query(soql: string, options?: { scanAll?: boolean }): ReturnType<PlatformRecordsOrg['query']>;
}

/**
 * Of the tasks `deletes` names, those of emails created since `since` that
 * stand beside another the pass leaves in the org, or brings back to it.
 *
 * @param since - When the rewind began, on the org's clock, as a query names it.
 */
async function emailTasksTwice(
  { deletes, bringBack }: { deletes: RunRecords; bringBack: Pick<IdSpool, 'pages'> },
  org: ReadsTheBinToo,
  since: string,
): Promise<RecordKeySet> {
  const twice = new RecordKeySet();
  if (!deletes.objects.some(({ objectApiName }) => objectApiName === TASK)) return twice;
  const query = allRowsOf({
    query: (soql) => org.query(soql, { scanAll: true }),
    queryMore: (nextRecordsUrl) => org.queryMore(nextRecordsUrl),
  });
  const comesBack = new RecordKeySet();
  for await (const page of bringBack.pages(TASK)) for (const id of page) comesBack.add(id);
  const read = (which: string): string =>
    `SELECT Id, IsDeleted, WhoId, WhatId, Subject FROM ${TASK} ` +
    `WHERE ${TASK_SUBTYPE} = 'Email' AND ${which}`;
  for await (const page of deletes.pages(TASK)) {
    const made = await byIds(query, page, (list) =>
      read(`CreatedDate >= ${since} AND Id IN (${list})`),
    );
    const whos = made.flatMap(({ WhoId }) => (typeof WhoId === 'string' ? [WhoId] : []));
    const others = await byIds(query, whos, (list) => read(`WhoId IN (${list})`));
    const beside = new Set(
      others
        .filter(({ Id, IsDeleted }) => {
          const key = String(Id).slice(0, 15);
          return !deletes.has(key) && (IsDeleted !== true || comesBack.has(key));
        })
        .map(theEmail),
    );
    for (const row of made) if (beside.has(theEmail(row))) twice.add(String(row.Id));
  }
  return twice;
}

/** What the class below needs of a rewind. */
interface OfTheRewind {
  org: ReadsTheBinToo;
  /** When it began, on the org's clock, epoch milliseconds. */
  begun: number;
  notes: string[];
}

/** Records per object, as a plan or a journal names them. */
type PerObject = ReadonlyArray<{ readonly objectApiName: string }>;

/** The tasks Salesforce wrote beside others, pass after pass: nothing is asked while no relation was written. */
export class EmailTasksTwice {
  private tied = false;

  private wrote(...objects: PerObject[]): void {
    this.tied ||= objects.flat().some(({ objectApiName }) => objectApiName === EMAIL_RELATION);
  }

  /** Be told what a rewind taken up had written. */
  takesUp({ recreated = [], givenBack }: Pick<RewindJournalDid, 'recreated' | 'givenBack'>): void {
    this.wrote(recreated, givenBack);
  }

  /** Be told what a pass is about to write. */
  follows({ recreate, giveBack }: Pick<RewindPlan, 'recreate' | 'giveBack'>): void {
    this.wrote(recreate.objects, giveBack.beforeDeletes.objects, giveBack.afterDeletes.objects);
  }

  /** Those among what a pass deletes: none, and why among its notes, when the org would not say. */
  async among(
    deletes: RunRecords,
    bringBack: Pick<IdSpool, 'pages'>,
    { org, begun, notes }: OfTheRewind,
  ): Promise<RecordKeySet | undefined> {
    if (!this.tied) return undefined;
    try {
      return await emailTasksTwice({ deletes, bringBack }, org, soqlInstant(begun));
    } catch (err: unknown) {
      notes.push(
        'Which tasks Salesforce wrote again as the rewind tied emails to their contacts could not ' +
          `be read (${extractErrorMessage(err)}): an undo may bring them back beside the others.`,
      );
      return undefined;
    }
  }
}
