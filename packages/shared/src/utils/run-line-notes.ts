/**
 * What the line of a run's step says of the rows it left out, held back, or
 * wrote otherwise than it read them, and why: the notes that follow its counts
 * (`run-line-parts.ts`, which reads both).
 *
 * Each is recognized word for word, as the lines themselves are.
 */

import { wording, type Wording } from './wordings.js';

const FOR_NOBODY_THERE =
  'held back, naming a user the target has nobody for (--owners same finds one of the same ' +
  'username, --owner-map gives another)';

/** Of a clone: the rows held back for a user, those left aside, and those read again. */
const HELD_AND_READ_AGAIN: readonly Wording[] = [
  wording('monitor.liveOps.part.heldForUser', `{{number}} of them ${FOR_NOBODY_THERE}`),
  wording('monitor.liveOps.part.everyForUser', `[every record|or] is ${FOR_NOBODY_THERE}`),

  wording('monitor.liveOps.part.leftAside', '{{number}} left aside'),
  wording(
    'monitor.liveOps.part.asideNotInSource',
    '{{apiName}} may not be left empty, and names a {{parentName}} record the source does not hold',
  ),
  wording(
    'monitor.liveOps.part.asideOutsideFilter',
    '{{apiName}} may not be left empty, and names a {{parentName}} record outside the {{_}} filter',
  ),
  wording(
    'monitor.liveOps.part.asideOutsideSample',
    '{{apiName}} may not be left empty, and names a {{parentName}} record outside the sample: ' +
      'changed since the sample',
  ),
  wording(
    'monitor.liveOps.part.asideGone',
    '{{apiName}} may not be left empty, and names a {{parentName}} record gone from the source ' +
      'since the sample',
  ),
  wording(
    'monitor.liveOps.part.asideWithParent',
    '{{apiName}} may not be left empty, and names a {{parentName}} record left aside',
  ),
  wording(
    'monitor.liveOps.part.asideStandardPrice',
    'the standard price of its product, which it may not go without, changed since the sample',
  ),

  wording('monitor.liveOps.part.underReadAfter', 'under the {{apiName}} records read after it'),
  wording(
    'monitor.liveOps.part.neededReadAfter',
    'which the {{apiName}} records read after it cannot be written without',
  ),
  wording('monitor.liveOps.part.namedAfterCatalog', 'named by records read after the catalog'),
  wording('monitor.liveOps.part.namedByItsOwn', 'named by its own records read before them'),
  wording('monitor.liveOps.part.broughtByCatalog', 'for what the catalog read again brought'),
];

/** The lookups and the owners a clone's rows go without. */
const WITHOUT_A_LOOKUP: readonly Wording[] = [
  wording(
    'monitor.liveOps.part.withoutLookupFilled',
    'written without a lookup naming a record the target does not hold, which the platform fills ' +
      '(the owner with the user the run writes as)',
  ),
  wording('monitor.liveOps.part.withoutLookup', 'written without {{apiName}} on {{number}}'),
  wording('monitor.liveOps.part.fieldOnRows', '{{apiName}} on {{count}}[| row| rows]'),
  wording(
    'monitor.liveOps.part.idsNotHeld',
    'the target holds no record of these ids, outside the run',
  ),
  wording('monitor.liveOps.part.namesHeldBack', 'the record it names is held back by the run'),
  wording(
    'monitor.liveOps.part.withRunUser',
    'written with the user the run writes as for owner on {{number}}: the target holds their ' +
      'owner inactive',
  ),
  wording(
    'monitor.liveOps.part.linkedKeepsOwn',
    "{{number}} linked without the source's {{apiName}}: the target's record keeps its own",
  ),
  wording(
    'monitor.liveOps.part.linkedUnread',
    '{{number}} linked whose {{apiName}} was not read: the platform writes the record with the ' +
      'opportunity, which a dry run does not write',
  ),
];

/** What a dry run says the target would refuse, link or be copied. */
const FORESEEN: readonly Wording[] = [
  wording(
    'monitor.liveOps.part.filesToCopy',
    '{{number}} [file|files|attachment|attachments] would be copied ({{size}})',
  ),
  wording(
    'monitor.liveOps.part.pricesHeldUnread',
    'the prices the target holds already could not be read ({{refusal}}), so one of them is ' +
      'counted among the records to insert, where the run links it',
  ),
  ...(
    [
      ['price', 'product', 'keeps its'],
      ['prices', 'products', 'keep their'],
    ] as const
  ).map(([prices, products, keep]) =>
    wording(
      'monitor.liveOps.part.pricesLinked',
      `{{number}} fewer would be inserted, linked to the ${prices} the target holds of the same ` +
        `${products} in the same price book, which ${keep} amount`,
    ),
  ),
  // Rows its gate leaves to Salesforce, or could tie to nobody: read, and never sent.
  wording(
    'monitor.liveOps.part.fewerNotSent',
    '{{number}} fewer would be inserted, which the run does not send',
  ),
  ...(
    [
      [
        'monitor.liveOps.part.refusedAsUnique',
        'the value the run wrote in {{apiNames}}, anonymized or cut',
      ],
      ['monitor.liveOps.part.drawnAsUnique', 'the contact point the run drew in {{apiNames}}'],
    ] as const
  ).map(([key, what]) =>
    wording(
      key,
      `{{number}} would be refused, ${what}, meeting one the target would hold in a field it ` +
        'keeps unique: a row is linked to the record holding its value only by a field written ' +
        'as read',
    ),
  ),
  wording(
    'monitor.liveOps.part.fictionalAsUnique',
    '{{number}} would be refused, the phone number kept for fiction in {{apiNames}}, written as ' +
      'read, meeting one the target would hold in a field it keeps unique: the run replaces the ' +
      'names, so nothing tells whether the record holding it is the same person’s',
  ),
];

/** What refused a field, after the field's rows: the target's own words end it. */
const REFUSED_IT = [
  ['monitor.liveOps.part.ruleRefusedIt', 'a validation rule of the target refused it'],
  [
    'monitor.liveOps.part.picklistRefusedIt',
    'a restricted picklist of the target refused its value',
  ],
  [
    'monitor.liveOps.part.filterRefusedIt',
    'a lookup filter of the target refused the record it names',
  ],
  ['monitor.liveOps.part.ownerRefusedIt', 'the target holds the owner it names inactive'],
  ['monitor.liveOps.part.emailRefusedIt', 'the target does not take its value as an email address'],
] as const;

/** The rows written again without a field, or with another value of it. */
const WRITTEN_WITHOUT: readonly Wording[] = (
  [
    [
      'monitor.liveOps.part.writtenOtherForm',
      'written with another form of {{apiName}} that reaches no one',
    ],
    ['monitor.liveOps.part.writtenSetTo', 'written with {{apiName}} set to "{{quotedValue}}"'],
    ['monitor.liveOps.part.writtenWithoutField', 'written without {{apiName}}'],
  ] as const
).flatMap(([how, words]) =>
  REFUSED_IT.map(([key, why]) => wording([how, key], `{{number}} ${words}: ${why}, {{refusal}}`)),
);

/** What became of the picklist values a write did not send as read. */
const PICKLISTS: readonly Wording[] = [
  wording('monitor.liveOps.part.picklistsChanged', 'picklist values not written as read'),
  ...(
    [
      ['monitor.liveOps.part.picklistNotThere', 'not a value of the field in the target'],
      ['monitor.liveOps.part.picklistNotForType', 'not allowed for record type {{type}}'],
      [
        'monitor.liveOps.part.picklistNotForControlling',
        'not allowed with the value of its controlling field',
      ],
      ['monitor.liveOps.part.picklistNotWith', 'not allowed with the value of {{apiName}}'],
    ] as const
  ).flatMap(([key, why]) => [
    wording(['monitor.liveOps.part.picklistValues', key], `{{quotedValues}} ${why}`),
    wording(
      ['monitor.liveOps.part.picklistHidden', key],
      `an address or a phone number, not shown here, ${why}`,
    ),
  ]),
  wording('monitor.liveOps.part.picklistAnonymized', 'emptied by the anonymization'),
  wording('monitor.liveOps.part.picklistLeftOut', 'left out'),
  wording('monitor.liveOps.part.picklistKept', 'the field left as the target holds it'),
  wording(
    'monitor.liveOps.part.picklistDefault',
    'replaced by "{{quotedValue}}", the default of record type {{type}}',
  ),
  wording(
    'monitor.liveOps.part.picklistFirstOfType',
    'replaced by "{{quotedValue}}", the first value record type {{type}} allows: the field is required ' +
      'and has no default there',
  ),
  wording(
    'monitor.liveOps.part.picklistFirstOfItsType',
    'replaced by "{{quotedValue}}", the first value its record type takes: the field is required ' +
      'and has no default there',
  ),
  wording(
    'monitor.liveOps.part.picklistFirst',
    'replaced by "{{quotedValue}}", the first value of its list: the field is required and has no ' +
      'default there',
  ),
  wording(
    'monitor.liveOps.part.picklistChosen',
    'replaced by "{{quotedValue}}", the default you chose for the field',
  ),
];

/** The rates amounts are converted at, and the dates of those rates. */
const RATES = [
  [
    'monitor.liveOps.part.convertedAtBoth',
    "amounts converted at the source's rate for {{currency}} and the target's for {{into}}",
  ],
  ['monitor.liveOps.part.convertedAtSource', "amounts converted at the source's rates"],
] as const;
const DATED = [
  [[], ''],
  [['monitor.liveOps.part.ratesDated'], ', dated by {{dated}}'],
  [
    ['monitor.liveOps.part.ratesStatic'],
    ', the static ones: dated rates by {{dated}} could not be confirmed',
  ],
] as const;

/** The rows and the prices that went in another currency, and what became of their amounts. */
const CURRENCIES: readonly Wording[] = [
  wording('monitor.liveOps.part.inAnotherCurrency', 'written in another currency'),
  wording(
    'monitor.liveOps.part.rowsInCurrency',
    '{{count}} row(s) in {{currency}} written in {{into}}',
  ),
  wording('monitor.liveOps.part.currencyDecided', 'as decided'),
  wording(
    'monitor.liveOps.part.currencyOfType',
    'the default of their record type, {{currency}} not being active in the target',
  ),
  wording(
    'monitor.liveOps.part.currencyCorporate',
    "the target's corporate currency, {{currency}} not being active there",
  ),
  wording('monitor.liveOps.part.currencyOfParent', 'the currency of the record they belong to'),
  wording(
    'monitor.liveOps.part.currencyOfLines',
    'the currency of the records their lines belong to',
  ),
  wording(
    'monitor.liveOps.part.amountsAsRead',
    'amounts written as read: no rate converts {{currency}} into {{into}}',
  ),
  wording('monitor.liveOps.part.noAmount', 'no amount to convert'),
  ...RATES.flatMap(([rate, at]) =>
    DATED.map(([dates, dated]) =>
      wording(
        [rate, ...dates, 'monitor.liveOps.part.convertedFields'],
        `${at}${dated} ({{apiNames}})`,
      ),
    ),
  ),
  wording(
    'monitor.liveOps.part.pricesAsRead',
    '{{pairs}}: no price in the currency written in the source for the same product and ' +
      'price book, written in it at its amount as read, not converted',
  ),
  wording(
    'monitor.liveOps.part.pricesOneCurrency',
    "prices written in the target's one currency, which it did not say: {{prices}}, at their " +
      'amount as read, not converted',
  ),
  // A frozen load's, into an org of one currency.
  wording(
    'monitor.liveOps.part.oneCurrency',
    '{{number}} [not sent|would not be sent]: the target has one currency, and a price book of ' +
      'it takes one price per product',
  ),
  wording('monitor.liveOps.part.currencyLeftOut', '{{apiNames}} left out for {{into}}'),
  wording('monitor.liveOps.part.onePriceKept', 'one kept'),
  wording('monitor.liveOps.part.amountsGoInAs', 'whose amounts go in as {{into}}'),
  wording(
    'monitor.liveOps.part.withPriceKept',
    'and the {{count}} record(s) naming one [|would be ]written with the price kept',
  ),
  wording(
    'monitor.liveOps.part.withoutListPrice',
    '{{count}} order product(s) go in without the list price read: each takes the amount of the ' +
      'price it points to in the target org, as Salesforce requires',
  ),
  wording(
    'monitor.liveOps.part.pricesAtStandard',
    '{{count}} price(s) that use the standard price (UseStandardPrice) go in at the amount the ' +
      'target org holds it at, not the one read, as Salesforce requires',
  ),
  wording(
    'monitor.liveOps.part.standardPricesUnread',
    'The standard prices the target holds could not be read, so a price that uses one ' +
      '(UseStandardPrice) goes at its own amount, which the target refuses where its standard ' +
      'price has another. {{refusal}}',
  ),
];

const COPIES = "{{count}} [copy in an invitee's calendar|copies in invitees' calendars]";
const TIED_TO_NOBODY = '{{count}} [email relation|email relations] tied to nobody';
const MADE_OF_ITS_ADDRESSES = "and the platform writes [it|them], from the email's addresses";

/** The rows left to the platform, which writes them itself or makes them of others. */
const LEFT_TO_THE_PLATFORM: readonly Wording[] = [
  wording(
    'monitor.liveOps.part.underSeries',
    '{{number}} left out: {{apiName}} names a series, which is not written, its occurrences are',
  ),
  wording(
    'monitor.liveOps.part.underUser',
    '{{number}} left out: {{fieldPath}} names a user, and the run copies none',
  ),
  wording(
    'monitor.liveOps.part.underTrackedChange',
    '{{number}} left out: {{apiName}} names a tracked change, which the platform writes itself',
  ),
  wording(
    'monitor.liveOps.part.underCopy',
    "{{number}} left out: {{apiName}} names a copy in an invitee's calendar, which no run writes",
  ),
  wording(
    'monitor.liveOps.part.seriesLeft',
    '{{count}} series left out: the platform would make [its|their] occurrences a second time, ' +
      'and each one read is written as [an event of its own|a task of its own]',
  ),
  wording(
    'monitor.liveOps.part.copiesLeft',
    `${COPIES} left out: the platform makes one for each user invited in the target`,
  ),
  wording(
    'monitor.liveOps.part.copiesNobody',
    `${COPIES} left out, and the run invites no user in the target`,
  ),
  wording(
    'monitor.liveOps.part.invitesNoOwner',
    'it gives its records to the user it writes as. To invite them, clone with --owners same, ' +
      'and --owner-map for one the target lacks',
  ),
  wording(
    'monitor.liveOps.part.invitesNoRelation',
    'it does not take EventRelation. To invite them, add EventRelation to its objects',
  ),
  wording(
    'monitor.liveOps.part.invitesNeither',
    'it does not take EventRelation, and gives its records to the user it writes as. To invite ' +
      'them, add EventRelation and clone with --owners same, and --owner-map for one the target ' +
      'lacks',
  ),
  wording(
    'monitor.liveOps.part.invitesNever',
    'it copies none. Invite them there, or clone the events with --owners same',
  ),
  wording(
    'monitor.liveOps.part.addressNotHeld',
    '{{count}} [email relation|email relations] not written: [its|their] email in the target ' +
      'does not hold [its|their] address, and Salesforce takes no new one on an email already ' +
      "saved — the address was left out of the run or of the dataset, the run's user may not " +
      'read or write it, or the target held [that email|those emails] before; put that right, ' +
      'delete [that email|those emails] from the target, then run again',
  ),
  wording(
    'monitor.liveOps.part.tiedNoType',
    `${TIED_TO_NOBODY}: the dataset does not carry [its|their] type, ${MADE_OF_ITS_ADDRESSES} — ` +
      'extract the dataset again, with rules that keep EmailMessageRelation.RelationType',
  ),
  wording(
    'monitor.liveOps.part.tiedNotInDataset',
    `${TIED_TO_NOBODY}: the dataset does not hold the contact, lead or user named, ` +
      MADE_OF_ITS_ADDRESSES,
  ),
  wording(
    'monitor.liveOps.part.tiedNotInTarget',
    `${TIED_TO_NOBODY}: no match was found in the target for the contact, lead or user named, ` +
      MADE_OF_ITS_ADDRESSES,
  ),
  wording(
    'monitor.liveOps.part.trackedChanges',
    '{{count}} [tracked change|tracked changes] left out: the platform writes them itself',
  ),
  wording(
    'monitor.liveOps.part.whatRelations',
    '{{count}} [what relation|what relations] left out: the platform writes them itself, from ' +
      "[the task's|the event's] WhatId",
  ),
  wording(
    'monitor.liveOps.part.emailRelations',
    '{{count}} [email relation|email relations] left out: the platform writes them itself, from ' +
      "the email's addresses",
  ),
  wording(
    'monitor.liveOps.part.directRelations',
    '{{count}} [direct relation|direct relations] left out: the platform writes them itself, ' +
      "from the contact's AccountId, which the second pass fills in once every object is written",
  ),
];

const EXTRACT_FEED_ITEMS = 'extract the dataset again, with rules that keep FeedItem.Type';

/** What a frozen load says of the rows its dataset does not tell enough of, or leaves without a parent. */
const OF_A_DATASET: readonly Wording[] = [
  wording(
    'monitor.liveOps.part.underExcluded',
    '{{number}} left out: {{apiName}} names a record left out for the {{parentName}} ' +
      'excludedObjects leaves out',
  ),
  wording(
    'monitor.liveOps.part.namesExcluded',
    '{{number}} left out: {{apiName}} names [a|an] {{parentName}} record, which excludedObjects ' +
      'leaves out — declare a placeholder in requiredLookupPlaceholders to load them',
  ),
  wording(
    'monitor.liveOps.part.underUntyped',
    '{{number}} left out: {{apiName}} names a feed item whose type the dataset does not carry — ' +
      EXTRACT_FEED_ITEMS,
  ),
  wording(
    'monitor.liveOps.part.untypedFeedItems',
    '{{count}} feed [item|items] left out: the dataset does not carry [its|their] type, and a ' +
      `tracked change cannot be told from a post — ${EXTRACT_FEED_ITEMS}`,
  ),
  ...(
    [
      [
        'monitor.liveOps.part.mayBeEither',
        "a copy in an invitee's calendar or a series beside its occurrences",
        'IsChild and IsRecurrence',
      ],
      ['monitor.liveOps.part.mayBeCopies', "a copy in an invitee's calendar", 'IsChild'],
      ['monitor.liveOps.part.mayBeSeries', 'a series beside its occurrences', 'IsRecurrence'],
    ] as const
  ).map(([key, what, flags]) =>
    wording(
      key,
      `{{number}} sent, any of which may be ${what}: the rules that extracted the dataset ` +
        `cleared ${flags} — extract it again to leave those out`,
    ),
  ),
  wording(
    'monitor.liveOps.part.contactsLinked',
    '{{number}} linked to the contact the platform wrote with [its|their] person account',
  ),
  wording(
    'monitor.liveOps.part.contactsOfTheirOwn',
    '{{number}} sent as [a contact of its own|contacts of their own]: the target holds ' +
      '[its|their] account as a business account',
  ),
  wording(
    'monitor.liveOps.part.contactsNotWritten',
    "{{number}} not written: a person account's contact goes in with its account",
  ),
];

const LEFT_AS_WRITTEN =
  "{{number}} of them left as it wrote [it|them], without the fields of the source's role";

/** The relations and the roles the platform writes with the records a frozen load sends. */
const MADE_WITH_THEIR_RECORD: readonly Wording[] = [
  wording(
    'monitor.liveOps.part.relationsLinked',
    '{{number}} record(s) linked to the relation the platform makes of their contact with its ' +
      'account, not written',
  ),
  wording(
    'monitor.liveOps.part.relationsGivenWithout',
    '{{number}} of them given without {{apiNames}}, which the target refused ({{refusal}})',
  ),
  wording(
    'monitor.liveOps.part.relationsKeepOwn',
    '{{number}} of them [keeps its|keep their] own value of {{apiNames}}, which the source holds ' +
      'another of',
  ),
  wording(
    'monitor.liveOps.part.reusedAsItIs',
    'a load leaves a record it reuses as it is, and a relation someone has written to since',
  ),
  wording(
    ['monitor.liveOps.part.rolesLeft', 'monitor.liveOps.part.cancelledBeforeUpdate'],
    `${LEFT_AS_WRITTEN}: the load was cancelled before the update`,
  ),
  wording(
    ['monitor.liveOps.part.rolesLeft', 'monitor.liveOps.part.noAnswer'],
    `${LEFT_AS_WRITTEN}: no answer came for it`,
  ),
  wording('monitor.liveOps.part.rolesLeftRefused', `${LEFT_AS_WRITTEN}: {{refusal}}`),
  wording(
    'monitor.liveOps.part.rolesMadeAlike',
    '{{count}} contact role(s) not linked to the one the platform wrote with their opportunity, ' +
      'so written as [read|generated]: the target holds more than one role of their contact under ' +
      'it made with it, within a second, by the same user, and nothing tells which the platform ' +
      'wrote. The opportunity holds the role of its contact more than once',
  ),
];

/** Why every row of an object is held back, by the record types the target cannot give them. */
const RECORD_TYPES: readonly Wording[] = (
  [
    [
      'monitor.liveOps.part.typeInactiveInSource',
      'which is inactive in the source org: no record type of the target org is mapped to it. ' +
        'Map it to one the running user has on {{_}}',
    ],
    [
      'monitor.liveOps.part.typeMissing',
      'which has no active {{_}} record type of that API name in the target org. Create or ' +
        'activate record type {{_}} on {{_}} in the target org, or map it to one the running ' +
        'user has',
    ],
    [
      'monitor.liveOps.part.typeInactive',
      'which is inactive in the target org. Activate record type {{_}} on {{_}} in the target ' +
        'org, or map it to an active one the running user has',
    ],
    [
      'monitor.liveOps.part.typeClosed',
      'which the running user cannot use in the target org. Give the running user access to ' +
        'record type {{_}} on {{_}}, or map it to one they have',
    ],
  ] as const
).map(([key, why]) =>
  wording(key, `{{count}} {{apiName}} [record uses|records use] record type {{typeName}}, ${why}`),
);

/** What someone set in the target before a run came to it, and the run leaves as it is. */
const SET_SINCE: readonly Wording[] = [
  wording(
    'monitor.liveOps.part.lookupsSetSince',
    '{{count}} [lookup|lookups] set to another record since, left as [it is|they are]',
  ),
  wording(
    'monitor.liveOps.part.statusSetSince',
    '{{number}} given another status since, left as [it is|they are]',
  ),
];

/** What a reload keeps for the records that hang from it, and a verdict that could not be kept. */
const KEPT: readonly Wording[] = [
  wording(
    'monitor.liveOps.part.keptByPlatform',
    'kept, the platform does not delete them: {{counted}}',
  ),
  wording(
    'monitor.liveOps.part.keptUnderDeactivated',
    'kept, as records of an object it deactivates hang from them: {{counted}}',
  ),
  wording(
    'monitor.liveOps.part.othersSomeones',
    "of what hangs from them, written by no load of the sas, someone's: {{counted}}",
  ),
  wording(
    'monitor.liveOps.part.othersUntold',
    'of what hangs from them, inactive and written by no load the sas still names: {{counted}} — ' +
      'an earlier reload deactivated them, or someone did: the sas holds loads from before it ' +
      'was recorded',
  ),
  wording(
    'monitor.liveOps.part.verdictNotKept',
    'the verdict could not be written into the manifest: {{refusal}}',
  ),
];

/** Of prices written in another currency than read: a step of a clone says it, then their line. */
export const PRICES_SWAPPED: readonly Wording[] = [
  wording(
    'monitor.liveOps.forge.step.prices.replaced',
    '{{pairs}}: price(s) in a currency the target does not hold active replaced by the ' +
      "source's own price in the currency written, for the same product and price book",
  ),
  wording(
    'monitor.liveOps.forge.step.prices.converted',
    '{{pairs}}: no price in the currency written in the source for the same product and price ' +
      "book, written in it at the amount converted at the source's rates",
  ),
  wording(
    'monitor.liveOps.forge.step.prices.replacedForLines',
    "{{pairs}}: price(s) replaced by the source's own price in the currency of the record their " +
      'lines belong to, for the same product and price book',
  ),
  wording(
    'monitor.liveOps.forge.step.prices.convertedForLines',
    '{{pairs}}: no price in the currency of the record their lines belong to in the source for ' +
      'the same product and price book, written in it at its amount converted',
  ),
  wording(
    'monitor.liveOps.forge.step.prices.leftForLines',
    '{{pairs}}: no price in the currency of the record their lines belong to in the source for ' +
      'the same product and price book, and the price goes in another currency for other lines: ' +
      'the target refuses the lines of a record in it',
  ),
];

/** Every note, those that open on a count a shorter part would take for its own first. */
export const LINE_NOTES: readonly Wording[] = [
  ...HELD_AND_READ_AGAIN,
  ...WITHOUT_A_LOOKUP,
  ...FORESEEN,
  ...WRITTEN_WITHOUT,
  ...PICKLISTS,
  ...PRICES_SWAPPED,
  ...CURRENCIES,
  ...LEFT_TO_THE_PLATFORM,
  ...OF_A_DATASET,
  ...MADE_WITH_THEIR_RECORD,
  ...RECORD_TYPES,
  ...SET_SINCE,
  ...KEPT,
];
