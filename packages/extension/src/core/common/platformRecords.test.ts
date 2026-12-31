import { describe, it, expect, vi } from 'vitest';
import {
  A_USER,
  DELETED_PAST_DRAFT,
  RowsLeftToThePlatform,
  STATUS_LIFECYCLES,
  STATUS_NEEDS_CHILDREN,
  directAccountContactRelations,
  draftStartOf,
  emailOnACase,
  emailWriteEdges,
  existingActivityRelations,
  existingSellingModelOptions,
  giveLinkedRelationsTheirFlags,
  accountKindOf,
  accountKindRequiring,
  heldToAccountKind,
  isPersonAccountField,
  isPersonAccountRow,
  leftOutForAccountKind,
  leftToThePlatformNote,
  leftToThePlatformReason,
  leftToThePlatformSummary,
  lookupsThePlatformFills,
  opportunitiesOfOwnersSoql,
  opportunityOwnersSoql,
  opportunityTeamOf,
  opportunityTeamOfSoql,
  opportunityTeamSoql,
  opportunityTeamWriteEdges,
  accountsOfPersonContactsSoql,
  personAccountWriteEdges,
  contactRelationWriteEdges,
  personContactsOfAccounts,
  personContactsSoql,
  recordsByNaturalKey,
  fieldsThatTellRowsNotSent,
  notSentByACopy,
  rowsACopySends,
  rowsNotThePlatforms,
  standardPriceIds,
  statusCategories,
  tasksWrittenWithEmails,
  waitsForItsTask,
  withTheRelationItIs,
  fieldsOfMadeWithItsParent,
  madeWithItsParent,
  writtenByThePlatform,
  writtenWithWords,
  asMadeWithItsOpportunity,
  contactRolesOf,
  contactRolesOfSoql,
  contactRolesSoql,
  madeWithItsOpportunity,
  platformRolesOf,
  rolesMadeAlikeWords,
  rolesThePlatformWrote,
  rolesThePlatformWrites,
  whatFillsItIn,
  type RelationUpdate,
  type SoqlQuery,
} from './platformRecords.js';
import { EMAIL_RELATION_UNTIED, emailRelationUntied } from './emailRelations.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { TeamSellingOrg } from '../../test/teamSellingOrg.js';

describe('standardPriceIds', () => {
  it('names the entries of the standard price book among those asked about', async () => {
    const query = vi.fn<SoqlQuery>(async () => [{ Id: '01uSTD' }]);

    const found = await standardPriceIds(query, ['01uSTD', '01uCUSTOM']);

    expect(query).toHaveBeenCalledWith(
      "SELECT Id FROM PricebookEntry WHERE Id IN ('01uSTD', '01uCUSTOM') AND Pricebook2.IsStandard = true",
    );
    expect([...found]).toEqual(['01uSTD']);
  });

  it('asks about two hundred entries at a time, and nothing for none', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);

    await standardPriceIds(query, []);
    expect(query).not.toHaveBeenCalled();
    await standardPriceIds(
      query,
      Array.from({ length: 201 }, (_, i) => `01u${String(i).padStart(3, '0')}`),
    );
    expect(query).toHaveBeenCalledTimes(2);
  });
});

describe('madeWithItsParent', () => {
  it.each([
    ['Contact', { IsPersonAccount: true }, { IsPersonAccount: false }],
    ['AccountContactRelation', { IsDirect: true }, { IsDirect: false }],
    ['FeedItem', { Type: 'CreateRecordEvent' }, { Type: 'TextPost' }],
    ['FeedItem', { Type: 'TrackedChange' }, { Type: 'ContentPost' }],
    ['TaskRelation', { IsWhat: true }, { IsWhat: false }],
  ])('tells the %s the platform made from the one somebody did', (object, made, other) => {
    expect(madeWithItsParent(object, made)).toBe(true);
    expect(madeWithItsParent(object, other)).toBe(false);
    // Read without the field that tells, it is taken for somebody's.
    expect(madeWithItsParent(object, {})).toBe(false);
    expect(fieldsOfMadeWithItsParent(object)).toEqual(expect.arrayContaining(Object.keys(made)));
  });

  it('takes a relation of an email for one of its email, whomever it is tied to', () => {
    expect(fieldsOfMadeWithItsParent('EmailMessageRelation')).toEqual([]);
    expect(madeWithItsParent('EmailMessageRelation', { Id: '0CZA' })).toBe(true);
    expect(madeWithItsParent('EmailMessageRelation', { Id: '0CZA', RelationId: '003A' })).toBe(
      true,
    );
  });

  it('reads no field of an object the platform makes no row of', () => {
    expect(fieldsOfMadeWithItsParent('Opportunity')).toEqual([]);
    expect(madeWithItsParent('Opportunity', { Id: '006A' })).toBe(false);
  });
});

describe('writtenByThePlatform', () => {
  it('names a tracked change as a feed item the platform writes itself', () => {
    expect(writtenByThePlatform('FeedItem', { Id: '0D5A', Type: 'TrackedChange' })).toEqual({
      field: 'Type',
      value: 'TrackedChange',
      noun: 'tracked change',
    });
  });

  it('leaves to the insert a post, a feed item of a type it cannot say is refused, and other objects', () => {
    expect(writtenByThePlatform('FeedItem', { Id: '0D5A', Type: 'TextPost' })).toBeUndefined();
    expect(writtenByThePlatform('FeedItem', { Id: '0D5A', Type: 'CallLogPost' })).toBeUndefined();
    expect(writtenByThePlatform('FeedItem', { Id: '0D5A' })).toBeUndefined();
    expect(writtenByThePlatform('Task', { Id: '00TA', Type: 'TrackedChange' })).toBeUndefined();
  });

  it("names a task's relation to its what, however the API spells the flag, and leaves a relation to a who to the insert", () => {
    const what = {
      field: 'IsWhat',
      value: true,
      noun: 'what relation',
      from: "the task's WhatId",
    };

    expect(writtenByThePlatform('TaskRelation', { Id: '0RTA', IsWhat: true })).toEqual(what);
    expect(writtenByThePlatform('TaskRelation', { Id: '0RTA', IsWhat: 'true' })).toEqual(what);
    expect(writtenByThePlatform('TaskRelation', { Id: '0RTB', IsWhat: false })).toBeUndefined();
    expect(writtenByThePlatform('TaskRelation', { Id: '0RTC', IsWhat: '' })).toBeUndefined();
    expect(writtenByThePlatform('TaskRelation', { Id: '0RTD' })).toBeUndefined();
  });

  it("names an event's relation to its what, as a task's, and leaves one to a who or an invitee to the insert", () => {
    const what = {
      field: 'IsWhat',
      value: true,
      noun: 'what relation',
      from: "the event's WhatId",
    };

    expect(writtenByThePlatform('EventRelation', { Id: '0REA', IsWhat: true })).toEqual(what);
    expect(writtenByThePlatform('EventRelation', { Id: '0REA', IsWhat: 'true' })).toEqual(what);
    expect(
      writtenByThePlatform('EventRelation', { Id: '0REB', IsWhat: false, IsParent: true }),
    ).toBeUndefined();
    expect(
      writtenByThePlatform('EventRelation', { Id: '0REC', IsWhat: false, IsInvitee: true }),
    ).toBeUndefined();
  });

  it("names a relation of an email by address alone as one the platform writes from the email's addresses", () => {
    const relation = {
      field: 'RelationId',
      empty: true,
      noun: 'email relation',
      from: "the email's addresses",
    };

    expect(
      writtenByThePlatform('EmailMessageRelation', {
        Id: '0CZA',
        RelationType: 'ToAddress',
        RelationAddress: 'someone@example.com',
      }),
    ).toEqual(relation);
    expect(writtenByThePlatform('EmailMessageRelation', { Id: '0CZB' })).toEqual(relation);
    expect(writtenByThePlatform('EmailMessageRelation', { Id: '0CZC', RelationId: null })).toEqual(
      relation,
    );
    expect(writtenByThePlatform('EmailMessageRelation', { Id: '0CZD', RelationId: '' })).toEqual(
      relation,
    );
    expect(writtenByThePlatform('EmailMessage', { Id: '02sA' })).toBeUndefined();
  });

  it('leaves to a copy the relation of an email tied to a contact, a lead or a user', () => {
    expect(
      writtenByThePlatform('EmailMessageRelation', {
        Id: '0CZA',
        RelationId: '003A',
        RelationType: 'ToAddress',
        RelationAddress: 'someone@example.com',
      }),
    ).toBeUndefined();
  });
});

describe('withTheRelationItIs', () => {
  it('says a task relation whose IsWhat was cleared is to its what when it names neither a contact nor a lead', () => {
    expect(
      withTheRelationItIs('TaskRelation', { RelationId: 'Quote-000014', IsWhat: '' }, 'Quote'),
    ).toEqual({ RelationId: 'Quote-000014', IsWhat: true });
    expect(
      withTheRelationItIs('TaskRelation', { RelationId: 'Account-000001' }, 'Account'),
    ).toEqual({ RelationId: 'Account-000001', IsWhat: true });
  });

  it('leaves a relation to a contact or a lead, one that says what it is, one naming an unknown record, and other objects as they are', () => {
    const toContact = { RelationId: 'Contact-000001', IsWhat: '' };
    const said = { RelationId: 'Quote-000001', IsWhat: false };
    const unknown = { RelationId: '0Q0000000000001', IsWhat: '' };
    const feedItem = { ParentId: 'Quote-000001', IsWhat: '' };

    expect(withTheRelationItIs('TaskRelation', toContact, 'Contact')).toBe(toContact);
    expect(withTheRelationItIs('TaskRelation', { ...toContact }, 'Lead')).toEqual(toContact);
    expect(withTheRelationItIs('TaskRelation', said, 'Quote')).toBe(said);
    expect(withTheRelationItIs('TaskRelation', unknown, undefined)).toBe(unknown);
    expect(withTheRelationItIs('FeedItem', feedItem, 'Quote')).toBe(feedItem);
  });

  it('says an event relation whose IsWhat was cleared is to its what when it names no who and no invitee', () => {
    const toOpportunity = { RelationId: 'Opportunity-000001', IsWhat: '' };
    const toContact = { RelationId: 'Contact-000001', IsWhat: '' };
    const toUser = { RelationId: '005000000000001AAA', IsWhat: '' };
    const toRoom = { RelationId: '023000000000001AAA', IsWhat: '' };

    expect(withTheRelationItIs('EventRelation', toOpportunity, 'Opportunity')).toEqual({
      RelationId: 'Opportunity-000001',
      IsWhat: true,
    });
    expect(withTheRelationItIs('EventRelation', toContact, 'Contact')).toBe(toContact);
    expect(withTheRelationItIs('EventRelation', toUser, 'User')).toBe(toUser);
    expect(withTheRelationItIs('EventRelation', toRoom, 'Calendar')).toBe(toRoom);
  });
});

describe('emailOnACase', () => {
  it('says an email is on a case when its ParentId holds one, or its RelatedToId names one', () => {
    expect(emailOnACase({ ParentId: '500T' })).toBe(true);
    expect(emailOnACase({ RelatedToId: '500000000000001AAA' })).toBe(true);
    expect(emailOnACase({ ParentId: '', RelatedToId: '500000000000001AAA' })).toBe(true);
  });

  it('says an email related to anything else, or to nothing, is not', () => {
    expect(emailOnACase({ ParentId: '' })).toBe(false);
    expect(emailOnACase({ RelatedToId: '0Q0T' })).toBe(false);
    expect(emailOnACase({ RelatedToId: '' })).toBe(false);
    expect(emailOnACase({})).toBe(false);
  });

  it('tells the object of a reference id by the resolver it is given', () => {
    const objectOf = (id: string): string | undefined =>
      ({ 'Case-000001': 'Case', 'Quote-000001': 'Quote' })[id];

    expect(emailOnACase({ RelatedToId: 'Case-000001' }, objectOf)).toBe(true);
    expect(emailOnACase({ RelatedToId: 'Quote-000001' }, objectOf)).toBe(false);
    expect(emailOnACase({ RelatedToId: 'Case-000001' })).toBe(false);
  });
});

describe('lookupsThePlatformFills', () => {
  it("names an email's task on an email that is not on a case, and nothing on one that is", () => {
    expect(
      lookupsThePlatformFills('EmailMessage', { ActivityId: '00TT', RelatedToId: '0Q0T' }),
    ).toEqual(['ActivityId']);
    expect(
      lookupsThePlatformFills('EmailMessage', { ActivityId: '00TT', ParentId: '500T' }),
    ).toEqual([]);
  });

  it('keeps the task of an email related to a case through RelatedToId alone', () => {
    // The platform takes it: "ActivityId can only be specified for emails on
    // cases", and an email whose RelatedToId is a case is one.
    expect(
      lookupsThePlatformFills('EmailMessage', {
        ActivityId: '00TT',
        RelatedToId: '500000000000001AAA',
      }),
    ).toEqual([]);
  });

  it('names the task of an email on a case that is tied to somebody, which Salesforce writes again', () => {
    const email = { ActivityId: '00TT', ParentId: '500T' };

    expect(lookupsThePlatformFills('EmailMessage', email, true)).toEqual(['ActivityId']);
    expect(lookupsThePlatformFills('Task', email, true)).toEqual([]);
  });

  it('names nothing on other objects', () => {
    expect(lookupsThePlatformFills('Task', { ActivityId: '00TT' })).toEqual([]);
    expect(lookupsThePlatformFills('Case', { ParentId: '500T' })).toEqual([]);
  });
});

describe('emailWriteEdges', () => {
  it('writes the emails before the tasks', () => {
    expect(emailWriteEdges(new Set(['EmailMessage', 'Task', 'Account']))).toEqual([
      {
        sourceObject: 'EmailMessage',
        targetObject: 'Task',
        relationshipName: 'EmailMessageBeforeTask',
        type: 'lookup',
        required: true,
      },
    ]);
  });

  it('writes the emails and their relations after whom they are tied to, and the relations before the tasks', () => {
    const edges = emailWriteEdges(
      new Set(['EmailMessageRelation', 'Contact', 'Lead', 'Task', 'Account']),
    );

    expect(edges.map(({ sourceObject, targetObject }) => [sourceObject, targetObject])).toEqual([
      ['Contact', 'EmailMessageRelation'],
      ['Lead', 'EmailMessageRelation'],
      ['EmailMessageRelation', 'Task'],
    ]);
  });

  it('writes the emails after the people whose copies tell whether they are tied', () => {
    const edges = emailWriteEdges(new Set(['EmailMessage', 'Contact', 'Lead']));

    expect(edges.map(({ sourceObject, targetObject }) => [sourceObject, targetObject])).toEqual([
      ['Contact', 'EmailMessage'],
      ['Lead', 'EmailMessage'],
    ]);
  });

  it('writes the feed after what Salesforce posts to it by itself', () => {
    const edges = emailWriteEdges(
      new Set(['FeedItem', 'EmailMessage', 'Task', 'Event', 'CaseComment', 'CaseArticle', 'Case']),
    );

    expect(
      edges.flatMap(({ sourceObject, targetObject }) =>
        targetObject === 'FeedItem' ? [sourceObject] : [],
      ),
    ).toEqual(['EmailMessage', 'CaseComment', 'Task', 'Event', 'CaseArticle']);
  });

  it('orders nothing in a run that does not write both', () => {
    expect(emailWriteEdges(new Set(['EmailMessage', 'Account']))).toEqual([]);
    expect(emailWriteEdges(new Set(['Task', 'Account']))).toEqual([]);
  });
});

describe('waitsForItsTask', () => {
  it('holds back an email on a case that names its task', () => {
    expect(waitsForItsTask({ ActivityId: '00TT', ParentId: '500T' })).toBe(true);
    expect(waitsForItsTask({ ActivityId: '00TT', RelatedToId: '500000000000001AAA' })).toBe(true);
    // A frozen dataset names its records by reference ids, which its index resolves.
    const objectOf = (id: string): string | undefined => (id === 'ref-7' ? 'Case' : undefined);
    expect(waitsForItsTask({ ActivityId: 'ref-3', RelatedToId: 'ref-7' }, objectOf)).toBe(true);
    expect(waitsForItsTask({ ActivityId: 'ref-3', RelatedToId: 'ref-8' }, objectOf)).toBe(false);
  });

  it('lets through an email on a case that names no task, and every other email', () => {
    expect(waitsForItsTask({ ActivityId: '', ParentId: '500T' })).toBe(false);
    expect(waitsForItsTask({ ParentId: '500T' })).toBe(false);
    expect(waitsForItsTask({ ActivityId: '00TT', RelatedToId: '0Q0T' })).toBe(false);
  });
});

describe('tasksWrittenWithEmails', () => {
  it('names the task the target holds for each email that has one', async () => {
    const query = vi.fn<SoqlQuery>(async () => [
      { Id: '02sWITH', ActivityId: '00TPLATFORM' },
      { Id: '02sWITHOUT', ActivityId: null },
    ]);

    const found = await tasksWrittenWithEmails(query, ['02sWITH', '02sWITHOUT']);

    expect(query).toHaveBeenCalledWith(
      "SELECT Id, ActivityId FROM EmailMessage WHERE Id IN ('02sWITH', '02sWITHOUT')",
    );
    expect([...found]).toEqual([['02sWITH', '00TPLATFORM']]);
  });

  it('asks nothing for no email, and two hundred at a time', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);

    await tasksWrittenWithEmails(query, []);
    expect(query).not.toHaveBeenCalled();
    await tasksWrittenWithEmails(
      query,
      Array.from({ length: 201 }, (_, i) => `02s${String(i).padStart(3, '0')}`),
    );
    expect(query).toHaveBeenCalledTimes(2);
  });
});

describe('person accounts', () => {
  describe('isPersonAccountRow', () => {
    it('tells a person account’s row however the API spells the flag', () => {
      expect(isPersonAccountRow({ IsPersonAccount: true })).toBe(true);
      expect(isPersonAccountRow({ IsPersonAccount: 'true' })).toBe(true);
      expect(isPersonAccountRow({ IsPersonAccount: 1 })).toBe(true);
    });

    it('tells a business account’s row, and a row of an org without person accounts, apart', () => {
      expect(isPersonAccountRow({ IsPersonAccount: false })).toBe(false);
      expect(isPersonAccountRow({ IsPersonAccount: null })).toBe(false);
      expect(isPersonAccountRow({ Name: 'Acme' })).toBe(false);
    });
  });

  describe('leftOutForAccountKind', () => {
    /** The fields an Account of an org with person accounts lets a write carry. */
    const FIELDS = [
      'Name',
      'Phone',
      'Region__c',
      'Region__pc',
      'FirstName',
      'LastName',
      'Salutation',
      'PersonEmail',
      'PersonHasOptedOutOfEmail',
      'RecordTypeId',
    ];
    const sent = (objectApiName: string, row: Record<string, unknown>, asBusiness = false) =>
      FIELDS.filter(
        (field) => !leftOutForAccountKind(objectApiName, field, accountKindOf(row, asBusiness)),
      );

    it('sends a business account without any field only a person account holds', () => {
      expect(sent('Account', { IsPersonAccount: false })).toEqual([
        'Name',
        'Phone',
        'Region__c',
        'RecordTypeId',
      ]);
    });

    it('sends a person account without the name the platform computes', () => {
      expect(sent('Account', { IsPersonAccount: true })).toEqual(
        FIELDS.filter((field) => field !== 'Name'),
      );
    });

    it('sends a person account the target takes as a business one with its name and without the person fields', () => {
      expect(sent('Account', { IsPersonAccount: 'true' }, true)).toEqual([
        'Name',
        'Phone',
        'Region__c',
        'RecordTypeId',
      ]);
    });

    it('leaves the fields of any other object alone, a contact’s names included', () => {
      expect(sent('Contact', { IsPersonAccount: false })).toEqual(FIELDS);
      expect(sent('Contact', { IsPersonAccount: true })).toEqual(FIELDS);
    });

    it('takes the name parts, the Person fields and the __pc fields for a person account’s alone', () => {
      expect(isPersonAccountField('MiddleName')).toBe(true);
      expect(isPersonAccountField('PersonMailingCity')).toBe(true);
      expect(isPersonAccountField('Hobby__pc')).toBe(true);
      expect(isPersonAccountField('Personal_Note__c')).toBe(false);
      expect(isPersonAccountField('Name')).toBe(false);
    });
  });

  describe('accountKindRequiring', () => {
    it("requires a business account's name and a person account's last name, and nothing else of one kind", () => {
      expect(accountKindRequiring('Account', 'Name')).toBe('business');
      expect(accountKindRequiring('Account', 'LastName')).toBe('person');
      expect(accountKindRequiring('Account', 'Phone')).toBeUndefined();
      expect(accountKindRequiring('Contact', 'LastName')).toBeUndefined();
    });

    it('holds a person account the target takes as a business one to the name, as a business account', () => {
      expect(heldToAccountKind('business', 'business')).toBe(true);
      expect(heldToAccountKind('business', 'personAsBusiness')).toBe(true);
      expect(heldToAccountKind('business', 'person')).toBe(false);
      expect(heldToAccountKind('person', 'person')).toBe(true);
      expect(heldToAccountKind('person', 'personAsBusiness')).toBe(false);
      expect(heldToAccountKind('person', 'business')).toBe(false);
    });
  });

  describe('contactRelationWriteEdges', () => {
    const run = new Set(['Account', 'Contact', 'AccountContactRelation']);
    const primary = (more: Record<string, unknown> = {}) => ({
      name: 'Primary_Contact__c',
      isReference: true,
      referenceTo: ['Contact'],
      nillable: true,
      createable: true,
      updateable: true,
      ...more,
    });
    const ofTheAccount = (...fields: Array<{ name: string }>) =>
      new Map([['Account', [{ name: 'Id' }, ...fields]]]);

    it('writes the accounts before the contacts of a run that writes the relations between them', () => {
      expect(contactRelationWriteEdges(run, ofTheAccount(primary()), [])).toEqual([
        {
          sourceObject: 'Account',
          targetObject: 'Contact',
          relationshipName: 'AccountBeforeContactOfTheirRelations',
          type: 'lookup',
          required: true,
        },
      ]);
    });

    it('orders nothing of a run that writes no relation, nor Account or Contact, nor of an account it has not described', () => {
      expect(
        contactRelationWriteEdges(new Set(['Account', 'Contact']), ofTheAccount(primary()), []),
      ).toEqual([]);
      expect(
        contactRelationWriteEdges(
          new Set(['Contact', 'AccountContactRelation']),
          ofTheAccount(primary()),
          [],
        ),
      ).toEqual([]);
      expect(contactRelationWriteEdges(run, new Map(), [])).toEqual([]);
    });

    it('orders nothing where the account cannot go first: a lookup at Contact it may not leave empty, or that only an insert sets', () => {
      // Written first, the account would be refused, or go without a lookup
      // the second pass could never fill in.
      expect(
        contactRelationWriteEdges(run, ofTheAccount(primary({ nillable: false })), []),
      ).toEqual([]);
      expect(
        contactRelationWriteEdges(run, ofTheAccount(primary({ updateable: false })), []),
      ).toEqual([]);
      // A lookup no write can set orders nothing, and stops nothing.
      expect(
        contactRelationWriteEdges(
          run,
          ofTheAccount(primary({ nillable: false, createable: false, updateable: false })),
          [],
        ),
      ).toHaveLength(1);
    });

    it('orders nothing where lookups no row may leave empty lead from Contact to Account', () => {
      // Contact before Case, Case before Account: the edge would close a cycle
      // of required lookups, which no order satisfies.
      const objects = new Set([...run, 'Case']);
      const chain = [
        {
          sourceObject: 'Contact',
          targetObject: 'Case',
          relationshipName: 'Cases',
          type: 'lookup' as const,
          required: true,
        },
      ];
      const accountNeedsCase = new Map([
        [
          'Account',
          [
            { name: 'Id' },
            { name: 'Case__c', isReference: true, referenceTo: ['Case'], nillable: false },
          ],
        ],
      ]);
      expect(contactRelationWriteEdges(objects, accountNeedsCase, chain)).toEqual([]);
      expect(contactRelationWriteEdges(objects, accountNeedsCase, [])).toHaveLength(1);
    });
  });

  describe('personAccountWriteEdges', () => {
    const both = new Set(['Account', 'Contact', 'Case']);

    it('writes the accounts before the contacts in an org that describes person accounts', () => {
      const edges = personAccountWriteEdges(
        both,
        new Map([['Account', [{ name: 'Id' }, { name: 'PersonContactId' }]]]),
      );

      expect(edges).toEqual([
        {
          sourceObject: 'Account',
          targetObject: 'Contact',
          relationshipName: 'AccountBeforeContact',
          type: 'lookup',
          required: true,
        },
      ]);
      // The contact's flag says it as well, when the account was not described.
      expect(
        personAccountWriteEdges(both, new Map([['Contact', [{ name: 'IsPersonAccount' }]]])),
      ).toHaveLength(1);
    });

    it('orders nothing in an org without person accounts, nor in a run that does not write both', () => {
      expect(personAccountWriteEdges(both, new Map([['Account', [{ name: 'Id' }]]]))).toEqual([]);
      expect(
        personAccountWriteEdges(
          new Set(['Account', 'Case']),
          new Map([['Account', [{ name: 'PersonContactId' }]]]),
        ),
      ).toEqual([]);
    });
  });

  describe('accountsOfPersonContactsSoql', () => {
    it('reads back the accounts the query of their contacts names, and nothing of another query', () => {
      expect(accountsOfPersonContactsSoql(personContactsSoql(['001PERSON', '001OTHER']))).toEqual([
        '001PERSON',
        '001OTHER',
      ]);
      expect(
        accountsOfPersonContactsSoql("SELECT Id, Name FROM Account WHERE Id IN ('001A')"),
      ).toBe(undefined);
    });
  });

  describe('personContactsOfAccounts', () => {
    it('names the contact the platform wrote with each person account, and none for a business account', async () => {
      const query = vi.fn<SoqlQuery>(async () => [
        { Id: '001PERSON', PersonContactId: '003PLATFORM' },
        { Id: '001BUSINESS', PersonContactId: null },
      ]);

      const found = await personContactsOfAccounts(query, ['001PERSON', '001BUSINESS']);

      expect(query).toHaveBeenCalledWith(
        "SELECT Id, PersonContactId FROM Account WHERE Id IN ('001PERSON', '001BUSINESS')",
      );
      expect([...found]).toEqual([['001PERSON', '003PLATFORM']]);
    });

    it('asks nothing for no account, and two hundred at a time', async () => {
      const query = vi.fn<SoqlQuery>(async () => []);

      await personContactsOfAccounts(query, []);
      expect(query).not.toHaveBeenCalled();
      await personContactsOfAccounts(
        query,
        Array.from({ length: 201 }, (_, i) => `001${String(i).padStart(3, '0')}`),
      );
      expect(query).toHaveBeenCalledTimes(2);
    });
  });
});

describe('existingActivityRelations', () => {
  it("finds an email's relation the target ties to the same record, and settles the addresses of the others", async () => {
    const query = vi.fn<SoqlQuery>(async (soql) => {
      if (soql.includes('FROM EmailMessage ')) return [{ Id: '02sT', BccAddress: null }];
      return [
        { Id: '0CZT', EmailMessageId: '02sT', RelationId: '003T', RelationType: 'ToAddress' },
        {
          Id: '0CZC',
          EmailMessageId: '02sT',
          RelationId: null,
          RelationType: 'CcAddress',
          RelationAddress: 'kim@example.com.test',
        },
      ];
    });
    const cc = {
      EmailMessageId: '02sT',
      RelationId: '003T',
      RelationType: 'CcAddress',
      RelationAddress: 'kim@example.com.invalid',
    };
    const bcc = { ...cc, RelationType: 'BccAddress' };

    const { held, untied } = await existingActivityRelations(query, 'EmailMessageRelation', [
      { EmailMessageId: '02sT', RelationId: '003T', RelationType: 'ToAddress' },
      cc,
      bcc,
    ]);

    expect(held).toEqual(new Map([[0, '0CZT']]));
    expect([...untied]).toEqual([[2, emailRelationUntied('address')]]);
    expect(cc.RelationAddress).toBe('kim@example.com.test');
  });

  it('finds the relation the target holds for each task and record, and no other', async () => {
    const query = vi.fn<SoqlQuery>(async () => [
      { Id: '0RTWHO', TaskId: '00TT', RelationId: '003WHO' },
    ]);

    const { held } = await existingActivityRelations(query, 'TaskRelation', [
      { TaskId: '00TT', RelationId: '003OTHER', IsWhat: false },
      { TaskId: '00TT', RelationId: '003WHO', IsWhat: false },
    ]);

    expect(query).toHaveBeenCalledWith(
      "SELECT Id, TaskId, RelationId FROM TaskRelation WHERE TaskId IN ('00TT')",
    );
    // The first names another contact of the task: a relation the platform
    // never wrote, sent like any other record.
    expect([...held]).toEqual([[1, '0RTWHO']]);
  });

  it('finds the relation the target holds for each event and record, and leaves an invitee to the insert', async () => {
    // The platform writes an event's relation to its who as it writes the
    // event, as it does a task's.
    const query = vi.fn<SoqlQuery>(async () => [
      { Id: '0REWHO', EventId: '00UE', RelationId: '003WHO' },
    ]);

    const { held } = await existingActivityRelations(query, 'EventRelation', [
      { EventId: '00UE', RelationId: '003WHO', IsParent: true, IsWhat: false },
      { EventId: '00UE', RelationId: '005INVITED', IsInvitee: true, IsWhat: false },
    ]);

    expect(query).toHaveBeenCalledWith(
      "SELECT Id, EventId, RelationId FROM EventRelation WHERE EventId IN ('00UE')",
    );
    expect([...held]).toEqual([[0, '0REWHO']]);
  });

  it('asks nothing of an object that is no activity relation, nor when no payload names its activity', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);

    const other = await existingActivityRelations(query, 'AccountContactRelation', [
      { TaskId: '00TT', EventId: '00UE', RelationId: '003WHO' },
    ]);
    const none = await existingActivityRelations(query, 'TaskRelation', [{ RelationId: '003WHO' }]);

    expect(query).not.toHaveBeenCalled();
    expect(other.held.size).toBe(0);
    expect(none.held.size).toBe(0);
  });

  it('asks two hundred activities at a time', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);

    await existingActivityRelations(
      query,
      'EventRelation',
      Array.from({ length: 201 }, (_, i) => ({
        EventId: `00U${String(i).padStart(3, '0')}`,
        RelationId: '003WHO',
      })),
    );

    expect(query).toHaveBeenCalledTimes(2);
  });
});

describe('giveLinkedRelationsTheirFlags', () => {
  /** An update the target takes whole, one success per record. */
  const takes = () =>
    vi.fn<RelationUpdate>(async (records) => records.map(() => ({ success: true, errors: [] })));

  it("gives the relation linked for an event's who the invitee flag its row had, and says nothing", async () => {
    // The platform writes the who's relation as it writes the event, not an
    // invitee: linked to in place of the row, the who was no longer invited.
    const update = takes();

    const note = await giveLinkedRelationsTheirFlags(
      'EventRelation',
      [
        [{ Id: '0RESRC1', IsParent: true, IsInvitee: true }, '0REWHO'],
        [{ Id: '0RESRC2', IsParent: true, IsInvitee: 'true' }, '0REWHO2'],
        [{ Id: '0RESRC3', IsParent: true, IsInvitee: false }, '0REWHO3'],
      ],
      () => true,
      update,
    );

    expect(update).toHaveBeenCalledWith([
      { Id: '0REWHO', IsInvitee: true },
      { Id: '0REWHO2', IsInvitee: true },
    ]);
    expect(note).toBeUndefined();
  });

  it('writes nothing and says so when the target does not let the flag be updated', async () => {
    const update = takes();

    const note = await giveLinkedRelationsTheirFlags(
      'EventRelation',
      [
        [{ IsInvitee: true }, '0REWHO'],
        [{ IsInvitee: true }, '0REWHO2'],
      ],
      (field) => field !== 'IsInvitee',
      update,
    );

    expect(update).not.toHaveBeenCalled();
    expect(note).toBe('2 linked without IsInvitee: the target does not let it be updated');
  });

  describe("an invited who's answer", () => {
    /** An invited who that accepted, when, and in its words. */
    const ACCEPTED = {
      IsParent: true,
      IsInvitee: true,
      Status: 'Accepted',
      Response: 'Will be there',
      RespondedDate: '2026-09-01T09:30:00.000+0000',
    };

    it('goes back with the invitee flag: what the row says of it, and nothing it leaves empty', async () => {
      // The platform's relation for the who holds no answer: linked to in
      // place of the row, the invited who had never answered.
      const update = takes();

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [
          [ACCEPTED, '0REWHO'],
          [{ IsInvitee: 'true', Status: 'Declined', Response: '', RespondedDate: null }, '0REWHO2'],
          // Not invited: no answer goes back, whatever the row holds.
          [{ IsParent: true, IsInvitee: false, Status: 'New' }, '0REWHO3'],
        ],
        () => true,
        update,
      );

      expect(update).toHaveBeenCalledWith([
        {
          Id: '0REWHO',
          IsInvitee: true,
          Status: 'Accepted',
          Response: 'Will be there',
          RespondedDate: '2026-09-01T09:30:00.000+0000',
        },
        { Id: '0REWHO2', IsInvitee: true, Status: 'Declined' },
      ]);
      expect(note).toBeUndefined();
    });

    it('leaves what the target does not let be updated, and says so', async () => {
      const update = takes();

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [[ACCEPTED, '0REWHO']],
        (field) => field !== 'Response',
        update,
      );

      expect(update).toHaveBeenCalledWith([
        {
          Id: '0REWHO',
          IsInvitee: true,
          Status: 'Accepted',
          RespondedDate: '2026-09-01T09:30:00.000+0000',
        },
      ]);
      expect(note).toBe('1 linked without Response: the target does not let it be updated');
    });

    it('stays with the flag when the target does not let the flag be updated', async () => {
      // A relation that is no invitee has no answer to give.
      const update = takes();

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [[ACCEPTED, '0REWHO']],
        (field) => field !== 'IsInvitee',
        update,
      );

      expect(update).not.toHaveBeenCalled();
      expect(note).toBe('1 linked without IsInvitee: the target does not let it be updated');
    });

    /** The target's refusal of a Status value it does not hold. */
    const NOT_HELD =
      'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Tentative';

    it('does not cost the flag when the target refuses it, and the note names the field refused', async () => {
      // The target takes or refuses a record's update whole: sent with the
      // flag, a Status it does not hold used to take the flag with it, and
      // the date and the words of the answer too.
      const update = vi.fn<RelationUpdate>(async (records) =>
        records.map((record) =>
          record['Status'] === 'Tentative'
            ? { success: false, errors: [NOT_HELD] }
            : { success: true, errors: [] },
        ),
      );

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [
          [{ ...ACCEPTED, Status: 'Tentative' }, '0REWHO'],
          [ACCEPTED, '0REWHO2'],
        ],
        () => true,
        update,
      );

      const answer = { Response: 'Will be there', RespondedDate: '2026-09-01T09:30:00.000+0000' };
      expect(update.mock.calls.map(([records]) => records)).toEqual([
        [
          { Id: '0REWHO', IsInvitee: true, Status: 'Tentative', ...answer },
          { Id: '0REWHO2', IsInvitee: true, Status: 'Accepted', ...answer },
        ],
        [{ Id: '0REWHO', IsInvitee: true }],
        [{ Id: '0REWHO', Status: 'Tentative' }],
        [{ Id: '0REWHO', Response: 'Will be there' }],
        [{ Id: '0REWHO', RespondedDate: '2026-09-01T09:30:00.000+0000' }],
      ]);
      expect(note).toBe(`1 linked without Status: the target refused the update, ${NOT_HELD}`);
    });

    it('is not sent, nor named, when the target refuses the flag itself', async () => {
      // A relation that is no invitee has no answer to give.
      const READ_ONLY = 'INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights on object id';
      const update = vi.fn<RelationUpdate>(async (records) =>
        records.map((record) =>
          'IsInvitee' in record
            ? { success: false, errors: [READ_ONLY] }
            : { success: true, errors: [] },
        ),
      );

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [[ACCEPTED, '0REWHO']],
        () => true,
        update,
      );

      expect(update.mock.calls.map(([records]) => records)).toEqual([
        [
          {
            Id: '0REWHO',
            IsInvitee: true,
            Status: 'Accepted',
            Response: 'Will be there',
            RespondedDate: '2026-09-01T09:30:00.000+0000',
          },
        ],
        [{ Id: '0REWHO', IsInvitee: true }],
      ]);
      expect(note).toBe(`1 linked without IsInvitee: the target refused the update, ${READ_ONLY}`);
    });

    /** What the note says of a field the run's cancel kept from a relation. */
    const CANCELLED = 'the run was cancelled before it was updated';

    it("is not sent again once the run's cancel stopped its update, and the relation the write never reached is said cancelled, not refused", async () => {
      // A write stopped between two batches answers for those it sent only:
      // the relation past its answer was noted as one the target refused
      // "without saying why".
      let cancelled = false;
      const update = vi.fn<RelationUpdate>(async () => {
        cancelled = true;
        return [{ success: false, errors: [NOT_HELD] }];
      });

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [
          [{ IsInvitee: true, Status: 'Tentative' }, '0REWHO'],
          [{ IsInvitee: true, Status: 'Accepted' }, '0REWHO2'],
        ],
        () => true,
        update,
        () => cancelled,
      );

      expect(update).toHaveBeenCalledTimes(1);
      expect(note).toBe(
        `1 linked without IsInvitee: the target refused the update, ${NOT_HELD}, ` +
          `1 linked without Status: the target refused the update, ${NOT_HELD}, ` +
          `1 linked without IsInvitee: ${CANCELLED}, 1 linked without Status: ${CANCELLED}`,
      );
    });

    it('says the relations an upload the cancel aborted never wrote were cancelled, not refused', async () => {
      // An aborted upload wrote none of its records, and answers for none.
      let cancelled = false;
      const update = vi.fn<RelationUpdate>(async () => {
        cancelled = true;
        return [];
      });

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [
          [{ IsInvitee: true }, '0REWHO'],
          [{ IsInvitee: true }, '0REWHO2'],
        ],
        () => true,
        update,
        () => cancelled,
      );

      expect(update).toHaveBeenCalledTimes(1);
      expect(note).toBe(`2 linked without IsInvitee: ${CANCELLED}`);
    });

    it('sends nothing more when the cancel comes while its one update is sent, and says the refusal the target gave', async () => {
      // The update answered for every record it was sent, so the cancel went
      // unseen: the refused relation's flag and each field of its answer went
      // again, one update each, after it.
      let cancelled = false;
      const update = vi.fn<RelationUpdate>(async (records) => {
        cancelled = true;
        return records.map(() => ({ success: false, errors: [NOT_HELD] }));
      });

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [[{ ...ACCEPTED, Status: 'Tentative' }, '0REWHO']],
        () => true,
        update,
        () => cancelled,
      );

      expect(update).toHaveBeenCalledTimes(1);
      expect(note).toBe(
        ['IsInvitee', 'Status', 'Response', 'RespondedDate']
          .map((field) => `1 linked without ${field}: the target refused the update, ${NOT_HELD}`)
          .join(', '),
      );
    });

    it('sends no field of the answer once the cancel comes while the flags go again, and says which it kept', async () => {
      let cancelled = false;
      const update = vi
        .fn<RelationUpdate>(async (records) => records.map(() => ({ success: true, errors: [] })))
        .mockResolvedValueOnce([{ success: false, errors: [NOT_HELD] }])
        .mockImplementationOnce(async (records) => {
          cancelled = true;
          return records.map(() => ({ success: true, errors: [] }));
        });

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [[{ ...ACCEPTED, Status: 'Tentative' }, '0REWHO']],
        () => true,
        update,
        () => cancelled,
      );

      expect(update.mock.calls.map(([records]) => records)).toEqual([
        [
          {
            Id: '0REWHO',
            IsInvitee: true,
            Status: 'Tentative',
            Response: 'Will be there',
            RespondedDate: '2026-09-01T09:30:00.000+0000',
          },
        ],
        [{ Id: '0REWHO', IsInvitee: true }],
      ]);
      expect(note).toBe(
        ['Status', 'Response', 'RespondedDate']
          .map((field) => `1 linked without ${field}: ${CANCELLED}`)
          .join(', '),
      );
    });

    it('sends nothing once the run is cancelled, and says what the cancel kept from each relation', async () => {
      const update = takes();

      const note = await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [
          [{ IsInvitee: true, Status: 'Accepted' }, '0REWHO'],
          [{ IsInvitee: true }, '0REWHO2'],
        ],
        () => true,
        update,
        () => true,
      );

      expect(update).not.toHaveBeenCalled();
      expect(note).toBe(
        `2 linked without IsInvitee: ${CANCELLED}, 1 linked without Status: ${CANCELLED}`,
      );
    });

    it("is not sent once the run's cancel stopped the flags sent again", async () => {
      const update = vi
        .fn<RelationUpdate>(async (records) => records.map(() => ({ success: true, errors: [] })))
        // Refused whole, both go again a field at a time…
        .mockResolvedValueOnce([
          { success: false, errors: [NOT_HELD] },
          { success: false, errors: [NOT_HELD] },
        ])
        // …and the cancel stops their flags after the first.
        .mockResolvedValueOnce([{ success: true, errors: [] }]);

      await giveLinkedRelationsTheirFlags(
        'EventRelation',
        [
          [{ IsInvitee: true, Status: 'Tentative' }, '0REWHO'],
          [{ IsInvitee: true, Status: 'Tentative' }, '0REWHO2'],
        ],
        () => true,
        update,
      );

      expect(update).toHaveBeenCalledTimes(2);
    });
  });

  it('says which updates the target refused, and why, sending one of the flag alone once', async () => {
    const update = vi.fn<RelationUpdate>(async (records) =>
      records.map((_, i) =>
        i === 0
          ? { success: true, errors: [] }
          : { success: false, errors: ['INVALID_FIELD_FOR_INSERT_UPDATE: IsInvitee'] },
      ),
    );

    const note = await giveLinkedRelationsTheirFlags(
      'EventRelation',
      [
        [{ IsInvitee: true }, '0REWHO'],
        [{ IsInvitee: true }, '0REWHO2'],
      ],
      () => true,
      update,
    );

    // Not sent again: its refusal names the one field it carried.
    expect(update).toHaveBeenCalledTimes(1);
    expect(note).toBe(
      '1 linked without IsInvitee: the target refused the update, INVALID_FIELD_FOR_INSERT_UPDATE: IsInvitee',
    );
  });

  it('lets an update that throws reach the caller, as any other write of its run', async () => {
    await expect(
      giveLinkedRelationsTheirFlags(
        'EventRelation',
        [[{ IsInvitee: true }, '0REWHO']],
        () => true,
        async () => {
          throw new Error('Production guard refused update on EventRelation');
        },
      ),
    ).rejects.toThrow('Production guard refused update on EventRelation');
  });

  it('asks nothing of a task relation, which carries no such flag', async () => {
    const update = takes();

    const note = await giveLinkedRelationsTheirFlags(
      'TaskRelation',
      [[{ IsInvitee: true, IsWhat: false }, '0RTWHO']],
      () => true,
      update,
    );

    expect(update).not.toHaveBeenCalled();
    expect(note).toBeUndefined();
  });
});

describe('RowsLeftToThePlatform', () => {
  const TRACKED = { field: 'Type', value: 'TrackedChange', noun: 'tracked change' };

  it('keeps a post and leaves out a tracked change, counted once however often it is read', () => {
    const left = new RowsLeftToThePlatform();
    const rows = [
      { Id: '0D5POST', Type: 'TextPost' },
      { Id: '0D5CHANGE', Type: 'TrackedChange' },
    ];

    expect(left.keep('FeedItem', rows)).toEqual([{ Id: '0D5POST', Type: 'TextPost' }]);
    left.keep('FeedItem', rows);

    expect(left.has('0D5CHANGE')).toBe(true);
    expect(left.has('0D5POST')).toBe(false);
    expect(left.counts()).toEqual([
      { objectApiName: 'FeedItem', why: { rows: TRACKED }, count: 1 },
    ]);
  });

  it('leaves out what hangs from a row left out through a lookup it may not leave empty, and what hangs from that', () => {
    const left = new RowsLeftToThePlatform();
    left.keep('FeedItem', [{ Id: '0D5CHANGE', Type: 'TrackedChange' }]);

    const comments = left.keep(
      'FeedComment',
      [
        { Id: '0D7ON', FeedItemId: '0D5CHANGE' },
        { Id: '0D7OFF', FeedItemId: '0D5POST' },
      ],
      ['FeedItemId'],
    );
    const attachments = left.keep(
      'FeedAttachment',
      [{ Id: '0D6ON', FeedEntityId: '0D7ON' }],
      ['FeedEntityId'],
    );

    expect(comments).toEqual([{ Id: '0D7OFF', FeedItemId: '0D5POST' }]);
    expect(attachments).toEqual([]);
    expect(left.counts('FeedComment')).toEqual([
      { objectApiName: 'FeedComment', why: { rows: TRACKED, through: 'FeedItemId' }, count: 1 },
    ]);
    expect(left.counts('FeedAttachment')).toEqual([
      {
        objectApiName: 'FeedAttachment',
        why: { rows: TRACKED, through: 'FeedEntityId' },
        count: 1,
      },
    ]);
  });

  it('keeps a row that names a row left out through a lookup it may leave empty', () => {
    const left = new RowsLeftToThePlatform();
    left.keep('FeedItem', [{ Id: '0D5CHANGE', Type: 'TrackedChange' }]);

    expect(left.keep('Task', [{ Id: '00TA', WhatId: '0D5CHANGE' }])).toEqual([
      { Id: '00TA', WhatId: '0D5CHANGE' },
    ]);
    expect(left.counts('Task')).toEqual([]);
  });

  it('leaves out the rows it is told to instead, and what hangs from them', () => {
    // A load of a frozen dataset cannot tell a feed item whose type the
    // dataset lost from a tracked change: it leaves those out, the same way.
    const UNTYPED = { field: 'Type', value: '', noun: 'untyped feed item' };
    const left = new RowsLeftToThePlatform((objectApiName, row) =>
      objectApiName === 'FeedItem' && !row['Type'] ? UNTYPED : undefined,
    );

    expect(
      left.keep('FeedItem', [
        { Id: '0D5UNTYPED', Type: '' },
        { Id: '0D5POST', Type: 'TextPost' },
        { Id: '0D5CHANGE', Type: 'TrackedChange' },
      ]),
    ).toEqual([
      { Id: '0D5POST', Type: 'TextPost' },
      { Id: '0D5CHANGE', Type: 'TrackedChange' },
    ]);
    expect(
      left.keep('FeedComment', [{ Id: '0D7ON', FeedItemId: '0D5UNTYPED' }], ['FeedItemId']),
    ).toEqual([]);
    expect(left.counts()).toEqual([
      { objectApiName: 'FeedItem', why: { rows: UNTYPED }, count: 1 },
      { objectApiName: 'FeedComment', why: { rows: UNTYPED, through: 'FeedItemId' }, count: 1 },
    ]);
  });

  it('notes a row under the id it is given, when the row carries none of its own', () => {
    const left = new RowsLeftToThePlatform();

    expect(left.leaveOut('FeedItem', 'FeedItem-000001', { Type: 'TrackedChange' })).toEqual({
      rows: TRACKED,
    });
    expect(
      left.leaveOut('FeedComment', 'FeedComment-000001', { FeedItemId: 'FeedItem-000001' }, [
        'FeedItemId',
      ]),
    ).toEqual({ rows: TRACKED, through: 'FeedItemId' });
    expect(left.leaveOut('FeedItem', 'FeedItem-000002', { Type: 'TextPost' })).toBeUndefined();
  });

  it('words a tracked change and what hangs from one, one or several', () => {
    const own = { rows: TRACKED };
    const hanging = { rows: TRACKED, through: 'FeedItemId' };

    expect(leftToThePlatformNote(1, own)).toBe(
      '1 tracked change left out: the platform writes them itself',
    );
    expect(leftToThePlatformNote(2, own)).toBe(
      '2 tracked changes left out: the platform writes them itself',
    );
    expect(leftToThePlatformNote(2, hanging)).toBe(
      '2 left out: FeedItemId names a tracked change, which the platform writes itself',
    );
    expect(leftToThePlatformSummary(1, own)).toBe('Type=TrackedChange (1 record)');
    expect(leftToThePlatformSummary(3, hanging)).toBe('FeedItemId → tracked change (3 records)');
    expect(leftToThePlatformReason(own)).toBe(
      'Not written: the platform writes each tracked change itself, and refuses one a copy sends.',
    );
    expect(leftToThePlatformReason(hanging)).toBe(
      'Not written: FeedItemId may not be left empty, and the tracked change it names is one ' +
        'the platform writes itself, which no copy sends.',
    );
  });

  it('words the relations the platform writes from what a copy sends, and says what from', () => {
    const what = {
      rows: { field: 'IsWhat', value: true, noun: 'what relation', from: "the task's WhatId" },
    };
    const email = {
      rows: {
        field: 'RelationId',
        empty: true,
        noun: 'email relation',
        from: "the email's addresses",
      },
    } as const;

    expect(leftToThePlatformNote(1, what)).toBe(
      "1 what relation left out: the platform writes them itself, from the task's WhatId",
    );
    expect(leftToThePlatformNote(3, email)).toBe(
      "3 email relations left out: the platform writes them itself, from the email's addresses",
    );
    expect(leftToThePlatformSummary(1, what)).toBe('IsWhat=true (1 record)');
    expect(leftToThePlatformSummary(3, email)).toBe('RelationId empty (3 records)');
    expect(leftToThePlatformReason(what)).toBe(
      "Not written: the platform writes each what relation itself, from the task's WhatId.",
    );
    expect(leftToThePlatformReason(email)).toBe(
      "Not written: the platform writes each email relation itself, from the email's addresses.",
    );
  });

  it('says apart the email relations tied to nobody the target holds, and what ties them', () => {
    const left = new RowsLeftToThePlatform();
    left.leaveOut('EmailMessageRelation', '0CZA', { RelationId: '' });
    left.leaveOutAs('EmailMessageRelation', '0CZB', EMAIL_RELATION_UNTIED);
    left.leaveOutAs('EmailMessageRelation', '0CZC', EMAIL_RELATION_UNTIED);

    expect(left.counts().map(({ count, why }) => leftToThePlatformNote(count, why))).toEqual([
      "1 email relation left out: the platform writes them itself, from the email's addresses",
      '2 email relations tied to nobody: no match was found in the target for the contact, lead or ' +
        "user named, and the platform writes them, from the email's addresses",
    ]);
    expect(leftToThePlatformSummary(2, EMAIL_RELATION_UNTIED)).toBe(
      'RelationId with no match in the target (2 records)',
    );
    expect(leftToThePlatformReason(EMAIL_RELATION_UNTIED)).toContain(
      'take the contact or the lead with the email',
    );
  });

  it('says of an email relation whose address the email does not hold that it is not in the target, and how to get it', () => {
    const why = emailRelationUntied('address');

    expect([1, 2].map((count) => leftToThePlatformNote(count, why))).toEqual([
      '1 email relation not written: its email in the target does not hold its address, and ' +
        'Salesforce takes no new one on an email already saved — the address was left out of the ' +
        "run or of the dataset, the run's user may not read or write it, or the target held that " +
        'email before; put that right, delete that email from the target, then run again',
      '2 email relations not written: their email in the target does not hold their address, and ' +
        'Salesforce takes no new one on an email already saved — the address was left out of the ' +
        "run or of the dataset, the run's user may not read or write it, or the target held " +
        'those emails before; put that right, delete those emails from the target, then run again',
    ]);
    expect(leftToThePlatformSummary(1, why)).toBe(
      'RelationAddress not held by the email in the target (1 record)',
    );
    // A run that reads only what changed reads neither the email nor the relation again.
    expect(leftToThePlatformNote(2, { ...why, again: 'full' })).toBe(
      `${leftToThePlatformNote(2, why)} in full, as a delta run reads only what changed: ` +
        '"Run full next time" beside the configuration, or its mode set to full',
    );
    expect(leftToThePlatformReason(why)).toBe(
      'Not written: the email in the target does not hold the address of the email relation, and ' +
        'Salesforce takes no new one on an email already saved. The address (FromAddress, ' +
        'ToAddress, CcAddress or BccAddress of the email, RelationAddress of the relation) was ' +
        "left out of the run, the run's user may not read or write it, or the target held that " +
        'email before. Put that right, delete that email from the target, then run again.',
    );
  });

  it('leaves out the email relations by address alone and the relation to a task’s what, and keeps those to a who', () => {
    const left = new RowsLeftToThePlatform();

    expect(
      left.keep('EmailMessageRelation', [
        { Id: '0CZFROM', RelationType: 'FromAddress' },
        { Id: '0CZTO', RelationType: 'ToAddress', RelationId: null },
        { Id: '0CZTIED', RelationType: 'ToAddress', RelationId: '003C' },
      ]),
    ).toEqual([{ Id: '0CZTIED', RelationType: 'ToAddress', RelationId: '003C' }]);
    expect(
      left.keep('TaskRelation', [
        { Id: '0RTWHAT', IsWhat: true, RelationId: '0Q0Q' },
        { Id: '0RTWHO', IsWhat: false, RelationId: '003C' },
      ]),
    ).toEqual([{ Id: '0RTWHO', IsWhat: false, RelationId: '003C' }]);
    expect(left.counts().map(({ objectApiName, count }) => [objectApiName, count])).toEqual([
      ['EmailMessageRelation', 2],
      ['TaskRelation', 1],
    ]);
  });
});

describe('the rows of a calendar', () => {
  const COPY = { Id: '00U000000000002AAA', Subject: 'Visit', IsChild: true };
  const SERIES_ROW = { Id: '00U000000000003AAA', Subject: 'Visit', IsRecurrence: true };

  it('leaves out the copies of an event and the row of a series, each with why', () => {
    const left = new RowsLeftToThePlatform();

    expect(left.keep('Event', [{ Id: '1', IsChild: false }, COPY, SERIES_ROW])).toEqual([
      { Id: '1', IsChild: false },
    ]);
    expect(left.keep('EventRelation', [{ Id: '2', EventId: SERIES_ROW.Id }], ['EventId'])).toEqual(
      [],
    );
    expect(left.counts().map(({ count, why }) => leftToThePlatformNote(count, why))).toEqual([
      "1 copy in an invitee's calendar left out: the platform makes one for each user invited in the target",
      '1 series left out: the platform would make its occurrences a second time, and each one read is written as an event of its own',
      '1 left out: EventId names a series, which is not written, its occurrences are',
    ]);
    expect(left.counts().map(({ why }) => leftToThePlatformReason(why))).toEqual([
      "Not written: the platform makes a copy in an invitee's calendar itself, for each user invited in the target.",
      'Not written: Salesforce makes every occurrence of a series as it takes it, and the run writes those it read already, each as an event of its own.',
      'Not written: EventId may not be left empty, and the series it names is not written, its occurrences are.',
    ]);
  });

  it('never says the platform makes the copies of a run that invites no user, and says the way out', () => {
    const left = new RowsLeftToThePlatform(undefined, 'owners');

    left.keep('Event', [COPY, SERIES_ROW, { ...COPY, Id: '4' }]);
    left.keep('Attachment', [{ Id: '5', ParentId: COPY.Id }], ['ParentId']);

    expect(left.counts().map(({ count, why }) => leftToThePlatformNote(count, why))).toEqual([
      "2 copies in invitees' calendars left out, and the run invites no user in the target: it " +
        'gives its records to the user it writes as. To invite them, clone with --owners same, ' +
        'and --owner-map for one the target lacks',
      expect.stringMatching(/^1 series left out: /),
      "1 left out: ParentId names a copy in an invitee's calendar, which no run writes",
    ]);
    expect(leftToThePlatformReason(left.counts('Event')[0].why)).toBe(
      "Not written: no run sends a copy in an invitee's calendar, and this one invites no user " +
        'in the target: it gives its records to the user it writes as. To invite them, clone ' +
        'with --owners same, and --owner-map for one the target lacks.',
    );
    expect(leftToThePlatformReason(left.counts('Attachment')[0].why)).toBe(
      "Not written: ParentId may not be left empty, and the copy in an invitee's calendar it " +
        'names is one no run writes.',
    );
  });

  it('says a row left out for the user it names, whom the run copies none of', () => {
    const why = { rows: A_USER, through: 'RelationId' };

    expect(leftToThePlatformNote(2, why)).toBe(
      '2 left out: RelationId names a user, and the run copies none',
    );
    expect(leftToThePlatformSummary(2, why)).toBe('RelationId → user (2 records)');
    expect(leftToThePlatformReason(why)).toBe(
      'Not written: RelationId may not be left empty, and names a user: the run copies none.',
    );
  });

  it('says of a row under one that names a user the path to that user, the row itself naming none', () => {
    const left = new RowsLeftToThePlatform();
    left.leaveOutAs('FeedItem', 'post', { rows: A_USER, through: 'ParentId' });

    expect(left.keep('FeedComment', [{ Id: '1', FeedItemId: 'post' }], ['FeedItemId'])).toEqual([]);
    const [{ count, why }] = left.counts('FeedComment');
    expect(leftToThePlatformNote(count, why)).toBe(
      '1 left out: FeedItemId.ParentId names a user, and the run copies none',
    );
  });

  it('writes an event of a series on its own, without the pattern an insert makes the series from', () => {
    const read = { Id: '1', Subject: 'Visit', Recurrence2PatternText: 'RRULE:FREQ=DAILY;COUNT=3' };

    expect(new RowsLeftToThePlatform().keep('Event', [read])).toEqual([
      { Id: '1', Subject: 'Visit' },
    ]);
  });

  it('tells the platform’s own rows from a series, which a person made', () => {
    expect(writtenByThePlatform('Event', COPY)?.field).toBe('IsChild');
    expect(writtenByThePlatform('Event', SERIES_ROW)).toBeUndefined();
    expect(notSentByACopy('Event', SERIES_ROW)?.field).toBe('IsRecurrence');
    expect(rowsNotThePlatforms('Event')).toEqual(['IsChild != true']);
    expect(fieldsThatTellRowsNotSent('Event')).toEqual(['IsChild', 'IsRecurrence']);
    expect(fieldsThatTellRowsNotSent('Task')).toEqual(['IsRecurrence']);
  });
});

describe('rowsACopySends', () => {
  it('keeps the relations of emails that name a contact, a lead or a user', () => {
    expect(
      rowsACopySends('EmailMessageRelation', [], new Map([['EmailMessageRelation', undefined]])),
    ).toEqual(['RelationId != null']);
  });

  /** A comment's lookup at the feed item it answers, which it may not leave empty. */
  const FEED_ITEM = { name: 'FeedItemId', referenceTo: ['FeedItem', 'OpportunityFeed'] };

  it('keeps the feed items that are not tracked changes, those with no type among them', () => {
    // SOQL's != keeps the rows where the field is null, as the copy does.
    expect(rowsACopySends('FeedItem', [], new Map([['FeedItem', undefined]]))).toEqual([
      "Type != 'TrackedChange'",
    ]);
  });

  it('keeps the comments that do not answer a tracked change the copy reads, under its filter', () => {
    const copied = new Map([
      ['FeedItem', "ParentId = '006FAKE000000001'"],
      ['FeedComment', undefined],
    ]);

    expect(rowsACopySends('FeedComment', [FEED_ITEM], copied)).toEqual([
      'FeedItemId NOT IN (SELECT Id FROM FeedItem WHERE ' +
        "(ParentId = '006FAKE000000001') AND (Type = 'TrackedChange'))",
    ]);
    expect(rowsACopySends('FeedComment', [FEED_ITEM], new Map([['FeedItem', undefined]]))).toEqual([
      "FeedItemId NOT IN (SELECT Id FROM FeedItem WHERE (Type = 'TrackedChange'))",
    ]);
  });

  it('keeps every comment when the copy reads no feed item: it leaves none of their feed items out', () => {
    expect(
      rowsACopySends('FeedComment', [FEED_ITEM], new Map([['FeedComment', undefined]])),
    ).toEqual([]);
  });

  it('keeps every row of an object that neither is nor hangs from one the platform writes', () => {
    const copied = new Map([
      ['Account', undefined],
      ['Contact', undefined],
    ]);
    expect(
      rowsACopySends('Contact', [{ name: 'AccountId', referenceTo: ['Account'] }], copied),
    ).toEqual([]);
  });

  it('keeps the events that are neither a copy nor a series, by the fields the org lists', () => {
    const copied = new Map([['Event', undefined]]);

    expect(rowsACopySends('Event', [], copied)).toEqual([
      'IsChild != true',
      'IsRecurrence != true',
    ]);
    expect(rowsACopySends('Event', [], copied, (field) => field === 'IsChild')).toEqual([
      'IsChild != true',
    ]);
  });

  it('asks no semi-join on Event, which SOQL refuses', () => {
    const copied = new Map([
      ['Event', undefined],
      ['EventRelation', undefined],
    ]);

    expect(
      rowsACopySends('EventRelation', [{ name: 'EventId', referenceTo: ['Event'] }], copied),
    ).toEqual(['IsWhat != true']);
  });

  it('refuses a filter of the copy that does more than filter, rather than send it', () => {
    const copied = new Map([['FeedItem', 'Id IN (SELECT ParentId FROM Opportunity)']]);
    expect(() => rowsACopySends('FeedComment', [FEED_ITEM], copied)).toThrow(
      /Invalid SOQL WHERE clause/,
    );
  });
});

describe('directAccountContactRelations', () => {
  it('finds the relation the platform made for each account and contact pair', async () => {
    const query = vi.fn<SoqlQuery>(async () => [
      { Id: '07kDIRECT', AccountId: '001T', ContactId: '003T' },
    ]);

    const found = await directAccountContactRelations(query, [
      { AccountId: '001T', ContactId: '003T' },
      { AccountId: '001OTHER', ContactId: '003T' },
    ]);

    expect(query).toHaveBeenCalledWith(
      "SELECT Id, AccountId, ContactId FROM AccountContactRelation WHERE IsDirect = true AND ContactId IN ('003T')",
    );
    // The second payload joins the same contact to another account: an
    // indirect relation, written like any other record.
    expect([...found]).toEqual([[0, '07kDIRECT']]);
  });

  it('asks nothing when no payload names a contact', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);

    const found = await directAccountContactRelations(query, [{ AccountId: '001T' }]);

    expect(query).not.toHaveBeenCalled();
    expect(found.size).toBe(0);
  });

  it('asks for two hundred contacts at a time', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);
    const payloads = Array.from({ length: 201 }, (_, i) => ({
      AccountId: '001T',
      ContactId: `003C${String(i).padStart(3, '0')}`,
    }));

    await directAccountContactRelations(query, payloads);

    expect(query).toHaveBeenCalledTimes(2);
  });
});

describe('existingSellingModelOptions', () => {
  it('finds the option the target holds for a product and selling model, and no other', async () => {
    const query = vi.fn<SoqlQuery>(async () => [
      { Id: '0iOHELD', Product2Id: '01tHELD', ProductSellingModelId: '0jPONCE' },
    ]);

    const found = await existingSellingModelOptions(query, [
      { Product2Id: '01tNEW', ProductSellingModelId: '0jPONCE' },
      { Product2Id: '01tHELD', ProductSellingModelId: '0jPONCE' },
      // The product the target holds, under a model it has no option for.
      { Product2Id: '01tHELD', ProductSellingModelId: '0jPYEARLY' },
    ]);

    expect(query).toHaveBeenCalledWith(
      'SELECT Id, Product2Id, ProductSellingModelId FROM ProductSellingModelOption ' +
        "WHERE Product2Id IN ('01tNEW', '01tHELD')",
    );
    expect([...found]).toEqual([[1, '0iOHELD']]);
  });

  it('asks nothing when no payload names a product', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);

    const found = await existingSellingModelOptions(query, [{ ProductSellingModelId: '0jP' }]);

    expect(query).not.toHaveBeenCalled();
    expect(found.size).toBe(0);
  });

  it('asks for two hundred products at a time', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);
    const payloads = Array.from({ length: 201 }, (_, i) => ({
      Product2Id: `01tP${String(i).padStart(3, '0')}`,
      ProductSellingModelId: '0jPONCE',
    }));

    await existingSellingModelOptions(query, payloads);

    expect(query).toHaveBeenCalledTimes(2);
  });
});

describe('recordsByNaturalKey', () => {
  const KEY = ['SellingModelType', 'PricingTerm', 'PricingTermUnit'];

  it('names the one record holding the key, and asks once per distinct key', async () => {
    const query = vi.fn<SoqlQuery>(async () => [{ Id: '0jPEXISTING' }]);
    const payload = { SellingModelType: 'OneTime', PricingTerm: 1, PricingTermUnit: 'Months' };

    const found = await recordsByNaturalKey(query, 'ProductSellingModel', KEY, [payload, payload]);

    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      "SELECT Id FROM ProductSellingModel WHERE SellingModelType = 'OneTime' AND PricingTerm = 1 AND PricingTermUnit = 'Months' LIMIT 2",
    );
    expect(found).toEqual(['0jPEXISTING', '0jPEXISTING']);
  });

  it('names a number past 2,147,483,647 as the org reads one', async () => {
    const query = vi.fn<SoqlQuery>(async () => []);

    await recordsByNaturalKey(query, 'Lot__c', ['Number__c'], [{ Number__c: 900000000001 }]);

    expect(query).toHaveBeenCalledWith(
      'SELECT Id FROM Lot__c WHERE Number__c = 900000000001.0 LIMIT 2',
    );
  });

  it('names nothing when the key matches two records', async () => {
    const query = vi.fn<SoqlQuery>(async () => [{ Id: '0jPA' }, { Id: '0jPB' }]);

    const found = await recordsByNaturalKey(query, 'ProductSellingModel', KEY, [
      { SellingModelType: 'OneTime', PricingTerm: null, PricingTermUnit: null },
    ]);

    expect(query.mock.calls[0][0]).toContain('PricingTerm = null');
    expect(found).toEqual([undefined]);
  });
});

describe('statusCategories', () => {
  it('reads each status with its category and picks a Draft one', async () => {
    const query = vi.fn<SoqlQuery>(async () => [
      { ApiName: 'ST002', StatusCode: 'Activated' },
      { ApiName: 'ST001', StatusCode: 'Draft' },
    ]);

    const categories = await statusCategories(query, 'OrderStatus');

    expect(query).toHaveBeenCalledWith('SELECT ApiName, StatusCode FROM OrderStatus');
    expect(categories?.draft).toBe('ST001');
    expect(categories?.categoryOf.get('ST002')).toBe('Activated');
  });

  it('says nothing when the target cannot answer', async () => {
    const query = vi.fn<SoqlQuery>(async () => {
      throw new Error("sObject type 'ContractStatus' is not supported");
    });

    await expect(statusCategories(query, 'ContractStatus')).resolves.toBeUndefined();
  });
});

describe('DELETED_PAST_DRAFT', () => {
  it('names objects whose status follows a lifecycle, and not the order, deleted only as a draft', () => {
    for (const objectApiName of DELETED_PAST_DRAFT) {
      expect(STATUS_LIFECYCLES[objectApiName]).toBeDefined();
    }
    expect([...DELETED_PAST_DRAFT]).toEqual(['Contract']);
  });
});

describe('STATUS_NEEDS_CHILDREN', () => {
  it('names only objects a copy writes as drafts and gives their status back', () => {
    // Rows are brought for the records written as drafts, told by the
    // lifecycle: an object without one would bring none.
    for (const objectApiName of Object.keys(STATUS_NEEDS_CHILDREN)) {
      expect(STATUS_LIFECYCLES[objectApiName]).toBeDefined();
    }
  });
});

describe('draftStartOf', () => {
  const categories = {
    categoryOf: new Map([
      ['ST001', 'Draft'],
      ['ST004', 'Activated'],
    ]),
    draft: 'ST001',
  };

  it('starts a record past Draft as a draft', () => {
    expect(draftStartOf('ST004', categories)).toBe('ST001');
  });

  it('leaves a draft, an empty status and a status the target does not know as they are', () => {
    expect(draftStartOf('ST001', categories)).toBeUndefined();
    expect(draftStartOf('', categories)).toBeUndefined();
    expect(draftStartOf(undefined, categories)).toBeUndefined();
    expect(draftStartOf('ST999', categories)).toBeUndefined();
  });

  it('leaves the record alone when the target has no Draft status to start from', () => {
    expect(draftStartOf('ST004', { ...categories, draft: undefined })).toBeUndefined();
  });
});

describe('opportunityTeamWriteEdges', () => {
  it("writes an opportunity's team members before its splits", () => {
    expect(
      opportunityTeamWriteEdges(
        new Set(['Opportunity', 'OpportunitySplit', 'OpportunityTeamMember']),
      ),
    ).toEqual([
      {
        sourceObject: 'OpportunityTeamMember',
        targetObject: 'OpportunitySplit',
        relationshipName: 'OpportunityTeamMemberBeforeOpportunitySplit',
        type: 'lookup',
        required: true,
      },
    ]);
  });

  it('orders nothing in a run that does not write both', () => {
    expect(opportunityTeamWriteEdges(new Set(['Opportunity', 'OpportunitySplit']))).toEqual([]);
    expect(opportunityTeamWriteEdges(new Set(['Opportunity', 'OpportunityTeamMember']))).toEqual(
      [],
    );
  });
});

describe('opportunityTeamOf', () => {
  const SOURCE_OWNER = '005SRC000000001AAA';
  const SOURCE_REP = '005SRC000000002AAA';
  const DEAL = '006SRC000000001AAA';
  const OTHER_DEAL = '006SRC000000002AAA';
  const RUNNING_USER = '005TGT000000001AAA';
  const REVENUE = '149TGT000000001AAA';
  const OVERLAY = '149TGT000000002AAA';

  /** The source: the deals, their owner, and the split types. */
  const source: Record<string, FakeRow[]> = {
    Opportunity: [
      { Id: DEAL, OwnerId: SOURCE_OWNER },
      { Id: OTHER_DEAL, OwnerId: SOURCE_OWNER },
    ],
    OpportunitySplitType: [
      { Id: '149SRC000000001AAA', DeveloperName: 'Revenue' },
      { Id: '149SRC000000002AAA', DeveloperName: 'Overlay' },
      { Id: '149SRC000000003AAA', DeveloperName: 'Partner_Credit' },
    ],
  };
  const member = (id: string, user: string): Record<string, unknown> => ({
    Id: id,
    OpportunityId: DEAL,
    UserId: user,
  });
  const split = (id: string, user: string, type: string): Record<string, unknown> => ({
    Id: id,
    OpportunityId: DEAL,
    SplitOwnerId: user,
    SplitTypeId: type,
  });

  /** A target with Team Selling and Splits on, the deal copied into it. */
  function target(users: string[] = []): { org: TeamSellingOrg; deal: string } {
    const org = new TeamSellingOrg({
      runningUser: RUNNING_USER,
      users,
      splitTypes: [
        { Id: REVENUE, DeveloperName: 'Revenue', IsTotalValidated: true },
        { Id: OVERLAY, DeveloperName: 'Overlay', IsTotalValidated: false },
      ],
    });
    const [{ id: deal }] = org.insert('Opportunity', [{ Name: 'Deal' }]);
    return { org, deal };
  }

  function orgsFor(org: TeamSellingOrg, deal: string, mapped: Record<string, string> = {}) {
    return {
      source: vi.fn<SoqlQuery>(async (soql) => selectRows(source, soql)),
      target: vi.fn<SoqlQuery>(async (soql) => org.query(soql)),
      targetIdOf: (id: string) => (id === DEAL ? deal : undefined),
      mappedUser: (user: string): string | undefined => mapped[user],
    };
  }

  it("links the owner's member and Revenue split to the platform's, and gives the owner's Overlay split the target's user and type", async () => {
    const { org, deal } = target();
    const rows = [
      split('049SRC000000001AAA', SOURCE_OWNER, '149SRC000000001AAA'),
      split('049SRC000000002AAA', SOURCE_OWNER, '149SRC000000002AAA'),
    ];
    const members = [member('00qSRC000000001AAA', SOURCE_OWNER)];

    const splits = await opportunityTeamOf('OpportunitySplit', rows, orgsFor(org, deal));
    const team = await opportunityTeamOf('OpportunityTeamMember', members, orgsFor(org, deal));

    expect([...team.linked.values()]).toEqual([
      { id: org.teamOf(deal)[0]['Id'], owners: true, notKept: [] },
    ]);
    expect(team.lookups.size).toBe(0);
    expect([...splits.linked]).toEqual([
      [rows[0], { id: org.splitsOf(deal)[0]['Id'], owners: true, notKept: [] }],
    ]);
    expect([...splits.lookups]).toEqual([
      [rows[1], { SplitOwnerId: RUNNING_USER, SplitTypeId: OVERLAY }],
    ]);
    expect(splits.held.size).toBe(0);
  });

  it('gives another user the one an owner mapping names, or the same id the target holds active, and holds back the rest with why', async () => {
    const MAPPED = '005TGT000000007AAA';
    const SHARED = '005SHR000000001AAA';
    const { org, deal } = target([MAPPED, SHARED]);
    const rows = [
      member('00qSRC000000002AAA', SOURCE_REP),
      member('00qSRC000000003AAA', SHARED),
      member('00qSRC000000004AAA', '005SRC000000009AAA'),
    ];
    const orgs = orgsFor(org, deal, { [SOURCE_REP]: MAPPED });

    const team = await opportunityTeamOf('OpportunityTeamMember', rows, orgs);

    expect([...team.lookups.values()]).toEqual([{ UserId: MAPPED }, { UserId: SHARED }]);
    expect([...team.held]).toEqual([
      [
        rows[2],
        {
          field: 'UserId',
          parentObject: 'User',
          why: expect.stringMatching(/^UserId names a user the target has no counterpart of: /),
        },
      ],
    ]);
    // Only the users neither the owner nor a mapping gives are asked about.
    expect(orgs.target).toHaveBeenCalledWith(
      "SELECT Id FROM User WHERE IsActive = true AND Id IN ('005SHR000000001AAA', '005SRC000000009AAA')",
    );
  });

  it('holds back a split whose type the target holds no active one of by its name', async () => {
    const { org, deal } = target();
    const row = split('049SRC000000003AAA', SOURCE_OWNER, '149SRC000000003AAA');

    const splits = await opportunityTeamOf('OpportunitySplit', [row], orgsFor(org, deal));

    expect(splits.held.get(row)).toEqual({
      field: 'SplitTypeId',
      parentObject: 'OpportunitySplitType',
      why:
        'SplitTypeId names the split type Partner_Credit, which the target holds no active ' +
        'one of by that name: sent without it, the split would go in as one of the Revenue type.',
    });
  });

  it('leaves to the write a row whose opportunity the run has no record of in the target', async () => {
    const { org, deal } = target();
    const row = { ...member('00qSRC000000005AAA', SOURCE_OWNER), OpportunityId: OTHER_DEAL };
    const orgs = orgsFor(org, deal);

    const team = await opportunityTeamOf('OpportunityTeamMember', [row], orgs);

    expect([team.linked.size, team.lookups.size, team.held.size]).toEqual([0, 0, 0]);
    expect(orgs.source).not.toHaveBeenCalled();
  });

  it("in a simulation, links the owner's member and split of a type held to 100 % to ids of its own, and reads none of the target's records", async () => {
    const { org } = target();
    const ids = ['049SIM000000001AAA'];
    const orgs = {
      ...orgsFor(org, '006SIM000000001AAA'),
      targetIdOf: (id: string) => (id === DEAL ? '006SIM000000001AAA' : undefined),
      simulated: { ownerOf: () => '005SIM000000001AAA', idFor: () => ids.shift() as string },
    };
    const rows = [
      split('049SRC000000001AAA', SOURCE_OWNER, '149SRC000000001AAA'),
      split('049SRC000000002AAA', SOURCE_OWNER, '149SRC000000002AAA'),
    ];

    const splits = await opportunityTeamOf('OpportunitySplit', rows, orgs);

    expect([...splits.linked.values()]).toEqual([
      { id: '049SIM000000001AAA', owners: true, notKept: [] },
    ]);
    expect([...splits.lookups.values()]).toEqual([
      { SplitOwnerId: '005SIM000000001AAA', SplitTypeId: OVERLAY },
    ]);
    // The split types are the target's to read; its records are not.
    expect(orgs.target.mock.calls.map(([soql]) => soql)).toEqual([
      'SELECT Id, DeveloperName, IsTotalValidated FROM OpportunitySplitType WHERE IsActive = true',
    ]);
  });

  it('reads nothing for an object that is no part of a team', async () => {
    const { org, deal } = target();
    const orgs = orgsFor(org, deal);

    const team = await opportunityTeamOf('Contact', [{ Id: '003A' }], orgs);

    expect([team.linked.size, team.lookups.size, team.held.size]).toEqual([0, 0, 0]);
    expect(orgs.source).not.toHaveBeenCalled();
  });

  it('gives a user of none of them the one a decision gives, the split its type, and says which rows it gave', async () => {
    const GIVEN = '005TGT000000009AAA';
    const SHARED = '005SHR000000001AAA';
    const { org, deal } = target([GIVEN, SHARED]);
    const rows = [
      split('049SRC000000004AAA', SOURCE_REP, '149SRC000000002AAA'),
      split('049SRC000000005AAA', SHARED, '149SRC000000002AAA'),
    ];

    const splits = await opportunityTeamOf('OpportunitySplit', rows, {
      ...orgsFor(org, deal),
      defaultUser: GIVEN,
    });

    expect([...splits.lookups]).toEqual([
      [rows[0], { SplitOwnerId: GIVEN, SplitTypeId: OVERLAY }],
      [rows[1], { SplitOwnerId: SHARED, SplitTypeId: OVERLAY }],
    ]);
    expect([...splits.defaulted]).toEqual([rows[0]]);
    expect(splits.held.size).toBe(0);
  });

  it("links a row a decision gives the target opportunity's owner to the platform's record, as the owner's", async () => {
    const { org, deal } = target();
    const rows = [member('00qSRC000000002AAA', SOURCE_REP)];

    const team = await opportunityTeamOf('OpportunityTeamMember', rows, {
      ...orgsFor(org, deal),
      defaultUser: RUNNING_USER,
    });

    expect([...team.linked.values()]).toEqual([
      { id: org.teamOf(deal)[0]['Id'], owners: true, notKept: [] },
    ]);
    expect([team.lookups.size, team.defaulted.size]).toEqual([0, 0]);
  });

  it("never gives the owner's row the user a decision gives, its owner in the target unread", async () => {
    const { org, deal } = target();
    const rows = [member('00qSRC000000001AAA', SOURCE_OWNER)];

    const team = await opportunityTeamOf('OpportunityTeamMember', rows, {
      ...orgsFor(org, deal),
      target: vi.fn<SoqlQuery>(async (soql) =>
        soql.startsWith('SELECT Id, OwnerId FROM Opportunity') ? [] : org.query(soql),
      ),
      defaultUser: '005TGT000000009AAA',
    });

    expect(team.held.get(rows[0])?.why).toMatch(/whose owner in the target could not be read/);
  });

  it("names the fields a linked row gives a value the target's record holds another of, but what the platform sets", async () => {
    const { org, deal } = target();
    const rows = [
      {
        ...member('00qSRC000000001AAA', SOURCE_OWNER),
        TeamMemberRole: 'Sales Manager',
        OpportunityAccessLevel: 'All',
        Region__c: '',
        Flag__c: false,
      },
    ];
    const splitRows = [
      {
        ...split('049SRC000000001AAA', SOURCE_OWNER, '149SRC000000001AAA'),
        SplitPercentage: 60,
        SplitNote: 'Q3 reorg',
      },
    ];
    const orgs = orgsFor(org, deal);

    const team = await opportunityTeamOf('OpportunityTeamMember', rows, {
      ...orgs,
      written: ['TeamMemberRole', 'OpportunityAccessLevel', 'Region__c', 'Flag__c'],
    });
    const splits = await opportunityTeamOf('OpportunitySplit', splitRows, {
      ...orgs,
      written: ['SplitPercentage', 'SplitNote', 'CurrencyIsoCode'],
    });

    expect(team.linked.get(rows[0])?.notKept).toEqual(['TeamMemberRole']);
    expect(splits.linked.get(splitRows[0])?.notKept).toEqual(['SplitNote']);
    // Asked of the target with the row's other fields.
    expect(orgs.target).toHaveBeenCalledWith(
      `SELECT Id, OpportunityId, UserId, TeamMemberRole, OpportunityAccessLevel, Region__c, Flag__c FROM OpportunityTeamMember WHERE OpportunityId IN ('${deal}')`,
    );
  });

  it('in a simulation, names them against what the platform writes', async () => {
    const { org } = target();
    const orgs = {
      ...orgsFor(org, '006SIM000000001AAA'),
      targetIdOf: (id: string) => (id === DEAL ? '006SIM000000001AAA' : undefined),
      simulated: { ownerOf: () => '005SIM000000001AAA', idFor: () => '00qSIM000000001AAA' },
      written: ['TeamMemberRole', 'OpportunityAccessLevel'],
    };
    const rows = [
      {
        ...member('00qSRC000000001AAA', SOURCE_OWNER),
        TeamMemberRole: 'Opportunity Owner',
        OpportunityAccessLevel: 'Edit',
      },
    ];

    const team = await opportunityTeamOf('OpportunityTeamMember', rows, orgs);

    expect(team.linked.get(rows[0])?.notKept).toEqual(['OpportunityAccessLevel']);
  });
});

describe('the reads of an opportunity team that a rehearsal answers', () => {
  it('reads back the opportunities a read of their owners names, and none of any other query', () => {
    const soql = opportunityOwnersSoql(['006A', '006B']);

    expect(soql).toBe("SELECT Id, OwnerId FROM Opportunity WHERE Id IN ('006A', '006B')");
    expect(opportunitiesOfOwnersSoql(soql)).toEqual(['006A', '006B']);
    expect(opportunitiesOfOwnersSoql("SELECT Id, OwnerId FROM Account WHERE Id IN ('001A')")).toBe(
      undefined,
    );
  });

  it('reads back the object, the fields and the opportunities a read of their team names', () => {
    const members = opportunityTeamSoql('OpportunityTeamMember', ['TeamMemberRole'], ['006A']);
    const splits = opportunityTeamSoql('OpportunitySplit', [], ['006A', '006B']);

    expect(splits).toBe(
      "SELECT Id, OpportunityId, SplitOwnerId, SplitTypeId FROM OpportunitySplit WHERE OpportunityId IN ('006A', '006B')",
    );
    expect(opportunityTeamOfSoql(members)).toEqual({
      objectApiName: 'OpportunityTeamMember',
      fields: ['TeamMemberRole'],
      opportunities: ['006A'],
    });
    expect(opportunityTeamOfSoql(splits)).toEqual({
      objectApiName: 'OpportunitySplit',
      fields: [],
      opportunities: ['006A', '006B'],
    });
    expect(
      opportunityTeamOfSoql("SELECT Id FROM OpportunitySplit WHERE OpportunityId IN ('006A')"),
    ).toBeUndefined();
  });
});

describe('the contact role the platform writes with an opportunity', () => {
  const DEAL = '006SRC000000001AAA';
  const OTHER_DEAL = '006SRC000000002AAA';
  const BUYER = '003SRC000000001AAA';
  const ADVISER = '003SRC000000002AAA';
  const role = (
    id: string,
    opportunity: string,
    contact: string,
    primary: boolean,
  ): Record<string, unknown> => ({
    Id: id,
    OpportunityId: opportunity,
    ContactId: contact,
    IsPrimary: primary,
  });

  it('is the role of the contact the opportunity goes in with, its primary one first, one an opportunity', () => {
    // An opportunity inserted with its ContactId got a role of that contact,
    // primary, with no role, from the platform: the source's primary role of
    // the contact is the one it stands for.
    const rows = [
      role('00K000000000001AAA', DEAL, BUYER, false),
      role('00K000000000002AAA', DEAL, ADVISER, false),
      role('00K000000000003AAA', DEAL, BUYER, true),
      role('00K000000000004AAA', OTHER_DEAL, BUYER, true),
    ];
    const sentWith = (opportunity: string): string | undefined =>
      opportunity === DEAL ? BUYER.slice(0, 15) : undefined;

    expect(rolesThePlatformWrites(rows, sentWith)).toEqual([2]);
    // A role of no primary contact is still the one of the contact sent.
    expect(rolesThePlatformWrites(rows.slice(0, 2), sentWith)).toEqual([0]);
    expect(rolesThePlatformWrites(rows, () => undefined)).toEqual([]);
  });

  /** The run's user in the target, who wrote its opportunities. */
  const RUN_USER = '005TGT000000001AAA';
  /** When the run's opportunity went in, as the org dates a record. */
  const WENT_IN = '2026-11-09T11:47:00.000+0000';
  /** A role the target holds under the run's opportunity, as the read of the roles answers it. */
  const heldRole = (
    id: string,
    contact: string,
    made: { at?: string; by?: string } = {},
    opportunity = '006TGT000000001AAA',
  ): Record<string, unknown> => ({
    Id: id,
    OpportunityId: opportunity,
    ContactId: contact,
    CreatedDate: made.at ?? WENT_IN,
    CreatedById: made.by ?? RUN_USER,
    Opportunity: { CreatedDate: WENT_IN, CreatedById: RUN_USER },
  });

  it('pairs each role with the record the target holds under its opportunity, of its contact, once', () => {
    const held = [
      heldRole('00KTGT000000001AAA', '003TGT000000001AAA'),
      heldRole('00KTGT000000002AAA', '003TGT000000002AAA'),
    ];
    const paired = new Map([
      [0, { opportunity: '006TGT000000001', contact: '003TGT000000001' }],
      [1, { opportunity: '006TGT000000001AAA', contact: '003TGT000000003AAA' }],
    ]);

    expect(platformRolesOf(paired, held)).toEqual({ found: new Map([[0, held[0]]]), alike: [] });
    expect(platformRolesOf(new Map([...paired].slice(1)), held)).toEqual({
      found: new Map(),
      alike: [],
    });
  });

  it('pairs the role made with the opportunity, never one made under it later for the same contact, whichever the target answers first', () => {
    // Read on a scratch org with no order asked: the role made by hand four
    // seconds after the opportunity, Influencer, came first, and a resume
    // gave it the source's role and left the platform's with none.
    const byHand = heldRole('00KTGT000000002AAA', '003TGT000000001AAA', {
      at: '2026-11-09T11:47:05.000+0000',
    });
    const platforms = heldRole('00KTGT000000001AAA', '003TGT000000001AAA');
    const paired = new Map([
      [0, { opportunity: '006TGT000000001AAA', contact: '003TGT000000001' }],
    ]);

    expect(platformRolesOf(paired, [byHand, platforms]).found).toEqual(new Map([[0, platforms]]));
    expect(platformRolesOf(paired, [platforms, byHand]).found).toEqual(new Map([[0, platforms]]));
    // The platform's gone, the one made by hand is no record of it: the row goes in as written.
    expect(platformRolesOf(paired, [byHand])).toEqual({ found: new Map(), alike: [] });
    // Made the same second by another user: not the platform's either.
    const byAnother = heldRole('00KTGT000000003AAA', '003TGT000000001AAA', {
      by: '005TGT000000002AAA',
    });
    expect(platformRolesOf(paired, [byAnother]).found.size).toBe(0);
  });

  it('pairs none where the opportunity holds more than one role of its contact made with it, and lists the row', () => {
    const paired = new Map([
      [3, { opportunity: '006TGT000000001AAA', contact: '003TGT000000001AAA' }],
      [4, { opportunity: '006TGT000000002AAA', contact: '003TGT000000001AAA' }],
    ]);
    const other = heldRole('00KTGT000000009AAA', '003TGT000000001AAA', {}, '006TGT000000002AAA');
    const held = [
      heldRole('00KTGT000000001AAA', '003TGT000000001AAA'),
      heldRole('00KTGT000000002AAA', '003TGT000000001AAA', { at: '2026-11-09T11:47:00.700+0000' }),
      other,
    ];

    expect(platformRolesOf(paired, held)).toEqual({ found: new Map([[4, other]]), alike: [3] });
    expect(rolesMadeAlikeWords(1)).toBe(
      '1 contact role(s) not linked to the one the platform wrote with their opportunity, so ' +
        'written as read: the target holds more than one role of their contact under it made ' +
        'with it, within a second, by the same user, and nothing tells which the platform ' +
        'wrote. The opportunity holds the role of its contact more than once.',
    );
  });

  it('tells a role made with its opportunity by the user and the second, or the next, the org answers, in either form of a date or an id', () => {
    expect(madeWithItsOpportunity(heldRole('00KTGT000000001AAA', '003TGT000000001AAA'))).toBe(true);
    expect(
      madeWithItsOpportunity({
        ...heldRole('00KTGT000000001AAA', '003TGT000000001AAA'),
        CreatedDate: '2026-11-09T11:47:00.900Z',
        CreatedById: RUN_USER.slice(0, 15),
      }),
    ).toBe(true);
    // A save that spans the turn of a second: the role dated the next one, as
    // a real org dated it (10:51:04 and 10:51:05).
    expect(
      madeWithItsOpportunity(
        heldRole('00KTGT000000001AAA', '003TGT000000001AAA', {
          at: '2026-11-09T11:47:01.000+0000',
        }),
      ),
    ).toBe(true);
    // Two seconds on, and before the opportunity: no role of the platform's.
    expect(
      madeWithItsOpportunity(
        heldRole('00KTGT000000001AAA', '003TGT000000001AAA', {
          at: '2026-11-09T11:47:02.000+0000',
        }),
      ),
    ).toBe(false);
    expect(
      madeWithItsOpportunity(
        heldRole('00KTGT000000001AAA', '003TGT000000001AAA', {
          at: '2026-11-09T11:46:59.000+0000',
        }),
      ),
    ).toBe(false);
    // Nothing told of who made it, or of its opportunity: no record of the platform's.
    expect(
      madeWithItsOpportunity({
        Id: '00KTGT000000001AAA',
        CreatedDate: WENT_IN,
        CreatedById: RUN_USER,
      }),
    ).toBe(false);
    expect(
      madeWithItsOpportunity({
        ...heldRole('00KTGT000000001AAA', '003TGT000000001AAA'),
        CreatedDate: null,
        Opportunity: { CreatedDate: null, CreatedById: RUN_USER },
      }),
    ).toBe(false);
    // What a rehearsal or a dry run answers for an opportunity it planned.
    expect(madeWithItsOpportunity(asMadeWithItsOpportunity({ Id: 'dry-role-0' }, WENT_IN))).toBe(
      true,
    );
  });

  it('lists through the read of the target the rows whose opportunity holds several roles of their contact made with it', async () => {
    const query: SoqlQuery = async () => [
      heldRole('00KTGT000000001AAA', '003TGT000000001AAA'),
      heldRole('00KTGT000000002AAA', '003TGT000000001AAA'),
    ];

    const read = await rolesThePlatformWrote(
      query,
      [{ OpportunityId: '006TGT000000001AAA', ContactId: '003TGT000000001AAA', IsPrimary: true }],
      () => '003TGT000000001AAA',
    );

    expect(read).toEqual({ found: new Map(), alike: [0] });
  });

  it('reads the roles of the opportunities two hundred a statement, the oldest first, with who made them and their opportunity, and the fields asked besides', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `006TGT${String(i).padStart(9, '0')}AAA`);
    const asked: string[] = [];
    const query: SoqlQuery = async (soql) => {
      asked.push(soql);
      return [];
    };

    await contactRolesOf(query, ids, ['Role', 'ContactId', 'CreatedDate']);

    expect(asked).toHaveLength(2);
    expect(asked[1]).toBe(
      'SELECT Id, OpportunityId, ContactId, CreatedDate, CreatedById, Opportunity.CreatedDate, ' +
        'Opportunity.CreatedById, Role FROM OpportunityContactRole ' +
        "WHERE OpportunityId IN ('006TGT000000200AAA') ORDER BY CreatedDate, Id",
    );
    expect(contactRolesSoql(['006A'])).toBe(
      'SELECT Id, OpportunityId, ContactId, CreatedDate, CreatedById, Opportunity.CreatedDate, ' +
        "Opportunity.CreatedById FROM OpportunityContactRole WHERE OpportunityId IN ('006A') " +
        'ORDER BY CreatedDate, Id',
    );
    expect(() => contactRolesSoql(['006A'], ['Role; DELETE'])).toThrow();
  });

  it('tells, of the read of the roles, the fields asked besides and the opportunities, as a rehearsal answers it', () => {
    expect(contactRolesOfSoql(contactRolesSoql(['006A', '006B'], ['Role', 'IsPrimary']))).toEqual({
      fields: ['Role', 'IsPrimary'],
      opportunities: ['006A', '006B'],
    });
    expect(contactRolesOfSoql(contactRolesSoql(['006A']))).toEqual({
      fields: [],
      opportunities: ['006A'],
    });
    expect(contactRolesOfSoql("SELECT Id FROM OpportunityContactRole WHERE Id = '00KA'")).toBe(
      undefined,
    );
  });

  it('is said written by the platform with its opportunity, for its contact', () => {
    expect(writtenWithWords('OpportunityContactRole')).toBe('their opportunity, for its contact');
    expect(writtenWithWords('OpportunityTeamMember')).toBe('their opportunity, for its owner');
    expect(writtenWithWords('FeedItem')).toBe('the record or the email they tell of');
  });

  it("says a task's or an event's relation written by the platform with its activity, not with an opportunity", () => {
    // Fallen through to the team's words, a line would have said an event's
    // relation was written with its opportunity, for its owner.
    expect(writtenWithWords('TaskRelation')).toBe('their task');
    expect(writtenWithWords('EventRelation')).toBe('their event');
    expect(writtenWithWords('AccountContactRelation')).toBe('their contact');
  });
});

describe('whatFillsItIn', () => {
  it('names the contact role that gives an opportunity its contact, and nothing for another lookup', () => {
    expect(whatFillsItIn('Opportunity', 'ContactId', '003TGT000000001AAA')).toBe(
      ". The platform fills it in from the opportunity's primary contact role: add contact " +
        '003TGT000000001AAA to the Contact Roles of this opportunity, as the primary one.',
    );
    expect(whatFillsItIn('Case', 'ContactId', '003TGT000000001AAA')).toBe('');
  });
});
