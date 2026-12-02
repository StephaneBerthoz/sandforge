import { describe, it, expect } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { DataSync, type DataSyncDeps, type OperationOutcome } from './DataSync.js';
import { SyncRunLinks } from './syncRowPreparation.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import { isReservedEmailDomain, isReservedPhone } from '../seed/LocaleData.js';

/** Fake ids: a source contact and its copy. */
const SOURCE_CONTACT = '003000000000001AAA';
const TARGET_CONTACT = '003000000000901AAA';

function objectConfig(): SyncObjectConfig {
  return {
    objectApiName: 'Contact',
    operation: 'insert',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 1,
  };
}

/** The target's Contact: an email, a phone and a title. */
const CONTACT_TARGET = async () =>
  targetWriteFieldsOf({
    name: 'Contact',
    fields: [
      { name: 'LastName', createable: true, type: 'string' },
      { name: 'Email', createable: true, type: 'email' },
      { name: 'Phone', createable: true, type: 'phone' },
      { name: 'Title', createable: true, type: 'string' },
    ],
  });

/** The commonest email format rule of Salesforce orgs: a top-level domain of two to four letters. */
const EMAIL_RULE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,4}$/;

/** A phone rule that wants a `+`, a `(` and a `)`. */
const phoneRuleHolds = (value: string): boolean =>
  value.startsWith('+') && value.includes('(') && value.includes(')');

/** A refusal of a field by a validation rule, as the target answers it. */
function refused(...fields: string[]): OperationOutcome {
  const details = fields.map((field) => ({
    statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
    message: `${field} is not in the expected format`,
    fields: [field],
  }));
  return {
    id: '',
    success: false,
    errors: details.map((d) => `${d.statusCode}: ${d.message}`),
    errorDetails: details,
  };
}

/**
 * A target whose rules judge each row as an org would: an address must end in
 * two to four letters, a phone must hold `+`, `(` and `)` — or, with
 * `phoneRefusedAlways`, no phone is taken at all. Each call's rows are kept.
 */
function formatRuleTarget(options: { phoneRefusedAlways?: boolean } = {}) {
  const calls: Record<string, unknown>[][] = [];
  const insert: DataSyncDeps['insert'] = async (_object, records) => {
    calls.push(records.map((r) => ({ ...r })));
    return records.map((record): OperationOutcome => {
      const fields: string[] = [];
      const email = record.Email;
      if (typeof email === 'string' && !EMAIL_RULE.test(email)) fields.push('Email');
      const phone = record.Phone;
      if (typeof phone === 'string' && (options.phoneRefusedAlways || !phoneRuleHolds(phone))) {
        fields.push('Phone');
      }
      return fields.length > 0
        ? refused(...fields)
        : { id: TARGET_CONTACT, success: true, errors: [] };
    });
  };
  const deps: DataSyncDeps = {
    insert,
    update: async () => [],
    upsert: async () => [],
    delete: async () => [],
    describeTargetFields: CONTACT_TARGET,
  };
  return { deps, calls };
}

describe('DataSync — a contact point a format rule of the target refuses', () => {
  it('writes the contact with an email and a phone that reach no one, under the forms the rules take', async () => {
    // Run into a client sandbox, a contact refused on its email (.invalid) and
    // its phone was written without either.
    const { deps, calls } = formatRuleTarget();
    const contactPoints = new ContactPointNeutralizer('salt');
    const rows = [
      { Id: SOURCE_CONTACT, LastName: 'Roe', Email: 'jane@acme.com', Phone: '+33 1 23 45 67 89' },
    ];

    const result = await new DataSync(deps).sync(objectConfig(), rows, {
      links: new SyncRunLinks(),
      sources: rows,
      contactPoints,
    });

    expect(result).toMatchObject({ success: 1, failed: 0 });
    expect(result.writtenWithoutFields).toBeUndefined();
    const written = calls.at(-1)?.[0] ?? {};
    expect(written.Email).toBe('jane@acme.com.test');
    expect(isReservedEmailDomain(String(written.Email).split('@')[1])).toBe(true);
    expect(phoneRuleHolds(String(written.Phone))).toBe(true);
    expect(isReservedPhone(String(written.Phone))).toBe(true);
    // The first form went first: under .invalid, in the source's layout.
    expect(calls[0][0]).toMatchObject({
      Email: 'jane@acme.com.invalid',
      Phone: expect.stringMatching(/^\+33 6 39 98 \d{2} \d{2}$/),
    });
    expect(contactPoints.report().refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 1, withoutField: 0 },
      { objectApiName: 'Contact', field: 'Phone', kind: 'phone', otherForm: 1, withoutField: 0 },
    ]);
  });

  it('writes the contact without its phone once every form is refused, and says so', async () => {
    const { deps, calls } = formatRuleTarget({ phoneRefusedAlways: true });
    const contactPoints = new ContactPointNeutralizer('salt');
    const rows = [{ Id: SOURCE_CONTACT, LastName: 'Roe', Phone: '+33 1 23 45 67 89' }];

    const result = await new DataSync(deps).sync(objectConfig(), rows, {
      links: new SyncRunLinks(),
      sources: rows,
      contactPoints,
    });

    expect(result).toMatchObject({ success: 1, failed: 0 });
    // The first form, three others, then without it.
    expect(calls).toHaveLength(5);
    for (const call of calls.slice(0, 4)) expect(isReservedPhone(String(call[0].Phone))).toBe(true);
    expect(calls[4][0]).not.toHaveProperty('Phone');
    expect(result.writtenWithoutFields?.fields.map((f) => f.field)).toEqual(['Phone']);
    expect(contactPoints.report().refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Phone', kind: 'phone', otherForm: 0, withoutField: 1 },
    ]);
  });

  it('writes a field that is no contact point without it at once, as before', async () => {
    const titleRefused: OperationOutcome = {
      id: '',
      success: false,
      errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no title'],
      errorDetails: [
        { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'no title', fields: ['Title'] },
      ],
    };
    const calls: Record<string, unknown>[][] = [];
    const answers = [[titleRefused], [{ id: TARGET_CONTACT, success: true, errors: [] }]];
    const deps: DataSyncDeps = {
      insert: async (_o, records) => {
        calls.push(records);
        return answers[calls.length - 1] ?? [];
      },
      update: async () => [],
      upsert: async () => [],
      delete: async () => [],
      describeTargetFields: CONTACT_TARGET,
    };
    const contactPoints = new ContactPointNeutralizer('salt');
    const rows = [{ Id: SOURCE_CONTACT, LastName: 'Roe', Title: 'Ms' }];

    const result = await new DataSync(deps).sync(objectConfig(), rows, {
      links: new SyncRunLinks(),
      sources: rows,
      contactPoints,
    });

    expect(calls).toHaveLength(2);
    expect(calls[1][0]).toEqual({ LastName: 'Roe' });
    expect(result.success).toBe(1);
    expect(contactPoints.report().refusedForms).toBeUndefined();
  });

  it('gives a kept email or phone no other form: the run did not make it unreachable', async () => {
    const { deps, calls } = formatRuleTarget();
    const rows = [{ Id: SOURCE_CONTACT, LastName: 'Roe', Email: 'jane@acme.consulting' }];

    const result = await new DataSync(deps).sync(objectConfig(), rows, {
      links: new SyncRunLinks(),
      sources: rows,
    });

    expect(calls).toHaveLength(2);
    expect(calls[1][0]).not.toHaveProperty('Email');
    expect(result.writtenWithoutFields?.fields.map((f) => f.field)).toEqual(['Email']);
  });
});
