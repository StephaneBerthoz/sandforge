/**
 * The notes the line of a run's step ends on, each as the function that words
 * it writes it, with the parts Live Operations says it in.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { CurrencyReplaced, ForgePicklistValuesChanged } from '@sandforge/shared';
import {
  leftToThePlatformNote,
  PLATFORM_WRITTEN_ROWS,
  A_USER,
  rolesMadeAlikeWords,
  type LeftToThePlatform,
} from '../core/common/platformRecords.js';
import { COPIES_FOR_INVITEES, SERIES } from '../core/common/calendarRows.js';
import { emailRelationUntied } from '../core/common/emailRelations.js';
import { listPricesLeftOutClauses } from '../core/common/orderLineListPrices.js';
import {
  pricesAtStandardClauses,
  standardAmountsUnreadNotes,
} from '../core/common/standardPriceAmounts.js';
import { currencyReplacementsNote } from '../core/common/recordCurrencies.js';
import { writtenWithoutFieldsNote } from '../core/common/refusedFields.js';
import {
  recordTypeBlockedReason,
  type UnavailableRecordTypeUse,
} from '../core/metadata/recordTypeAvailability.js';
import {
  DIRECT_RELATION_LEFT,
  everyRecordOfThePagesHeldBack,
} from '../modules/forge/privateContacts.js';
import {
  changedSinceTheSample,
  goneSinceTheSample,
  leftAsideUnder,
  notInTheSource,
  outsideTheFilter,
} from '../modules/forge/rowsLeftAsideWhy.js';
import { describeSettledPrices } from '../modules/forge/stages/PriceCurrencies.js';
import { dryRunLine } from '../modules/forge/stages/FileCopier.js';
import { picklistChangesNote } from '../modules/forge/stages/RecordTypePicklists.js';
import { OF_NOBODY_THERE } from '../modules/forge/stages/usersInLookups.js';
import { directRelationsNoteOf } from '../modules/frozendataset/loadDirectRelations.js';
import { pricesStoodForNote } from '../modules/frozendataset/oneCurrencyPrices.js';
import { othersUnderKeptLines } from '../modules/frozendataset/othersUnderKept.js';
import {
  clearedFlagsNote,
  heldForExclusionNote,
  untypedFeedItem,
  untypedFeedItemNote,
} from '../modules/frozendataset/rowsLeftOut.js';
import type { FrozenDataset } from '../modules/frozendataset/types.js';

/** A line, and the last names of the parts said of it after its first words. */
export type NoteWritten = readonly [text: string, parts: readonly string[]];

/** The key Live Operations holds the words of a part under. */
export const keyOfPart = (part: string): string =>
  part.startsWith('prices.')
    ? `monitor.liveOps.forge.step.${part}`
    : `monitor.liveOps.part.${part}`;

/** A note of a clone's line. */
const cloned = (note: string, ...parts: string[]): NoteWritten => [
  `Completed Case: 5 succeeded, 0 failed${note}`,
  ['succeeded', 'failed', ...parts],
];
/** A note of a frozen load's line. */
const loaded = (note: string, ...parts: string[]): NoteWritten => [
  `Case: 5 inserted, 0 reused, 0 duplicates skipped, 0 failed, ${note}`,
  parts,
];

const left = (count: number, why: LeftToThePlatform): string =>
  `, ${leftToThePlatformNote(count, why)}`;
const [TRACKED_CHANGES] = PLATFORM_WRITTEN_ROWS['FeedItem'];
const [TASK_WHAT] = PLATFORM_WRITTEN_ROWS['TaskRelation'];
const [EVENT_WHAT] = PLATFORM_WRITTEN_ROWS['EventRelation'];
const [EMAIL_RELATIONS] = PLATFORM_WRITTEN_ROWS['EmailMessageRelation'];
const [EVENT_SERIES] = SERIES['Event'];
const [TASK_SERIES] = SERIES['Task'];

const LEFT_TO_THE_PLATFORM: readonly NoteWritten[] = [
  cloned(left(2, { rows: TRACKED_CHANGES }), 'trackedChanges'),
  cloned(left(1, { rows: TASK_WHAT }), 'whatRelations'),
  cloned(left(3, { rows: EVENT_WHAT }), 'whatRelations'),
  cloned(left(3, { rows: EMAIL_RELATIONS }), 'emailRelations'),
  cloned(left(1, DIRECT_RELATION_LEFT), 'directRelations'),
  cloned(left(1, { rows: EVENT_SERIES }), 'seriesLeft'),
  cloned(left(2, { rows: TASK_SERIES }), 'seriesLeft'),
  cloned(left(2, { rows: EVENT_SERIES, through: 'EventId' }), 'underSeries'),
  cloned(left(2, { rows: A_USER, through: 'RelationId' }), 'underUser'),
  cloned(left(2, { rows: A_USER, through: 'FeedItemId.ParentId' }), 'underUser'),
  cloned(left(1, { rows: TRACKED_CHANGES, through: 'FeedItemId' }), 'underTrackedChange'),
  cloned(left(1, { rows: COPIES_FOR_INVITEES, through: 'EventId' }), 'underCopy'),
  cloned(left(1, { rows: COPIES_FOR_INVITEES }), 'copiesLeft'),
  cloned(
    left(2, { rows: COPIES_FOR_INVITEES, invitesNobody: 'owners' }),
    'copiesNobody',
    'invitesNoOwner',
  ),
  cloned(
    left(2, { rows: COPIES_FOR_INVITEES, invitesNobody: 'relations' }),
    'copiesNobody',
    'invitesNoRelation',
  ),
  cloned(
    left(1, { rows: COPIES_FOR_INVITEES, invitesNobody: 'ownersAndRelations' }),
    'copiesNobody',
    'invitesNeither',
  ),
  cloned(
    left(2, { rows: COPIES_FOR_INVITEES, invitesNobody: 'never' }),
    'copiesNobody',
    'invitesNever',
  ),
  cloned(left(1, emailRelationUntied('address')), 'addressNotHeld'),
  cloned(left(2, emailRelationUntied('address')), 'addressNotHeld'),
  loaded(leftToThePlatformNote(2, emailRelationUntied('type')), 'tiedNoType'),
  loaded(leftToThePlatformNote(1, emailRelationUntied('dataset')), 'tiedNotInDataset'),
  cloned(left(2, emailRelationUntied('target')), 'tiedNotInTarget'),
];

const HELD_BACK: readonly NoteWritten[] = [
  cloned(`, 2 of them ${OF_NOBODY_THERE}`, 'heldForUser'),
  [
    `Held back CaseTeamMember, nothing written, ${everyRecordOfThePagesHeldBack(['x', OF_NOBODY_THERE])}`,
    ['everyWithoutParent', 'everyForUser'],
  ],
  ...(
    [
      [notInTheSource, 'asideNotInSource'],
      [outsideTheFilter, 'asideOutsideFilter'],
      [changedSinceTheSample, 'asideOutsideSample'],
      [goneSinceTheSample, 'asideGone'],
      [leftAsideUnder, 'asideWithParent'],
    ] as const
  ).map(([why, part]) =>
    cloned(`, 34 left aside: ${why('Product2Id', 'Product2')}`, 'leftAside', part),
  ),
];

const typeUsed = (
  how: Partial<UnavailableRecordTypeUse>,
  recordCount: number,
): UnavailableRecordTypeUse => ({
  objectApiName: 'Case',
  recordTypeId: '012000000000001AAA',
  developerName: 'Partner_Case',
  name: 'Partner Case',
  inactive: false,
  recordCount,
  ...how,
});
const RECORD_TYPES: readonly NoteWritten[] = [
  [
    'Held back Case, nothing written, 6 failed: ' +
      [
        typeUsed({ unmapped: true, inactiveInSource: true }, 1),
        typeUsed({ unmapped: true }, 2),
        typeUsed({ inactive: true }, 2),
        typeUsed({ name: 'Partner_Case' }, 1),
      ]
        .map((use) => recordTypeBlockedReason(use))
        .join(' ') +
      ' Objects that cannot be written without it will be skipped.',
    [
      'failed',
      'typeInactiveInSource',
      'typeMissing',
      'typeInactive',
      'typeClosed',
      'neededSkipped',
    ],
  ],
];

const picked = (change: Partial<ForgePicklistValuesChanged>): ForgePicklistValuesChanged => ({
  objectApiName: 'Lead',
  field: 'Rating',
  reason: 'not-in-target',
  values: ['Hot, now', 'Warm'],
  rows: 2,
  ...change,
});
const PICKLISTS: readonly NoteWritten[] = [
  cloned(
    picklistChangesNote([
      picked({}),
      picked({ reason: 'record-type', recordType: 'Retail', values: [], rows: 1 }),
    ]),
    'picklistsChanged',
    'fieldOnRows',
    'picklistValues',
    'picklistNotThere',
    'picklistLeftOut',
    'fieldOnRows',
    'picklistHidden',
    'picklistNotForType',
    'picklistLeftOut',
  ),
  cloned(
    picklistChangesNote([
      picked({
        reason: 'controlling-value',
        controllingField: 'Industry',
        replacedBy: 'Cold',
        replacement: 'default',
        recordType: 'Retail',
      }),
      picked({
        reason: 'controlling-value',
        replacedBy: 'Cold',
        replacement: 'first',
        recordType: 'Retail',
      }),
      picked({ replacedBy: 'Cold', replacement: 'first' }),
      picked({ replacedBy: 'Cold', replacement: 'first', firstOf: 'record-type' }),
      picked({ replacedBy: 'Cold', replacement: 'decision' }),
      picked({ keptInTarget: true }),
      picked({ reason: 'anonymized', values: [], replacedBy: 'Cold', replacement: 'first' }),
    ]),
    'picklistsChanged',
    'fieldOnRows',
    'picklistValues',
    'picklistNotWith',
    'picklistDefault',
    'fieldOnRows',
    'picklistValues',
    'picklistNotForControlling',
    'picklistFirstOfType',
    'fieldOnRows',
    'picklistValues',
    'picklistNotThere',
    'picklistFirst',
    'fieldOnRows',
    'picklistValues',
    'picklistNotThere',
    'picklistFirstOfItsType',
    'fieldOnRows',
    'picklistValues',
    'picklistNotThere',
    'picklistChosen',
    'fieldOnRows',
    'picklistValues',
    'picklistNotThere',
    'picklistKept',
    'fieldOnRows',
    'picklistAnonymized',
    'picklistFirst',
  ),
];

const swapped = (how: Partial<CurrencyReplaced>): CurrencyReplaced => ({
  objectApiName: 'Opportunity',
  from: 'GBP',
  to: 'USD',
  rows: 3,
  chosenBy: 'decision',
  fields: ['Amount', 'Total__c'],
  ...how,
});
const CURRENCIES: readonly NoteWritten[] = [
  cloned(
    currencyReplacementsNote([
      swapped({ atTargetRate: true }),
      swapped({ chosenBy: 'record-type-default', datedBy: 'CloseDate' }),
      swapped({ chosenBy: 'corporate', datedUnconfirmed: 'CloseDate' }),
      swapped({ chosenBy: 'parent', notConverted: true }),
      swapped({ chosenBy: 'lines', fields: [] }),
    ]),
    'inAnotherCurrency',
    'rowsInCurrency',
    'currencyDecided',
    'convertedAtBoth',
    'convertedFields',
    'rowsInCurrency',
    'currencyOfType',
    'convertedAtSource',
    'ratesDated',
    'convertedFields',
    'rowsInCurrency',
    'currencyCorporate',
    'convertedAtSource',
    'ratesStatic',
    'convertedFields',
    'rowsInCurrency',
    'currencyOfParent',
    'amountsAsRead',
    'rowsInCurrency',
    'currencyOfLines',
    'noAmount',
  ),
  ...(
    [
      [false, 'replaced', 'replaced'],
      [false, 'converted', 'converted'],
      [true, 'replaced', 'replacedForLines'],
      [true, 'converted', 'convertedForLines'],
      [true, 'none', 'leftForLines'],
    ] as const
  ).map(([forLines, how, part]) =>
    cloned(
      `, ${describeSettledPrices([
        { from: 'GBP', to: 'USD', prices: 4, forLines, how },
        { from: 'EUR', to: 'USD', prices: 1, forLines, how },
      ]).join('; ')}`,
      `prices.${part}`,
    ),
  ),
  loaded(
    pricesStoodForNote({
      count: 2,
      from: ['EUR', 'GBP'],
      to: ['USD'],
      naming: 3,
      writtenAs: 'CHF',
    }),
    'oneCurrency',
    'currencyLeftOut',
    'amountsGoInAs',
    'withPriceKept',
  ),
  loaded(
    pricesStoodForNote({ count: 2, from: [], to: ['USD'], naming: 0 }),
    'oneCurrency',
    'onePriceKept',
  ),
  loaded(listPricesLeftOutClauses(2).join(''), 'withoutListPrice'),
  loaded(
    [
      ...pricesAtStandardClauses(3),
      ...standardAmountsUnreadNotes('QUERY_TIMEOUT: too long, try again'),
    ].join(', '),
    'pricesAtStandard',
    'standardPricesUnread',
  ),
];

const RULE = { field: 'Phone', reason: 'Give a number, please (or 2, at most).', rows: 3 } as const;
/** What the target answered may hold what sets the parts of a line apart: the note after it is told. */
const WRITTEN_WITHOUT: readonly NoteWritten[] = [
  cloned(
    writtenWithoutFieldsNote({
      rows: 9,
      fields: [
        { ...RULE, refusedBy: 'validation-rule' },
        { ...RULE, refusedBy: 'restricted-picklist' },
        { ...RULE, refusedBy: 'lookup-filter', replacedWith: 'none' },
        { ...RULE, refusedBy: 'inactive-owner' },
        { ...RULE, refusedBy: 'invalid-email', otherForm: true },
      ],
    }) + left(2, { rows: TRACKED_CHANGES }),
    'writtenWithoutField',
    'ruleRefusedIt',
    'writtenWithoutField',
    'picklistRefusedIt',
    'writtenSetTo',
    'filterRefusedIt',
    'writtenWithoutField',
    'ownerRefusedIt',
    'writtenOtherForm',
    'emailRefusedIt',
    'trackedChanges',
  ),
];

const UNTYPED = untypedFeedItem('FeedItem', {})!;
const eventsWithout = (...cleared: string[]): Pick<FrozenDataset, 'objects'> => ({
  objects: [
    {
      objectApiName: 'Event',
      records: [
        {
          referenceId: 'Event-1',
          fields: Object.fromEntries(cleared.map((flag) => [flag, ''])),
        },
      ],
    },
  ] as unknown as FrozenDataset['objects'],
});
const OF_A_DATASET: readonly NoteWritten[] = [
  loaded(
    heldForExclusionNote(3, { rows: { field: 'PolicyId', value: '', noun: 'InsurancePolicy' } }),
    'namesExcluded',
  ),
  loaded(
    heldForExclusionNote(1, { rows: { noun: 'InsurancePolicy' }, through: 'ParentId' }),
    'underExcluded',
  ),
  loaded(untypedFeedItemNote(2, { rows: UNTYPED }), 'untypedFeedItems'),
  loaded(untypedFeedItemNote(1, { rows: UNTYPED, through: 'FeedItemId' }), 'underUntyped'),
  loaded(clearedFlagsNote('Event', eventsWithout('IsChild')).join(''), 'mayBeCopies'),
  loaded(clearedFlagsNote('Event', eventsWithout('IsRecurrence')).join(''), 'mayBeSeries'),
  loaded(
    clearedFlagsNote('Event', eventsWithout('IsChild', 'IsRecurrence')).join(''),
    'mayBeEither',
  ),
  loaded(rolesMadeAlikeWords(2), 'rolesMadeAlike'),
  loaded(
    directRelationsNoteOf({
      records: 5,
      given: 2,
      refusal: 'FIELD_INTEGRITY_EXCEPTION: no',
      without: { records: 1, fields: ['Roles', 'StartDate'], refusal: 'STRING_TOO_LONG' },
      kept: { records: 1, fields: ['IsActive'] },
    })!,
    'relationsLinked',
    'givenFields',
    'othersLeft',
    'relationsGivenWithout',
    'relationsKeepOwn',
    'reusedAsItIs',
  ),
  [
    `Reload pass done — kept, as records of an object it deactivates hang from them: Quote (2), Order (1); ${othersUnderKeptLines(
      { someones: { Task: 3 }, untold: { Case: 1, Event: 2 } },
    ).join('; ')}`,
    ['keptUnderDeactivated', 'othersSomeones', 'othersUntold'],
  ],
];

/** Every note, as the modules write it, and the parts it is said in. */
export const NOTES_WRITTEN: readonly NoteWritten[] = [
  ...LEFT_TO_THE_PLATFORM,
  ...HELD_BACK,
  ...RECORD_TYPES,
  ...PICKLISTS,
  ...CURRENCIES,
  ...WRITTEN_WITHOUT,
  ...OF_A_DATASET,
  [
    dryRunLine({ objectApiName: 'Attachment', planned: 2, plannedBytes: 2048 } as Parameters<
      typeof dryRunLine
    >[0]),
    ['filesToCopy'],
  ],
];
