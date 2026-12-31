import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  runNoteWordings,
  runNoteWords,
  runTitleWordings,
  runTitleWords,
  type SyncNoteWords,
} from '@sandforge/shared';

import { WHAT_REFUSED_IT, fieldsLeftOutNote } from '../common/refusedFields.js';
import type { SmallerCalls } from '../common/governorLimit.js';
import {
  A_USER,
  leftToThePlatformReason,
  leftToThePlatformSummary,
  rolesMadeAlikeWords,
} from '../common/platformRecords.js';
import {
  recordTypeBlockedMessage,
  recordTypeBlockedMessageWithoutMapping,
  type UnavailableRecordTypeUse,
} from '../metadata/recordTypeAvailability.js';
import {
  matchedOnTheRunsOwnNote,
  uncheckedRuleMatchNote,
} from '../../modules/forge/duplicateRuleMatch.js';
import { smallerCallsReports } from '../../modules/forge/callsOfTheRun.js';
import { fictionalNumberNote } from '../../modules/forge/fictionalNumberLink.js';
import { ForgeJournalRefusedError, journalRefusedNote } from '../../modules/forge/forgeAborted.js';
import { BulkJobLostError } from '../../modules/forge/forgeBulkWrite.js';
import { ARTICLE_CREATE, KNOWLEDGE_NOT_SHOWN } from '../../modules/seed/seedObjectAccess.js';
import { pastMuteNotes } from '../../modules/forge/lostBulkJobs.js';
import { waysOut, waysToWriteApart } from '../../modules/forge/refusalWaysOut.js';
import {
  DIRECT_RELATION_LEFT,
  afterTheRelationsReason,
  heldWithoutAccountReason,
  neverGivenReason,
  notWrittenReason,
  outsideTheCloneReason,
  type NeverGiven,
} from '../../modules/forge/privateContacts.js';
import { sayArchivedActivities } from '../../modules/forge/stages/ArchivedActivities.js';
import {
  draftsLeftByAStop,
  statusesToGiveBackNote,
} from '../../modules/forge/stages/DraftStatuses.js';
import { filesRunError, storageShortfall } from '../../modules/forge/stages/FileCopier.js';
import { shareAsTheSource } from '../../modules/forge/stages/fileSharing.js';
import { sayWhatFiltersLeftOut } from '../../modules/forge/stages/LeftOutByFilter.js';
import {
  leftOutForAParent,
  leftOutUnderItself,
} from '../../modules/forge/stages/LeftOutOfScope.js';
import {
  RowsNoStatusNeeds,
  sayWhatIsPastTheGraph,
} from '../../modules/forge/stages/PastTheGraph.js';
import { RowsDue } from '../../modules/forge/stages/RowsDue.js';
import { recordTypeReadSample } from '../../modules/forge/stages/RecordTypePicklists.js';
import {
  CANCELLED_AS_THEY_WERE,
  STOPPED_AS_THEY_WERE,
  STOPPED_BEFORE_THEM,
} from '../../modules/forge/stages/lookupsAtTheStop.js';
import {
  LookupsOwed,
  RECORDS_NAMED,
  recordsOwing,
} from '../../modules/forge/stages/lookupsOwed.js';
import { RecordsNotWritten } from '../../modules/forge/stages/recordsNotWritten.js';
import { referenceDataUnmatchedSamples } from '../../modules/forge/stages/ReferenceDataReport.js';
import { lookupsToFillInNote } from '../../modules/forge/stages/RetriedRows.js';
import { explainRefusedUnread } from '../../modules/forge/stages/UpsertedOver.js';
import { notLinkedNote, unnamedRefusalNote } from '../../modules/forge/uniquePersonalFields.js';
import {
  ownValuesKeptNote,
  relationsNotLookedUpNote,
} from '../../modules/seed/seedDirectRelations.js';
import { rolesNotLookedUpNote } from '../../modules/seed/seedPlatformRoles.js';
import { lockedRowsLine } from './lockedRows.js';

const SRC = path.join(__dirname, '..', '..');
/** Where the sentences of a run are written. */
const WRITERS = [
  'core',
  'bridge/handlers',
  'modules/autopilot',
  'modules/forge',
  'modules/frozendataset',
  'modules/seed',
  'modules/sync',
];
/** The shortest part of a sentence that tells it from another. */
const TELLING = 8;
/** What the source joins of two parts, one of them under a telling length. */
const JOINED = [
  "; or turn the target's duplicate rule off while the run writes, and it is written as a new record.",
  '", so there is nothing for ',
  'leave each of them out of ',
  ' To change it in the target, open the file there, then Share.',
  ' → the default)',
  ": The target's automation",
  '. None can be written first: take one of these lookups out of the template.',
  ' was synced.',
  '; Lookups the load left empty because the record they name was not loaded — ',
  ') — last: ',
  ' not sent in smaller calls: what the org has left today allowed the run none.',
  ': at least ',
  // `peopleNotInThePlan.test.ts` has a run write it after the object it names.
  ": its Name, as a person's",
  ' were synced.',
  // `AutopilotExecutor.picklists.test.ts` has a run write both.
  "; it replaced in the source's record what the target does not take: ",
  ' with. A clone that starts from those ',
  // `BulkApiExecutor.test.ts` has a job say each of these of a row left without its result.
  '; the job wrote ',
  '); the job wrote ',
  '; it did not write ',
  ' more; it did not write ',
  '; the job did not write ',
  '); the job did not write ',
  ' deep brings ',
  ' deep, with a higher cap on its objects, brings ',
  // `calendarNoteWords.test.ts` has a clone say each of these, the noun of its own.
  'Not written: Salesforce makes every occurrence of a series as it takes it, and the run writes ' +
    'those it read already, each as an event of its own.',
  'Not written: Salesforce makes every occurrence of a series as it takes it, and the run writes ' +
    'those it read already, each as a task of its own.',
  ' may not be left empty, and the series it names is not written, its occurrences are.',
  // `resultNoteWords.test.ts` has a Sync write each of these.
  'Match Account on an External ID field, which both kinds of account can hold, or give the ' +
    'person accounts a configuration of their own, filtered by IsPersonAccount = true and ' +
    'matched on PersonEmail, or on LastName and FirstName.',
  'Match Account on an External ID field, which both kinds of account can hold, or give the ' +
    'business accounts a configuration of their own, filtered by IsPersonAccount = false and ' +
    'matched on Name.',
];

const USE: UnavailableRecordTypeUse = {
  objectApiName: 'Account',
  recordTypeId: '012000000000001AAA',
  developerName: 'Partner',
  name: 'Partner',
  inactive: false,
  recordCount: 3,
};
const optional = (): boolean => true;
const required = (): boolean => false;
/** What a relation held back says of the contact of a person account it waits for. */
const waitingForAContact = (accountLeftEarlier: boolean): string => {
  const notWritten = new RecordsNotWritten(
    false,
    (object) => accountLeftEarlier && object === 'Account',
  );
  notWritten.noteWith(
    '003000000000001AAA',
    { objectApiName: 'Account', id: '001000000000001AAA' },
    "a person account's contact goes in with its account, which this run did not write",
  );
  const relation = [{ Id: '07k000000000001AAA', ContactId: '003000000000001AAA' }];
  const held = new Map([[0, { field: 'ContactId', parentObject: 'Contact' }]]);
  return String(notWritten.explain(relation, held).get(0)?.parentRefused);
};
const FIVE = ['A__c', 'B__c', 'C__c', 'D__c', 'E__c', 'F__c'];
const LOCKED = { refused: 5, sentAgain: 4, written: 2, stillLocked: 1, notSentAgain: 1 };

/** Why a row of a Bulk API job has no result, with the results of the job no row was matched to. */
const NO_RESULT = 'No result returned by Bulk API job';
const NAMED = Array.from({ length: 10 }, (_, n) => `0010000000000${10 + n}AAA`).join(', ');
const WROTE = `wrote 2 record(s) no row was matched to: ${NAMED.slice(0, 38)}`;
const WROTE_MORE = `wrote 12 record(s) no row was matched to: ${NAMED} and 2 more`;
const DID_NOT =
  'did not write 3 row(s) no row was matched to, the first for: BAD_VALUE: no; nor that';

/** What a function writes whole, and the keys the panel says it by, one a sentence. */
const SAID: ReadonlyArray<readonly [said: string, keys: readonly string[]]> = [
  [waitingForAContact(true), ['forge.waitsFor.refusedEarlier']],
  [waitingForAContact(false), ['forge.waitsFor.personContact']],
  [fictionalNumberNote(['Phone'], 'other'), ['row.numberOther']],
  [fictionalNumberNote(['Phone', 'Fax'], 'replaced'), ['row.numberReplaced']],
  [fictionalNumberNote(['Phone'], 'nameless'), ['row.numberNameless']],
  [fictionalNumberNote(['Phone'], { unread: 'A: b (c).' }), ['row.numberUnread']],
  [
    `${notLinkedNote('Phone', 'contact-point')} ${waysOut('Account', ['Phone'], {
      byRule: false,
      drawn: new Set(['Phone']),
      mayBeLeftOut: optional,
    })}`,
    ['common.rowNote.notLinkedContact', 'row.toLink'],
  ],
  [
    unnamedRefusalNote('Account', ['Phone', 'Fax'], { byRule: false, mayBeLeftOut: optional }),
    ['row.unnamedRefusal', 'row.toLink'],
  ],
  [
    matchedOnTheRunsOwnNote('Account', ['Phone'], new Set(['Phone']), optional),
    ['row.ruleOnItsOwn', 'row.toLinkOrRuleOff'],
  ],
  [
    matchedOnTheRunsOwnNote('Account', FIVE, new Set(), optional),
    ['row.ruleOnItsOwn', 'row.toLinkOrRuleOff'],
  ],
  [
    matchedOnTheRunsOwnNote('Account', ['Name'], new Set(), required),
    ['row.ruleOnItsOwn', 'row.required', 'row.toWriteApart'],
  ],
  [
    matchedOnTheRunsOwnNote('Account', ['Fax'], new Set(), undefined, undefined, {
      payload: {},
      read: {},
    }),
    ['row.ruleOnBlank', 'row.toWriteApart'],
  ],
  [uncheckedRuleMatchNote('Account', ['Name']), ['row.ruleUnsaid', 'row.toWriteApart']],
  [
    waysToWriteApart('Account', ['Phone'], {
      byRule: true,
      mayBeLeftOut: optional,
      nameReplaced: true,
    }),
    ['row.toWriteApart', 'row.clonedBefore'],
  ],
  [recordTypeBlockedMessage(USE), ['type.closed', 'type.orMapIt']],
  [recordTypeBlockedMessage({ ...USE, inactive: true }), ['type.inactive', 'type.orMapIt']],
  [recordTypeBlockedMessage({ ...USE, unmapped: true }), ['type.missing', 'type.orMapIt']],
  [
    recordTypeBlockedMessage({ ...USE, unmapped: true, inactiveInSource: true }),
    ['type.inactiveInSource', 'type.mapIt'],
  ],
  [recordTypeBlockedMessageWithoutMapping(USE), ['type.closed']],
  [recordTypeBlockedMessageWithoutMapping({ ...USE, inactive: true }), ['type.inactive']],
  [recordTypeBlockedMessageWithoutMapping({ ...USE, unmapped: true }), ['type.missing']],
  [
    recordTypeBlockedMessageWithoutMapping({ ...USE, unmapped: true, inactiveInSource: true }),
    ['type.inactiveInSource', 'type.activateInBoth'],
  ],
  [STOPPED_BEFORE_THEM, ['forge.lookup.stopped']],
  [STOPPED_AS_THEY_WERE, ['forge.lookup.stoppedAsTheyWere']],
  [CANCELLED_AS_THEY_WERE, ['forge.lookup.cancelledAsTheyWere']],
  [rolesMadeAlikeWords(2, 'generated'), ['seed.rolesAlike']],
  [rolesNotLookedUpNote('A: b.'), ['seed.rolesNotLookedUpWhy']],
  [relationsNotLookedUpNote('A: b.'), ['seed.relationsNotLookedUp']],
  [`Contact: ${lockedRowsLine('record(s)', LOCKED)}.`, ['lock.sentAgain']],
  [
    fieldsLeftOutNote({
      rows: 3,
      fields: [
        { field: 'Tier__c', refusedBy: 'validation-rule', rows: 2, reason: 'Tier; or none, 2 x.' },
        {
          field: 'Kind__c',
          refusedBy: 'restricted-picklist',
          rows: 1,
          reason: 'bad value',
          replacedWith: 'New',
        },
      ],
    } as never),
    ['left.records', 'left.without', 'left.with'],
  ],
  [
    fieldsLeftOutNote({
      rows: 2,
      fields: [
        {
          field: 'Email',
          refusedBy: 'invalid-email',
          rows: 2,
          reason: 'invalid email address: a.b@x.test',
          otherForm: true,
        },
      ],
    } as never),
    ['left.records', 'left.withAnother'],
  ],
  // Whatever refused a field: a kind of refusal added is worded with the others.
  ...Object.keys(WHAT_REFUSED_IT).map((refusedBy): [string, string[]] => [
    fieldsLeftOutNote({
      rows: 1,
      fields: [{ field: 'Email', refusedBy, rows: 1, reason: 'refused' }],
    } as never),
    ['left.records', 'left.without'],
  ]),
  [
    "Contact: The target's automation hit a Salesforce limit on a call of 150.",
    ['forge.limit.hit'],
  ],
  [leftToThePlatformReason({ rows: A_USER, through: 'RelationId' }), ['forge.copiesNoUser']],
  [
    ownValuesKeptNote(1, ['Roles'], {
      one: 'the role since the run made its opportunity',
      several: '',
    }),
    ['seed.theirOwnValues'],
  ],
  [
    ownValuesKeptNote(2, ['Roles', 'IsActive'], {
      one: '',
      several: 'the relations since the run made the contact',
    }),
    ['seed.theirOwnValues'],
  ],
  ['Left a draft: ka0 is not a record id.', ['seed.articleNoId']],
  [
    'RECORD_TYPE_UNMAPPED: its record type has no counterpart in the target org.',
    ['type.noCounterpart'],
  ],
  [
    'RECORD_TYPE_UNAVAILABLE: record type Partner, Gold is closed to the running user in the target org.',
    ['type.closedToTheUser'],
  ],
  ['Given another status since the run read it: left as it is.', ['forge.draft.setByOthers']],
  [
    'The target did not say whether it still has this status (its Order statuses could not be ' +
      'read): left as it is.',
    ['forge.draft.stillUntold'],
  ],
  ['its Order statuses could not be read', ['forge.draft.statusesUnread']],
  ['200 not updated: socket hang up', ['forge.updatesFailed']],
  ['200 not sent: the run was cancelled first', ['relations.notSentCancelled']],
  ['200 not sent: the run sends no update', ['relations.notSent']],
  [
    'The record the target holds under the same key could not be looked up: socket hang up',
    ['forge.heldUnread'],
  ],
  // An answer that says nothing of why, and one of a shape no writer knows.
  ['Unknown error', ['answer.noReason']],
  ['Bulk error', ['answer.noReason']],
  ['Salesforce returned a save result of an unexpected shape', ['answer.wrongShape']],
  ['Orphan parent expansion produced no new id', ['answer.noNewId']],
  [
    "The org's own automation changed it again each time it was about to be written, so it was " +
      'not (ENTITY_FAILED_IFLASTMODIFIED_ON_UPDATE: no).',
    ['answer.changedEachTime'],
  ],
  [`${NO_RESULT}; the job ${WROTE}`, ['answer.noneOfTheJob', 'answer.jobWrote']],
  [`${NO_RESULT} (gone); the job ${WROTE}`, ['answer.noneOfTheJobWhy', 'answer.jobWrote']],
  [`${NO_RESULT}; the job ${WROTE_MORE}`, ['answer.noneOfTheJob', 'answer.jobWroteMore']],
  [
    `${NO_RESULT}; the job ${WROTE}; it ${DID_NOT}`,
    ['answer.noneOfTheJob', 'answer.jobWrote', 'answer.jobRefused'],
  ],
  [
    `${NO_RESULT} (gone); the job ${WROTE_MORE}; it ${DID_NOT}`,
    ['answer.noneOfTheJobWhy', 'answer.jobWroteMore', 'answer.jobRefused'],
  ],
  [`${NO_RESULT}; the job ${DID_NOT}`, ['answer.noneOfTheJob', 'answer.jobRefused']],
  ['Record not processed by Bulk API job (Aborted)', ['answer.notProcessedWhy']],
  ['The Bulk API job did not write this row.', ['answer.jobDidNotWrite']],
  [
    'Kept out of the Bulk API job: another row carries the same values, and the ' +
      "job's results could not tell them apart.",
    ['answer.jobKeptOut'],
  ],
  [
    'The Bulk API job may have written this row without saying so: it is not sent again.',
    ['answer.jobMayHaveWritten'],
  ],
  [
    'Skipped: no Account record in the org matches "Name != null", so there is nothing for ' +
      'Contact to point at.',
    ['seed.noParentMatches'],
  ],
  [
    `Skipped: this org has no Knowledge__kav object (${KNOWLEDGE_NOT_SHOWN}).`,
    ['seed.noSuchObject', 'seed.enableKnowledge'],
  ],
  [
    `Skipped: the user this seed runs as may not create Knowledge__kav records (${ARTICLE_CREATE}).`,
    ['seed.mayNotCreate', 'seed.articleUser'],
  ],
];

interface Reported {
  samples: readonly { recordSummary?: string; messages: readonly string[] }[];
}
/** The lines a clone's report shows, one after the other. */
const linesOf = (...reports: readonly (Reported | undefined)[]): string[] =>
  reports.flatMap((report) => report?.samples.flatMap(({ messages }) => [...messages]) ?? []);

/** What each of those lines is about. */
const titlesOf = (...reports: readonly (Reported | undefined)[]): string[] =>
  reports.flatMap(
    (report) => report?.samples.map(({ recordSummary }) => recordSummary ?? '') ?? [],
  );

/** What a run taken up says of a row it no longer reads and the source holds, and of those its history names none of. */
const rowsStillThere = async (): Promise<Reported[]> => {
  const row = '006000000000001AAA';
  const due = new RowsDue(
    [{ objectApiName: 'Opportunity', sourceIds: [row, '006000000000002AAA'], more: 40 }],
    () => false,
  );
  const said = await due.reports(
    async (_object, soql) => (soql.includes(row) ? [{ Id: row }] : []),
    () => false,
  );
  return said.filter(({ goneFromSource }) => goneFromSource === undefined);
};

const ACCOUNT_ID = '001000000000001AAA';
/** The rows an object's read left out, of which the source counts `left`. */
const underAParent = (left: number | Error): Promise<Reported | undefined> =>
  leftOutForAParent({
    objectApiName: 'AccountContactRelation',
    leftOut: {
      under: [{ field: 'ContactId', ids: new Set(['003000000000001AAA']) }],
      held: [{ field: 'AccountId', ids: new Set([ACCOUNT_ID]), objects: ['Account'] }],
      catalog: [],
    },
    records: [],
    count: async () => {
      if (left instanceof Error) throw left;
      return left;
    },
  });
const underItself = (
  left: number | Error,
  isRoot: boolean,
  ids: readonly string[] = [ACCOUNT_ID],
): Promise<Reported | undefined> =>
  leftOutUnderItself({
    objectApiName: 'Account',
    field: 'ParentId',
    isRoot,
    records: ids.map((Id) => ({ Id })),
    reached: new Set(ids),
    count: async () => {
      if (left instanceof Error) throw left;
      return left;
    },
  });
/** What is said of the rows no node reads, of which the source counts `left` under `read`. */
const pastTheGraph = async (
  read: Readonly<Record<string, readonly string[]>>,
  left: number | Error,
  truncated = false,
): Promise<Reported[]> => {
  const errors: Reported[] = [];
  const run = {
    config: { excludedObjects: new Set() },
    sourceOrgId: 'source',
    graph: {
      nodes: Object.keys(read).map((objectApiName, level) => ({ objectApiName, level })),
      truncated,
    },
    preread: new Map(
      Object.entries(read).map(([object, ids]) => [object, { records: ids.map((Id) => ({ Id })) }]),
    ),
    failedObjects: new Set(),
    scopeCache: {},
    errors,
  };
  await sayWhatIsPastTheGraph(run as unknown as Parameters<typeof sayWhatIsPastTheGraph>[0], {
    childrenOf: async (_, parent) =>
      [
        { childSObject: 'Visit__c', field: `${parent}__c` },
        ...(parent === 'Account'
          ? [{ childSObject: 'AccountTeamMember', field: 'AccountId' }]
          : []),
      ].map((child) => ({ ...child, relationshipName: '', isCascadeDelete: true })),
    countRecords: async () => {
      if (left instanceof Error) throw left;
      return left;
    },
    describeFields: async () => [],
  });
  return errors;
};
/** The records of a clone no node of its graph reads the children of, each way it says them. */
const everyPastTheGraph = async (): Promise<Reported[]> => {
  const accounts = { Account: [ACCOUNT_ID] };
  const both = { ...accounts, Contact: ['003000000000001AAA'] };
  // More accounts than it asks the source about.
  const many = {
    Account: Array.from({ length: 20_000 }, (_, n) => `001${String(n).padStart(12, '0')}AAA`),
  };
  return [
    ...(await pastTheGraph(accounts, 1)),
    ...(await pastTheGraph(accounts, 2, true)),
    ...(await pastTheGraph(accounts, new Error('no'))),
    ...(await pastTheGraph(accounts, new Error('no'), true)),
    ...(await pastTheGraph(both, 3)).slice(0, 1),
    ...(await pastTheGraph(many, 1)).slice(0, 1),
    ...(await pastTheGraph(many, 1, true)).slice(0, 1),
  ];
};
/** What is said of a file the target shares as `made`, and takes no other sharing of. */
const shared = (made: 'read' | 'unread', refusal = 'NO: it may not.'): Promise<string[]> =>
  shareAsTheSource({
    documentId: '069000000000001AAA',
    publishedOn: '500000000000001AAA',
    source: { shareType: 'I', visibility: 'InternalUsers' },
    query: async () => {
      if (made === 'unread') throw new Error('gone away');
      return [{ Id: '06A000000000001AAA', ShareType: 'V', Visibility: 'AllUsers' }];
    },
    update: async (rows) =>
      rows.map((row) => ({ id: String(row['Id']), success: false, errors: [refusal] })),
    refusedAccess: new Map(),
  });
/** What a clone of whole tables says of the cases its filter kept out, of `all` of them. */
const byItsFilter = async (all: number | Error): Promise<Reported[]> => {
  const errors: Reported[] = [];
  const run = {
    config: {
      objectSoqlFilters: { Case: "Status = 'Open'" },
      referenceDataObjects: new Set(),
    },
    graph: { nodes: [{ objectApiName: 'Case', included: true }] },
    preread: new Map([['Case', { fieldInfos: [], records: [] }]]),
    failedObjects: new Set(),
    notCreatable: new Set(),
    scopeCache: null,
    errors,
  };
  await sayWhatFiltersLeftOut(
    run as unknown as Parameters<typeof sayWhatFiltersLeftOut>[0],
    {
      countRecords: async (_, soql) => {
        if (all instanceof Error) throw all;
        return soql.includes('WHERE') ? 1 : all;
      },
    },
    () => false,
  );
  return errors;
};
/** What is said of the lines of orders the graph stopped before, but those a status needs. */
const linesOfDrafts = (truncated: boolean): Reported[] => {
  const left = new RowsNoStatusNeeds();
  left.add('OrderItem', '802000000000001AAA', false);
  const graph = { nodes: [{ objectApiName: 'OrderItem', level: 2 }], truncated };
  return left.notes(new Map([['OrderItem', { parent: 'Order' }]]), graph as never);
};
/** What is said of lines an object of the graph has under records it was not read under. */
const notReadUnder = async (left: number | Error): Promise<Reported[]> => {
  const errors: Reported[] = [];
  const deals = ['006000000000001AAA', '006000000000002AAA'];
  const run = {
    config: { excludedObjects: new Set(), referenceDataObjects: new Set() },
    sourceOrgId: 'source',
    graph: {
      nodes: ['Opportunity', 'OpportunityLineItem'].map((objectApiName, level) => ({
        objectApiName,
        level,
        included: true,
      })),
      edges: [{ sourceObject: 'Opportunity', targetObject: 'OpportunityLineItem' }],
    },
    preread: new Map([
      ['Opportunity', { fieldInfos: [], records: deals.map((Id) => ({ Id })) }],
      ['OpportunityLineItem', { fieldInfos: [], records: [] }],
    ]),
    failedObjects: new Set(),
    notCreatable: new Set(),
    scopeCache: { readUnderOf: () => new Set(deals.slice(0, 1)) },
    errors,
  };
  await sayWhatIsPastTheGraph(run as unknown as Parameters<typeof sayWhatIsPastTheGraph>[0], {
    childrenOf: async (_, parent) =>
      parent === 'Opportunity'
        ? [
            {
              childSObject: 'OpportunityLineItem',
              field: 'OpportunityId',
              relationshipName: '',
              isCascadeDelete: true,
            },
          ]
        : [],
    countRecords: async () => {
      if (left instanceof Error) throw left;
      return left;
    },
    describeFields: async () => [],
  });
  return errors;
};
const archivedNotes = (dryRun: boolean): Reported[] => {
  const notes: Parameters<typeof sayArchivedActivities>[0] = [];
  sayArchivedActivities(notes, 'Task', [{ IsArchived: true }, { IsArchived: false }], { dryRun });
  return notes;
};
const archived = (dryRun: boolean): string[] => linesOf(...archivedNotes(dryRun));
const SMALLER = { to: 65, rows: 129, extraCalls: 3, limit: 'Too many SOQL queries' };
/** The notes of a run on the calls a limit refused, which cost what `report` says. */
const limitNotes = (report: Partial<SmallerCalls>, allowed = 30): Reported[] =>
  smallerCallsReports({
    sizes: {
      reports: (op: string) =>
        op !== (report.op ?? 'insert')
          ? []
          : [
              {
                objectApiName: 'Contact',
                op: 'insert',
                from: 129,
                to: 200,
                rows: 0,
                extraCalls: 2,
                alone: 0,
                notSplit: 0,
                keptWhole: 0,
                wholeAlone: false,
                spent: false,
                ...report,
              },
            ],
    },
    allowance: { perObject: allowed, granted: allowed, spent: 0, taken: () => 0 },
  } as never);
const refusedUnread = (): string[] => {
  const activated = { recordSummary: 'Contract', messages: ['FAILED_ACTIVATION: no.'] };
  explainRefusedUnread([activated], 'Contract', { 'as-read': 'gone away' });
  const lacking = { recordSummary: 'Deal', messages: ['REQUIRED_FIELD_MISSING: no.'] };
  explainRefusedUnread([lacking], 'Opportunity', { 'without-values-given': 'gone away' });
  return [activated, lacking].flatMap(({ messages }) => messages.slice(1));
};
const rows = { field: 'IsWhat', value: true, noun: 'what relation', from: "the task's WhatId" };

/** What a clone writes through its own functions, and the keys the panel says each line by. */
const CLONED: ReadonlyArray<
  readonly [what: string, lines: () => string[] | Promise<string[]>, keys: readonly string[][]]
> = [
  [
    'the records its graph stopped before',
    async () => linesOf(...(await everyPastTheGraph())),
    [
      ['forge.pastTheGraph.left', 'forge.pastTheGraph.deeper'],
      ['forge.pastTheGraph.left', 'forge.pastTheGraph.deeper'],
      ['forge.pastTheGraph.left', 'forge.pastTheGraph.deeperUncapped'],
      ['forge.pastTheGraph.left', 'forge.pastTheGraph.deeperUncapped'],
      ['forge.pastTheGraph.uncounted', 'forge.pastTheGraph.deeper'],
      ['forge.pastTheGraph.uncounted', 'forge.pastTheGraph.deeper'],
      ['forge.pastTheGraph.uncounted', 'forge.pastTheGraph.deeperUncapped'],
      ['forge.pastTheGraph.uncounted', 'forge.pastTheGraph.deeperUncapped'],
      ['forge.pastTheGraph.left', 'forge.pastTheGraph.deeper'],
      ['forge.pastTheGraph.atLeast', 'forge.pastTheGraph.deeper'],
      ['forge.pastTheGraph.atLeast', 'forge.pastTheGraph.deeperUncapped'],
    ],
  ],
  [
    'the lines of drafts, and the rows not read under all they go with',
    async () =>
      linesOf(
        ...linesOfDrafts(false),
        ...linesOfDrafts(true),
        ...(await notReadUnder(2)),
        ...(await notReadUnder(new Error('no'))),
      ).flatMap((line) => (line.startsWith('2 ') ? [line, `At least ${line}`] : [line])),
    [
      ['forge.pastTheGraph.pastDraftAlone', 'forge.pastTheGraph.deeper'],
      ['forge.pastTheGraph.pastDraftAlone', 'forge.pastTheGraph.deeperUncapped'],
      ['forge.pastTheGraph.notUnder', 'forge.pastTheGraph.startFromThem'],
      ['forge.pastTheGraph.atLeastNotUnder', 'forge.pastTheGraph.startFromThem'],
      ['forge.pastTheGraph.uncountedNotUnder', 'forge.pastTheGraph.startFromThem'],
    ],
  ],
  [
    'the records its filters left out, of whole tables and under the records cloned',
    async () =>
      linesOf(...(await byItsFilter(3)), ...(await byItsFilter(new Error('no'))))
        .flatMap((line) => (line.startsWith('2 ') ? [line, `At least ${line}`] : [line]))
        .flatMap((line) => [
          line,
          line.replace('Case records', 'Case records under the records cloned'),
        ]),
    [
      ['forge.leftOut.byFilter', 'forge.leftOut.withoutTheFilter'],
      ['forge.leftOut.byFilterUnder', 'forge.leftOut.withoutTheFilter'],
      ['forge.leftOut.atLeastByFilter', 'forge.leftOut.withoutTheFilter'],
      ['forge.leftOut.atLeastByFilterUnder', 'forge.leftOut.withoutTheFilter'],
      ['forge.leftOut.uncountedByFilter', 'forge.leftOut.withoutTheFilter'],
      ['forge.leftOut.uncountedByFilterUnder', 'forge.leftOut.withoutTheFilter'],
    ],
  ],
  [
    'rows the platform writes itself',
    () => [
      leftToThePlatformReason({ rows }),
      leftToThePlatformReason({ rows: { field: 'Type', value: 'T', noun: 'tracked change' } }),
      leftToThePlatformReason({ rows, through: 'FeedItemId' }),
      leftToThePlatformReason({ rows, untied: 'target' }),
      leftToThePlatformReason({ rows, untied: 'address' }),
    ],
    [
      ['forge.platformWritesFrom'],
      ['forge.platformRefuses'],
      ['forge.notWritten'],
      ['forge.tiedToNobody', 'forge.toTieIt'],
      ['forge.noAddress'],
    ],
  ],
  [
    'relations of a contact without an account',
    () => [
      leftToThePlatformReason(DIRECT_RELATION_LEFT),
      ...[
        outsideTheCloneReason(new Set([ACCOUNT_ID])),
        notWrittenReason(new Set(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'])),
        afterTheRelationsReason(new Set([ACCOUNT_ID])),
        heldWithoutAccountReason(new Set([ACCOUNT_ID])),
        ...(
          [
            'notWritten',
            'insertOnly',
            'notSettable',
            'refused',
            'refusedByTheOrg',
          ] satisfies NeverGiven[]
        ).map((cause) => neverGivenReason(new Set([ACCOUNT_ID]), cause)),
      ].map((reason) => `Not written: ${reason}`),
    ],
    [
      ['forge.platformWritesFrom'],
      ['forge.relation.outsideTheClone'],
      ['forge.relation.accountNotWritten'],
      ['forge.relation.beforeItsAccount'],
      ['forge.relation.heldWithoutOne'],
      ...Array.from({ length: 5 }, () => ['forge.relation.neverGiven']),
    ],
  ],
  [
    'rows left out for a parent',
    async () => linesOf(await underAParent(1), await underAParent(4), await underAParent(Error())),
    [['forge.leftOut.underAParent'], ['forge.leftOut.underAParent'], ['forge.leftOut.uncounted']],
  ],
  [
    'rows left out under their own object',
    async () =>
      linesOf(
        await underItself(1, true),
        await underItself(3, true),
        await underItself(1, false),
        await underItself(3, false),
        await underItself(Error('gone'), true),
        await underItself(Error('gone'), false),
      ),
    [
      ['forge.leftOut.underItself', 'forge.leftOut.chooseThem'],
      ['forge.leftOut.underItself', 'forge.leftOut.chooseThem'],
      ['forge.leftOut.underItself', 'forge.leftOut.startFromThem'],
      ['forge.leftOut.underItself', 'forge.leftOut.startFromThem'],
      ['forge.leftOut.uncountedUnderItself', 'forge.leftOut.chooseThem'],
      ['forge.leftOut.uncountedUnderItself', 'forge.leftOut.startFromThem'],
    ],
  ],
  [
    'a file shared otherwise than in the source',
    async () => [
      ...(await shared('unread')),
      ...(await shared('read')),
      ...(await shared('read', 'NO: the sharing type cannot be updated for this kind of record.')),
    ],
    [
      ['forge.file.sharingUnread', 'forge.file.shareByHand'],
      ['forge.file.seenByOthers', 'forge.file.shareByHand'],
      ['forge.file.otherRights', 'forge.file.shareByHand'],
      ['forge.file.seenByOthers', 'forge.file.shareByHand'],
      ['forge.file.otherRights'],
    ],
  ],
  [
    'files past the storage left',
    () => [storageShortfall(3_000_000, 1_000_000) ?? ''],
    [['forge.file.noRoom']],
  ],
  [
    'rows a run taken up no longer reads, and those the history names none of',
    async () => linesOf(...(await rowsStillThere())),
    [['forge.due.noLongerRead'], ['forge.due.notNamed']],
  ],
  [
    'archived activities',
    () => [...archived(false), ...archived(true)],
    [
      ['forge.archived.copied', 'forge.archived.leaveOut'],
      ['forge.archived.wouldBeCopied', 'forge.archived.leaveOut'],
    ],
  ],
  [
    'records of the Setup the target does not name so',
    () =>
      linesOf({
        samples: referenceDataUnmatchedSamples('BusinessHours', [
          { sourceId: '1', matchValue: null },
          { sourceId: '2', matchValue: 'Day', sameName: 2 },
          { sourceId: '3', matchValue: 'Night' },
          { sourceId: '4', matchValue: 'EMEA' },
          { sourceId: '5', matchValue: null },
          { sourceId: '6', matchValue: 'APAC', sameName: 3 },
        ]),
      }),
    [
      ['forge.reference.nameless'],
      ['forge.reference.several'],
      ['forge.reference.none'],
      ['forge.reference.noneEither'],
      ['forge.reference.severalToo'],
    ],
  ],
  [
    'records left drafts by a stop',
    () =>
      linesOf(
        draftsLeftByAStop(
          'Order',
          2,
          [
            { id: '801000000000001AAA', status: 'Activated' },
            { id: '801000000000002AAA', status: 'Activated' },
          ],
          new Set(['801000000000002AAA']),
        ),
        draftsLeftByAStop('Contract', 1, [{ id: '800000000000001AAA', status: 'Activated' }]),
        statusesToGiveBackNote('Order', 2),
      ),
    [
      ['forge.draft.notGiven', 'forge.draft.givesBackOnceIn'],
      ['forge.draft.unanswered', 'forge.draft.givesBackOnceIn'],
      ['forge.draft.notGiven', 'forge.draft.givesBack'],
      ['forge.draft.retryGivesBack'],
    ],
  ],
  [
    'what a call or a job did not say',
    () => [
      new BulkJobLostError('750000000000001AAA', 'still running').message,
      ...linesOf(
        ...pastMuteNotes([
          { objectApiName: 'Case', jobId: '750000000000001AAA' } as never,
          { objectApiName: 'Case', jobId: '' } as never,
        ]),
        lookupsToFillInNote('Contact', 2),
        {
          samples: [recordTypeReadSample({ recordType: 'Partner', leftOut: ['Tier__c'] } as never)],
        },
      ),
      ...refusedUnread(),
    ],
    [
      ['forge.call.jobLost'],
      ['forge.call.jobPastTheMute'],
      ['forge.call.jobWithNoId'],
      ['forge.lookup.retryFillsIn'],
      ['forge.picklistLeftOut'],
      ['forge.heldRecordsUnread'],
      ['forge.heldRecordsUnreadNotGiven'],
    ],
  ],
  [
    'calls a limit refused',
    () =>
      linesOf(
        ...limitNotes({ ...SMALLER, automation: 'Contact_Trigger', event: 'before insert' }),
        ...limitNotes({ alone: 2, keptWhole: 127, wholeAlone: true }),
        ...limitNotes({ notSplit: 129 }),
        ...limitNotes({ notSplit: 129, extraCalls: 0 }, 0),
      ),
    [
      ['forge.limit.smaller'],
      ['forge.limit.refusedAlone'],
      ['forge.limit.more'],
      ['forge.limit.spent'],
      ['forge.limit.hit'],
      ['forge.limit.none'],
    ],
  ],
];

/** What a clone's own functions name a line by, and the key the panel says each by. */
const TITLED: ReadonlyArray<
  readonly [
    what: string,
    titles: () => string[] | Promise<string[]>,
    keys: readonly (string | undefined)[],
  ]
> = [
  [
    'rows the platform writes itself',
    () => [
      leftToThePlatformSummary(1, { rows }),
      leftToThePlatformSummary(2, { rows, through: 'FeedItemId' }),
      leftToThePlatformSummary(3, { rows, untied: 'target' }),
      leftToThePlatformSummary(3, { rows, untied: 'address' }),
      leftToThePlatformSummary(4, { rows: { ...rows, empty: true } }),
      leftToThePlatformSummary(5, { rows: { noun: 'email relation', from: 'it' } }),
    ],
    [
      'title.records.of',
      'title.records.lookupAt',
      'title.records.noMatch',
      'title.records.noAddress',
      'title.records.empty',
      'title.records.every',
    ],
  ],
  [
    'records left out, or archived',
    async () =>
      titlesOf(
        await underAParent(3),
        await underAParent(new Error('no')),
        await underItself(1, true),
        await underItself(new Error('no'), true),
        // More accounts than it asks the source about, one count for so many.
        await underItself(
          1,
          true,
          Array.from({ length: 20_000 }, (_, n) => `001${String(n).padStart(12, '0')}AAA`),
        ),
        ...archivedNotes(false),
      ),
    [
      'title.leftOut.counted',
      'title.leftOut.notCounted',
      'title.leftOut.under',
      'title.leftOut.underNotCounted',
      'title.leftOut.atLeastUnder',
      'title.archived',
    ],
  ],
  [
    'the rows a filter left out, and those not read under all they go with',
    async () =>
      titlesOf(
        ...(await byItsFilter(3)),
        ...(await byItsFilter(new Error('no'))),
        ...(await notReadUnder(2)),
        ...(await notReadUnder(new Error('no'))),
      ).flatMap((title) =>
        title.includes(': 2 ') ? [title, title.replace(': 2 ', ': at least 2 ')] : [title],
      ),
    [
      'title.byFilter.counted',
      'title.byFilter.atLeast',
      'title.byFilter.notCounted',
      'title.notUnder.counted',
      'title.notUnder.atLeast',
      'title.notUnder.notCounted',
    ],
  ],
  [
    'the calls of a write, and the rows of a job sent once more by REST',
    () =>
      ['not written', 'may have been written'].flatMap((what) =>
        [
          'Case batch 1/3 (Bulk API job)',
          'Case batch 1/3, by REST',
          'Case batch 1/3',
          'Case, sent again',
        ].map((call) => `${call}: 2 records ${what}`),
      ),
    ['notWritten', 'mayBeWritten'].flatMap((what) =>
      ['inJob', 'byRest', 'inCall', 'sentAgain'].map((how) => `title.${what}.${how}`),
    ),
  ],
  [
    'the latest versions of the files',
    () => ['(latest versions of the files)'],
    ['title.filesLatest'],
  ],
  [
    'the records its graph stopped before',
    async () => titlesOf(...(await everyPastTheGraph())),
    [
      'title.pastTheGraph.counted',
      'title.pastTheGraph.counted',
      'title.pastTheGraph.counted',
      'title.pastTheGraph.counted',
      'title.pastTheGraph.notCounted',
      'title.pastTheGraph.notCounted',
      'title.pastTheGraph.notCounted',
      'title.pastTheGraph.notCounted',
      'title.pastTheGraph.counted',
      'title.pastTheGraph.atLeast',
      'title.pastTheGraph.atLeast',
    ],
  ],
  [
    'rows a run taken up no longer reads, and those the history names none of',
    async () => titlesOf(...(await rowsStillThere())),
    ['title.due.noLongerRead', 'title.due.notNamed'],
  ],
  [
    'a job, a journal, the files and the values of a record type',
    () =>
      titlesOf(
        ...pastMuteNotes([
          { objectApiName: 'Case', jobId: '750000000000001AAA' } as never,
          { objectApiName: 'Case', jobId: '' } as never,
        ]),
        journalRefusedNote(new ForgeJournalRefusedError('ENOSPC')),
        filesRunError('gone'),
        {
          samples: [
            recordTypeReadSample({ recordType: 'Partner', leftOut: ['Tier__c'] } as never),
            recordTypeReadSample({ recordType: 'Partner', error: 'gone' } as never),
          ],
        },
      ),
    [
      'title.job',
      'title.jobNoId',
      'title.runStopped',
      'title.files',
      'title.picklistsNotGiven',
      'title.picklistsUnread',
    ],
  ],
  [
    'lookups and drafts a retry finds, and the name of one record, as it came',
    () =>
      titlesOf(
        lookupsToFillInNote('Contact', 2),
        statusesToGiveBackNote('Order', 1),
        draftsLeftByAStop('Contract', 1, [{ id: '800000000000001AAA', status: 'Activated' }]),
      ),
    ['title.lookupsEmpty', 'title.leftDrafts', undefined],
  ],
  [
    'lookups a dropped connection left unset',
    () => {
      const owed = new LookupsOwed();
      for (let n = 0; n <= RECORDS_NAMED; n++) {
        owed.add('Contact', { Id: `003${String(n).padStart(12, '0')}AAA`, ReportsToId: null });
      }
      owed.add('Account', { Id: ACCOUNT_ID, Key__c: null });
      const names = owed.list().map((one) => ({ of: one.objectApiName, on: recordsOwing(one) }));
      return [
        ...names.map(({ of, on }) => `${of} ${on}: Key__c not set`),
        ...names.map(({ on }) => `${on}: Key__c`),
      ];
    },
    ['title.lookupNotSetOnMore', 'title.lookupNotSet', 'title.lookupOnMore', undefined],
  ],
  [
    'calls a limit refused',
    () =>
      titlesOf(
        ...limitNotes(SMALLER),
        ...limitNotes({ ...SMALLER, op: 'update' }),
        ...limitNotes({ notSplit: 129 }),
        ...limitNotes({ notSplit: 129, op: 'update' }),
      ),
    [
      'title.sentSmaller',
      'title.updatesSentSmaller',
      'title.refusedForLimit',
      'title.updatesRefusedForLimit',
    ],
  ],
];

const keysOf = (words: readonly SyncNoteWords[] | undefined): string[] | undefined =>
  words?.map(({ key }) => key.replace(/^runNotes\./, ''));

describe('what a run writes on a results page, as the panel is told it', () => {
  /** Every source that writes a sentence, the pieces of a text joined as they are said, comments aside. */
  let written = '';
  beforeAll(() => {
    written = WRITERS.flatMap((dir) =>
      readdirSync(path.join(SRC, dir), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.ts') && !/\.(?:test|fixtures?)\.ts$/.test(file))
        .map((file) => readFileSync(path.join(SRC, dir, file), 'utf8')),
    )
      .join('\n')
      .replace(/^\s*(?:\*|\/\*|\/\/).*\n/gm, '')
      .replace(/(['"`])\s*\+\s*(?:\/\/[^\n]*\n\s*)*(['"`])/g, '')
      .replace(/\\(['"`])/g, '$1');
  });

  /** The first part of `text` no source writes, taken as pieces of a telling length at least. */
  const unwritten = (text: string): string | undefined => {
    if (written.includes(text)) return undefined;
    let at = 0;
    while (at < text.length) {
      let least = 0;
      let most = text.length - at;
      while (least < most) {
        const middle = (least + most + 1) >> 1;
        if (written.includes(text.slice(at, at + middle))) least = middle;
        else most = middle - 1;
      }
      if (least < TELLING && at + least < text.length) return text.slice(at);
      at += least;
    }
    return undefined;
  };

  it('is written word for word in the sources of the run', () => {
    const parts = [...runNoteWordings(), ...runTitleWordings()].flatMap((said) =>
      said.split(/\{\{[^}]*\}\}|\[[^\]]*\]/),
    );
    const lost = [...new Set(parts)]
      .filter((part) => part.trim().length >= TELLING && !JOINED.includes(part))
      .filter((part) => unwritten(part) !== undefined);
    expect(lost).toEqual([]);
  });

  it.each(SAID)('says: %s', (said, keys) => {
    expect(keysOf(runNoteWords(said)?.words)).toEqual(keys);
  });

  it.each(CLONED)('says every line of a clone on %s', async (_, lines, keys) => {
    expect((await lines()).map((line) => keysOf(runNoteWords(line)?.words))).toEqual(keys);
  });

  it.each(TITLED)('says what a line is about, for %s', async (_, titles, keys) => {
    expect((await titles()).map((title) => runTitleWords(title)?.key)).toEqual(
      keys.map((key) => key && `runNotes.${key}`),
    );
  });

  it('holds apart what the target said before, and the fields the refusal names after', () => {
    const refusal = 'DUPLICATE_VALUE: duplicate value found on record 001000000000001AAA.';
    expect(runNoteWords(`${refusal} ${fictionalNumberNote(['Phone'], 'other')} [Phone]`)).toEqual({
      before: `${refusal} `,
      words: [{ key: 'runNotes.row.numberOther', params: { fields: 'Phone' } }],
      after: ' [Phone]',
    });
  });
});
