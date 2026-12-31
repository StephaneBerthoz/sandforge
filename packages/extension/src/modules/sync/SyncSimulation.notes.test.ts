import { describe, it, expect } from 'vitest';
import {
  syncNoteKeys,
  syncNoteWords,
  type CurrencyReplaced,
  type SyncNoteWords,
  type SyncObjectConfig,
  type SyncLookupsFromEarlierRunsKept,
} from '@sandforge/shared';
import { COPIES_FOR_INVITEES, SERIES } from '../../core/common/calendarRows.js';
import { emailRelationUntied } from '../../core/common/emailRelations.js';
import { smallerCallsNote, type SmallerCalls } from '../../core/common/governorLimit.js';
import {
  leftToThePlatformNote,
  rolesMadeAlikeWords,
  type LeftToThePlatform,
} from '../../core/common/platformRecords.js';
import { describeCurrencyReplaced } from '../../core/common/recordCurrencies.js';
import { standardAmountsUnreadNotes } from '../../core/common/standardPriceAmounts.js';
import { describeSettledPrices } from '../forge/stages/PriceCurrencies.js';
import { RequiredLists } from '../forge/stages/requiredLists.js';
import { deletionsKeptWords, type NotCarriedBecause } from './deletionsKept.js';
import {
  directRelationsNotes,
  directRelationsUnreadNote,
  type DirectRelation,
} from './directRelations.js';
import type { EarlierRuns } from './earlierRunOpen.js';
import { goneAlongUnreadWords, wentAlongWords, wouldGoAlongWords } from './goneAlong.js';
import { hangingWords } from './hangingUnder.js';
import { EarlierCopies, copiesHoldingValues } from './linkedToCopies.js';
import { owedLookupsLines } from './owedLookups.js';
import {
  ACCOUNT_REFUSED,
  NO_ACCOUNT,
  deletedWithTheirAccount,
  notLookedUp,
  personContactsNotes,
} from './personContacts.js';
import {
  mayNotComeBackAloneWords,
  mayNotComeBackWords,
  relationsMadeAgainWords,
} from './deletionTies.js';
import { parentsNotAskedNotes } from './matchKeyParents.js';
import { deletionKeyOf, deletionNotes, deletionsUnreadWords } from './SyncDelta.js';
import { RUN_NOTES } from './runNotes.js';
import { FILE_NOTES, SYNC_FILE_MAP_MAX } from './SyncFiles.js';
import { createdUnkeptWords } from './SyncRunCreations.js';
import {
  changeOnlyRulesNote,
  rolesLinkedNote,
  sentAgainWithoutLookups,
} from './SyncOrchestrator.js';
import { emailRelationNotes } from './syncEmailRelations.js';
import { linkFeedPosts } from './syncFeedPosts.js';
import { tasksLinkedNote } from './syncEmailTasks.js';
import { emailsTiedLateNote } from './syncLateTies.js';
import { linesPricedApart } from './syncLineCurrencies.js';
import {
  matchKeyNotReadMessage,
  matchKeyRefusedReadMessage,
  matchKeySimulatedRefusals,
} from './syncMatchKeys.js';
import { pricesLinkedNotes } from './pricesHeld.js';
import { STANDARD_PRICEBOOK_MATCHED_NOTE, pricesHeldWithTheirsNote } from './syncPrices.js';
import type { SyncRecordTypes } from './syncRecordTypes.js';
import { SyncRunLinks, prepareSyncRows } from './syncRowPreparation.js';
import {
  refusedOnTheirFields,
  refusedOnUniqueValues,
  repeatedKeysOf,
  simulateObjectOutcome,
  type SimulatedRecord,
} from './SyncSimulation.js';
import { targetRefusalMessage, targetWriteFieldsOf } from './targetWriteFields.js';
import { valuesNotListed } from './valuesNotListed.js';

/** Every key a note met so far was told by. */
const told = new Set<string>();

function keep(words: readonly SyncNoteWords[]): void {
  for (const { key, params } of words) {
    told.add(key);
    for (const value of Object.values(params)) {
      if (typeof value === 'object') keep(value);
    }
  }
}

/** What each note is told by, which the panel says in its language; fails on a note it would show in English. */
function wordsOf(...notes: Array<string | undefined>): SyncNoteWords[] {
  expect(notes.length).toBeGreaterThan(0);
  return notes.flatMap((note) => {
    expect(note, 'a note was written').toBeTruthy();
    const words = syncNoteWords(note as string);
    expect(words, note).toBeDefined();
    keep(words as SyncNoteWords[]);
    return words as SyncNoteWords[];
  });
}

const keysOf = (...notes: Array<string | undefined>): string[] =>
  wordsOf(...notes).map(({ key }) => key.replace('syncNotes.', ''));

function objectConfig(overrides?: Partial<SyncObjectConfig>): SyncObjectConfig {
  return {
    objectApiName: 'Account',
    operation: 'insert',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...overrides,
  };
}

/** Fake ids: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/*
 * The panel tells a note by its words. Each test hands it what the module that
 * writes the note says, so that words changed there and not in the table the
 * panel reads are seen here, and not in a panel gone back to English.
 */
describe('the notes of a simulation and of a run, as the panel tells them', () => {
  it('knows an object the target takes no record of', () => {
    expect(
      keysOf(
        targetRefusalMessage('Case', 'notInTarget'),
        targetRefusalMessage('Case', 'notCreateable'),
        targetRefusalMessage('Case', 'notUpdateable'),
        targetRefusalMessage('Case', 'unread'),
        targetRefusalMessage('Case', 'unread', 'ETIMEDOUT; try again'),
        targetRefusalMessage('Case', 'noFieldToSet'),
        targetRefusalMessage('Case', 'notAKey', 'Ext__c'),
        targetRefusalMessage('Case', 'notAMatchKey', 'Subject'),
      ),
    ).toEqual([
      'notInTarget',
      'notCreateable',
      'notUpdateable',
      'notDescribed',
      'notDescribed',
      'noFieldToSet',
      'notAKey',
      'notAMatchKey',
    ]);
  });

  it('knows a key of fields the target could not be read for, or refused', () => {
    const email = [{ name: 'Email', kind: 'text' as const }];
    expect(
      wordsOf(
        matchKeyNotReadMessage('Contact', ['FirstName', 'LastName']),
        matchKeyRefusedReadMessage('Contact', email, new Error('Your query was too long.')),
        matchKeyRefusedReadMessage('Contact', email, 'QUERY_TIMEOUT', new Set(['email'])),
      ),
    ).toMatchObject([
      { params: { object: 'Contact', fields: 'FirstName, LastName' } },
      { params: { object: 'Contact', fields: 'Email', why: 'Your query was too long.' } },
      { key: 'syncNotes.matchKeyNotIndexed' },
      { params: { why: 'QUERY_TIMEOUT' } },
      { key: 'syncNotes.matchKeyIndexed', params: { field: 'Email' } },
    ]);
    const refused = (code: 'MATCH_KEY_AMBIGUOUS' | 'MATCH_KEY_REPEATED' | 'MATCH_KEY_EMPTY') => ({
      refused: code,
      message: '',
    });
    expect(
      keysOf(
        ...matchKeySimulatedRefusals(
          'Contact',
          email,
          [
            refused('MATCH_KEY_AMBIGUOUS'),
            refused('MATCH_KEY_REPEATED'),
            refused('MATCH_KEY_EMPTY'),
            { notFound: true },
          ],
          'update',
        ).notes,
      ),
    ).toEqual(['matchKeyAmbiguous', 'matchKeyRepeated', 'matchKeyEmpty', 'matchKeyNotFound']);
    // Of accounts, the kind that holds no value of the key, then the key that finds it.
    const keyless = (keylessKind: 'person' | 'business') => ({
      ...refused('MATCH_KEY_EMPTY'),
      keylessKind,
    });
    expect(
      wordsOf(
        ...matchKeySimulatedRefusals(
          'Account',
          [{ name: 'Name', kind: 'text' }],
          [keyless('person'), keyless('person'), keyless('business')],
          'upsert',
        ).notes,
      ),
    ).toMatchObject([
      { key: 'syncNotes.matchKeyEmptyPerson', params: { count: 2, fields: 'Name' } },
      { key: 'errors.matchKeyEmpty.person.action' },
      { key: 'syncNotes.matchKeyEmptyBusiness', params: { count: 1, fields: 'Name' } },
      { key: 'errors.matchKeyEmpty.business.action' },
    ]);
    const parent = {
      refused: 'MATCH_KEY_PARENT_NOT_FOUND' as const,
      message: '',
      field: 'AccountId',
    };
    expect(
      wordsOf(
        ...matchKeySimulatedRefusals(
          'Contact',
          [{ name: 'AccountId', kind: 'reference' }, ...email],
          [parent, parent],
          'upsert',
        ).notes,
      ),
    ).toEqual([
      expect.objectContaining({
        key: 'syncNotes.matchKeyParentNotFound',
        params: expect.objectContaining({ count: 2, field: 'AccountId' }),
      }),
    ]);
    expect(
      wordsOf(
        ...matchKeySimulatedRefusals(
          'Account',
          [{ name: 'ParentId', kind: 'reference' }],
          [{ ...parent, field: 'ParentId', ofItself: true }],
          'upsert',
        ).notes,
        ...parentsNotAskedNotes([{ name: 'AccountId', kind: 'reference' }, ...email], {
          parentsNotAsked: [
            { field: 'AccountId', rows: 3, why: 'QUERY_TIMEOUT: too long (120 s)' },
          ],
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        key: 'syncNotes.matchKeyOwnParentNotFound',
        params: expect.objectContaining({ count: 1, field: 'ParentId', object: 'Account' }),
      }),
      expect.objectContaining({
        key: 'syncNotes.matchKeyParentNotAsked',
        params: expect.objectContaining({
          count: 3,
          fields: 'AccountId, Email',
          field: 'AccountId',
          why: 'QUERY_TIMEOUT: too long (120 s)',
        }),
      }),
    ]);
  });

  it('knows what the target refuses by the key the write matches on', () => {
    const outcomeOf = (
      operation: SyncObjectConfig['operation'],
      simulated: SimulatedRecord[],
      externalIdField?: string,
    ): string[] =>
      simulateObjectOutcome({
        objectConfig: objectConfig({ operation, ...(externalIdField ? { externalIdField } : {}) }),
        read: simulated.length,
        records: simulated.map(() => ({ Name: 'Acme' })),
        leftOut: [],
        inTarget: new Map(),
        simulated,
        conflicts: [],
        unsettled: [],
        matchField: 'Id',
        writable: null,
      }).notes;
    expect(
      keysOf(
        ...outcomeOf('upsert', ['noKey', 'ambiguous', 'ambiguous'], 'Ext_Id__c'),
        ...outcomeOf('upsert', ['notInTarget']),
        ...outcomeOf('update', ['noKey', 'notInTarget']),
        ...outcomeOf('delete', ['notInTarget', 'notSent']),
      ),
    ).toEqual([
      'emptyUpsertKey',
      'upsertKeyAmbiguous',
      'idNotHeld',
      'noIdToUpdate',
      'idNotHeld',
      'idNotHeld',
      'noIdToDelete',
    ]);
    const created: SimulatedRecord[] = ['insert', 'insert', 'insert'];
    expect(
      keysOf(
        ...repeatedKeysOf('Email', ['a', 'a', null], created, { callOf: () => 0, job: false })
          .notes,
        ...repeatedKeysOf('Email', ['a', 'b', 'a'], created, { callOf: (at) => at, job: false })
          .notes,
        ...repeatedKeysOf('Email', ['a', 'b', 'a'], created, { callOf: (at) => at, job: true })
          .notes,
      ),
    ).toEqual(['repeatedInCall', 'repeatedInEarlierCall', 'repeatedInBatch']);
  });

  it('knows the records left to the platform, and those tied to its own', () => {
    const why = (noun: string, from?: string, through?: string): LeftToThePlatform => ({
      rows: { noun, ...(from ? { from } : {}) },
      ...(through ? { through } : {}),
    });
    expect(
      wordsOf(
        leftToThePlatformNote(1, why('tracked change')),
        leftToThePlatformNote(4, why('tracked change')),
        leftToThePlatformNote(2, why('what relation', "the task's WhatId")),
        leftToThePlatformNote(2, why('what relation', "the event's WhatId")),
        leftToThePlatformNote(3, why('email relation', "the email's addresses")),
        leftToThePlatformNote(2, why('tracked change', undefined, 'FeedItemId')),
        leftToThePlatformNote(2, { rows: SERIES['Event'][0], through: 'EventId' }),
        leftToThePlatformNote(1, { rows: COPIES_FOR_INVITEES, through: 'EventId' }),
        leftToThePlatformNote(2, { rows: COPIES_FOR_INVITEES }),
        leftToThePlatformNote(3, { rows: COPIES_FOR_INVITEES, invitesNobody: 'relations' }),
        leftToThePlatformNote(1, { rows: SERIES['Event'][0] }),
        leftToThePlatformNote(4, { rows: SERIES['Task'][0] }),
        rolesLinkedNote(3),
        tasksLinkedNote(4),
        emailsTiedLateNote(2),
      ).map(({ key, params }) => [key.replace('syncNotes.', ''), params.count]),
    ).toEqual([
      ['trackedChanges', 1],
      ['trackedChanges', 4],
      ['taskRelations', 2],
      ['eventRelations', 2],
      ['emailRelations', 3],
      ['underTrackedChanges', 2],
      ['underSeries', 2],
      ['underEventCopies', 1],
      ['eventCopies', 2],
      ['eventCopiesOfNobody', 3],
      ['seriesOfEvents', 1],
      ['seriesOfTasks', 4],
      ['rolesLinked', 3],
      ['tasksLinked', 4],
      ['emailsTiedLate', 2],
    ]);
    expect(
      wordsOf(
        leftToThePlatformNote(1, emailRelationUntied('target')),
        leftToThePlatformNote(3, emailRelationUntied('address')),
        leftToThePlatformNote(1, { ...emailRelationUntied('address'), again: 'full' }),
      ),
    ).toEqual([
      { key: 'syncNotes.emailRelationsNoMatch', params: { count: 1 } },
      { key: 'syncNotes.emailRelationsNoAddress', params: { count: 3 } },
      { key: 'syncNotes.emailRelationsNoAddressDelta', params: { count: 1 } },
    ]);

    const fields = ['IsActive', 'Roles'];
    const rows = [{ at: 0, payload: { IsActive: false, Roles: 'Buyer' } }];
    const relationOf = (relation: DirectRelation, given = rows): string[] =>
      directRelationsNotes(given, new Map([[0, relation]]), fields);
    expect(
      [
        relationOf({ ofItsContact: true }),
        relationOf({ ofItsContact: true }, [{ at: 0, payload: {} }] as unknown as typeof rows),
        relationOf({ ofItsContact: false }),
        relationOf({ ofItsContact: false, held: {} }),
        relationOf({ ofItsContact: false, held: { Roles: 'Other', IsActive: null } }),
        relationOf({ ofItsContact: false, held: { Roles: 'Other', IsActive: false } }),
        relationOf({ ofItsContact: false, held: { Roles: 'Buyer', IsActive: false } }),
        [directRelationsUnreadNote('INSUFFICIENT_ACCESS')],
      ].map((notes) => keysOf(...notes)),
    ).toEqual([
      ['relationsMade', 'relationsGivenLacking'],
      ['relationsMade'],
      ['relationsHeld', 'relationsGivenOrKept'],
      ['relationsHeld', 'relationsGiven'],
      ['relationsHeld', 'relationsGiven', 'relationsKept'],
      ['relationsHeld', 'relationsKept'],
      ['relationsHeld'],
      ['relationsUnread'],
    ]);
  });

  it('knows the prices the target holds already, one or several, and those it would not say', () => {
    expect(
      [pricesLinkedNotes(1), pricesLinkedNotes(3), pricesLinkedNotes(0, 'INSUFFICIENT_ACCESS')].map(
        (notes) => keysOf(...notes),
      ),
    ).toEqual([['pricesLinked'], ['pricesLinked'], ['pricesUnread']]);
    expect(pricesLinkedNotes(0)).toEqual([]);
    expect(wordsOf(...standardAmountsUnreadNotes('INSUFFICIENT_ACCESS'))).toEqual([
      { key: 'runResults.prices.standardUnread', params: { why: 'INSUFFICIENT_ACCESS' } },
    ]);
  });

  it('knows the contacts of person accounts, one or several', async () => {
    for (const count of [1, 2]) {
      expect(
        keysOf(
          ...personContactsNotes(
            { operation: 'insert' },
            { records: 3, given: count, kept: count },
            ['PersonEmail', 'PersonTitle'],
          ),
          ...personContactsNotes({ operation: 'delete' }, { records: count, given: 0 }, []),
          NO_ACCOUNT.say(count),
          ACCOUNT_REFUSED.say(count),
          notLookedUp('QUERY_TIMEOUT; try again').say(count),
          ACCOUNT_REFUSED.named?.say(count, 'Case', 'ContactId'),
          notLookedUp('QUERY_TIMEOUT').named?.say(count, 'Case', 'ContactId'),
        ),
      ).toEqual([
        'personContacts',
        'personAccountsGiven',
        'sync.written.personContactsKept',
        'sync.written.personContactsLeft',
        'heldPersonAccountMissing',
        'heldPersonAccountRefused',
        'heldPersonContactUnread',
        'heldNamesPersonRefused',
        'heldNamesPersonUnread',
      ]);
    }
    const contact = fakeId('003', 1);
    const { note } = await deletedWithTheirAccount([contact], async () => [{ Id: contact }]);
    expect(keysOf(note)).toEqual(['deletionsOfPersonContacts']);
  });

  it('knows the records the run holds back, one or several', () => {
    const [business, retired] = [fakeId('012', 1), fakeId('012', 2)];
    const [ownBusiness, closed, inactive] = [
      fakeId('012', 11),
      fakeId('012', 12),
      fakeId('012', 13),
    ];
    const infoOf = (developerName: string, recordTypeId: string, more: object = {}) => ({
      active: true,
      available: true,
      defaultRecordTypeMapping: false,
      developerName,
      master: false,
      name: developerName,
      recordTypeId,
      ...more,
    });
    const target = targetWriteFieldsOf({
      name: 'Account',
      fields: [
        { name: 'Name', createable: true, type: 'string' },
        { name: 'Ext__c', createable: true, type: 'string', externalId: true, idLookup: true },
        { name: 'ParentId', createable: true, type: 'reference' },
        { name: 'RecordTypeId', createable: true, type: 'reference' },
      ],
      recordTypeInfos: [
        infoOf('Business', ownBusiness),
        infoOf('Closed', closed, { available: false }),
        infoOf('Inactive', inactive, { available: false, active: false }),
      ],
    });
    const typeOf = (id: string, developerName: string, namespacePrefix: string | null = null) => ({
      id,
      name: developerName,
      developerName,
      namespacePrefix,
      sobjectType: 'Account',
    });
    const heldOf = (
      row: Record<string, unknown>,
      count: number,
      recordTypes?: SyncRecordTypes,
      config: Partial<SyncObjectConfig> = {},
    ): string[] => {
      const links = new SyncRunLinks();
      links.noteRefused(fakeId('001', 90), 'Account');
      const rows = Array.from({ length: count }, (_, n) => ({ Id: fakeId('001', n + 1), ...row }));
      return prepareSyncRows({
        config: objectConfig(config),
        records: rows,
        target,
        run: { links, sources: rows, ...(recordTypes ? { recordTypes } : {}) },
      }).notes;
    };
    const mapped = (sourceId: string, targetId: string): SyncRecordTypes => ({
      mappings: [{ sourceId, targetId, developerName: 'Business' }],
      source: [typeOf(sourceId, 'Business')],
      personTypes: new Set(),
    });
    const lacking = (over: Partial<SyncRecordTypes> = {}): SyncRecordTypes => ({
      mappings: [],
      source: [typeOf(retired, 'Retired')],
      personTypes: new Set(),
      ...over,
    });
    for (const count of [1, 2]) {
      expect(
        keysOf(
          ...heldOf({ Ext__c: null }, count, undefined, {
            operation: 'upsert',
            externalIdField: 'Ext__c',
          }),
          ...heldOf({ ParentId: fakeId('001', 90) }, count),
          ...heldOf({ RecordTypeId: retired }, count, lacking()),
          ...heldOf({ RecordTypeId: retired }, count, lacking({ source: [] })),
          ...heldOf(
            { RecordTypeId: retired },
            count,
            lacking({
              source: [typeOf(retired, 'Retired', 'pkg')],
              target: [typeOf(ownBusiness, 'Retired')],
            }),
          ),
          ...heldOf({ RecordTypeId: business }, count, mapped(business, closed)),
          ...heldOf({ RecordTypeId: business }, count, mapped(business, inactive)),
        ),
      ).toEqual([
        'heldEmptyKey',
        'heldParentRefused',
        'heldRecordTypeMissing',
        'heldRecordTypeInactiveInSource',
        'heldRecordTypeMissing',
        'recordTypeNamesake',
        'heldRecordTypeClosed',
        'heldRecordTypeInactive',
      ]);
    }
  });

  it('knows the records the target refuses for a field, or takes without a lookup', () => {
    const field = (name: string, more: object = {}) => ({
      name,
      queryable: true,
      createable: true,
      isReference: false,
      ...more,
    });
    expect(
      keysOf(
        ...refusedOnTheirFields(
          'Contact',
          [
            {
              payload: { LastName: null, Title: 'x'.repeat(11), Score__c: 1000 },
              source: {},
              creates: true,
            },
          ],
          [
            field('LastName', { type: 'string', required: true, nillable: false }),
            field('Title', { type: 'string', length: 10 }),
            field('Score__c', { type: 'double', precision: 3, scale: 0 }),
          ],
        ).notes,
      ).sort(),
    ).toEqual(['numberTooLarge', 'requiredEmpty', 'textTooLong']);

    const target = targetWriteFieldsOf({
      name: 'PricebookEntry',
      fields: [
        { name: 'Product2Id', createable: true, type: 'reference', nillable: false },
        { name: 'OwnerId', createable: true, type: 'reference', nillable: true },
      ],
    });
    expect(
      wordsOf(
        ...sentAgainWithoutLookups(
          new Map([
            [0, ['OwnerId']],
            [1, ['OwnerId', 'ReportsToId']],
            [2, ['Product2Id']],
          ]),
          ['insert', 'insert', 'insert'],
          target,
        ).notes,
      ),
    ).toMatchObject([
      {
        key: 'syncNotes.withoutLookups',
        params: { count: 2, fields: 'OwnerId (2), ReportsToId (1)' },
      },
      {
        key: 'syncNotes.refusedWithoutLookups',
        params: { count: 1, fields: 'Product2Id' },
      },
    ]);
  });

  it('knows a value the lists of the target do not hold, left out or replaced', async () => {
    const list = (name: string, nillable: boolean) => ({
      name,
      type: 'picklist',
      createable: true,
      nillable,
      restrictedPicklist: true,
      picklistValues: ['Low'],
    });
    const { notes } = await valuesNotListed(
      'Visit__c',
      [{ payload: { Tier__c: 'Gold', Kind__c: 'Odd' }, source: {}, creates: true }],
      targetWriteFieldsOf({
        name: 'Visit__c',
        fields: [list('Tier__c', true), list('Kind__c', false)],
      }),
      new RequiredLists(),
    );
    expect(wordsOf(...notes)).toMatchObject([
      { key: 'syncNotes.notListed', params: { count: 1, field: 'Tier__c' } },
      { key: 'syncNotes.notListedFirst', params: { count: 1, field: 'Kind__c', value: 'Low' } },
    ]);

    const typed = await valuesNotListed(
      'Visit__c',
      [1, 2, 3].map((n) => ({
        payload: { Kind__c: n === 3 ? 'Even' : 'Odd', RecordTypeId: `type ${n % 2}` },
        source: {},
        creates: true,
      })),
      targetWriteFieldsOf({ name: 'Visit__c', fields: [list('Kind__c', false)] }),
      new RequiredLists({
        recordTypePicklists: async (_object, type) =>
          new Map([['Kind__c', { values: type === 'type 1' ? ['Low'] : [], defaultValue: null }]]),
      }),
    );
    expect(wordsOf(...typed.notes)).toMatchObject([
      {
        key: 'syncNotes.notListedFirstOfType',
        params: { count: 2, field: 'Kind__c', value: 'Low' },
      },
      { key: 'syncNotes.notListedRefused', params: { count: 1, field: 'Kind__c' } },
    ]);
  });

  it('knows a value the target keeps unique, whoever holds it', () => {
    const held = new Map([
      ['twice', 2],
      ['once', 1],
      ['+33 6 39 98 00 01', 1],
    ]);
    const notesOf = (values: string[], own = false): string[] =>
      refusedOnUniqueValues(
        values.map((Key__c) => ({ Key__c })),
        new Map([['Key__c', held]]),
        () => new Set(own ? ['Key__c'] : []),
      ).notes;
    expect(
      [
        notesOf(['once']),
        notesOf(['+33 6 39 98 00 01']),
        notesOf(['once'], true),
        notesOf(['twice', 'new', 'new']),
      ].map((notes) => keysOf(...notes)),
    ).toEqual([
      ['linkedToExisting'],
      ['linkedToExisting', 'onAFictionalNumber'],
      ['uniqueValueOfTheRun'],
      ['uniqueValueHeld'],
    ]);
    expect(wordsOf(...notesOf(['twice', 'new', 'new']))[0].params.holders).toEqual([
      { key: 'syncNotes.heldBySeveral', params: { number: '1' } },
      { key: 'syncNotes.heldByAnEarlier', params: { number: '1' } },
    ]);
    expect(wordsOf(changeOnlyRulesNote(['No reopen', 'Owner kept']))).toMatchObject([
      { key: 'syncNotes.rulesOnChange', params: { names: 'No reopen, Owner kept' } },
    ]);
  });

  it('knows a price or a row written in another currency', () => {
    const settled = { from: 'GBP', to: 'USD', prices: 2 };
    expect(
      keysOf(
        STANDARD_PRICEBOOK_MATCHED_NOTE,
        ...describeSettledPrices([
          { ...settled, how: 'replaced', forLines: false },
          { ...settled, how: 'converted', forLines: false },
          { ...settled, how: 'replaced', forLines: true },
          { ...settled, how: 'converted', forLines: true },
          { ...settled, how: 'none', forLines: true },
        ]).map((note) => `${note}.`),
        pricesHeldWithTheirsNote('PricebookEntry', 1),
        pricesHeldWithTheirsNote('PricebookEntry', 2),
        ...[1, 2].flatMap((count) =>
          linesPricedApart(
            'OpportunityLineItem',
            Array.from({ length: count }, () => ({ OpportunityId: 'o', PricebookEntryId: 'p' })),
            (id) => (id === 'o' ? 'USD' : 'GBP'),
          ),
        ),
      ),
    ).toEqual([
      'sync.standardPricebookMatched',
      'pricesReplaced',
      'pricesConverted',
      'linePricesReplaced',
      'linePricesConverted',
      'linePricesNone',
      'pricesHeldWithTheirs',
      'pricesHeldWithTheirs',
      'linesPricedApart',
      'linesPricedApart',
    ]);

    const replaced = (over: Partial<CurrencyReplaced>): string =>
      `${describeCurrencyReplaced({
        objectApiName: 'Opportunity',
        from: 'GBP',
        to: 'USD',
        chosenBy: 'corporate',
        rows: 4,
        fields: ['Amount', 'Discount__c'],
        ...over,
      })}.`;
    const said = wordsOf(
      replaced({ chosenBy: 'decision', notConverted: true }),
      replaced({ chosenBy: 'record-type-default', fields: [] }),
      replaced({}),
      replaced({ chosenBy: 'parent', datedBy: 'CloseDate' }),
      replaced({ chosenBy: 'lines', datedUnconfirmed: 'CloseDate' }),
      replaced({ atTargetRate: true }),
    );
    const partOf = (words: SyncNoteWords, name: string): string[] =>
      (words.params[name] as readonly SyncNoteWords[]).map(({ key }) =>
        key.replace('runResults.currencies.', ''),
      );
    expect(said.map((words) => [partOf(words, 'currency'), partOf(words, 'amounts')])).toEqual([
      [['decision'], ['notConverted']],
      [['recordTypeDefault'], ['noAmount']],
      [['corporate'], ['converted']],
      [['parent'], ['converted', 'dated']],
      [['lines'], ['converted', 'datedUnconfirmed']],
      [['corporate'], ['convertedAtTargetRate']],
    ]);
  });

  it('knows the deletions a run carries, and those it does not', () => {
    const refusedFor = (config: Partial<SyncObjectConfig>): string | undefined => {
      const key = deletionKeyOf(objectConfig(config));
      return 'refused' in key ? key.refused : undefined;
    };
    const upsert = { operation: 'upsert', externalIdField: 'Ext__c' } as const;
    expect(
      keysOf(
        ...deletionNotes(
          {
            ids: [],
            read: 10,
            stillInSource: 1,
            ambiguous: 2,
            noKey: 3,
            unrelated: 4,
            truncated: true,
          },
          'Ext__c',
        ),
        refusedFor({ ...upsert, matchKey: ['Name'] }),
        refusedFor({ operation: 'insert' }),
        refusedFor({ operation: 'delete' }),
        refusedFor({
          ...upsert,
          addOnFields: [
            { fieldApiName: 'Ext__c', value: 'x', overwriteExisting: true },
          ] as unknown as SyncObjectConfig['addOnFields'],
        }),
        refusedFor({ ...upsert, excludedFields: ['Ext__c'] }),
        deletionsUnreadWords(),
        deletionsUnreadWords(new Error('getDeleted: ETIMEDOUT')),
      ),
    ).toEqual([
      'deletionsStillInSource',
      'deletionsAmbiguous',
      'deletionsWithoutKey',
      'deletionsUnrelated',
      'deletionsCut',
      'deletionsMatchedOnFields',
      'deletionsWithoutAKey',
      'deletionsWithoutAKey',
      'deletionsKeyByAddOn',
      'deletionsKeyNotCarried',
      'deletionsNoRecycleBin',
      'deletionsUnread',
    ]);
  });

  it('knows the deletions a run keeps, by why and by what lets them through', () => {
    const itemsOf = (words: SyncNoteWords, name: string): string[] =>
      (words.params[name] as readonly SyncNoteWords[]).map(({ key }) =>
        key.replace('syncNotes.', ''),
      );
    const keptFor = (...why: NotCarriedBecause[]): SyncNoteWords[] =>
      wordsOf(
        deletionsKeptWords(3, 'Account', new Map(why.map((each) => [each, ['Contact', 'Case']]))),
      );
    const [kept, ways, again] = keptFor('refused', 'cut', 'leftOut', 'withoutLookup');
    expect(kept).toMatchObject({ params: { count: 3, object: 'Account' } });
    expect(itemsOf(kept, 'found')).toEqual([
      'keptRefused',
      'keptCut',
      'keptLeftOut',
      'keptWithoutLookup',
    ]);
    expect(itemsOf(ways, 'ways')).toEqual([
      'keptWayRefused',
      'keptWayCut',
      'keptWayLeftOut',
      'keptWayWithoutLookup',
    ]);
    expect(again.key).toBe('syncNotes.deletionsKeptAgain');
    const atMost = keptFor('cutAtMost');
    expect(itemsOf(atMost[0], 'found')).toEqual(['keptCutAtMost']);
    expect(atMost[1]).toEqual({
      key: 'syncNotes.deletionsKeptAtMost',
      params: { names: 'Contact, Case' },
    });
    expect(keptFor('refused', 'cutAtMost').map(({ key }) => key)).toEqual([
      'syncNotes.deletionsKept',
      'syncNotes.deletionsKeptWays',
      'syncNotes.deletionsKeptAtMost',
    ]);

    const [hanging] = wordsOf(
      hangingWords(2, 'Account', [
        { because: 'left', objectApiName: 'Contact', count: 2, filtered: true },
        { because: 'left', objectApiName: 'Case', count: 1 },
        { because: 'kept', objectApiName: 'Asset', count: 4 },
        { because: 'unread', objectApiName: 'Order', count: 0, cause: 'INVALID_TYPE' },
        { because: 'unread', objectApiName: 'Quote', count: 0 },
      ]),
    );
    expect(hanging).toMatchObject({ params: { count: 2, object: 'Account' } });
    expect(itemsOf(hanging, 'found')).toEqual([
      'hangingLeft',
      'hangingLeftByFilter',
      'hangingLeft',
      'hangingLeftByRun',
      'hangingKept',
      'hangingUnread',
      'hangingUnread',
    ]);
    expect(itemsOf(hanging, 'ways')).toEqual([
      'hangingWayLeft',
      'hangingWayWiden',
      'hangingWayLeft',
      'hangingWayKept',
      'hangingWayUnread',
      'hangingWayUnread',
    ]);
  });

  it('knows the lookups earlier runs left owed, by why each is still', () => {
    const reasons: SyncLookupsFromEarlierRunsKept['reason'][] = [
      'parentNotCopied',
      'unread',
      'limit',
      'notInTarget',
      'notSet',
      'notReached',
    ];
    const owed = {
      fields: ['AccountId', 'ReportsToId'],
      set: 2,
      held: 1,
      gone: 1,
      kept: [
        ...reasons.map((reason) => ({ records: 1, reason })),
        { records: 1, reason: 'unread' as const, refusal: 'QUERY_TIMEOUT' },
        { records: 1, reason: 'limit' as const, refusal: 'CANNOT_INSERT: Too many SOQL; 101' },
        { records: 1, reason: 'notInTarget' as const, refusal: 'ENTITY_IS_DELETED' },
        { records: 1, reason: 'notSet' as const, refusal: 'FIELD_CUSTOM_VALIDATION' },
      ],
    };
    const words = wordsOf(...owedLookupsLines(owed, true));
    expect(words.map(({ key }) => key.replace('syncNotes.', ''))).toEqual([
      'owedSet',
      'owedHeld',
      'owedGone',
      ...owed.kept.map(() => 'owedKept'),
    ]);
    expect(
      words.slice(3).map(({ params }) => (params.why as readonly SyncNoteWords[])[0].key),
    ).toEqual(owed.kept.map(({ reason }) => `sync.written.owedWhy.${reason}`));
  });

  it('knows the records linked to the copy an earlier run made, and when that run began', async () => {
    const runAt = '2026-10-14T08:00:00.000Z';
    const copy = fakeId('a01', 1);
    const target = { targetOrgId: 'org-target' };
    const notes = await copiesHoldingValues({
      objectApiName: 'Badge__c',
      rows: [{ Code__c: 'A-1' }, { Code__c: 'B-2' }],
      heldByField: new Map([['Code__c', new Map([['a-1', 1]])]]),
      caseSensitive: new Set(),
      query: async () => [{ Id: copy, Code__c: 'A-1' }],
      earlier: new EarlierCopies({
        target,
        list: async () => [
          { ...target, startedAt: runAt, created: [{ objectApiName: 'Badge__c', ids: [copy] }] },
        ],
      } as unknown as Pick<EarlierRuns, 'list' | 'target'>),
    });
    expect(wordsOf(...notes)).toEqual([
      {
        key: 'syncNotes.linkedToEarlierCopy',
        params: { count: 1, number: '2', time: runAt },
      },
    ]);
  });

  it('knows the relations of emails the target ties already, and why it did not look for them', () => {
    expect(
      wordsOf(
        ...emailRelationNotes({ linked: 1 }),
        ...emailRelationNotes({ linked: 3 }),
        ...emailRelationNotes({ linked: 0, unread: 'QUERY_TIMEOUT: too slow' }),
      ),
    ).toEqual([
      { key: 'syncNotes.emailRelationsLinked', params: { count: 1 } },
      { key: 'syncNotes.emailRelationsLinked', params: { count: 3 } },
      { key: 'syncNotes.emailRelationsUnread', params: { why: 'QUERY_TIMEOUT: too slow' } },
    ]);
  });

  it('knows the posts of a feed linked to those the platform wrote, those it may, and those not looked up', async () => {
    const [post, there] = [fakeId('0D5', 1), fakeId('0D5', 901)];
    const [record, copy] = [fakeId('500', 1), fakeId('500', 901)];
    const row = { Id: post, Type: 'CreateRecordEvent', ParentId: record };
    const ofAnEmail = { ...row, Type: 'EmailMessageEvent' };
    const saidOf = async (
      over: Partial<Parameters<typeof linkFeedPosts>[0]>,
    ): Promise<string[]> => {
      const links = new SyncRunLinks();
      links.noteWritten(record, copy);
      const { said } = await linkFeedPosts({
        config: { operation: 'insert' },
        prepared: preparedOf(row),
        links,
        ...over,
      });
      return emailRelationNotes(said);
    };
    const preparedOf = (sent: Record<string, unknown>) => ({
      records: [sent],
      sourceIds: [post],
      sources: [sent],
      unsettled: [],
    });

    expect(
      wordsOf(
        ...(await saidOf({ query: async () => [{ ...row, Id: there, ParentId: copy }] })),
        ...(await saidOf({ simulated: true })),
        ...(await saidOf({ query: () => Promise.reject(new Error('QUERY_TIMEOUT: too slow')) })),
        ...(await saidOf({
          prepared: preparedOf(ofAnEmail),
          query: async (soql) =>
            / FROM FeedItem /.test(soql) ? [{ ...ofAnEmail, Id: there, ParentId: copy }] : [],
        })),
      ),
    ).toEqual([
      { key: 'syncNotes.feedPostsLinked', params: { count: 1 } },
      { key: 'syncNotes.feedPostsMaybe', params: { count: 1 } },
      { key: 'syncNotes.feedPostsUnread', params: { count: 1, why: 'QUERY_TIMEOUT: too slow' } },
      { key: 'syncNotes.feedPostsUntied', params: { count: 1 } },
    ]);
  });

  it('knows what is said of the files', () => {
    expect(
      wordsOf(
        FILE_NOTES.untied(2),
        FILE_NOTES.untied(2, 'QUERY_TIMEOUT'),
        FILE_NOTES.tooLarge(3, 10),
        FILE_NOTES.gone(4),
        FILE_NOTES.unhung(1),
        FILE_NOTES.pastRun(5, 100),
        FILE_NOTES.attachmentsLeft(2),
        FILE_NOTES.mapFull(6),
      ),
    ).toEqual([
      { key: 'syncNotes.filesUntied', params: { count: 2, why: '' } },
      { key: 'syncNotes.filesUntied', params: { count: 2, why: ' (QUERY_TIMEOUT)' } },
      { key: 'syncNotes.filesTooLarge', params: { count: 3, size: '10' } },
      { key: 'syncNotes.filesGone', params: { count: 4 } },
      { key: 'syncNotes.filesUnhung', params: { count: 1 } },
      { key: 'syncNotes.filesPastRun', params: { count: 5, size: '100' } },
      { key: 'syncNotes.attachmentsLeft', params: { count: 2 } },
      {
        key: 'syncNotes.filesMapFull',
        params: { count: 6, max: String(SYNC_FILE_MAP_MAX) },
      },
    ]);
  });

  it('knows what a run alone notes, its reasons as they came', () => {
    const run = (...notes: string[]) =>
      wordsOf(...notes).map(({ key, params }) => [key.replace('syncNotes.run.', ''), params]);
    const why = 'ENOSPC: no space left on device, write';

    expect(
      run(
        RUN_NOTES.earlierRunsUnread(why),
        RUN_NOTES.linksUnkept(why),
        createdUnkeptWords(why),
        RUN_NOTES.personLookupsUnread(why),
        RUN_NOTES.owedUnsettled(why),
        RUN_NOTES.watermarkUnsaved(why),
        RUN_NOTES.emptiedUnkept(why),
        RUN_NOTES.ownWritesUnread(why),
        RUN_NOTES.rolesNotLookedUp(why),
        RUN_NOTES.emailTasksNotLookedUp(why),
        FILE_NOTES.heldUnrecorded(why),
        FILE_NOTES.copyUnrecorded(why),
      ),
    ).toEqual(
      [
        'earlierRunsUnread',
        'linksUnkept',
        'createdUnkept',
        'personLookupsUnread',
        'owedUnsettled',
        'watermarkUnsaved',
        'emptiedUnkept',
        'ownWritesUnread',
        'rolesNotLookedUp',
        'emailTasksNotLookedUp',
        'filesHeldUnrecorded',
        'filesCopyUnrecorded',
      ].map((key) => [key, { why }]),
    );
    expect(
      run(
        rolesMadeAlikeWords(2),
        RUN_NOTES.emailsWithoutTheirTask(3),
        RUN_NOTES.lateTiesGiven(1),
        RUN_NOTES.lateTiesMadeAgain(1),
        RUN_NOTES.lateTiesDeleted(2),
        RUN_NOTES.lateTiesLost(1, '00T000000000001AAA', why),
        RUN_NOTES.lateTiesTwice(2, '00T000000000001AAA, 00T000000000002AAA', why),
        RUN_NOTES.lateTiesUnread(why),
        RUN_NOTES.hangingFromUnread('Contact', why),
        RUN_NOTES.relationsMadeAgain(1),
        RUN_NOTES.relationsUnkept(2, why),
        RUN_NOTES.relationsUnread(why),
        RUN_NOTES.goneWithTheirsUnknown(3, 'Contact', 'Account'),
        RUN_NOTES.notComingBack(2, 'Case'),
        RUN_NOTES.restoredOnlyWithAnother(3, 'CampaignMember'),
        FILE_NOTES.unplanned(4),
        FILE_NOTES.answersLost(5),
        FILE_NOTES.earlierCopiesLeft(['00P1', '00P2'], 'ENTITY_IS_LOCKED; DELETE_FAILED'),
        FILE_NOTES.recordNotWritten(6),
      ),
    ).toEqual([
      ['rolesAlike', { count: 2 }],
      ['emailsWithoutTheirTask', { count: 3 }],
      ['lateTiesGiven', { count: 1 }],
      ['lateTiesMadeAgain', { count: 1 }],
      ['lateTiesDeleted', { count: 2 }],
      ['lateTiesLost', { count: 1, ids: '00T000000000001AAA', why }],
      ['lateTiesTwice', { count: 2, ids: '00T000000000001AAA, 00T000000000002AAA', why }],
      ['lateTiesUnread', { why }],
      ['hangingFromUnread', { object: 'Contact', why }],
      ['relationsMadeAgain', { count: 1 }],
      ['relationsUnkept', { count: 2, why }],
      ['relationsUnread', { why }],
      ['goneWithTheirsUnknown', { count: 3, object: 'Contact', parent: 'Account' }],
      ['notComingBack', { count: 2, object: 'Case' }],
      ['restoredOnlyWithAnother', { count: 3, object: 'CampaignMember' }],
      ['filesUnplanned', { count: 4 }],
      ['filesAnswersLost', { count: 5 }],
      [
        'filesEarlierCopiesLeft',
        { count: 2, why: 'ENTITY_IS_LOCKED; DELETE_FAILED', ids: '00P1, 00P2' },
      ],
      ['filesRecordNotWritten', { count: 6 }],
    ]);
  });

  it('knows why a run did not read or keep something, where a note gives it', () => {
    const inBrackets = [
      'the target cannot be read here',
      'This run cannot read the target.',
      'they were not read before they went',
      'nothing this run deletes is copied here first',
    ];
    expect(keysOf(...inBrackets)).toEqual([
      'run.targetNotRead',
      'run.cannotRead',
      'run.notReadFirst',
      'run.notCopiedFirst',
    ]);
    expect(wordsOf(RUN_NOTES.relationsUnkept(2, inBrackets[2]))).toEqual([
      { key: 'syncNotes.run.relationsUnkept', params: { count: 2, why: inBrackets[2] } },
    ]);
  });

  it('knows that the deletion of what the source deleted broke', () => {
    expect(
      wordsOf(
        'The deletion of what the source deleted of Contact failed, some of it maybe done: ' +
          'socket hang up. The next run looks for what is left.',
      ),
    ).toEqual([
      { key: 'syncNotes.deletionsFailed', params: { object: 'Contact', why: 'socket hang up' } },
    ]);
  });

  it('knows an object left out as confirmed, after why the target takes none of it', () => {
    const refusal = targetRefusalMessage('Invoice__c', 'notInTarget');
    expect(keysOf(RUN_NOTES.leftOutAsConfirmed(refusal))).toEqual([
      'notInTarget',
      'run.leftOutAsConfirmed',
    ]);
  });

  it('knows what the calls a limit refused cost, whatever hit it', () => {
    const smaller: SmallerCalls = {
      objectApiName: 'Account',
      op: 'insert',
      from: 116,
      to: 58,
      rows: 116,
      extraCalls: 3,
      alone: 0,
      notSplit: 0,
      keptWhole: 0,
      wholeAlone: false,
      spent: false,
    };
    const named = [
      {
        key: 'syncNotes.run.named',
        params: { name: 'Ledger_Trigger (before insert)' },
      },
    ];
    expect(
      wordsOf(
        smallerCallsNote({
          ...smaller,
          automation: 'Ledger_Trigger',
          event: 'before insert',
          limit: 'Too many SOQL queries: 101',
        }),
        smallerCallsNote({ ...smaller, to: 200, extraCalls: 1 }),
        smallerCallsNote({ ...smaller, to: 200, extraCalls: 0 }),
      ),
    ).toEqual([
      {
        key: 'syncNotes.run.limitSmaller',
        params: {
          who: named,
          hit: [{ key: 'syncNotes.run.named', params: { name: 'Too many SOQL queries: 101' } }],
          from: '116',
          size: '58',
          count: 3,
        },
      },
      {
        key: 'syncNotes.run.limitMore',
        params: {
          who: [{ key: 'syncNotes.run.someAutomation', params: {} }],
          hit: [{ key: 'syncNotes.run.aLimit', params: {} }],
          from: '116',
          count: 1,
        },
      },
      expect.objectContaining({ key: 'syncNotes.run.limitHit' }),
    ]);
  });

  it('a dry run counts the records of a delta the removal of its run could not bring back', () => {
    expect(wordsOf(mayNotComeBackWords(3, 'Case'))).toEqual([
      { key: 'syncNotes.mayNotComeBack', params: { count: 3, object: 'Case' } },
    ]);
    expect(wordsOf(mayNotComeBackAloneWords(2, 'CampaignMember'))).toEqual([
      { key: 'syncNotes.mayNotComeBackAlone', params: { count: 2, object: 'CampaignMember' } },
    ]);
    expect(wordsOf(relationsMadeAgainWords(1))).toEqual([
      { key: 'syncNotes.relationsMadeAgain', params: { count: 1 } },
    ]);
  });

  it('says what goes along with the records deleted, before and after, and what of it could not be read', () => {
    const along = [
      { objectApiName: 'Task', records: 2 },
      { objectApiName: 'AccountContactRelation', records: 1 },
    ];
    const params = { object: 'Account', along: 'Task: 2, AccountContactRelation: 1' };

    expect(wordsOf(wouldGoAlongWords(3, 'Account', along))).toEqual([
      { key: 'syncNotes.wouldGoAlong', params: { count: 3, ...params } },
    ]);
    expect(wordsOf(wentAlongWords(1, 'Account', along))).toEqual([
      { key: 'syncNotes.run.wentAlong', params: { count: 1, ...params } },
    ]);
    expect(wordsOf(goneAlongUnreadWords('Account', 'timed out'))).toEqual([
      { key: 'syncNotes.goneAlongUnread', params: { object: 'Account', why: 'timed out' } },
    ]);
  });

  it('knows no wording that nothing writes any more', () => {
    expect([...told].sort()).toEqual([...syncNoteKeys()].sort());
  });
});
