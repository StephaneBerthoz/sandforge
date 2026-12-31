import { describe, it, expect } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { DataSync, type DataSyncDeps, type OperationOutcome } from './DataSync.js';
import { WriteCancelledError } from './WriteCancelledError.js';
import { SyncRunLinks } from './syncRowPreparation.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import { isReservedEmailDomain, isReservedPhone } from '../seed/LocaleData.js';
import type { SoqlRow } from '../../test/memorySoql.js';
import { ValidationRulesOrg, type OrgRule } from '../../test/validationRulesOrg.js';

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

/*
 * A rule whose error shows at the top of the page, Setup's default, refuses a
 * record and names no field: its words say which rule it is, and its formula
 * which of the record's addresses and numbers to try in another form.
 */
describe('DataSync — a record a validation rule refuses without naming a field', () => {
  const NO_INVALID: OrgRule = {
    object: 'Contact',
    name: 'No_Invalid',
    message: 'This address cannot be used',
    formula: 'CONTAINS(Email, ".invalid")',
  };

  /**
   * A target that runs `rules`, holds `contacts`, and refuses, on `fields`, a
   * contact `refuses` finds against them.
   */
  function ruledTarget(
    rules: readonly OrgRule[],
    refuses: (record: Record<string, unknown>) => string | undefined,
    fields: readonly string[] = [],
    contacts: readonly SoqlRow[] = [],
  ) {
    const org = new ValidationRulesOrg(rules);
    const calls: Record<string, unknown>[][] = [];
    const write: DataSyncDeps['insert'] = async (_object, records) => {
      calls.push(records.map((r) => ({ ...r })));
      return records.map((record): OperationOutcome => {
        const said = refuses(record);
        if (said === undefined) return { id: TARGET_CONTACT, success: true, errors: [] };
        const detail = ValidationRulesOrg.refusal(
          said,
          fields.filter((field) => record[field] !== undefined),
        );
        return {
          id: '',
          success: false,
          errors: [`${detail.statusCode}: ${detail.message}`],
          errorDetails: [detail],
        };
      });
    };
    const deps: DataSyncDeps = {
      insert: write,
      update: async () => [],
      upsert: async () => [],
      delete: async () => [],
      describeTargetFields: CONTACT_TARGET,
      refusalReads: org.reads({ rows: { Contact: contacts } }),
    };
    return { deps, calls, org };
  }

  const ROWS = [
    {
      Id: SOURCE_CONTACT,
      LastName: 'Roe',
      Email: 'jane@acme.com',
      Phone: '+33 1 23 45 67 89',
      Title: 'Ms',
    },
  ];

  const sync = async (deps: DataSyncDeps, config: Partial<SyncObjectConfig> = {}) => {
    const contactPoints = new ContactPointNeutralizer('salt');
    const result = await new DataSync(deps).sync({ ...objectConfig(), ...config }, ROWS, {
      links: new SyncRunLinks(),
      sources: ROWS,
      contactPoints,
    });
    return { result, refusedForms: contactPoints.report().refusedForms };
  };

  const refusesInvalid = (record: Record<string, unknown>): string | undefined =>
    String(record.Email).endsWith('.invalid') ? NO_INVALID.message : undefined;

  it('goes in with its address under .test, the phone the rule does not read left as it was', async () => {
    const { deps, calls } = ruledTarget([NO_INVALID], refusesInvalid);

    const { result, refusedForms } = await sync(deps);

    expect(result).toMatchObject({ success: 1, failed: 0 });
    expect(calls).toHaveLength(2);
    expect(calls[1][0]).toEqual({ ...calls[0][0], Email: 'jane@acme.com.test' });
    expect(refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 1, withoutField: 0 },
    ]);
  });

  it('goes in without its address once .test is refused too, named among the fields left out', async () => {
    const { deps, calls } = ruledTarget([NO_INVALID], (record) =>
      record.Email === undefined ? undefined : NO_INVALID.message,
    );

    const { result, refusedForms } = await sync(deps);

    expect(calls).toHaveLength(3);
    expect(calls[2][0]).not.toHaveProperty('Email');
    expect(calls[2][0]).toHaveProperty('Phone');
    expect(result.writtenWithoutFields?.fields.map((f) => f.field)).toEqual(['Email']);
    expect(refusedForms).toMatchObject([{ field: 'Email', otherForm: 0, withoutField: 1 }]);
  });

  it('tries the address before it goes without the other field the rule shows its error on, then without both', async () => {
    const always = (record: Record<string, unknown>): string | undefined =>
      record.Email === undefined ? undefined : NO_INVALID.message;
    const { deps, calls } = ruledTarget([NO_INVALID], always, ['Title']);

    const { result } = await sync(deps);

    expect(calls.map(([row]) => [row.Email, row.Title])).toEqual([
      ['jane@acme.com.invalid', 'Ms'],
      ['jane@acme.com.test', 'Ms'],
      ['jane@acme.com.test', undefined],
      [undefined, undefined],
    ]);
    expect(result).toMatchObject({ success: 1, failed: 0 });
  });

  it('fails, sent once, on a rule that reads neither, and says so', async () => {
    const other = { ...NO_INVALID, name: 'Title_Wanted', formula: 'ISBLANK(Title)' };
    const { deps, calls } = ruledTarget([other], () => other.message);

    const { result } = await sync(deps);

    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ success: 0, failed: 1 });
    expect(JSON.stringify(result.errors)).toContain(
      'Validation rule Title_Wanted of the target refused the row without naming a field, and ' +
        'reads none of the addresses and phone numbers the run wrote unreachable in it',
    );
  });

  describe('and the run is stopped before the row goes again', () => {
    const TITLE_WANTED: OrgRule = {
      ...NO_INVALID,
      name: 'Title_Wanted',
      message: 'A title is wanted',
      formula: 'ISBLANK(Title)',
    };
    const refusedBy = ({ message }: OrgRule): OperationOutcome => ({
      id: '',
      success: false,
      errors: [`FIELD_CUSTOM_VALIDATION_EXCEPTION: ${message}`],
      errorDetails: [ValidationRulesOrg.refusal(message)],
    });

    /** What the write answered of the row, stopped once its calls refused it for `refusals`, in turn. */
    async function stoppedAfter(...refusals: readonly OrgRule[]) {
      const { deps, org } = ruledTarget([NO_INVALID, TITLE_WANTED], () => undefined);
      let calls = 0;
      const insert: DataSyncDeps['insert'] = async () => {
        const outcome = refusedBy(refusals[calls++]);
        if (calls < refusals.length) return [outcome];
        throw new WriteCancelledError('Contact', [outcome]);
      };
      const stopped: unknown = await sync({ ...deps, insert }).catch((err: unknown) => err);
      expect(stopped).toBeInstanceOf(WriteCancelledError);
      return { written: (stopped as WriteCancelledError).written, calls, org };
    }

    it('asks the target for the rule that refused it, and sends nothing: one that reads its address leaves it to a next run', async () => {
      const { written, calls, org } = await stoppedAfter(NO_INVALID);
      expect(calls).toBe(1);
      expect(org.asked.join('\n')).toContain('FROM ValidationRule');
      expect(written).toEqual([{ ...refusedBy(NO_INVALID), notSentAgain: true }]);
    });

    it('counts it refused for good when that rule reads nothing the run changes, sent again before the stop or not', async () => {
      const forGood = [
        {
          ...refusedBy(TITLE_WANTED),
          errors: [expect.stringContaining('reads none of the addresses and phone numbers')],
        },
      ];
      expect((await stoppedAfter(TITLE_WANTED)).written).toEqual(forGood);
      const second = await stoppedAfter(NO_INVALID, TITLE_WANTED);
      expect(second.calls).toBe(2);
      expect(second.written).toEqual(forGood);
    });
  });

  it('is never written without a field on words of no rule read', async () => {
    const { deps, calls } = ruledTarget([], () => 'Said by a trigger');

    const { result } = await sync(deps);

    // As first sent, then its phone in the two layouts it did not have, spaced or not.
    expect(calls.length).toBeGreaterThan(2);
    for (const [row] of calls) {
      expect(isReservedEmailDomain(String(row.Email).split('@')[1])).toBe(true);
      expect(isReservedPhone(String(row.Phone))).toBe(true);
    }
    expect(result).toMatchObject({ success: 0, failed: 1 });
    expect(JSON.stringify(result.errors)).toContain('a row never goes without a field on a guess');
  });

  it.each([
    ['at the top of the page', []],
    ['on the address', ['Email']],
  ])(
    'is not written twice when a trigger refuses it %s for a contact the target holds',
    async (_where, fields) => {
      const held = { Id: TARGET_CONTACT, Email: 'jane@acme.com.invalid', LastName: 'Roe' };
      const { deps, calls } = ruledTarget(
        [],
        (record) => (record.Email === held.Email ? 'This contact already exists' : undefined),
        fields,
        [held],
      );

      const { result, refusedForms } = await sync(deps);

      expect(calls).toHaveLength(1);
      expect(result).toMatchObject({ success: 0, failed: 1 });
      expect(refusedForms).toBeUndefined();
      expect(JSON.stringify(result.errors)).toContain(
        `The target already holds a record of Contact with the Email the row was sent, ${TARGET_CONTACT}`,
      );
    },
  );

  it('goes in under .test over the record it is matched to, which holds its address already', async () => {
    const held = { Id: TARGET_CONTACT, Email: 'jane@acme.com.invalid', Title: 'Ms' };
    const { deps, calls } = ruledTarget(
      [],
      (record) => (String(record.Email).endsWith('.invalid') ? 'Said by a trigger' : undefined),
      [],
      [held],
    );
    const upserting: DataSyncDeps = {
      ...deps,
      upsert: async (object, _key, records, size) => deps.insert(object, records, size),
    };

    const { result } = await sync(upserting, { operation: 'upsert', externalIdField: 'Title' });

    expect(calls).toHaveLength(2);
    expect(calls[1][0].Email).toBe('jane@acme.com.test');
    expect(result).toMatchObject({ success: 1, failed: 0 });
  });

  it('says which address could not go again in another form when sending it again fails outright', async () => {
    const { deps } = ruledTarget([NO_INVALID], refusesInvalid);
    let calls = 0;
    const cut: DataSyncDeps = {
      ...deps,
      insert: async (object, records, size) => {
        if (++calls > 1) throw new Error('socket hang up');
        return deps.insert(object, records, size);
      },
    };

    const { result } = await sync(cut);

    expect(result).toMatchObject({ success: 0, failed: 1 });
    expect(result.errors).toContain(
      '1 record(s) the target refused for some of their fields could not be written again with ' +
        'another form of Email that reaches no one: socket hang up',
    );
  });

  it('never leaves out an address the target requires of a record it creates', async () => {
    const { deps, calls } = ruledTarget([NO_INVALID], () => NO_INVALID.message);
    const required: DataSyncDeps = {
      ...deps,
      describeTargetFields: async () =>
        targetWriteFieldsOf({
          name: 'Contact',
          fields: [
            { name: 'LastName', createable: true, type: 'string' },
            {
              name: 'Email',
              createable: true,
              type: 'email',
              nillable: false,
              defaultedOnCreate: false,
            },
          ],
        }),
    };

    const { result } = await sync(required);

    expect(calls.map(([row]) => row.Email)).toEqual([
      'jane@acme.com.invalid',
      'jane@acme.com.test',
    ]);
    expect(JSON.stringify(result.errors)).toContain('the target requires Email');
  });
});
