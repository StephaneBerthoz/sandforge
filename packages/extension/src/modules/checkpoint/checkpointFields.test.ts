import { describe, expect, it } from 'vitest';
import { recreatable } from './rewindDiff';
import {
  FILE_BODY,
  FILE_SETTINGS_NOT_KEPT,
  FILE_WITNESSES,
  SNAPSHOT_STAMPS,
  captureProjection,
  cascadeParentsOf,
  checkpointDescribeSchema,
  comparedFields,
  ignoredFieldsOf,
  insertFieldsFrom,
  isPersonContact,
  objectCapture,
  readModeOf,
  restoreAllowList,
  restrictParentsOf,
  rowToWriteBack,
  setAsideFields,
  standInFields,
  withThoseSpokenFor,
  withRefusedParents,
  type CheckpointDescribe,
  type CheckpointField,
} from './checkpointFields';

/** A field the user may create and edit. */
function writable(
  name: string,
  type = 'string',
  extra: Partial<CheckpointField> = {},
): CheckpointField {
  return {
    name,
    type,
    createable: true,
    updateable: true,
    nillable: true,
    permissionable: true,
    ...extra,
  };
}

/** A field no one writes: an audit stamp, which field-level security cannot be set on. */
function stamp(name: string, type = 'datetime'): CheckpointField {
  return { name, type, createable: false, updateable: false, permissionable: false };
}

/** The stamps every object of a checkpoint carries. */
const STAMPS: CheckpointField[] = [
  stamp('Id', 'id'),
  stamp('SystemModstamp'),
  stamp('CreatedDate'),
  stamp('CreatedById', 'reference'),
  stamp('LastModifiedDate'),
  stamp('LastModifiedById', 'reference'),
  stamp('IsDeleted', 'boolean'),
];

function described(
  name: string,
  fields: CheckpointField[],
  extra: Partial<CheckpointDescribe> = {},
): CheckpointDescribe {
  return {
    name,
    undeletable: true,
    fields: [...STAMPS, ...fields],
    childRelationships: [],
    ...extra,
  };
}

/** A case as an org describes it, with every shape of field a checkpoint must tell apart. */
const CASE = described('Case', [
  writable('Subject'),
  writable('Status', 'picklist'),
  writable('AccountId', 'reference', { referenceTo: ['Account'] }),
  { name: 'CaseNumber', type: 'string', autoNumber: true, permissionable: false },
  { name: 'Age__c', type: 'double', calculated: true, permissionable: true },
  {
    name: 'Internal_Score__c',
    type: 'double',
    createable: false,
    updateable: false,
    permissionable: true,
  },
  {
    name: 'Ssn__c',
    type: 'encryptedstring',
    createable: true,
    updateable: true,
    permissionable: true,
  },
  {
    name: 'Shield_Notes__c',
    type: 'textarea',
    createable: true,
    updateable: true,
    encrypted: true,
  },
  { name: 'Body__c', type: 'base64', createable: true, updateable: true, permissionable: true },
  {
    name: 'Site_Address__c',
    type: 'address',
    createable: false,
    updateable: false,
    permissionable: true,
  },
]);

describe('readModeOf', () => {
  it('reads tasks and events with queryAll, so that one archived since is never read as deleted', () => {
    expect(readModeOf('Task')).toBe('scanAllLive');
    expect(readModeOf('Event')).toBe('scanAllLive');
  });

  it('reads every other object with a plain query', () => {
    expect(readModeOf('Case')).toBe('query');
    expect(readModeOf('TaskRelation')).toBe('query');
    expect(readModeOf('Event__c')).toBe('query');
  });
});

describe('captureProjection', () => {
  it('keeps the stamps first, then the fields the user may create or edit, and never a formula, an auto-number or an audit field', async () => {
    const { fields } = await captureProjection(CASE, { viewsEncryptedData: true });

    expect(fields.slice(0, SNAPSHOT_STAMPS.length)).toEqual([...SNAPSHOT_STAMPS]);
    expect(fields).toEqual([
      ...SNAPSHOT_STAMPS,
      'Subject',
      'Status',
      'AccountId',
      'Ssn__c',
      'Shield_Notes__c',
    ]);
    expect(fields).not.toContain('CaseNumber');
    expect(fields).not.toContain('Age__c');
    expect(fields).not.toContain('IsDeleted');
  });

  it('names a field field-level security keeps the user from writing, and keeps no value of it', async () => {
    const { fields, leftOutFields } = await captureProjection(CASE, { viewsEncryptedData: true });

    expect(fields).not.toContain('Internal_Score__c');
    expect(leftOutFields).toContainEqual({ field: 'Internal_Score__c', reason: 'fls' });
  });

  it('keeps no classic encrypted field the user reads masked, names it, and keeps a Shield one', async () => {
    const masked = await captureProjection(CASE, { viewsEncryptedData: false });

    expect(masked.fields).not.toContain('Ssn__c');
    expect(masked.leftOutFields).toContainEqual({ field: 'Ssn__c', reason: 'encrypted' });
    expect(masked.fields).toContain('Shield_Notes__c');

    const unread = await captureProjection(CASE, {
      viewsEncryptedData: false,
      encryptedUnread: 'ECONNRESET',
    });
    expect(unread.fields).toEqual(masked.fields);
    expect(unread.leftOutFields).toContainEqual({
      field: 'Ssn__c',
      reason: 'encrypted',
      unread: 'ECONNRESET',
    });

    const clear = await captureProjection(CASE, { viewsEncryptedData: true });
    expect(clear.fields).toContain('Ssn__c');
    expect(clear.leftOutFields.map((f) => f.field)).not.toContain('Ssn__c');
  });

  it('names a file body and a compound field rather than keeping them', async () => {
    const { fields, leftOutFields } = await captureProjection(CASE, { viewsEncryptedData: true });

    expect(fields).not.toContain('Body__c');
    expect(fields).not.toContain('Site_Address__c');
    expect(leftOutFields).toEqual([
      { field: 'Internal_Score__c', reason: 'fls' },
      { field: 'Body__c', reason: 'base64' },
      { field: 'Site_Address__c', reason: 'compound' },
    ]);
  });

  it('keeps the person-account flag of an account and of a contact when the org has person accounts', async () => {
    const flag: CheckpointField = {
      name: 'IsPersonAccount',
      type: 'boolean',
      permissionable: false,
    };
    const account = await captureProjection(
      described('Account', [writable('Name'), writable('PersonEmail', 'email'), flag]),
      { viewsEncryptedData: true },
    );
    const contact = await captureProjection(described('Contact', [writable('LastName'), flag]), {
      viewsEncryptedData: true,
    });

    expect(account.fields).toEqual([...SNAPSHOT_STAMPS, 'IsPersonAccount', 'Name', 'PersonEmail']);
    expect(contact.fields).toEqual([...SNAPSHOT_STAMPS, 'IsPersonAccount', 'LastName']);
  });

  it('reads no person-account flag an org without person accounts does not describe', async () => {
    const { fields } = await captureProjection(described('Account', [writable('Name')]), {
      viewsEncryptedData: true,
    });

    expect(fields).toEqual([...SNAPSHOT_STAMPS, 'Name']);
  });

  it('keeps what tells an event from its copies in the calendars of the users it invites, never compared nor written back', async () => {
    const flag = { ...stamp('IsChild', 'boolean'), defaultedOnCreate: true };
    const event = described('Event', [writable('Subject'), flag]);

    const { fields } = await captureProjection(event, { viewsEncryptedData: true });
    const allowed = await restoreAllowList({
      objectApiName: 'Event',
      snapshotFields: fields,
      described: event,
      ignoredFields: [],
      viewsEncryptedData: true,
    });

    expect(fields).toEqual([...SNAPSHOT_STAMPS, 'IsChild', 'Subject']);
    expect(comparedFields('Event', fields, [])).toEqual(['Subject']);
    expect(allowed.fields).toEqual(['Subject']);
    expect(allowed.notWritten).toEqual([]);
  });

  it('reads only the stamps an object describes', async () => {
    const note = {
      name: 'Note__c',
      fields: [
        stamp('Id', 'id'),
        stamp('SystemModstamp'),
        stamp('CreatedDate'),
        writable('Text__c'),
      ],
    };

    expect((await captureProjection(note, { viewsEncryptedData: true })).fields).toEqual([
      'Id',
      'SystemModstamp',
      'CreatedDate',
      'Text__c',
    ]);
  });
});

/** A file as a scratch org describes it (FA1): the data API creates none, a person edits some of its fields. */
const FILE = described('ContentDocument', [
  writable('Title', 'string', { createable: false }),
  writable('Description', 'textarea', { createable: false }),
  writable('OwnerId', 'reference', { createable: false, referenceTo: ['User'] }),
  writable('SharingPrivacy', 'picklist', { createable: false }),
  writable('SharingOption', 'picklist', { createable: false }),
  writable('IsInternalOnly', 'boolean', { createable: false }),
  writable('ParentId', 'reference', { createable: false, referenceTo: ['ContentWorkspace'] }),
  writable('ContentAssetId', 'reference', { createable: false, referenceTo: ['ContentAsset'] }),
  writable('IsArchived', 'boolean', { createable: false }),
  {
    name: 'LatestPublishedVersionId',
    type: 'reference',
    createable: false,
    updateable: false,
    permissionable: false,
    referenceTo: ['ContentVersion'],
  },
  { name: 'ContentSize', type: 'int', createable: false, updateable: false, permissionable: false },
  { name: 'FileType', type: 'string', createable: false, updateable: false, permissionable: false },
]);

describe('a file, as a checkpoint keeps it', () => {
  it('keeps the fields a person sets and, as witnesses, its latest version and its size, never its library’s settings', async () => {
    const { fields, leftOutFields } = await captureProjection(FILE, { viewsEncryptedData: false });

    expect(fields).toEqual([
      ...SNAPSHOT_STAMPS,
      ...FILE_WITNESSES,
      'Title',
      'Description',
      'OwnerId',
      'SharingPrivacy',
      'SharingOption',
      'IsInternalOnly',
    ]);
    for (const setting of FILE_SETTINGS_NOT_KEPT) expect(fields).not.toContain(setting);
    expect(leftOutFields).toEqual([{ field: FILE_BODY, reason: 'base64' }]);
  });

  it('compares and writes back the fields a person sets, never a witness, which the org lets no one write', async () => {
    const { fields } = await captureProjection(FILE, { viewsEncryptedData: false });

    expect(comparedFields('ContentDocument', fields, [])).toEqual([
      'Title',
      'Description',
      'OwnerId',
      'SharingPrivacy',
      'SharingOption',
      'IsInternalOnly',
    ]);
    const allow = await restoreAllowList({
      objectApiName: 'ContentDocument',
      snapshotFields: fields,
      described: FILE,
      ignoredFields: [],
      viewsEncryptedData: false,
    });
    expect(allow.fields).toEqual(comparedFields('ContentDocument', fields, []));
    expect(allow.notWritten).toEqual([]);
    // A field of the same name on an object that is no file is a value like any other.
    expect(comparedFields('Thing__c', ['Id', 'ContentSize'], [])).toEqual(['ContentSize']);
  });

  it('lists a file’s content among the bodies it leaves out, so that a rewind never makes a file emptied from the recycle bin again', async () => {
    const file = await objectCapture(FILE, [FILE], { viewsEncryptedData: false });
    const contact = await objectCapture(described('Contact', [writable('LastName')]), [], {
      viewsEncryptedData: false,
    });

    expect(recreatable(file)).toBe(false);
    expect(recreatable(contact)).toBe(true);
  });
});

describe('cascadeParentsOf', () => {
  const opportunity = described('Opportunity', [], {
    childRelationships: [
      { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      { childSObject: 'Case', field: 'Opportunity__c', cascadeDelete: false },
    ],
  });
  const account = described('Account', [], {
    childRelationships: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      { childSObject: 'Task', field: 'AccountId', cascadeDelete: false },
    ],
  });

  it('names the fields whose parent takes the record along, as the parents list them', () => {
    const lineItem = described('OpportunityLineItem', [
      writable('OpportunityId', 'reference', { updateable: false, permissionable: false }),
    ]);
    const task = described('Task', [
      writable('WhatId', 'reference'),
      writable('AccountId', 'reference'),
    ]);

    expect(cascadeParentsOf(lineItem, [opportunity, account])).toEqual(['OpportunityId']);
    expect(cascadeParentsOf(task, [opportunity, account])).toEqual(['WhatId']);
  });

  it('names no lookup that only clears or restricts, and none of a parent not described', () => {
    const kase = described('Case', [writable('Opportunity__c', 'reference')]);
    const contact = described('Contact', [writable('AccountId', 'reference')]);

    expect(cascadeParentsOf(kase, [opportunity, account])).toEqual([]);
    expect(cascadeParentsOf(contact, [opportunity])).toEqual([]);
  });

  it('names no field the child does not describe: one field-level security hides cannot be read', () => {
    const contact = described('Contact', []);

    expect(cascadeParentsOf(contact, [account])).toEqual([]);
  });
});

describe('restrictParentsOf', () => {
  // Seen live on a scratch org: a case's account lookup restricts the
  // account's delete, and does not take the case along.
  const account = described('Account', [], {
    childRelationships: [
      { childSObject: 'Case', field: 'AccountId', cascadeDelete: false, restrictedDelete: true },
      { childSObject: 'Case', field: 'Account__c', cascadeDelete: true, restrictedDelete: true },
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Case', field: 'Partner__c', cascadeDelete: false },
    ],
  });

  it('names the lookups whose parent the org refuses to delete while the record lives, as the parents list them', () => {
    const kase = described('Case', [
      writable('AccountId', 'reference'),
      writable('Account__c', 'reference'),
      writable('Partner__c', 'reference'),
    ]);

    expect(restrictParentsOf(kase, [account])).toEqual(['AccountId']);
    // One that deletes along is a cascade parent, never a restricting one.
    expect(cascadeParentsOf(kase, [account])).toEqual(['Account__c']);
  });

  it('names none of a parent not described, and no field the child does not describe', () => {
    expect(restrictParentsOf(described('Case', [writable('AccountId', 'reference')]), [])).toEqual(
      [],
    );
    expect(restrictParentsOf(described('Case', []), [account])).toEqual([]);
  });

  it('names an entitlement’s account, flagged both ways, as one that restricts and never as one that takes it along: the org refused the account while the entitlement lived', () => {
    const accountOfEntitlements = described('Account', [], {
      childRelationships: [
        {
          childSObject: 'Entitlement',
          field: 'AccountId',
          cascadeDelete: true,
          restrictedDelete: true,
        },
        { childSObject: 'Order', field: 'AccountId', cascadeDelete: true, restrictedDelete: true },
      ],
    });
    const entitlement = described('Entitlement', [writable('AccountId', 'reference')]);
    const order = described('Order', [writable('AccountId', 'reference')]);

    expect(restrictParentsOf(entitlement, [accountOfEntitlements])).toEqual(['AccountId']);
    expect(cascadeParentsOf(entitlement, [accountOfEntitlements])).toEqual([]);
    // An order flagged the same way goes along once back to Draft.
    expect(cascadeParentsOf(order, [accountOfEntitlements])).toEqual(['AccountId']);
    expect(restrictParentsOf(order, [accountOfEntitlements])).toEqual([]);
  });
});

describe('withRefusedParents', () => {
  it('reads an entitlement’s account a checkpoint taken before held among the parents that take it along as one that restricts, and leaves every other object as it was', () => {
    const held = {
      objectApiName: 'Entitlement',
      cascadeParents: ['AccountId', 'ServiceContractId'],
      restrictParents: ['AssetId'],
    };
    const order = { objectApiName: 'Order', cascadeParents: ['AccountId'] };

    expect(withRefusedParents(held)).toEqual({
      objectApiName: 'Entitlement',
      cascadeParents: ['ServiceContractId'],
      restrictParents: ['AccountId', 'AssetId'],
    });
    expect(
      withRefusedParents({ objectApiName: 'Entitlement', cascadeParents: ['AccountId'] }),
    ).toEqual({ objectApiName: 'Entitlement', cascadeParents: [], restrictParents: ['AccountId'] });
    expect(withRefusedParents(order)).toBe(order);
  });
});

describe('objectCapture', () => {
  it('records the read mode, whether records come back on their own, the cascade parents and the projection', async () => {
    const opportunity = described('Opportunity', [], {
      childRelationships: [
        { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
      ],
    });
    const lineItem = described(
      'OpportunityLineItem',
      [
        writable('OpportunityId', 'reference', { updateable: false, permissionable: false }),
        writable('Quantity', 'double'),
      ],
      { undeletable: false },
    );

    expect(
      await objectCapture(lineItem, [opportunity, lineItem], { viewsEncryptedData: true }),
    ).toEqual({
      objectApiName: 'OpportunityLineItem',
      readMode: 'query',
      undeletable: false,
      cascadeParents: ['OpportunityId'],
      restrictParents: [],
      fields: [...SNAPSHOT_STAMPS, 'OpportunityId', 'Quantity'],
      leftOutFields: [],
    });
  });

  it('takes an object whose describe does not say it undeletes for one that does not', async () => {
    const unsaid = { name: 'Thing__c', fields: [...STAMPS] };

    expect((await objectCapture(unsaid, [], { viewsEncryptedData: true })).undeletable).toBe(false);
  });
});

describe('ignoredFieldsOf', () => {
  it('reads the fields of one object out of Object.Field names, whatever their case', () => {
    const ignored = [
      'Case.Last_Touched__c',
      'case.Score__c',
      'Account.Rating',
      'Case.',
      '.Status',
      'Case',
    ];

    expect([...ignoredFieldsOf('Case', ignored)]).toEqual(['last_touched__c', 'score__c']);
    expect([...ignoredFieldsOf('Contact', ignored)]).toEqual([]);
  });
});

describe('comparedFields', () => {
  it('compares the values a snapshot holds, never its stamps or the person flag, and not the fields its owner stopped comparing', () => {
    const snapshot = [
      ...SNAPSHOT_STAMPS,
      'IsPersonAccount',
      'Subject',
      'Last_Touched__c',
      'Status',
    ];

    expect(comparedFields('Case', snapshot, ['Case.last_touched__c', 'Account.Subject'])).toEqual([
      'Subject',
      'Status',
    ]);
  });

  it('compares an opportunity product by its unit price alone, which the org refuses beside its total price', () => {
    const snapshot = [...SNAPSHOT_STAMPS, 'Quantity', 'TotalPrice', 'UnitPrice'];

    expect(comparedFields('OpportunityLineItem', snapshot, [])).toEqual(['Quantity', 'UnitPrice']);
    // The pair is the opportunity product's: another object's fields of those names stay.
    expect(comparedFields('Line__c', snapshot, [])).toEqual([
      'Quantity',
      'TotalPrice',
      'UnitPrice',
    ]);
  });

  it('compares no task an email names, which the org sets again itself and lets no one change', () => {
    const snapshot = [...SNAPSHOT_STAMPS, 'Subject', 'ActivityId'];

    expect(comparedFields('EmailMessage', snapshot, [])).toEqual(['Subject']);
    // Another object's field of that name stays.
    expect(comparedFields('Line__c', snapshot, [])).toEqual(['Subject', 'ActivityId']);
  });

  it('compares no copy of an email’s sender, which Salesforce writes itself from FromAddress', () => {
    const snapshot = [...SNAPSHOT_STAMPS, 'FromAddress', 'ValidatedFromAddress'];

    expect(comparedFields('EmailMessage', snapshot, [])).toEqual(['FromAddress']);
    // Nor does it come back for a sender its owner stopped comparing.
    expect(comparedFields('EmailMessage', snapshot, ['EmailMessage.FromAddress'])).toEqual([]);
    expect(comparedFields('Line__c', snapshot, [])).toEqual([
      'FromAddress',
      'ValidatedFromAddress',
    ]);
  });

  it('compares the total price of a product whose snapshot holds no unit price', () => {
    expect(comparedFields('OpportunityLineItem', ['Id', 'TotalPrice'], [])).toEqual(['TotalPrice']);
  });

  it('lets no total price through in place of a unit price set aside, which would work the same price out', () => {
    expect(
      comparedFields(
        'OpportunityLineItem',
        ['Quantity', 'UnitPrice', 'TotalPrice'],
        ['OpportunityLineItem.UnitPrice'],
      ),
    ).toEqual(['Quantity']);
  });
});

describe('standInFields', () => {
  const PRODUCT = 'OpportunityLineItem';
  const PRICES = ['Quantity', 'unitprice', 'TotalPrice'];

  it('has the total price of a product stand in for the unit price its owner set aside, while it is not set aside too', () => {
    expect([...standInFields(PRODUCT, PRICES, [`${PRODUCT}.UnitPrice`])]).toEqual([
      ['unitprice', 'TotalPrice'],
    ]);
    expect(
      standInFields(PRODUCT, PRICES, [`${PRODUCT}.UnitPrice`, `${PRODUCT}.TotalPrice`]).size,
    ).toBe(0);
  });

  it('has nothing stand in for a price still compared, nor on another object', () => {
    expect(standInFields(PRODUCT, PRICES, [`${PRODUCT}.Quantity`]).size).toBe(0);
    expect(standInFields('Line__c', PRICES, ['Line__c.UnitPrice']).size).toBe(0);
  });
});

describe('withThoseSpokenFor', () => {
  it('adds the total price to a unit price, and nothing to any other field', () => {
    expect(withThoseSpokenFor(['quotelineitem.unitprice', 'Account.Name'])).toEqual([
      'quotelineitem.unitprice',
      'Account.Name',
      'QuoteLineItem.TotalPrice',
    ]);
    expect(withThoseSpokenFor(['QuoteLineItem.TotalPrice', 'Line__c.UnitPrice'])).toEqual([
      'QuoteLineItem.TotalPrice',
      'Line__c.UnitPrice',
    ]);
  });
});

describe('setAsideFields', () => {
  it('names what the snapshot holds of the fields a rewind sets aside, never a stamp or a field it does not hold', () => {
    expect(
      setAsideFields(
        'Case',
        [...SNAPSHOT_STAMPS, 'Subject', 'Status'],
        ['Case.subject', 'Case.CreatedDate', 'Case.Origin', 'Account.Status'],
      ),
    ).toEqual(['Subject']);
  });
});

describe('insertFieldsFrom', () => {
  const described = {
    name: 'Contact',
    fields: [
      { name: 'Id', type: 'id' },
      { name: 'LastName', type: 'string', createable: true, updateable: true },
      { name: 'AccountId', type: 'reference', createable: true, updateable: false },
      { name: 'Department', type: 'string', createable: true, updateable: true },
      { name: 'Description', type: 'textarea', createable: false, updateable: true },
    ],
  };

  it('makes a record again with what the user may set on a new one, and names what it goes without', () => {
    expect(
      insertFieldsFrom(
        'Contact',
        [...SNAPSHOT_STAMPS, 'LastName', 'AccountId', 'Department', 'Description', 'Gone__c'],
        ['Contact.Department', 'Contact.Description'],
        described,
      ),
    ).toEqual({
      fields: ['LastName', 'AccountId'],
      lookups: ['AccountId'],
      updateable: ['LastName'],
      aside: ['Department'],
      required: [],
    });
  });

  it('gives an email made again the task it names, unless its owner stopped comparing it', () => {
    const email = {
      name: 'EmailMessage',
      fields: [
        { name: 'Subject', type: 'string', createable: true, updateable: false },
        { name: 'ActivityId', type: 'reference', createable: true, updateable: false },
      ],
    };
    const fieldsOf = (ignored: string[]): readonly string[] =>
      insertFieldsFrom('EmailMessage', ['Subject', 'ActivityId'], ignored, email).fields;

    expect(fieldsOf([])).toEqual(['Subject', 'ActivityId']);
    expect(fieldsOf(['EmailMessage.ActivityId'])).toEqual(['Subject']);
  });

  it('makes an email again without the copy of its sender, which the org writes with it', () => {
    const picklist = { type: 'picklist', createable: true, updateable: true };
    const { fields, updateable, aside } = insertFieldsFrom(
      'EmailMessage',
      [...SNAPSHOT_STAMPS, 'FromAddress', 'ValidatedFromAddress', 'Status'],
      [],
      {
        name: 'EmailMessage',
        fields: [
          { name: 'Id', type: 'id' },
          { name: 'FromAddress', type: 'email', createable: true, updateable: true },
          { name: 'ValidatedFromAddress', ...picklist },
          { name: 'Status', ...picklist },
        ],
      },
    );
    expect(fields).toEqual(['FromAddress', 'Status']);
    expect(updateable).toEqual(['FromAddress', 'Status']);
    expect(aside).toEqual([]);
  });
});

describe('restoreAllowList', () => {
  const snapshotFields = [
    ...SNAPSHOT_STAMPS,
    'Subject',
    'Status',
    'Region__c',
    'Last_Touched__c',
    'Internal_Score__c',
    'Ssn__c',
    'OpportunityId',
  ];
  const now = described('Case', [
    writable('Subject'),
    writable('Status', 'picklist'),
    writable('Last_Touched__c', 'datetime'),
    {
      name: 'Internal_Score__c',
      type: 'double',
      createable: false,
      updateable: false,
      permissionable: true,
    },
    {
      name: 'Ssn__c',
      type: 'encryptedstring',
      createable: true,
      updateable: true,
      permissionable: true,
    },
    {
      name: 'OpportunityId',
      type: 'reference',
      createable: true,
      updateable: false,
      permissionable: true,
    },
  ]);

  it('writes back only what the org still has, the user may edit and its owner still compares, and names the rest with why', async () => {
    const allowed = await restoreAllowList({
      objectApiName: 'Case',
      snapshotFields,
      described: now,
      ignoredFields: ['Case.Last_Touched__c'],
      viewsEncryptedData: true,
    });

    expect(allowed.fields).toEqual(['Subject', 'Status', 'Ssn__c']);
    expect(allowed.notWritten).toEqual([
      { field: 'Region__c', reason: 'notPresent' },
      { field: 'Last_Touched__c', reason: 'ignored' },
      { field: 'Internal_Score__c', reason: 'fls' },
      { field: 'OpportunityId', reason: 'notUpdateable' },
    ]);
  });

  it('never writes a stamp, the person flag or an audit field back', async () => {
    const { fields, notWritten } = await restoreAllowList({
      objectApiName: 'Case',
      snapshotFields: [...SNAPSHOT_STAMPS, 'IsPersonAccount', 'Subject'],
      described: now,
      ignoredFields: [],
      viewsEncryptedData: true,
    });

    expect(fields).toEqual(['Subject']);
    expect(notWritten).toEqual([]);
  });

  it('never writes back a classic encrypted field the user now reads masked', async () => {
    const { fields, notWritten } = await restoreAllowList({
      objectApiName: 'Case',
      snapshotFields,
      described: now,
      ignoredFields: [],
      viewsEncryptedData: false,
    });

    expect(fields).not.toContain('Ssn__c');
    expect(notWritten).toContainEqual({ field: 'Ssn__c', reason: 'encrypted' });
  });

  it('writes back one of the two prices of an opportunity product, never both', async () => {
    const { fields, notWritten } = await restoreAllowList({
      objectApiName: 'OpportunityLineItem',
      snapshotFields: ['Id', 'TotalPrice', 'UnitPrice'],
      described: described('OpportunityLineItem', [
        writable('UnitPrice', 'currency'),
        writable('TotalPrice', 'currency'),
      ]),
      ignoredFields: [],
      viewsEncryptedData: true,
    });

    expect(fields).toEqual(['UnitPrice']);
    expect(notWritten).toEqual([]);
  });

  it('matches the snapshot’s fields with the describe whatever their case', async () => {
    const { fields } = await restoreAllowList({
      objectApiName: 'Case',
      snapshotFields: ['Id', 'subject'],
      described: now,
      ignoredFields: [],
      viewsEncryptedData: true,
    });

    expect(fields).toEqual(['subject']);
  });
});

describe('rowToWriteBack', () => {
  it('sends a row shaped as a DataOps backup keeps one with nothing but its id and the allowed fields', async () => {
    const { fields } = await restoreAllowList({
      objectApiName: 'Case',
      snapshotFields: [...SNAPSHOT_STAMPS, 'Subject', 'Region__c', 'Internal_Score__c'],
      described: described('Case', [
        writable('Subject'),
        {
          name: 'Internal_Score__c',
          type: 'double',
          createable: false,
          updateable: false,
          permissionable: true,
        },
      ]),
      ignoredFields: [],
      viewsEncryptedData: true,
    });
    const row = {
      attributes: { type: 'Case', url: '/services/data/v62.0/sobjects/Case/500000000000001AAA' },
      Id: '500000000000001AAA',
      SystemModstamp: '2026-10-20T12:05:03.000+0000',
      CreatedDate: '2026-10-01T09:00:00.000+0000',
      CreatedById: '005000000000001AAA',
      LastModifiedDate: '2026-10-20T12:05:03.000+0000',
      LastModifiedById: '005000000000001AAA',
      Subject: 'Printer jam',
      Region__c: 'EMEA',
      Internal_Score__c: 7,
    };

    expect(rowToWriteBack('Case', row, fields)).toEqual({
      Id: '500000000000001AAA',
      Subject: 'Printer jam',
    });
  });

  it('gives a business account back without the fields only a person account holds', () => {
    const allowList = ['Name', 'FirstName', 'LastName', 'PersonEmail', 'Health__pc', 'Industry'];
    const business = {
      Id: '001000000000001AAA',
      IsPersonAccount: false,
      Name: 'Northwind',
      FirstName: null,
      LastName: null,
      PersonEmail: null,
      Health__pc: null,
      Industry: 'Retail',
    };

    expect(rowToWriteBack('Account', business, allowList)).toEqual({
      Id: '001000000000001AAA',
      Name: 'Northwind',
      Industry: 'Retail',
    });
  });

  it('gives a person account back its person fields, and not the name the org computes', () => {
    const allowList = ['Name', 'FirstName', 'LastName', 'PersonEmail'];
    const person = {
      Id: '001000000000002AAA',
      IsPersonAccount: true,
      Name: 'Ada Byron',
      FirstName: 'Ada',
      LastName: 'Byron',
      PersonEmail: 'ada@example.com',
    };

    expect(rowToWriteBack('Account', person, allowList)).toEqual({
      Id: '001000000000002AAA',
      FirstName: 'Ada',
      LastName: 'Byron',
      PersonEmail: 'ada@example.com',
    });
  });
});

describe('isPersonContact', () => {
  it('tells a person account’s contact, which goes and comes back with its account alone', () => {
    expect(isPersonContact('Contact', { Id: '003000000000001AAA', IsPersonAccount: true })).toBe(
      true,
    );
    expect(isPersonContact('Contact', { Id: '003000000000002AAA', IsPersonAccount: 'true' })).toBe(
      true,
    );
    expect(isPersonContact('Contact', { Id: '003000000000003AAA', IsPersonAccount: false })).toBe(
      false,
    );
    expect(isPersonContact('Contact', { Id: '003000000000004AAA' })).toBe(false);
    expect(isPersonContact('Account', { Id: '001000000000001AAA', IsPersonAccount: true })).toBe(
      false,
    );
  });
});

describe('checkpointDescribeSchema', () => {
  it('reads a describe as the org answers it, keeping what it does not name', () => {
    const parsed = checkpointDescribeSchema.parse({
      name: 'Case',
      undeletable: true,
      layoutable: true,
      fields: [
        { name: 'Subject', type: 'string', createable: true, updateable: true, length: 255 },
      ],
      childRelationships: [
        {
          childSObject: 'CaseComment',
          field: 'ParentId',
          cascadeDelete: true,
          relationshipName: 'CaseComments',
        },
      ],
    });

    expect(parsed.fields[0]).toMatchObject({ name: 'Subject', createable: true, length: 255 });
    expect(parsed.childRelationships?.[0]).toMatchObject({
      childSObject: 'CaseComment',
      cascadeDelete: true,
    });
  });

  it('refuses a describe without fields rather than reading it as an object with none', () => {
    expect(checkpointDescribeSchema.safeParse({ name: 'Case' }).success).toBe(false);
    expect(
      checkpointDescribeSchema.safeParse({ name: 'Case', fields: [{ name: 'Subject' }] }).success,
    ).toBe(false);
  });
});
