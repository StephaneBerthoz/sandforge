import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_SLICES_PER_SET,
  type EnvMaskResource,
  type EnvResourceState,
  type EnvState,
  type MaskedValueAhead,
  type MaskingVerification,
} from '@sandforge/shared';
import { typedWord } from '../../invocation.js';
import { missingFieldLine, notWritableLine } from '../../sandforge-dataops.js';
import {
  createdAfterMasking,
  createdAfterMaskingCounted,
  forgetMaskStore,
  maskApplyLine,
  maskDeleteWhy,
  maskDryRead,
  maskDryRunCount,
  maskRequestsOf,
  maskDryRunLine,
  maskForgottenLine,
  maskForgottenReason,
  maskHeldOf,
  maskKeptWhy,
  maskingSetsOf,
  maskBoundNote,
  maskNotes,
  maskObjectsOf,
  maskReplaceWords,
  maskRunCount,
  maskVerificationOf,
  maskVerifiedShort,
  maskRunOfResource,
  maskWritten,
  readMaskDryRun,
  readMaskRun,
  shownMaskAnswer,
  type MaskDryRunAnswer,
  type MaskRunAnswer,
} from './mask.js';
import { attestationJson } from '../../../src/modules/dataops/maskingAttestation.js';

/*
 * The mask kind: DataOps rules held to the panel's own save, the lines of
 * `sandforge-dataops`, its answers read with zod, what the org holds of a
 * masking applied, the words the plan and the destroy say, and the store a
 * destroy deletes — never a value put back.
 */

const SETS = {
  'contact-points': {
    name: 'contact-points',
    rules: [
      { fieldPattern: 'Contact.Email', ruleType: 'fake' as const },
      { fieldPattern: 'Contact.Phone', ruleType: 'mask' as const, config: { maskKeepLast: 2 } },
    ],
  },
};

const resource: EnvMaskResource = {
  kind: 'mask',
  rules: 'contact-points',
  object: 'Contact',
  where: "LastName = 'Copied'",
};

/** A record a verification found a value left on, and one it found a value elsewhere on. */
const LEFT_ID = '003000000000001AAA';
const ELSEWHERE_ID = '003000000000002AAA';

/** What `--verify` adds to a run's answer: the verification as the panel receives it, Ids in it. */
const VERIFICATION: MaskingVerification = {
  verificationId: 'v-1',
  backupId: 'run-1-snapshot',
  from: 'snapshot',
  org: { name: 'TGT', type: 'Sandbox' },
  template: { name: 'contact-points' },
  rules: [{ objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake' }],
  keptAt: '2026-10-25T09:00:00.000Z',
  runId: 'run-1',
  objects: [
    {
      objectApiName: 'Contact',
      kept: 2,
      verified: 2,
      gone: 0,
      notRead: 0,
      textFields: 3,
      fields: [
        {
          fieldApiName: 'Email',
          method: 'fake',
          compared: 2,
          left: 1,
          asItsRuleWrites: 0,
          leftIds: [LEFT_ID],
        },
      ],
      elsewhere: [{ fieldApiName: 'Description', as: 'email', records: 1, ids: [ELSEWHERE_ID] }],
    },
  ],
  totals: {
    kept: 2,
    verified: 2,
    valuesLeft: 1,
    foundElsewhere: 1,
    gone: 0,
    notRead: 0,
    notKept: 0,
    historyLeft: 0,
  },
  reads: { requests: 3, maxRequests: 1000, stoppedAtBound: false, durationMs: 1200 },
  verdict: 'left',
  verifiedAt: '2026-10-25T09:01:00.000Z',
  history: null,
};

function runOf(over: Partial<EnvMaskResource> = {}) {
  const converted = maskRunOfResource('customers', { ...resource, ...over }, SETS);
  if ('refusals' in converted) throw new Error(converted.refusals.map((r) => r.message).join());
  return converted;
}

/** A dry run's answer, as the script prints it with --json, the panel's messages in it. */
function dryAnswer(over: {
  objects?: Array<{
    objectApiName: string;
    count: number | null;
    archived?: number | null;
    otherValues?: MaskedValueAhead[];
  }>;
  preview?: Array<{
    objectApiName: string;
    fields: string[];
    error?: string;
    notCovered?: true;
    writeDenied?: { deniedFields: string[] };
  }>;
  fieldsNotFound?: Array<{ objectApiName: string; fieldApiName: string }>;
  error?: string;
  code?: string;
  /** What the coverage says beside its objects. */
  said?: Record<string, unknown>;
}): MaskDryRunAnswer {
  return {
    tool: 'sandforge-dataops',
    command: 'dry-run',
    org: 'TGT',
    posted: [
      ...(over.error !== undefined
        ? [
            {
              type: 'dataops:error',
              payload: {
                message: over.error,
                ...(over.code !== undefined ? { code: over.code } : {}),
              },
            },
          ]
        : [
            {
              type: 'dataops:anonymize:coverage:response',
              payload: {
                objects: over.objects ?? [{ objectApiName: 'Contact', count: 2 }],
                ...over.said,
              },
            },
            {
              type: 'dataops:anonymize:preview:response',
              payload: {
                objects: over.preview ?? [
                  { objectApiName: 'Contact', fields: ['Email', 'Phone'], rows: [] },
                ],
                fieldsNotFound: over.fieldsNotFound ?? [],
              },
            },
          ]),
    ],
  };
}

describe('the masking sets of a file', () => {
  it('holds each set to the rules the DataOps panel saves, refused where the file wrote them', () => {
    expect(maskingSetsOf({ a: { rules: SETS['contact-points'].rules } })).toEqual({
      sets: { a: { name: 'a', rules: SETS['contact-points'].rules } },
    });
    expect(
      maskingSetsOf({
        twice: {
          rules: [
            { fieldPattern: 'Contact.Email', ruleType: 'fake' },
            { fieldPattern: 'Contact.EMAIL', ruleType: 'hash' },
          ],
        },
      }),
    ).toEqual({
      refusals: [
        {
          path: ['masking', 'twice', 'rules'],
          message: 'refused by the rules the DataOps panel saves: A field has two rules',
        },
      ],
    });
  });
});

describe('a masking set that redacts', () => {
  it('takes a rule that redacts a description, as the panel saves one', () => {
    const rules = [{ fieldPattern: 'Contact.Description', ruleType: 'redact' as const }];

    expect(maskingSetsOf({ notes: { rules } })).toEqual({
      sets: { notes: { name: 'notes', rules } },
    });
  });

  it('takes every rule of GDPR Complete, its redactions included', () => {
    const converted = maskRunOfResource(
      'cases',
      { kind: 'mask', rules: { template: 'tpl-gdpr-complete' }, object: 'Case' },
      SETS,
    );
    if ('refusals' in converted) throw new Error(converted.refusals.map((r) => r.message).join());

    expect(converted.run.rules.rules).toEqual(
      expect.arrayContaining([
        { fieldPattern: 'Contact.Description', ruleType: 'redact' },
        { fieldPattern: 'Account.Description', ruleType: 'redact' },
        { fieldPattern: 'Case.Description', ruleType: 'redact' },
      ]),
    );
    expect(converted.run.rules.rules).toHaveLength(41);
  });
});

describe('a mask resource, converted', () => {
  it('takes the rules of the set it names, or of a template that ships, with what it masks', () => {
    expect(runOf().run).toEqual({
      source: { set: 'contact-points' },
      rules: SETS['contact-points'],
      object: 'Contact',
      where: "LastName = 'Copied'",
    });
    const shipped = runOf({
      rules: { template: 'tpl-sandbox-scrub' },
      object: undefined,
      where: undefined,
    });
    expect(shipped.run.source).toEqual({ template: 'tpl-sandbox-scrub' });
    expect(shipped.run.rules.rules.length).toBeGreaterThan(0);
    expect(maskObjectsOf(shipped.run).length).toBeGreaterThan(0);
    expect(maskObjectsOf(runOf().run)).toEqual([{ object: 'Contact' }]);
  });

  it('refuses an object its rules hold no rule for, but takes Account, whose person accounts the contact rules mask', () => {
    expect(
      maskRunOfResource('customers', { ...resource, object: 'Case', where: undefined }, SETS),
    ).toEqual({
      refusals: [
        {
          path: ['resources', 'customers', 'object'],
          resource: 'customers',
          message:
            'the rule set contact-points has no rule for Case: a run would mask nothing. Name an object its rules mask, or give it a rule for this one',
        },
      ],
    });
    expect('run' in maskRunOfResource('customers', { ...resource, object: 'Account' }, SETS)).toBe(
      true,
    );
  });

  it('warns of a condition reading a field its rules write over, but not of one asking whether it is empty', () => {
    const warned = runOf({ where: "Email LIKE '%@example.com' AND LastName = 'Copied'" });
    expect(warned.warnings.map((w) => w.message)).toEqual([
      'its condition reads Email, which its rules write over: once masked, its records may no longer be those it selects, and a plan after reads them as gone. Select them by a field its rules leave as it is',
    ]);
    // Negative controls: an emptiness test, and a field named only in a value.
    expect(runOf({ where: 'Email != null' }).warnings).toEqual([]);
    expect(runOf({ where: "LastName = 'Email = x'" }).warnings).toEqual([]);
  });

  it('fingerprints the rules by what they do: their order and the name of their set aside', () => {
    const reversed = maskRunOfResource(
      'customers',
      { ...resource, rules: 'b' },
      {
        b: { name: 'b', rules: [...SETS['contact-points'].rules].reverse() },
      },
    );
    if (!('run' in reversed)) throw new Error('refused');

    expect(maskWritten(reversed.run)).toEqual(maskWritten(runOf().run));
    expect(maskWritten(runOf({ where: undefined }).run)).not.toEqual(maskWritten(runOf().run));
  });
});

describe('the lines of a mask resource', () => {
  it('runs sandforge-dataops anonymize on the org, in the resource’s own store: a dry run, then a run unasked', () => {
    const input = { target: 'TGT', run: runOf().run, rulesFile: '/r.json', store: '/s' };

    expect(maskDryRunLine(input)).toEqual([
      'anonymize',
      '--org',
      'TGT',
      '--object',
      'Contact',
      '--where',
      "LastName = 'Copied'",
      '--rules',
      '/r.json',
      '--store',
      '/s',
      '--dry-run',
      '--json',
    ]);
    expect(maskApplyLine(input).slice(-2)).toEqual(['--yes', '--json']);
    // A plan's own rules file and store are gone once it ends: its lines name these.
    expect(
      maskDryRunLine({ ...input, environment: '/p/sandforge.yaml', runStore: '/kept' }),
    ).toEqual([
      ...maskDryRunLine(input).slice(0, -2),
      '--environment',
      '/p/sandforge.yaml',
      '--run-store',
      '/kept',
      '--dry-run',
      '--json',
    ]);
    expect(() => maskApplyLine({ ...input, target: '-x' })).toThrow('reads as a flag');
  });

  it('relays slices, maxRecords and maxRequests as the script’s --slices, --max-records and --max-requests, and fingerprints none of them', () => {
    const sliced = runOf({ slices: true, maxRecords: 1000, maxRequests: 40 }).run;
    expect(sliced).toMatchObject({ slices: true, maxRecords: 1000, maxRequests: 40 });
    const input = { target: 'TGT', run: sliced, rulesFile: '/r.json', store: '/s' };

    expect(maskApplyLine(input)).toEqual([
      'anonymize',
      '--org',
      'TGT',
      '--object',
      'Contact',
      '--where',
      "LastName = 'Copied'",
      '--rules',
      '/r.json',
      '--store',
      '/s',
      '--slices',
      '--max-records',
      '1000',
      '--max-requests',
      '40',
      '--yes',
      '--json',
    ]);
    expect(maskDryRunLine(input)).toContain('--slices');
    // How a run reads its records is not what it writes: the same masking, kept.
    expect(maskWritten(sliced)).toEqual(maskWritten(runOf().run));
    expect(maskApplyLine({ ...input, run: runOf().run })).not.toContain('--slices');
  });

  it('relays verify as the run’s --verify alone: a dry run masks nothing to verify, and a verification writes nothing', () => {
    const verified = runOf({ verify: true, purgeHistory: true }).run;
    expect(verified).toMatchObject({ verify: true, purgeHistory: true });
    const input = { target: 'TGT', run: verified, rulesFile: '/r.json', store: '/s' };

    expect(maskApplyLine(input).slice(-4)).toEqual([
      '--purge-history',
      '--verify',
      '--yes',
      '--json',
    ]);
    // The script refuses --verify with --dry-run: the plan's line never carries it.
    expect(maskDryRunLine(input)).not.toContain('--verify');
    // It reads the org once the run ended, and writes nothing: the same masking, kept.
    expect(maskWritten(verified)).toEqual(maskWritten(runOf().run));
    expect(maskApplyLine({ ...input, run: runOf().run })).not.toContain('--verify');
  });
});

describe('what the script answers', () => {
  it('counts per object what a dry run would mask, creating nothing and taking no storage', () => {
    expect(maskDryRunCount(dryAnswer({}))).toEqual({
      objects: [{ object: 'Contact', wouldCreate: 2 }],
      total: 2,
      created: 0,
      storageBytes: 0,
      emails: [],
    });
  });

  it('counts the requests its dry run says of the run, and its verification’s where it asks one, within the bound that holds both', () => {
    const [whole, sliced] = [
      { wholeRun: { requests: 25, verify: 3 } },
      { plan: { requests: 40, verify: 6, diskBytes: 0 } },
    ].map((said) => dryAnswer({ said }));

    expect(maskRequestsOf({}, whole!)).toEqual({ apiRequests: 25 });
    expect(maskRequestsOf({ verify: true }, whole!)).toEqual({ apiRequests: 28 });
    expect(maskRequestsOf({ verify: true }, sliced!)).toEqual({ apiRequests: 46 });
    expect(maskRequestsOf({ verify: true, maxRequests: 42 }, sliced!)).toEqual({ apiRequests: 42 });
    expect(maskRequestsOf({ verify: true }, dryAnswer({}))).toEqual({});
    expect(maskRequestsOf({}, dryAnswer({ error: 'refused' }))).toEqual({});
  });

  it('says of the tasks it would mask how many the org archived, and blocks nothing for them', () => {
    const count = maskDryRunCount(
      dryAnswer({ objects: [{ objectApiName: 'Task', count: 30, archived: 12 }] }),
    );
    expect(count.notes).toEqual(['Task: 12 of them archived by the org, which a run masks too']);
    expect(count.refusal).toBeUndefined();
  });

  it('says in the plan that a fixed value cannot go into a unique field, and blocks nothing for it', () => {
    const count = maskDryRunCount(
      dryAnswer({
        objects: [
          {
            objectApiName: 'Contact',
            count: 200,
            otherValues: [
              {
                field: 'Badge__c',
                method: 'constant',
                by: 'repeats',
                methods: ['nullify', 'fake'],
              },
            ],
          },
        ],
      }),
    );
    expect(count.notes).toEqual([
      'Contact.Badge__c: Constant writes one value for several records, and the org takes each ' +
        'value once, so a run gives the others a made-up value there. Give the field Nullify or ' +
        'Fake in a template.',
    ]);
    expect(count.refusal).toBeUndefined();
  });

  it('refuses in the script’s words a field the org lacks, an object it would not count or read, and rules masking none of its fields', () => {
    expect(
      maskDryRead(
        dryAnswer({ fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Nickname__c' }] }),
      ).refusals,
    ).toEqual([missingFieldLine('Contact', 'Nickname__c')]);
    expect(
      maskDryRead(dryAnswer({ objects: [{ objectApiName: 'Contact', count: null }] })).refusals,
    ).toEqual(['Contact: the org did not count the records it would mask']);
    expect(
      maskDryRead(dryAnswer({ preview: [{ objectApiName: 'Contact', fields: [], error: 'no' }] }))
        .refusals,
    ).toEqual(['Contact: not read: no']);
    expect(
      maskDryRead(
        dryAnswer({ preview: [{ objectApiName: 'Contact', fields: [], notCovered: true }] }),
      ).refusals,
    ).toEqual([
      'Contact: its rules mask no field the org shows this user: a run would mask nothing there',
    ]);
    expect(maskDryRunCount(dryAnswer({ error: 'refused by the guard' })).refusal).toBe(
      'refused by the guard',
    );
  });

  it('gives each cause the code its run is refused with, and none to one the script gave none', () => {
    const codesOf = (over: Parameters<typeof dryAnswer>[0]) =>
      maskDryRunCount(dryAnswer(over)).refusalCodes;

    expect(
      codesOf({ fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Nickname__c' }] }),
    ).toEqual(['MASKING_FIELDS_UNSEEN']);
    expect(codesOf({ objects: [{ objectApiName: 'Contact', count: null }] })).toEqual([
      'COUNT_FAILED',
    ]);
    expect(codesOf({ preview: [{ objectApiName: 'Contact', fields: [], error: 'no' }] })).toEqual([
      'SNAPSHOT_NOT_TAKEN',
    ]);
    expect(
      codesOf({ preview: [{ objectApiName: 'Contact', fields: [], notCovered: true }] }),
    ).toEqual(['MASKING_MASKS_NOTHING']);
    expect(
      codesOf({
        preview: [
          {
            objectApiName: 'Contact',
            fields: ['Email', 'Phone'],
            writeDenied: { deniedFields: ['Email', 'Phone'] },
          },
        ],
      }),
    ).toEqual(['CRUD_FLS_DENIED']);
    // The handler's own refusal: its code, but for the one that says it has none.
    expect(codesOf({ error: 'No such rules.', code: 'TEMPLATE_NOT_FOUND' })).toEqual([
      'TEMPLATE_NOT_FOUND',
    ]);
    expect(codesOf({ error: 'It broke.', code: 'UNKNOWN' })).toBeUndefined();
    expect(codesOf({ error: 'It broke.' })).toBeUndefined();
  });

  it('refuses a masking whose values no snapshot can keep, as the run is refused, under its code', () => {
    const answer = dryAnswer({});
    const [coverage] = answer.posted;
    coverage.payload = {
      ...(coverage.payload as Record<string, unknown>),
      encryptedNotKept: {
        fields: ['Contact.SSN__c'],
        message: 'Nothing was masked: the user SandForge connects as reads Contact.SSN__c masked.',
      },
    };

    expect(maskDryRunCount(answer)).toMatchObject({
      refusal: expect.stringContaining('reads Contact.SSN__c masked'),
      refusalCodes: ['SNAPSHOT_NOT_TAKEN'],
    });
  });

  it('counts the emails the org sends as the records are written over, and refuses what a real run would be refused for', () => {
    const answer = dryAnswer({});
    answer.posted.push({
      type: 'dataops:automation:response',
      payload: {
        emails: [{ limit: 'SingleEmail', emails: 2, objects: [], verdict: 'fits' }],
        refusals: [
          {
            code: 'AUTOMATION_NOT_ACCEPTED',
            message: 'TGT runs automation as this masking writes over its records.',
          },
        ],
      },
    });

    expect(maskDryRunCount(answer)).toMatchObject({
      emails: [{ limit: 'SingleEmail', emails: 2 }],
      refusal: 'TGT runs automation as this masking writes over its records.',
      refusalCodes: ['AUTOMATION_NOT_ACCEPTED'],
    });
  });

  it('refuses nothing for an object with no record whose rules mask no field shown, as its run refuses nothing', () => {
    // Read from its empty list of fields, the plan blocked the resource, and
    // the apply with it, for a run that would have gone.
    expect(
      maskDryRead(
        dryAnswer({
          objects: [
            { objectApiName: 'Contact', count: 2 },
            { objectApiName: 'Lead', count: 0 },
          ],
          preview: [
            { objectApiName: 'Contact', fields: ['Email'] },
            { objectApiName: 'Lead', fields: [] },
          ],
        }),
      ).refusals,
    ).toEqual([]);
  });

  it('refuses what the user may not edit, in the script’s words, as the run is refused for it', () => {
    // A field shown read-only left the plan unblocked, and the apply was
    // refused at the run, after the resources before it.
    expect(
      maskDryRead(
        dryAnswer({
          objects: [
            { objectApiName: 'Contact', count: 2 },
            { objectApiName: 'Lead', count: 1 },
          ],
          preview: [
            {
              objectApiName: 'Contact',
              fields: ['Email', 'Birthdate'],
              writeDenied: { deniedFields: ['Birthdate'] },
            },
            { objectApiName: 'Lead', fields: ['Email'], writeDenied: { deniedFields: [] } },
          ],
        }),
      ).refusals,
    ).toEqual([notWritableLine('Contact', 'Birthdate'), notWritableLine('Lead')]);
  });

  it('counts as masked none of the records of a run that held nothing to mask', () => {
    const objects = [
      {
        objectApiName: 'Contact',
        total: 5,
        processed: 5,
        failed: 0,
        notMasked: 0,
        nothingToMask: 3,
      },
      { objectApiName: 'Lead', total: 2, processed: 2, failed: 0, notMasked: 0, nothingToMask: 2 },
    ];
    expect(
      maskRunCount({
        tool: 'sandforge-dataops',
        command: 'run',
        org: 'TGT',
        posted: [{ type: 'dataops:anonymize:response', payload: { status: 'success', objects } }],
      }).objects,
    ).toEqual([
      { object: 'Contact', masked: 2, nothingToMask: 3, refused: 0, notMasked: 0 },
      { object: 'Lead', masked: 0, nothingToMask: 2, refused: 0, notMasked: 0 },
    ]);
  });

  it('refuses a dry run that says nothing, never taken for nothing to mask', () => {
    expect(
      maskDryRunCount({ tool: 'sandforge-dataops', command: 'dry-run', org: 'T', posted: [] })
        .refusal,
    ).toContain('the masking never came to say what it would mask');
  });

  it('reads a run’s answer: per object what it went through, the snapshot it took first, and what it left', () => {
    const answer: MaskRunAnswer = {
      tool: 'sandforge-dataops',
      command: 'run',
      org: 'TGT',
      posted: [
        {
          type: 'dataops:anonymize:response',
          payload: {
            status: 'partial',
            objects: [
              { objectApiName: 'Contact', total: 3, processed: 2, failed: 1, notMasked: 1 },
            ],
            fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Nickname__c' }],
            snapshot: { operationId: 'cli-dataops-anonymize-1-a-snapshot', totalRecords: 3 },
          },
        },
      ],
    };

    expect(maskRunCount(answer)).toEqual({
      objects: [{ object: 'Contact', masked: 2, refused: 1, notMasked: 1 }],
      snapshotId: 'cli-dataops-anonymize-1-a-snapshot',
      short: missingFieldLine('Contact', 'Nickname__c'),
      wentThrough: true,
    });
    // A failure names its snapshot too: that is when one is wanted.
    expect(
      maskRunCount({
        ...answer,
        posted: [
          {
            type: 'dataops:error',
            payload: { message: 'QUERY_TIMEOUT', snapshot: { operationId: 'x-snapshot' } },
          },
        ],
      }),
    ).toEqual({ objects: [], snapshotId: 'x-snapshot', refusal: 'QUERY_TIMEOUT' });
    // Nothing under its condition: no result posted, nothing masked, nothing went through.
    expect(maskRunCount({ ...answer, posted: [] })).toEqual({ objects: [] });
    // Refused by a gate after its answer, as the automation the org runs refuses it: the same.
    expect(
      maskRunCount({
        ...answer,
        posted: [
          {
            type: 'dataops:automation:response',
            payload: {
              refusals: [{ code: 'AUTOMATION_NOT_ACCEPTED', message: 'It runs a flow.' }],
            },
          },
        ],
      }),
    ).toEqual({ objects: [] });
    // A run in slices names its set, which --restore takes as it takes a snapshot.
    expect(
      maskRunCount({
        ...answer,
        posted: [
          {
            type: 'dataops:anonymize:response',
            payload: {
              status: 'success',
              objects: [],
              slices: { setId: 'cli-dataops-anonymize-2-b', state: 'done', objects: [] },
            },
          },
        ],
      }).snapshotId,
    ).toBe('cli-dataops-anonymize-2-b');
  });

  it('blocks an object past what a snapshot holds unless the resource masks it in slices, and a set its rules left open', () => {
    const past = (over: Partial<MaskDryRunAnswer> = {}): MaskDryRunAnswer => {
      const answer = dryAnswer({});
      const [coverage, preview] = answer.posted;
      return {
        ...answer,
        posted: [
          {
            ...coverage,
            type: 'dataops:anonymize:coverage:response',
            payload: {
              objects: [
                {
                  objectApiName: 'Contact',
                  count: 120_000,
                  slicePlan: { objectApiName: 'Contact', size: 50_000, slices: 3 },
                },
              ],
            },
          },
          ...(preview ? [preview] : []),
        ],
        ...over,
      };
    };

    expect(maskDryRead(past()).refusalCodes).toEqual(['SNAPSHOT_NOT_TAKEN']);
    expect(maskDryRead(past()).refusals).toEqual([
      'Contact holds 120000 record(s), more than the 50000 a snapshot holds of one object: a run ' +
        'is refused and masks nothing (slices: true masks it in 3 slices, each backed up just ' +
        'before it is masked, or maxRecords takes up to 1000000)',
    ]);
    // Asked in slices, the object is planned, not blocked.
    expect(maskDryRead(past({ slices: true })).refusals).toEqual([]);

    const open = dryAnswer({});
    const [coverage, preview] = open.posted;
    open.posted = [
      {
        ...coverage,
        type: 'dataops:anonymize:coverage:response',
        payload: {
          objects: [{ objectApiName: 'Contact', count: 2 }],
          sliceSet: {
            setId: 'set-1',
            done: 1,
            total: 3,
            recordsMasked: 0,
            recordsRefused: 100,
            savedAt: '2026-11-14T08:00:00.000Z',
            state: 'open',
            size: 1,
          },
        },
      },
      ...(preview ? [preview] : []),
    ];
    expect(maskDryRead(open).refusalCodes).toEqual(['SLICE_RUN_OPEN']);
    expect(maskDryRead(open).refusals).toEqual([
      'a masking in slices of its rules stopped part way and is still open in its store (set ' +
        'set-1, 1 of 3 slice(s) gone through: 0 record(s) masked, 100 refused, still holding ' +
        'their values, last moved 2026-11-14T08:00:00.000Z): a run is refused ' +
        'until it is resumed or given up, with pnpm exec tsx ' +
        "packages/extension/cli/sandforge-dataops.ts anonymize and the resource's store, " +
        '--resume or --abandon',
    ]);
  });

  it('blocks a masking in slices whose maxRequests does not reach its first slice, with the number that does', () => {
    const answer = dryAnswer({});
    const [coverage] = answer.posted;
    coverage.payload = {
      objects: [
        {
          objectApiName: 'Contact',
          count: 900,
          slicePlan: { objectApiName: 'Contact', size: 100, slices: 9 },
        },
      ],
      plan: { diskBytes: 1000, firstSlice: 21 },
    };
    const sliced: MaskDryRunAnswer = { ...answer, slices: true };
    const bounded = maskDryRead({ ...sliced, wouldBeRefusedCodes: ['MAX_REQUESTS_TOO_LOW'] });

    expect(bounded.refusalCodes).toEqual(['MAX_REQUESTS_TOO_LOW']);
    expect(bounded.refusals).toEqual([
      'maxRequests does not reach the end of its first slice, which takes 21 requests, its reads ' +
        'among them: a run is refused and masks nothing (maxRequests: 21 or more masks it, or ' +
        'part of it, the set left open for --resume)',
    ]);
    // Refused for what the plan says itself, or for nothing: no bound is named.
    for (const codes of [[], ['AUTOMATION_NOT_ACCEPTED']]) {
      expect(maskDryRead({ ...sliced, wouldBeRefusedCodes: codes }).refusals).toEqual([]);
    }
  });

  it('counts the verification a resource asks under its maxRequests, and says what holds both', () => {
    const planned = (requests: number, verify?: number): MaskDryRunAnswer => {
      const answer = dryAnswer({});
      const [coverage] = answer.posted;
      coverage.payload = {
        objects: [{ objectApiName: 'Contact', count: 450 }],
        plan: { diskBytes: 1000, firstSlice: 21, requests, ...(verify ? { verify } : {}) },
      };
      return { ...answer, slices: true };
    };
    const verified = { slices: true, verify: true } as const;

    expect(maskBoundNote({ ...verified, maxRequests: 44 }, planned(40, 5))).toBe(
      'the masking takes about 40 requests and its verification about 5 more, which ' +
        'maxRequests: 44 may not hold: maxRequests: 45 or more holds both, and short of it the ' +
        'resource ends partial, not verified',
    );
    expect(maskBoundNote({ ...verified, maxRequests: 45 }, planned(40, 5))).toBeUndefined();
    expect(maskBoundNote({ slices: true, maxRequests: 30 }, planned(40, 5))).toBeUndefined();
    expect(maskBoundNote({ ...verified, maxRequests: 30 }, planned(40))).toBeUndefined();
    // Without maxRequests, a verification stops at a bound of its own.
    expect(maskBoundNote(verified, planned(40, 5))).toBeUndefined();
    expect(maskBoundNote(verified, planned(9000, 5200))).toContain(
      'about 5200 more, and without maxRequests it stops at 1000: maxRequests: 14200 or more',
    );
  });

  it('says which maskings its store keeps stopped for something else, and blocks nothing for them', () => {
    const answer = dryAnswer({});
    const [coverage, preview] = answer.posted;
    const stopped = { templateId: 'tpl-1', objects: ['Contact'], where: "LastName = 'Example'" };
    answer.posted = [
      {
        ...coverage,
        type: 'dataops:anonymize:coverage:response',
        payload: {
          objects: [{ objectApiName: 'Contact', count: 2 }],
          checkpoint: { id: 'run-own' },
          waiting: [
            { id: 'run-own', ...stopped, left: 1 },
            { id: 'run-before', ...stopped, left: 5 },
          ],
        },
      },
      ...(preview ? [preview] : []),
    ];

    const read = maskDryRead(answer);

    expect(read.refusals).toEqual([]);
    const notes = read.notes.filter((note) => note.includes('stopped before'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('run-before');
    expect(notes[0]).not.toContain('run-own');
    expect(notes[0]).not.toContain('Example');
  });

  it('blocks a masking in slices that takes more of them than a set holds, or more disk than its store has free, as its run is refused', () => {
    const GB = 1024 ** 3;
    const sliced = (slices: number, diskFree?: number): MaskDryRunAnswer => {
      const answer = dryAnswer({});
      const [coverage] = answer.posted;
      coverage.payload = {
        objects: [
          {
            objectApiName: 'Contact',
            count: 300_000,
            slicePlan: { objectApiName: 'Contact', size: 100, slices },
          },
        ],
        plan: { diskBytes: GB, ...(diskFree !== undefined ? { diskFree } : {}) },
      };
      return { ...answer, slices: true };
    };

    const tooMany = maskDryRead(sliced(MAX_SLICES_PER_SET + 1, 2 * GB));
    expect(tooMany.refusalCodes).toEqual(['SLICES_EXCEEDED']);
    expect(tooMany.refusals[0]).toContain(
      `Contact would take ${MAX_SLICES_PER_SET + 1} slices of 100 record(s), more than the ` +
        `${MAX_SLICES_PER_SET} a set holds`,
    );
    const short = maskDryRead(sliced(2, GB));
    expect(short.refusalCodes).toEqual(['SLICE_DISK_SHORT']);
    expect(short.refusals[0]).toBe(
      "the slices' snapshots take about 1.1 GB, and the disk of the resource's store has 1.0 GB " +
        'free: a run is refused and masks nothing (free some of it, or mask fewer records with ' +
        'object and where)',
    );
    // A set full and no more, a disk with room or that did not say: it goes.
    for (const goes of [sliced(MAX_SLICES_PER_SET, 2 * GB), sliced(2)]) {
      expect(maskDryRead(goes).refusals).toEqual([]);
    }
  });

  it('says in how many slices a masking would go, and of how many records', () => {
    const planned = (slices: number, asked: boolean, approximate = false): string[] | undefined => {
      const answer = dryAnswer({});
      answer.posted[0].payload = {
        objects: [
          {
            objectApiName: 'Case',
            count: approximate ? null : slices * 100,
            slicePlan: {
              objectApiName: 'Case',
              size: 100,
              slices,
              ...(approximate ? { approximate: true } : {}),
            },
          },
          { objectApiName: 'Contact', count: 0 },
        ],
      };
      return maskDryRunCount({ ...answer, ...(asked ? { slices: true } : {}) }).notes;
    };

    expect(planned(3, true)).toEqual([
      'Case: in 3 slices of up to 100 records, each backed up just before it is masked',
    ]);
    expect(planned(1, true)).toEqual([
      'Case: in 1 slice of up to 100 records, each backed up just before it is masked',
    ]);
    // Planned on the org's own figure, when it would not count: about.
    expect(planned(3, true, true)).toEqual([
      'Case: in about 3 slices of up to 100 records, each backed up just before it is masked',
    ]);
    // Past what a set holds, the refusal says how many; a run in one go has none.
    expect(planned(MAX_SLICES_PER_SET + 1, true)).toBeUndefined();
    expect(planned(1, false)).toBeUndefined();
  });

  it('reads the verification a run asked with --verify as its attestation: its verdict and counts, no value and no record Id', () => {
    const answer: MaskRunAnswer = readMaskRun(
      JSON.stringify({
        tool: 'sandforge-dataops',
        command: 'run',
        org: 'TGT',
        posted: [
          {
            type: 'dataops:anonymize:response',
            payload: {
              status: 'success',
              objects: [
                { objectApiName: 'Contact', total: 2, processed: 2, failed: 0, notMasked: 0 },
              ],
              snapshot: { operationId: 'run-1-snapshot', totalRecords: 2 },
            },
          },
        ],
        verification: VERIFICATION,
      }),
    );

    const counted = maskRunCount(answer);

    const { sha256 } = attestationJson(VERIFICATION);
    expect(counted.verification).toMatchObject({
      verdict: 'left',
      sha256,
      attestation: {
        verdict: 'left',
        backup: { id: 'run-1-snapshot', from: 'snapshot' },
        totals: { kept: 2, verified: 2, valuesLeft: 1 },
      },
    });
    // What the step carries, and the answer it shows, name no record.
    const shown = JSON.stringify([counted.verification, shownMaskAnswer(answer)]);
    expect(shown).not.toContain(LEFT_ID);
    expect(shown).not.toContain(ELSEWHERE_ID);
    expect(shownMaskAnswer(answer)).toMatchObject({ verification: { verdict: 'left' } });
    // A run that asked none carries none.
    expect(maskRunCount({ ...answer, verification: undefined }).verification).toBeUndefined();
  });

  it('says in a short the records a masking left for want of a copy apart from those not read', () => {
    const shortOf = (
      totals: Partial<MaskingVerification['totals']>,
      leftUnsaid?: true,
    ): string | undefined => {
      const verification: MaskingVerification = {
        ...VERIFICATION,
        ...(leftUnsaid && { leftUnsaid }),
        verdict: 'incomplete',
        totals: { ...VERIFICATION.totals, valuesLeft: 0, foundElsewhere: 0, ...totals },
      };
      return maskVerifiedShort(maskVerificationOf(verification));
    };

    expect(shortOf({ notKept: 3 })).toBe(
      'its verification found 0 value(s) left in the fields it masked, 0 found elsewhere in its ' +
        'records, 3 record(s) no copy was kept of: not every record was masked and read again',
    );
    expect(shortOf({ notRead: 2 })).toBe(
      'its verification found 0 value(s) left in the fields it masked, 0 found elsewhere in its ' +
        'records, 2 record(s) not read: not every record it masked was read again',
    );
    expect(shortOf({}, true)).toBe(
      'its verification found 0 value(s) left in the fields it masked, 0 found elsewhere in its ' +
        'records, a run that did not say every record it left as it was: not every record is ' +
        'known to be masked',
    );
  });

  it('names in a short the bound of requests a verification stopped at', () => {
    const verification: MaskingVerification = {
      ...VERIFICATION,
      from: 'slices',
      verdict: 'incomplete',
      totals: { ...VERIFICATION.totals, valuesLeft: 0, foundElsewhere: 0, notRead: 250 },
      reads: { ...VERIFICATION.reads, requests: 2, maxRequests: 2, stoppedAtBound: true },
    };

    expect(maskVerifiedShort(maskVerificationOf(verification))).toBe(
      'its verification found 0 value(s) left in the fields it masked, 0 found elsewhere in its ' +
        'records, 250 record(s) not read: not every record it masked was read again; it stopped ' +
        'at the 2 request(s) it had, maxRequests holding the masking and its verification ' +
        'together',
    );
  });

  it('says in a short what a set of slices stopped before its end did not reach', () => {
    const shortOf = (slices: Partial<MaskingVerification['slices']>): string | undefined =>
      maskVerifiedShort(
        maskVerificationOf({
          ...VERIFICATION,
          from: 'slices',
          verdict: 'incomplete',
          slices: { read: 1, restored: 0, notTaken: 0, ...slices },
          totals: { ...VERIFICATION.totals, valuesLeft: 0, foundElsewhere: 0 },
        }),
      );

    expect(shortOf({ notReached: [{ objectApiName: 'Contact', records: 1500 }] })).toBe(
      'its verification found 0 value(s) left in the fields it masked, 0 found elsewhere in its ' +
        'records, 1500 Contact record(s) no slice reached: not every record was masked and read ' +
        'again',
    );
    expect(shortOf({ lateNotCounted: ['Contact'] })).toBe(
      'its verification found 0 value(s) left in the fields it masked, 0 found elsewhere in its ' +
        'records, Contact records created during the run not counted: not every record is known ' +
        'to be masked',
    );
  });

  it('counts apart the records the snapshot holds no copy of, and shows their count without their Ids', () => {
    const answer: MaskRunAnswer = {
      tool: 'sandforge-dataops',
      command: 'run',
      org: 'TGT',
      posted: [
        {
          type: 'dataops:anonymize:response',
          payload: {
            status: 'partial',
            objects: [
              {
                objectApiName: 'Contact',
                total: 2,
                processed: 2,
                failed: 0,
                notMasked: 1,
                notInSnapshot: 1,
                notInSnapshotIds: [LEFT_ID],
                createdByRunUser: 1,
              },
            ],
          },
        },
      ],
    };

    expect(maskRunCount(answer).objects).toEqual([
      {
        object: 'Contact',
        masked: 2,
        refused: 0,
        notMasked: 1,
        notInSnapshot: 1,
        createdByRunUser: 1,
      },
    ]);
    const shown = shownMaskAnswer(answer);
    expect(shown.posted[0]?.payload?.['objects']).toMatchObject([{ notInSnapshot: 1 }]);
    expect(JSON.stringify(shown)).not.toContain(LEFT_ID);
  });

  it('reads the objects whose records created during a masking could not be looked for, apart from those of slices', () => {
    const answer = (payload: object): MaskRunAnswer => ({
      tool: 'sandforge-dataops',
      command: 'run',
      org: 'TGT',
      posted: [{ type: 'dataops:anonymize:response', payload: { objects: [], ...payload } }],
    });

    const whole = maskRunCount(answer({ status: 'partial', lateNotCounted: ['Contact'] }));
    expect(whole).toMatchObject({ createdUntold: ['Contact'] });
    expect(whole).not.toHaveProperty('lateNotCounted');
    expect(maskRunCount(answer({ status: 'success' }))).not.toHaveProperty('createdUntold');
    // Those a run that kept no value names are counted, never named.
    const named = answer({
      objects: [{ objectApiName: 'Contact', createdDuring: 1, createdDuringIds: [LEFT_ID] }],
    });
    expect(shownMaskAnswer(named).posted[0]?.payload?.['objects']).toEqual([
      { objectApiName: 'Contact', createdDuring: 1 },
    ]);
  });

  it('shows a masking’s answer with no Id of the records it refused, whichever list or sentence names them', () => {
    const refused = (example: string) => ({
      objectApiName: 'Contact',
      records: 1,
      groups: [{ code: 'DUPLICATE_VALUE', fields: ['Email'], count: 1, example }],
    });
    const answer: MaskRunAnswer = {
      tool: 'sandforge-dataops',
      command: 'run',
      org: 'TGT',
      posted: [
        {
          type: 'dataops:anonymize:response',
          payload: {
            success: false,
            message: `Masked 2 of 4 records. Refused: ${LEFT_ID}, ${ELSEWHERE_ID}.`,
            errors: [{ objectApiName: 'Contact', message: `duplicate value of ${LEFT_ID}` }],
            refusals: [refused(`duplicate value of ${LEFT_ID}`)],
            objects: [
              {
                objectApiName: 'Contact',
                total: 4,
                processed: 2,
                failed: 1,
                failedIds: [LEFT_ID],
                notMasked: 2,
                keepAValue: 1,
                keepAValueIds: [ELSEWHERE_ID],
              },
            ],
          },
        },
      ],
    };

    const [shown] = shownMaskAnswer(answer).posted;
    expect(shown?.payload).toEqual({
      success: false,
      message: 'Masked 2 of 4 records. Refused: [2 record Ids].',
      errors: [{ objectApiName: 'Contact', message: 'duplicate value of [1 record Id]' }],
      refusals: [refused('duplicate value of [1 record Id]')],
      objects: [
        {
          objectApiName: 'Contact',
          total: 4,
          processed: 2,
          failed: 1,
          notMasked: 2,
          keepAValue: 1,
        },
      ],
    });
  });

  it('reads that what a masking left could not be kept with its snapshot, and the objects whose people it could not read', () => {
    const answer = (payload: object): MaskRunAnswer => ({
      tool: 'sandforge-dataops',
      command: 'run',
      org: 'TGT',
      posted: [{ type: 'dataops:anonymize:response', payload: { objects: [], ...payload } }],
    });

    expect(maskRunCount(answer({ status: 'partial', leftNotKept: true }))).toMatchObject({
      leftNotKept: true,
    });
    expect(maskRunCount(answer({ status: 'success' }))).not.toHaveProperty('leftNotKept');
    // Nor those in which the org refused to say whom the texts are about.
    expect(maskRunCount(answer({ status: 'partial', namesNotRead: ['Case'] }))).toMatchObject({
      namesNotRead: ['Case'],
    });
    expect(maskRunCount(answer({ status: 'success' }))).not.toHaveProperty('namesNotRead');
    // Nor the history and the posts it was asked to delete that it left, its set open for them.
    const history = {
      purge: true,
      objects: [{ objectApiName: 'Contact', deleted: 0, notRead: 3 }],
    };
    const left = { status: 'partial', history };
    expect(maskRunCount(answer(left))).toMatchObject({ historyToDelete: 'run' });
    expect(maskRunCount(answer({ ...left, slices: { setId: 'set-1' } }))).toMatchObject({
      ...{ historyToDelete: 'set', snapshotId: 'set-1' },
    });
    const kept = { purge: false, objects: [{ objectApiName: 'Contact', left: 2, notRead: 1 }] };
    expect(maskRunCount(answer({ history: kept }))).not.toHaveProperty('historyToDelete');
  });

  it('refuses to read what is not an answer of the script, naming it', () => {
    expect(() => readMaskDryRun('{"tool":"sandforge-seed"}')).toThrow(
      'sandforge dataops did not answer the answer of a dry run',
    );
    expect(() => readMaskRun('refused')).toThrow(
      'sandforge dataops did not answer the answer of a masking (not JSON)',
    );
  });
});

describe('what the org holds of a masking applied', () => {
  const kept = (masked: number, nothingToMask?: number): Pick<EnvResourceState, 'runs'> => ({
    runs: [
      {
        n: 1,
        script: 'sandforge-dataops',
        snapshotId: 's1-snapshot',
        startedAt: '2026-10-25T09:00:00.000Z',
        objects: [
          {
            objectApiName: 'Contact',
            created: 0,
            refused: 0,
            masked,
            ...(nothingToMask !== undefined ? { nothingToMask } : {}),
          },
        ],
      },
    ],
  });

  it('takes a record that held nothing to mask for no drift, and never says it masked', () => {
    expect(maskHeldOf(kept(1, 1), dryAnswer({}))).toEqual({
      objects: [{ object: 'Contact', present: 1 }],
      masked: 1,
      nothingToMask: 1,
    });
    expect(maskHeldOf(kept(2, 1), dryAnswer({}))).toMatchObject({
      objects: [{ object: 'Contact', present: 2, gone: 1 }],
      drift: 'Contact 2 under its condition, 2 masked and 1 with nothing to mask: 1 gone',
    });
  });

  it('keeps it while its condition selects as many records as it masked', () => {
    expect(maskHeldOf(kept(2), dryAnswer({}))).toEqual({
      objects: [{ object: 'Contact', present: 2 }],
      masked: 2,
    });
  });

  it('says drift for records copied in since, which hold their original values, and for records gone', () => {
    expect(maskHeldOf(kept(1), dryAnswer({})).drift).toBe(
      'Contact 2 under its condition, 1 masked: 1 more, which hold their original values',
    );
    expect(maskHeldOf(kept(3), dryAnswer({}))).toEqual({
      objects: [{ object: 'Contact', present: 2, gone: 1 }],
      masked: 3,
      drift: 'Contact 2 under its condition, 3 masked: 1 gone',
    });
  });

  it('leaves it unread when its dry run refuses, never kept', () => {
    expect(maskHeldOf(kept(2), dryAnswer({ error: 'no session' }))).toEqual({
      objects: [],
      masked: 0,
      unread: 'no session',
    });
  });
});

describe('what the org holds of a masking, beside what the resources after it created', () => {
  /** A run of a resource, started at `at` (minutes past nine), creating `created` per object. */
  const runAt = (
    n: number,
    script: EnvResourceState['runs'][number]['script'],
    at: number,
    created: Record<string, number>,
    takenBack?: true,
  ): EnvResourceState['runs'][number] => ({
    n,
    script,
    startedAt: `2026-11-20T09:${String(at).padStart(2, '0')}:00.000Z`,
    objects: Object.entries(created).map(([objectApiName, records]) => ({
      objectApiName,
      created: records,
      refused: 0,
    })),
    ...(takenBack ? { takenBack } : {}),
  });
  const applied = (
    kind: EnvResourceState['kind'],
    runs: EnvResourceState['runs'],
    status: EnvResourceState['status'] = 'applied',
  ): EnvResourceState => ({ kind, fingerprint: 'f', dependsOn: [], status, runs });
  const masking: EnvResourceState = applied('mask', [
    {
      n: 1,
      script: 'sandforge-dataops',
      snapshotId: 's1-snapshot',
      startedAt: '2026-11-20T09:02:00.000Z',
      objects: [{ objectApiName: 'Contact', created: 0, refused: 0, masked: 1204 }],
    },
  ]);
  /** The environment of the recipe: users, a masking, a replay after it, a seed after that. */
  const state: Pick<EnvState, 'resources'> = {
    resources: {
      testers: applied('users', [runAt(1, 'sandforge-users', 1, { PermissionSetAssignment: 2 })]),
      customers: masking,
      'test-data': applied('replay', [
        runAt(1, 'sandforge-checkpoint', 5, { Account: 40, Contact: 212 }),
      ]),
      'demo-cases': applied('seed', [runAt(1, 'sandforge-seed', 7, { Contact: 6, Case: 12 })]),
    },
  };
  const order = ['testers', 'customers', 'test-data', 'demo-cases'];
  const counted = (contacts: number) =>
    dryAnswer({ objects: [{ objectApiName: 'Contact', count: contacts }] });
  /** What the resources after it created, the masking selecting every contact. */
  const after = () => createdAfterMasking('customers', state, order, undefined);

  it('keeps a masking whose condition selects, beside what it masked, the records the resources applied after it created, read in their own runs', () => {
    expect(Object.fromEntries(after().theirs)).toEqual({ Account: 40, Contact: 218, Case: 12 });
    expect(after().unsure.size).toBe(0);
    expect(maskHeldOf(masking, counted(1204 + 218), after())).toEqual({
      objects: [{ object: 'Contact', present: 1204 }],
      masked: 1204,
      theirs: 218,
    });
    expect(maskKeptWhy(1204, 218)).toBe(
      'applied, and its condition selects the 1204 record(s) it masked, with the same rules, ' +
        'beside 218 the resources applied after it created since: masked again they would only ' +
        'be masked twice',
    );
  });

  it('says drift for a contact come from elsewhere, beside those the resources after it created', () => {
    expect(maskHeldOf(masking, counted(1204 + 218 + 1), after()).drift).toBe(
      'Contact 1423 under its condition, 1204 masked, 218 created since by the resources ' +
        'applied after it: 1 more, which hold their original values',
    );
    // Without what they created, the same count was all drift.
    expect(maskHeldOf(masking, counted(1204 + 218)).drift).toBe(
      'Contact 1422 under its condition, 1204 masked: 218 more, which hold their original values',
    );
  });

  it('never takes for theirs what a masking with a condition may select or not: a count does not tell them from a contact copied in', () => {
    const conditioned = createdAfterMasking('customers', state, order, "LastName = 'Copied'");

    expect(conditioned.theirs.size).toBe(0);
    expect(Object.fromEntries(conditioned.unsure)).toEqual({ Account: 40, Contact: 218, Case: 12 });
    // Two contacts copied in since, and none of theirs under its condition:
    // were they taken for theirs, the masking would be kept over real values.
    expect(maskHeldOf(masking, counted(1204 + 2), conditioned)).toEqual({
      objects: [{ object: 'Contact', present: 1204 }],
      masked: 1204,
      drift:
        'Contact 1206 under its condition, 1204 masked: 2 more, which hold their original ' +
        'values, unless they are among the 218 the resources applied after it created since, ' +
        'whose ids could not be counted under its condition',
    });
  });

  describe('counted under its condition by their ids', () => {
    const contacts = (from: number, n: number) =>
      Array.from({ length: n }, (_, k) => `003${String(from + k).padStart(12, '0')}AAA`);
    /** What the runs name, by the rank of their run, and what the org counts. */
    const reads = (
      named: Record<string, Map<string, string[]> | string>,
      selects: (ids: string[]) => number,
    ) => {
      const asked: string[] = [];
      const read: string[] = [];
      return {
        asked,
        read,
        reads: {
          createdBy: async (run: EnvResourceState['runs'][number]) => {
            read.push(`${run.script}#${run.n}`);
            const said = named[`${run.script}#${run.n}`];
            return said === undefined || typeof said === 'string'
              ? { refusal: said ?? 'its run keeps no record of what it created' }
              : { created: said };
          },
          count: async (soql: string) => {
            asked.push(soql);
            return selects([...soql.matchAll(/'(003\w+)'/g)].map((m) => m[1] ?? ''));
          },
        },
      };
    };
    const condition = { object: 'Contact', where: "LastName = 'Copied'" };

    it('takes for theirs the records the runs name that its condition selects, counted in the org, and asks nothing of another object', async () => {
      const replayed = contacts(1, 212);
      const seeded = contacts(500, 6);
      const read = reads(
        {
          'sandforge-checkpoint#1': new Map([
            ['Account', ['001000000000001AAA']],
            ['Contact', replayed],
          ]),
          'sandforge-seed#1': new Map([
            ['Contact', seeded],
            ['Case', []],
          ]),
        },
        // Its condition selects 30 of the replay's contacts and none of the seed's.
        (ids) => ids.filter((id) => replayed.slice(0, 30).includes(id)).length,
      );

      const told = await createdAfterMaskingCounted(
        'customers',
        state,
        order,
        condition,
        read.reads,
      );

      expect(Object.fromEntries(told.theirs)).toEqual({ Contact: 30 });
      // Never under its condition, which filters contacts: said as before.
      expect(Object.fromEntries(told.unsure)).toEqual({ Account: 40, Case: 12 });
      // The ids in lists of 200, under its own condition in parentheses.
      expect(read.asked).toHaveLength(2);
      expect(read.asked[0]).toMatch(
        /^SELECT COUNT\(\) FROM Contact WHERE \(LastName = 'Copied'\) AND Id IN \('003/,
      );
      expect(read.asked.join(' ').match(/'003/g)).toHaveLength(218);
      // Kept beside its 1204, the 30 are theirs; a contact copied in is drift.
      expect(maskHeldOf(masking, counted(1204 + 30), told).drift).toBeUndefined();
      expect(maskHeldOf(masking, counted(1204 + 31), told).drift).toBe(
        'Contact 1235 under its condition, 1204 masked, 30 created since by the resources ' +
          'applied after it: 1 more, which hold their original values',
      );
    });

    it('says those of a run whose records cannot be read, or whose count the org refused, as ones it may select or not', async () => {
      const read = reads(
        {
          'sandforge-checkpoint#1': new Map([['Contact', contacts(1, 212)]]),
          'sandforge-seed#1': 'its run keeps no record of what it created',
        },
        () => 0,
      );

      const told = await createdAfterMaskingCounted(
        'customers',
        state,
        order,
        condition,
        read.reads,
      );

      expect(Object.fromEntries(told.theirs)).toEqual({ Contact: 0 });
      expect(told.unsure.get('Contact')).toBe(6);

      const refused = await createdAfterMaskingCounted('customers', state, order, condition, {
        ...read.reads,
        count: async () => {
          throw new Error('MALFORMED_QUERY');
        },
      });
      expect(refused.theirs.size).toBe(0);
      expect(refused.unsure.get('Contact')).toBe(212 + 6);

      // A run whose files do not read stops nothing: its records are not known.
      const broken = await createdAfterMaskingCounted('customers', state, order, condition, {
        ...read.reads,
        createdBy: async (run) => {
          if (run.script === 'sandforge-seed') throw new SyntaxError('Unexpected end of JSON');
          return read.reads.createdBy(run);
        },
      });
      expect(Object.fromEntries(broken.theirs)).toEqual({ Contact: 0 });
      expect(broken.unsure.get('Contact')).toBe(6);
    });

    it('reads a replay’s last run alone, whose mapping names its records: a run before it a purge left in place is one it may select or not', async () => {
      const twice: Pick<EnvState, 'resources'> = {
        resources: {
          customers: masking,
          'test-data': applied('replay', [
            runAt(1, 'sandforge-checkpoint', 5, { Contact: 7 }),
            runAt(2, 'sandforge-checkpoint', 6, { Contact: 9 }),
          ]),
        },
      };
      const read = reads(
        { 'sandforge-checkpoint#2': new Map([['Contact', contacts(1, 9)]]) },
        (ids) => ids.length,
      );

      const told = await createdAfterMaskingCounted(
        'customers',
        twice,
        ['customers', 'test-data'],
        condition,
        read.reads,
      );

      expect(read.read).toEqual(['sandforge-checkpoint#2']);
      expect(Object.fromEntries(told.theirs)).toEqual({ Contact: 9 });
      expect(Object.fromEntries(told.unsure)).toEqual({ Contact: 7 });
    });

    it('asks nothing of a masking without a condition: every record they created is theirs', async () => {
      const read = reads({}, () => 0);

      const told = await createdAfterMaskingCounted(
        'customers',
        state,
        order,
        undefined,
        read.reads,
      );

      expect(told).toEqual(after());
      expect(read.read).toEqual([]);
      expect(read.asked).toEqual([]);
    });
  });

  it('counts nothing of a resource applied before it, a run taken back or destroyed, or a run before its last masking', () => {
    const before: Pick<EnvState, 'resources'> = {
      resources: {
        // Applied before it in the order: its records were there to mask.
        seeded: applied('seed', [runAt(2, 'sandforge-seed', 9, { Contact: 5 })]),
        customers: masking,
        // Its first run before the masking's, its second taken back.
        'test-data': applied('replay', [
          runAt(1, 'sandforge-checkpoint', 1, { Contact: 7 }),
          runAt(2, 'sandforge-checkpoint', 8, { Contact: 9 }, true),
        ]),
        gone: applied('seed', [runAt(1, 'sandforge-seed', 9, { Contact: 3 })], 'destroyed'),
        // A reload's purge took the loads before its last.
        loaded: applied('frozen', [
          runAt(1, 'sandforge-frozen', 4, { Contact: 11 }),
          runAt(2, 'sandforge-frozen', 6, { Contact: 13 }),
        ]),
      },
    };
    const of = ['seeded', 'customers', 'test-data', 'gone', 'loaded'];

    expect(
      Object.fromEntries(createdAfterMasking('customers', before, of, undefined).theirs),
    ).toEqual({ Contact: 13 });
    expect(createdAfterMasking('customers', undefined, order, undefined).theirs.size).toBe(0);
    expect(createdAfterMasking('unknown', state, order, undefined).theirs.size).toBe(0);
  });

  it('still says records gone when the resources after it created some', () => {
    expect(maskHeldOf(masking, counted(1200), after())).toEqual({
      objects: [{ object: 'Contact', present: 1200, gone: 4 }],
      masked: 1204,
      drift: 'Contact 1200 under its condition, 1204 masked: 4 gone',
    });
  });
});

describe('what the plan and the destroy say', () => {
  const kept: Pick<EnvResourceState, 'runs'> = {
    runs: [
      {
        n: 1,
        script: 'sandforge-dataops',
        snapshotId: 's1-snapshot',
        startedAt: '2026-10-25T09:00:00.000Z',
        objects: [],
      },
      { n: 2, script: 'sandforge-dataops', startedAt: '2026-10-25T09:05:00.000Z', objects: [] },
    ],
  };

  it('quotes the store of the line that puts values back as a shell reads it, and leaves a placeholder bare', () => {
    const store = '/j/data ops/customers';
    expect(maskNotes('customers', { alias: 'pool-1', store })[0]).toContain(
      `--restore <the snapshot its run names> --store ${typedWord(store)}`,
    );
    expect(maskDeleteWhy('destroy', 'customers', kept, { alias: 'pool-1', store })).toContain(
      `--restore s1-snapshot --store ${typedWord(store)}`,
    );
    expect(maskNotes('customers', { alias: 'pool-1' })[0]).toContain(
      '--restore <the snapshot its run names> --store <its store>',
    );
  });

  it('says whether each run is verified once it ended, and what verify: true reads when it is not', () => {
    const place = { alias: 'pool-1', store: '/s' };
    const [, verified] = maskNotes('customers', place, runOf({ verify: true }).run);
    expect(verified).toBe(
      'each run is verified once it ended: the records it masked are read again by Id against ' +
        'its snapshot, as Verify does, and a value left, or a record not read, makes it partial ' +
        '(exit 3); the apply answers its attestation, which holds no value and no record Id',
    );
    const [, unverified] = maskNotes('customers', place, runOf().run);
    expect(unverified).toBe(
      'its runs are not verified: verify: true reads the records each run masked again by Id ' +
        'against its snapshot once it ended, and makes the run partial on a value left',
    );
    // Without its run, the one note it always says.
    expect(maskNotes('customers', place)).toHaveLength(1);
  });

  it('says masking is one-way, and the line that puts values back is the person’s own act', () => {
    expect(maskNotes('customers', { alias: 'pool-1', store: '/j/dataops/customers' })).toEqual([
      'masking is one-way: each run first takes a snapshot of the values it writes over, kept on this machine in /j/dataops/customers, and destroy never puts them back: it deletes the snapshots. Putting them back is your own act, before a destroy: pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org pool-1 --restore <the snapshot its run names> --store /j/dataops/customers',
    ]);
    expect(maskDeleteWhy('destroy', 'customers', kept, { alias: 'pool-1', store: '/s' })).toBe(
      'deleted by destroy, which never unmasks: its records stay masked, and its store, /s, is deleted from this machine with its snapshots, the only copy of the values they held. To put back those they held before any masking, before this destroy, as your own act: pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org pool-1 --restore s1-snapshot --store /s',
    );
  });

  it('says what a replace keeps: the values before any masking, in the first run’s snapshot alone', () => {
    expect(maskReplaceWords(kept)).toBe(
      "it masks again what its condition selects, the records it masked before a second time, and gives nothing back first: the values they held before any masking stay only in snapshot s1-snapshot, run 1's, which destroy deletes",
    );
  });

  describe('of runs that answered without a snapshot', () => {
    /** A run that ended as `exitCode` says, its answer kept, naming `snapshotId` if given. */
    const ran = (n: number, exitCode: number, snapshotId?: string) => ({
      n,
      script: 'sandforge-dataops' as const,
      startedAt: `2026-10-25T09:0${n}:00.000Z`,
      exitCode,
      summary: `runs/customers/${n}.summary.json`,
      ...(snapshotId !== undefined ? { snapshotId } : {}),
      objects: [],
    });

    it('names no snapshot after a run refused before its first write, and says the run was refused', () => {
      const refused = { runs: [ran(1, 1)] };
      expect(maskReplaceWords(refused)).toBe(
        'it masks what its condition selects, which no run of it masked: run 1 was refused before its first write, and took no snapshot',
      );
      expect(maskDeleteWhy('destroy', 'customers', refused, { alias: 'pool-1', store: '/s' })).toBe(
        'deleted by destroy: no run of it masked a record (run 1 was refused before its first write, and took no snapshot), and its store, /s, is deleted from this machine',
      );
    });

    it('says a run that found no record to mask took no snapshot', () => {
      expect(maskReplaceWords({ runs: [ran(1, 0)] })).toBe(
        'it masks what its condition selects, which no run of it masked: run 1 found no record to mask, and took no snapshot',
      );
    });

    it('names the snapshot of the first run that took one, past a run refused before it', () => {
      const runs = { runs: [ran(1, 1), ran(2, 0, 's2-snapshot')] };
      expect(maskReplaceWords(runs)).toContain(
        "the values they held before any masking stay only in snapshot s2-snapshot, run 2's",
      );
      expect(maskDeleteWhy('apply', 'customers', runs, { alias: 'pool-1', store: '/s' })).toContain(
        '--restore s2-snapshot --store /s',
      );
    });

    it('still names the snapshot a run stopped or unanswered may have left in its store', () => {
      const { n, script, startedAt, exitCode, objects } = ran(1, 1);
      const unanswered = { n, script, startedAt, exitCode, objects };
      expect(maskReplaceWords({ runs: [unanswered] })).toContain('the snapshot run 1 took');
      expect(maskReplaceWords({ runs: [ran(1, 130)] })).toContain('the snapshot run 1 took');
    });
  });
});

describe('the store a destroy deletes', () => {
  it('deletes it whole, the snapshots it lists and the files no listing names, and says which', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-mask-store-'));
    try {
      const store = join(dir, 'dataops', 'customers');
      mkdirSync(join(store, 'records'), { recursive: true });
      writeFileSync(
        join(store, 'snapshots.json'),
        JSON.stringify({
          'backup:b-snapshot': { value: {}, category: 'backup' },
          'backup:a-snapshot': { value: {}, category: 'backup' },
          'backup:a-snapshot:Contact': { value: [], category: 'backup' },
        }),
      );
      // What a masking stopped as it read its snapshot leaves: values, and no listing of them.
      writeFileSync(join(store, 'records', 'orphan.ndjson'), '{"Email":"ada@example.com"}\n');

      const forgotten = await forgetMaskStore(store);

      expect(forgotten).toEqual({ snapshots: ['a-snapshot', 'b-snapshot'] });
      expect(existsSync(store)).toBe(false);
      expect(maskForgottenLine('customers', forgotten)).toBe(
        'customers: its records stay masked — destroy never unmasks —, and its snapshots a-snapshot, b-snapshot, the only copy of the values they held, deleted from this machine with its store',
      );
      // Gone already, there is nothing left to delete.
      expect(await forgetMaskStore(store)).toEqual({ snapshots: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const ran = (n: number, exitCode: number, snapshotId?: string) => ({
    n,
    script: 'sandforge-dataops' as const,
    startedAt: `2026-10-25T09:0${n}:00.000Z`,
    exitCode,
    summary: `runs/customers/${n}.summary.json`,
    ...(snapshotId !== undefined ? { snapshotId } : {}),
    objects: [],
  });

  it('says no run of it masked a record where none did, never that its records stay masked', () => {
    // A destroy said "its records stay masked — destroy never unmasks —, and
    // no snapshot, the only copy of the values they held, deleted" of a
    // resource whose one run found nothing to mask.
    const found = { runs: [ran(1, 0)] };
    expect(maskForgottenLine('customers', { snapshots: [] }, found)).toBe(
      'customers: no run of it masked a record (run 1 found no record to mask, and took no ' +
        'snapshot), and its store is deleted from this machine',
    );
    expect(maskForgottenReason({ snapshots: [] }, found)).toBe(
      'no run of it masked a record: its store deleted',
    );
    const refused = { runs: [ran(1, 1)] };
    expect(maskForgottenLine('customers', { snapshots: [] }, refused)).toBe(
      'customers: no run of it masked a record (run 1 was refused before its first write, and ' +
        'took no snapshot), and its store is deleted from this machine',
    );
  });

  it('says the records stay masked where a run masked them, its snapshot named', () => {
    const masked = { runs: [ran(1, 0, 's1-snapshot')] };
    expect(maskForgottenLine('customers', { snapshots: ['s1-snapshot'] }, masked)).toBe(
      'customers: its records stay masked — destroy never unmasks —, and its snapshot ' +
        's1-snapshot, the only copy of the values they held, deleted from this machine with its store',
    );
    expect(maskForgottenReason({ snapshots: ['s1-snapshot'] }, masked)).toBe(
      'left masked, as destroy leaves a masking; snapshot s1-snapshot deleted',
    );
  });

  it('says what a store already gone held where a run masked records, never "no snapshot"', () => {
    // A store deleted before, by hand or by a destroy stopped part way, lists
    // nothing: the records a run masked stay masked all the same.
    const masked = { runs: [ran(1, 0, 's1-snapshot')] };
    expect(maskForgottenLine('customers', { snapshots: [] }, masked)).toBe(
      'customers: its records stay masked — destroy never unmasks —, and its store, which ' +
        'held no snapshot any more, deleted from this machine',
    );
    expect(maskForgottenReason({ snapshots: [] }, masked)).toBe(
      'left masked, as destroy leaves a masking; its store deleted',
    );
  });
});
