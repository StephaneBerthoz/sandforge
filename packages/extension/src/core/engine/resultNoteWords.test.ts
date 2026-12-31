import type {
  FieldRule,
  ForgePicklistValuesChanged,
  SeedObjectConfig,
  SeedRelation,
  SeedTemplate,
} from '@sandforge/shared';
import { runNoteWords } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { describePicklistChange } from '../../modules/forge/stages/RecordTypePicklists.js';
import { personContactsOfTheClone } from '../../modules/seed/clonePersonAccounts.js';
import { recordParentsRefusals } from '../../modules/seed/existingParents.js';
import { seedPricesNotes } from '../../modules/seed/seedPrices.js';
import { SeedValidator, refusalText } from '../../modules/seed/SeedValidator.js';
import { keyForKind, keylessKindReason } from '../../modules/sync/accountKindKey.js';
import { withDirectRelations } from '../../modules/sync/directRelations.js';
import { parentNotHeldMessage } from '../../modules/sync/matchKeyParents.js';
import { matchKeyNotFoundMessage, resolveMatchKeys } from '../../modules/sync/syncMatchKeys.js';
import { targetRefusalMessage } from '../../modules/sync/targetWriteFields.js';
import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';
import { describesNoField, targetDescribesNoField } from '../metadata/describesNoField.js';
import { savedOf } from '../connection/updateWithoutPost.js';
import { standardAmountsUnreadNotes } from '../common/standardPriceAmounts.js';

/** The keys the panel says a line by. */
const said = (line: string): string[] | undefined =>
  runNoteWords(line)?.words.map(({ key }) => key.replace(/^runNotes\./, ''));

const ACCOUNT_ID = '001000000000001AAA';
const NAMED: FieldRule = {
  fieldApiName: 'Name',
  ruleType: 'static',
  config: { staticValue: 'A' },
} as FieldRule;

const object = (objectApiName: string, fieldRules: readonly object[] = [NAMED]): SeedObjectConfig =>
  ({ objectApiName, recordCount: 5, batchSize: 200, fieldRules }) as unknown as SeedObjectConfig;

const rule = (
  fieldApiName: string,
  ruleType: string,
  config: object,
  more: object = {},
): object => ({
  fieldApiName,
  ruleType,
  config,
  ...more,
});

const relation = (more: Partial<SeedRelation>): SeedRelation =>
  ({
    childObject: 'Contact',
    lookupField: 'AccountId',
    parentObject: 'Account',
    parents: { kind: 'generated' },
    distribution: { mode: 'perParent', count: 2 },
    ...more,
  }) as SeedRelation;

/** What a run says of a template it refuses before its first write. */
const refusals = (
  objects: readonly SeedObjectConfig[],
  relations?: readonly SeedRelation[],
): string[] =>
  new SeedValidator()
    .validate({ id: 't', name: 'T', objects, relations } as unknown as SeedTemplate)
    .errors.map(refusalText);

const lookup = (fieldApiName: string, referenceObject?: string): object =>
  rule(fieldApiName, 'reference', referenceObject === undefined ? {} : { referenceObject });

describe('what a result says before its first record, as the panel is told it', () => {
  it.each<[what: string, errors: string[], keys: string[][]]>([
    ['an object with no field to fill', refusals([object('Account', [])]), [['template.noField']]],
    [
      'rules with nothing to draw from',
      refusals([
        object('Account', [
          lookup('ParentId'),
          rule('Rating', 'picklist_random', {}),
          rule('Phone', 'faker', {}),
        ]),
      ]),
      [
        ['template.place', 'template.referenceWithoutObject'],
        ['template.place', 'template.picklistWithoutValue'],
        ['template.place', 'template.fakerWithoutMethod'],
      ],
    ],
    [
      'rules that would write no value of the field',
      refusals([
        object('Account', [
          rule('Phone', 'faker', { fakerMethod: 'phone.nope' }),
          rule('Seats__c', 'ai_generate', {}, { fieldType: 'number' }),
          rule('Site', 'regex', {}),
          rule('Sic', 'regex', { regexPattern: '\\d{4} "x"' }),
          rule('Fax', 'formula', {}),
          rule('Website', 'formula', { formula: 'IF("a", Name, "b")' }),
          rule('Tier__c', 'from_csv', {}),
        ]),
      ]),
      [
        'template.fakerUnknown',
        'template.aiWritesText',
        'template.regexWithoutPattern',
        'template.regexExpression',
        'template.formulaWithoutText',
        'template.formulaComputed',
        'template.fromCsv',
      ].map((key) => [key, 'template.nothingWritten']),
    ],
    [
      'relations it cannot honour',
      refusals(
        [object('Contact'), object('Case')],
        [
          relation({ childObject: 'Asset' }),
          relation({}),
          relation({ lookupField: 'ReportsToId', parentObject: 'Contact' }),
        ],
      ),
      [
        ['template.relationOnNoObject'],
        ['template.relationWithoutParents'],
        ['template.relationWithoutParents'],
        ['template.relationsTwice'],
        ['template.relationOnItself'],
      ],
    ],
    [
      'a reference to an object it does not write, of one of two entries',
      refusals([object('Contact'), object('Contact', [NAMED, lookup('AccountId', 'Account')])]),
      [['template.placeOfEntry', 'template.referenceToNoObject']],
    ],
    [
      'an object that waits for itself',
      refusals([object('Account', [NAMED, lookup('ParentId', 'Account')])]),
      [['template.circle.itself', 'template.nothingWritten']],
    ],
    [
      'an object given twice that waits for itself',
      refusals([object('Account'), object('Account', [NAMED, lookup('ParentId', 'Account')])]),
      [
        [
          'template.placeOfEntry',
          'template.circle.itselfWhicheverEntry',
          'template.nothingWritten',
        ],
      ],
    ],
    [
      'objects that wait for one another',
      refusals([
        object('Account', [NAMED, lookup('Main__c', 'Contact')]),
        object('Contact', [NAMED, lookup('AccountId', 'Account')]),
      ]),
      [['template.circle.oneAnother', 'template.nothingWritten']],
    ],
    [
      'objects that wait for one another through one of two entries',
      refusals([
        object('Account'),
        object('Account', [NAMED, lookup('Main__c', 'Contact')]),
        object('Contact', [NAMED, lookup('AccountId', 'Account')]),
      ]),
      [['template.placeOfEntry', 'template.circle.oneEntry', 'template.nothingWritten']],
    ],
    [
      'objects that wait for one another through two of three entries',
      refusals([
        object('Account'),
        object('Account', [NAMED, lookup('Main__c', 'Contact')]),
        object('Account', [NAMED, lookup('Main__c', 'Contact')]),
        object('Contact', [NAMED, lookup('AccountId', 'Account')]),
      ]),
      [['template.placeOfEntry', 'template.circle.entries', 'template.nothingWritten']],
    ],
  ])('words %s', (_, errors, keys) => {
    expect(errors.map(said)).toEqual(keys);
  });

  it('words the parents a relation names by id and the org does not give', async () => {
    const named = [
      relation({ parents: { kind: 'records', ids: [ACCOUNT_ID, '001000000000002AAA'] } }),
    ];
    const lines = [
      ...(await recordParentsRefusals(named, { keyPrefixOf: async () => '003' })),
      ...(await recordParentsRefusals(named, {})),
      ...(await recordParentsRefusals(named, {
        presentIds: async () => Promise.reject(new Error('gone')),
      })),
      ...(await recordParentsRefusals(named, { presentIds: async () => [ACCOUNT_ID] })),
    ];
    expect(lines.map(said)).toEqual([
      ['parents.otherObject', 'parents.nothingWritten', 'parents.giveTheirIds'],
      ['parents.notChecked', 'parents.nothingWritten'],
      ['parents.unread', 'parents.nothingWritten'],
      ['parents.gone', 'parents.nothingWritten', 'parents.runAgain'],
    ]);
  });
});

describe('what a result says of the records it did not send, as the panel is told it', () => {
  /** Why the contact of a person account is held back, its account in the copy or not. */
  const heldBack = async (input: {
    copied?: string[];
    accountsRead?: string[];
    broke?: boolean;
  }): Promise<string> => {
    const found = await personContactsOfTheClone({
      objectApiName: 'Contact',
      rows: [{ Id: '003000000000001AAA', AccountId: ACCOUNT_ID, IsPersonAccount: true }],
      target: { fields: [{ name: 'IsPersonAccount' }] } as never,
      copied: new Set(input.copied ?? []),
      ...(input.accountsRead ? { accountsRead: new Set(input.accountsRead) } : {}),
      writtenAs: () => undefined,
      query: async () => {
        if (input.broke) throw new Error('gone');
        return [];
      },
    });
    return [...found.heldBack.values()].join('\n');
  };

  it('words the contact of a person account the copy did not write', async () => {
    const lines = [
      await heldBack({}),
      await heldBack({ copied: ['Account'], accountsRead: [ACCOUNT_ID] }),
      await heldBack({ copied: ['Account'], accountsRead: [] }),
      await heldBack({ copied: ['Account'] }),
      await heldBack({ broke: true }),
    ];
    expect(lines.map((line) => runNoteWords(line)?.before)).toEqual([
      ...Array.from({ length: 4 }, () => 'PERSON_ACCOUNT_NOT_WRITTEN: '),
      'PERSON_CONTACT_NOT_LOOKED_UP: ',
    ]);
    expect(lines.map(said)).toEqual([
      ['person.accountNotCopied'],
      ['person.accountRefused'],
      ['person.accountFilteredOut'],
      ['person.accountNotWritten'],
      ['person.contactNotLookedUp'],
    ]);
  });

  it('words an object either org describes without a field', () => {
    // What a clone and a frozen dataset say of the source, and a clone of the target.
    expect(runNoteWords(describesNoField('Contact', 'source org'))).toEqual({
      before: '',
      words: [{ key: 'runNotes.describe.sourceNoField', params: { object: 'Contact' } }],
      after: '',
    });
    expect(said(targetDescribesNoField('Contact'))).toEqual(['describe.targetNoField']);
    // An Autopilot run leaves the object out, in the words of a Sync.
    const leftOut = [
      targetRefusalMessage('Contact', 'noFieldToSet'),
      targetRefusalMessage('Contact', 'notInTarget'),
      targetRefusalMessage('Contact', 'unread', 'INSUFFICIENT_ACCESS: no access'),
    ];
    expect(leftOut.map(said)).toEqual([
      ['describe.nothingToSet'],
      ['describe.notInTarget'],
      ['describe.targetUnread'],
    ]);
  });

  it('words the write a stop cut short', () => {
    expect(said(new WriteCancelledError('Contact').message)).toEqual(['stopped.beforeAny']);
    expect(
      said(
        new WriteCancelledError('Contact', [
          { success: true, errors: [] },
          { success: true, errors: [] },
        ]).message,
      ),
    ).toEqual(['stopped.afterSome']);
  });

  it('words the answer to an update that came and could not be read', () => {
    let unread = '';
    try {
      savedOf({}, 1);
    } catch (err) {
      unread = (err as Error).message;
    }
    expect(said(unread)).toEqual(['answer.updateUnread']);
  });

  it('words a key of a Sync that finds no record of the target, several, or none can tell', async () => {
    const fields = [{ name: 'Code__c', kind: 'text' }] as never;
    const { rows } = await resolveMatchKeys({
      objectApiName: 'Contact',
      fields,
      rows: [{ Code__c: 'A' }, { Code__c: 'B' }, { Code__c: 'B' }, { Code__c: null }],
      query: async () => [
        { Id: '003000000000001AAA', Code__c: 'A' },
        { Id: '003000000000002AAA', Code__c: 'A' },
      ],
    });
    const lines = rows.map((row) => ('refused' in row ? row.message : ''));
    expect([...lines, matchKeyNotFoundMessage('Contact', fields)].map(said)).toEqual([
      ['key.ambiguous'],
      ['key.repeated'],
      ['key.repeated'],
      ['key.empty'],
      ['key.notFound'],
    ]);
  });

  it('words a key of a Sync that names a parent the target does not hold, and the ways out', () => {
    const fields = [{ name: 'AccountId' }, { name: 'LastName' }] as never;
    const refused = (object: string, field: string, parents: readonly string[]): string =>
      parentNotHeldMessage(object, fields, field, parents);

    expect(
      [
        refused('Contact', 'AccountId', ['Account']),
        refused('Task', 'WhatId', ['Account', 'Case']),
        refused('Account', 'ParentId', ['Account']),
        refused('Case', 'Source__c', ['Case', 'Account']),
      ].map(said),
    ).toEqual([
      ['key.parentNotHeld', 'key.copyThatParent'],
      ['key.someParentNotHeld', 'key.copyThatParent'],
      ['key.parentNotHeld', 'key.matchOnAnExternalId'],
      ['key.someParentNotHeld', 'key.matchOnAnExternalId'],
    ]);
    expect(runNoteWords(refused('Contact', 'AccountId', ['Account']))).toMatchObject({
      before: 'MATCH_KEY_PARENT_NOT_FOUND: ',
      words: [
        {
          params: {
            fields: 'AccountId, LastName',
            field: 'AccountId',
            parent: 'Account',
            object: 'Contact',
          },
        },
        {},
      ],
    });
  });

  it('words the relations of contacts a Sync did not look up', () => {
    const { errors } = withDirectRelations({ errors: [], skipped: 0 } as never, {
      unread: 'INVALID_FIELD: no.',
    });
    expect(errors.map(said)).toEqual([['relations.notLookedUp']]);
  });

  it.each([
    ['the run was stopped before they were updated', 'relations.stopped'],
    ['the run was cancelled before it was updated', 'relations.stopped'],
    ['the clone was stopped before they were updated', 'relations.stopped'],
    ['The run was stopped before they were given them.', 'relations.stopped'],
    ['the load was cancelled before the update', 'relations.loadStopped'],
    ['This run cannot read the target.', 'relations.cannotRead'],
    ['This run cannot update the target.', 'relations.cannotUpdate'],
    [
      'the platform created the relation, and no update sets a field of its creation',
      'relations.setAtCreation',
    ],
    [
      "The opportunities' insert did not say which record each id it answered is.",
      'relations.idsUntold',
    ],
    ['The org gave no answer for it.', 'answer.none'],
    ['No result returned for the relation update', 'answer.none'],
    ['No result returned for the status update', 'answer.none'],
    ['No result returned for the record', 'answer.none'],
    ['No result returned for record', 'answer.none'],
    ['No result returned by Bulk API job', 'answer.noneOfTheJob'],
    ['Record not processed by Bulk API job', 'answer.notProcessed'],
    [
      '4 record(s) the target refused for a lookup it does not have could not be written again without A__c: gone',
      'again.lookup',
    ],
    [
      '4 record(s) the target refused on fields it named could not be written again without A__c, B__c: gone',
      'again.fields',
    ],
    [
      '4 record(s) the target requires a value of A__c, B__c for, whose list refused theirs, could not be written again with one it takes there: gone',
      'again.valueOfItsList',
    ],
    [
      '4 record(s) the target already holds could not be written again without A__c, which it takes only as a record is created: gone',
      'again.held',
    ],
    ['Cancelled before Account, Contact were synced.', 'stopped.objects'],
    ['Cancelled before Contact was synced.', 'stopped.oneObject'],
    [
      'Cancelled before 2 person accounts were given the fields of their contact: the next run gives them.',
      'stopped.personAccounts',
    ],
    [
      'Cancelled while the files of Contact were copied: those copied stay in the target, the others are copied by the next run.',
      'stopped.files',
    ],
    [
      'Cancelled while the lookups earlier runs left owed were set: those not set stay owed.',
      'stopped.owed',
    ],
    [
      'Cancelled while the records the source deleted were deleted in the target: the next run looks for those left.',
      'stopped.deletions',
    ],
    ['Cancelled.', 'stopped.cancelled'],
    [
      "Not written: a person account's contact goes in with its account, which the dataset does not hold",
      'load.personNotInDataset',
    ],
    [
      "Not written: a person account's contact goes in with its account, which the load did not write",
      'load.personAccountNotWritten',
    ],
    [
      'Not present in target org: gone. Deploy it to the target, or give the loading user Read on it, then load again; or leave it out of the configuration (excludedObjects) and extract again',
      'load.notInTarget',
    ],
    ['Not createable in target org: the running user may not insert it', 'load.notCreateable'],
    ['Not written again without A__c: the load was cancelled first', 'forge.call.notWithout'],
    [
      'Not written again with A__c set to "New", B__c set to "Old": the load was cancelled first',
      'load.notWith',
    ],
    [
      'Not written again without A__c and with B__c set to "Old": no answer came for it',
      'load.notWithoutAndWith',
    ],
    [
      'Not written again with another form of Phone that reaches no one: no answer came for it',
      'forge.call.notInAnotherForm',
    ],
    [
      'Not written again without Fax and with another form of Phone that reaches no one: gone',
      'load.notReformedWithout',
    ],
    [
      'Not written again with another form of Phone that reaches no one and with A__c set to "New": gone',
      'load.notReformedAndWith',
    ],
    [
      'Not written again without Fax and with another form of Phone that reaches no one and with A__c set to "New": gone',
      'load.notReformedWithoutAndWith',
    ],
    [
      '3 record(s) the target refused for some of their fields could not be written again with another form of Email, Phone that reaches no one: gone',
      'again.forms',
    ],
    [
      '1 record(s) the target refused for some of their fields could not be written again with another form of Email that reaches no one, or without Tier__c: gone',
      'again.formsOrWithout',
    ],
    [
      '2 record(s) refused on Email, Phone could not be written again with another form of them, or without them: gone',
      'seed.notReformedAgain',
    ],
    [
      'Status set to Draft for the purge, and left there: Activated could not be given back — gone',
      'purge.leftAtDraft',
    ],
    [
      "Not checked: the purge could not read it before its delete, nor after — gone, or out of the session's sight",
      'purge.outOfSight',
    ],
    [
      'Not checked: not read back once the purge was through, to tell whether deleting a parent after it deleted it too — gone',
      'purge.notReadBack',
    ],
    ['Execution failed for Contact', 'stopped.object'],
  ])('words: %s', (line, key) => {
    expect(said(line)).toEqual([key]);
  });

  it('words what a run stopped by its own file never reached, after why it stopped', () => {
    const line = 'The disk is full (ENOSPC). Stopped before Contact, Case were synced.';
    expect(runNoteWords(line)).toEqual({
      before: 'The disk is full (ENOSPC). ',
      words: [{ key: 'runNotes.stopped.notReached', params: { names: 'Contact, Case' } }],
      after: '',
    });
  });

  it('words a value the run left out or replaced, after the refusal of its record', () => {
    const change = (over: Partial<ForgePicklistValuesChanged>): string =>
      describePicklistChange({
        objectApiName: 'Case',
        field: 'Level__c',
        reason: 'not-in-target',
        rows: 1,
        values: ['Urgent'],
        ...over,
      }).replace(' on 1 row:', ':');
    const does = "the source's record what the target does not take: ";
    const refused = 'REQUIRED_FIELD_MISSING: Required fields are missing: [Level__c] ';
    const read = (line: string): unknown => runNoteWords(`${refused}${line}`);
    const left = { key: 'runResults.picklists.leftOut', params: {} };
    const notInTarget = { key: 'runResults.picklists.notInTarget', params: {} };
    const changed = (outcome: object, reason: object = notInTarget): object => ({
      key: 'runNotes.autopilot.valueChanged',
      params: { field: 'Level__c', text: '"Urgent"', reason: [reason], outcome: [outcome] },
    });

    expect(read(`(the run left out of ${does}${change({})})`)).toEqual({
      before: refused,
      words: [{ key: 'runNotes.autopilot.leftOut', params: { changes: [changed(left)] } }],
      after: '',
    });
    expect(
      read(
        `(the run left out of ${does}${change({ reason: 'record-type', recordType: 'Web, new' })}` +
          `; ${change({ values: [], reason: 'controlling-value', controllingField: 'Type' })}` +
          `; it replaced in ${does}${change({ replacedBy: 'High', replacement: 'first' })})`,
      ),
    ).toEqual({
      before: refused,
      words: [
        {
          key: 'runNotes.autopilot.leftOutAndReplaced',
          params: {
            changes: [
              changed(left, {
                key: 'runResults.picklists.recordType',
                params: { recordType: 'Web, new' },
              }),
              {
                key: 'runNotes.autopilot.valueChangedNotShown',
                params: {
                  field: 'Level__c',
                  reason: [
                    { key: 'runResults.picklists.controllingValue', params: { field: 'Type' } },
                  ],
                  outcome: [left],
                },
              },
            ],
            replaced: [
              changed({
                key: 'runResults.picklists.replacedFirstOfList',
                params: { value: 'High' },
              }),
            ],
          },
        },
      ],
      after: '',
    });
    expect(
      read(
        `(the run replaced in ${does}${change({ replacedBy: 'High', replacement: 'first', firstOf: 'record-type' })})`,
      ),
    ).toMatchObject({
      words: [
        {
          params: {
            changes: [
              changed({
                key: 'runResults.picklists.replacedFirstOfItsType',
                params: { value: 'High' },
              }),
            ],
          },
        },
      ],
    });
    expect(
      read(
        `(the run replaced in ${does}${change({ replacedBy: 'High', replacement: 'first', recordType: 'Web' })})`,
      ),
    ).toEqual({
      before: refused,
      words: [
        {
          key: 'runNotes.autopilot.replaced',
          params: {
            changes: [
              changed({
                key: 'runResults.picklists.replacedFirst',
                params: { value: 'High', recordType: 'Web' },
              }),
            ],
          },
        },
      ],
      after: '',
    });
    // Of a list the run emptied itself, no value read; and what the user chose, or the target keeps.
    const outcomeOf = (over: Partial<ForgePicklistValuesChanged>): unknown =>
      read(`(the run replaced in ${does}${change(over)})`);
    const given = { replacedBy: 'High', replacement: 'first', firstOf: 'record-type' } as const;
    expect(outcomeOf({ reason: 'anonymized', values: [], ...given })).toMatchObject({
      words: [
        {
          params: {
            changes: [
              {
                key: 'runNotes.autopilot.valueEmptied',
                params: {
                  field: 'Level__c',
                  reason: [{ key: 'runResults.picklists.anonymized', params: {} }],
                  outcome: [
                    {
                      key: 'runResults.picklists.replacedFirstOfItsType',
                      params: { value: 'High' },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    });
    expect(outcomeOf({ replacedBy: 'High', replacement: 'decision' })).toMatchObject({
      words: [
        {
          params: {
            changes: [
              changed({ key: 'runResults.picklists.replacedDecision', params: { value: 'High' } }),
            ],
          },
        },
      ],
    });
    expect(outcomeOf({ keptInTarget: true })).toMatchObject({
      words: [
        {
          params: { changes: [changed({ key: 'runResults.picklists.keptInTarget', params: {} })] },
        },
      ],
    });
  });

  it.each([
    ['person', 'key.ofAPersonAccount', 'key.matchPersonAccounts'],
    ['business', 'key.ofABusinessAccount', 'key.matchBusinessAccounts'],
  ] as const)(
    'words the key a %s account is found by, after the one it holds none of',
    (kind, ...keys) => {
      const line =
        'MATCH_KEY_EMPTY: Name is empty as the run writes it, so no Account record of the target ' +
        `can be found by its key (Name). Not written. ${keylessKindReason(kind)}. ${keyForKind(kind)}`;
      expect(said(line)).toEqual(['key.empty', ...keys]);
    },
  );

  it('words who may do what with a file, after its title', () => {
    expect(
      said(
        'ContentDocumentLink: Terms: Those who see it from the record it was published on may ' +
          'view it, where the source lets them do with it what they may do with the record: no.',
      ),
    ).toEqual(['forge.file.otherRights']);
  });

  it('words how many prices went in at the target’s standard one, and why others went at their own', () => {
    expect(
      seedPricesNotes({ atStandard: 3, unread: 'INSUFFICIENT_ACCESS' }).map(
        (note) => runNoteWords(note)?.words,
      ),
    ).toEqual([
      [{ key: 'runResults.pricesAtStandard', params: { count: 3 } }],
      [{ key: 'runResults.prices.standardUnread', params: { why: 'INSUFFICIENT_ACCESS' } }],
    ]);
    // A copy says it after what the target refused the price for.
    const [unread] = standardAmountsUnreadNotes('INSUFFICIENT_ACCESS');
    expect(runNoteWords(`FIELD_INTEGRITY_EXCEPTION: field integrity exception ${unread}`)).toEqual({
      before: 'FIELD_INTEGRITY_EXCEPTION: field integrity exception ',
      words: [{ key: 'runResults.prices.standardUnread', params: { why: 'INSUFFICIENT_ACCESS' } }],
      after: '',
    });
  });
});
