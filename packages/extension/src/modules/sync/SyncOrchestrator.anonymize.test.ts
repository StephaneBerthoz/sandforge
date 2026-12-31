/**
 * A run in the mode everything, or of a configuration that asks it, writes
 * the personal data of its rows anonymized: the same pseudonym for the same
 * value, from one run to the next, with the salt kept.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig, SyncObjectResult } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import { targetRefusalMessage, targetWriteFieldsOf } from './targetWriteFields.js';
import type { SyncAnonymizationDeps } from './syncAnonymization.js';
import { simulationKey } from './SyncSimulation.js';
import { CLASSIFICATION_UNREAD } from '../../core/precheck/unreadClassification.js';
import { DeterministicPseudonymizer } from '../frozendataset/DeterministicPseudonymizer.js';
import { fingerprintOf } from '../frozendataset/FrozenSalt.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SALT = 'a-team-salt-of-sixteen-characters';
const pseudonyms = new DeterministicPseudonymizer(SALT);

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A contact as the source holds it. */
const READ = (): Array<Record<string, unknown>> => [
  {
    Id: fakeId('003', 1),
    FirstName: 'Jane',
    LastName: 'Roe',
    Email: 'jane.roe@acme.com',
    Title: 'Buyer',
    MailingCity: 'Lyon',
    Ext_Id__c: 'C-1',
  },
];

/** The target's describe of Contact. */
const CONTACT = targetWriteFieldsOf({
  name: 'Contact',
  fields: [
    { name: 'Id', type: 'id', createable: false },
    { name: 'FirstName', type: 'string', createable: true, length: 40 },
    { name: 'LastName', type: 'string', createable: true, length: 80 },
    { name: 'Email', type: 'email', createable: true, length: 80 },
    { name: 'Title', type: 'string', createable: true, length: 128 },
    { name: 'MailingCity', type: 'string', createable: true, length: 40 },
    { name: 'Ext_Id__c', type: 'string', createable: true, length: 20 },
  ],
});

function objectConfig(overrides?: Partial<SyncObjectConfig>): SyncObjectConfig {
  return {
    objectApiName: 'Contact',
    operation: 'upsert',
    externalIdField: 'Ext_Id__c',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 1,
    ...overrides,
  };
}

function config(overrides?: Partial<SyncConfig>): SyncConfig {
  return {
    id: 'config-1',
    name: 'Contacts',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [objectConfig()],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

/** What the contact becomes, anonymized with the team's salt. */
const ANONYMIZED = {
  Id: fakeId('003', 1),
  FirstName: pseudonyms.pseudonymize('firstName', 'Jane'),
  LastName: pseudonyms.pseudonymize('lastName', 'Roe'),
  Email: pseudonyms.pseudonymize('email', 'jane.roe@acme.com'),
  Title: 'Buyer',
  MailingCity: null,
  Ext_Id__c: 'C-1',
};

/** The orchestrator's deps, the write a spy that keeps the records it is handed. */
function deps(anonymization?: SyncAnonymizationDeps, target: Array<Record<string, unknown>> = []) {
  const written: Array<Array<Record<string, unknown>>> = [];
  const result: SyncObjectResult = {
    objectApiName: 'Contact',
    operation: 'upsert',
    processed: 1,
    success: 1,
    failed: 0,
    skipped: 0,
    conflictCount: 0,
    errors: [],
  };
  const orchestratorDeps: SyncOrchestratorDeps = {
    dataSync: {
      sync: vi.fn(async (_config: SyncObjectConfig, records: Array<Record<string, unknown>>) => {
        written.push(records.map((record) => ({ ...record })));
        return result;
      }),
    } as unknown as SyncOrchestratorDeps['dataSync'],
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: vi.fn(async () => READ()),
    queryTarget: vi.fn(async () => target.map((record) => ({ ...record }))),
    // The target holds the contact: each key asked for, under the one the answer is read by.
    findInTarget: vi.fn<NonNullable<SyncOrchestratorDeps['findInTarget']>>(
      async (_org, _object, _field, keys) =>
        new Map(keys.map((key) => [simulationKey(key) ?? '', 1])),
    ),
    describeTargetFields: vi.fn(async () => CONTACT),
    ...(anonymization ? { anonymization } : {}),
  };
  return { orchestratorDeps, written };
}

/** The deps of a run in a mode, with the team's salt kept. */
const inMode = (mode: 'standard' | 'everything'): SyncAnonymizationDeps => ({
  mode,
  salt: async () => ({ salt: SALT, source: 'secretStorage' }),
});

describe('SyncOrchestrator, anonymizing the personal data it writes', () => {
  it('writes every personal field anonymized in the mode everything, the field it matches on as read', async () => {
    const { orchestratorDeps, written } = deps(inMode('everything'));

    const result = await new SyncOrchestrator(orchestratorDeps).execute(config());

    expect(written).toEqual([[ANONYMIZED]]);
    expect(result.anonymization).toEqual({
      fields: { Contact: ['Email', 'FirstName', 'LastName', 'MailingCity'] },
      // The short text no rule names, read for the personal data it holds.
      shortTexts: { Contact: ['Title'] },
      // The contact every text is read for: no request read it ahead here.
      namesInTexts: { people: 1, companies: 0 },
      values: 4,
      saltFingerprint: fingerprintOf(SALT),
      saltSource: 'secretStorage',
      classificationUnread: ['Contact'],
    });
  });

  describe('when the source refuses to say how it classifies the fields of an object', () => {
    const REFUSED = 'INSUFFICIENT_ACCESS: insufficient access rights on cross-reference id';
    /** A source that answers for every object but Contact, whose `Title` its admin classified. */
    const answers: SyncAnonymizationDeps['readClassification'] = async (objects) => ({
      objects: new Map(
        objects.map((name) => [
          name,
          { fields: new Map(), ...(name === 'Contact' ? { refused: REFUSED } : {}) },
        ]),
      ),
      requests: 1,
    });
    const said =
      `The source org did not say how it classifies in Setup the fields of Contact (${REFUSED}). ` +
      'This run anonymizes, and a field that classification alone names as personal would be ' +
      'written as the source holds it. Give the user the source is read as the permission View ' +
      'Setup and Configuration, then run again; or leave Contact out; or accept that such a ' +
      'field is written as read: the box of the review on the Sync page, ' +
      '--accept-unread-classification Contact on the command line, or Contact under ' +
      'acceptUnreadClassification in the configuration. Nothing was written.';

    it.each([
      ['in the mode everything', 'everything', {}],
      ['as its configuration asks', 'standard', { anonymize: true }],
    ] as const)(
      'refuses a run that anonymizes %s before it reads or writes a record, and its dry run, naming the object',
      async (_how, mode, asked) => {
        const { orchestratorDeps, written } = deps({
          ...inMode(mode),
          readClassification: answers,
        });
        const run = new SyncOrchestrator(orchestratorDeps);

        await expect(run.execute(config(asked))).rejects.toMatchObject({
          code: CLASSIFICATION_UNREAD,
          message: said,
          result: { status: 'failure', objectResults: [] },
        });
        const simulation = await run.simulate(config(asked));

        expect(simulation).toMatchObject({ error: said, errorCode: CLASSIFICATION_UNREAD });
        expect(written).toEqual([]);
        expect(orchestratorDeps.querySource).not.toHaveBeenCalled();
      },
    );

    it('refuses it too when the read of the classification fails whole', async () => {
      const { orchestratorDeps, written } = deps({
        ...inMode('everything'),
        readClassification: async () => {
          throw new Error('socket hang up');
        },
      });

      await expect(new SyncOrchestrator(orchestratorDeps).execute(config())).rejects.toMatchObject({
        code: CLASSIFICATION_UNREAD,
        message: expect.stringContaining('the fields of Contact (socket hang up)'),
      });
      expect(written).toEqual([]);
    });

    it('goes on once the object is accepted by name, and says what went as read and why', async () => {
      const { orchestratorDeps, written } = deps({
        ...inMode('everything'),
        readClassification: answers,
      });
      const accepted = config({ acceptUnreadClassification: ['contact'] });
      const run = new SyncOrchestrator(orchestratorDeps);

      const simulation = await run.simulate(accepted);
      const result = await run.execute(accepted);

      expect(written).toEqual([[ANONYMIZED]]);
      for (const { anonymization } of [simulation, result]) {
        expect(anonymization).toMatchObject({
          classificationUnread: ['Contact'],
          classificationAnswers: { Contact: REFUSED },
        });
      }
    });

    it('holds back no run that anonymizes nothing, nor one that only deletes the object', async () => {
      const runs: Array<['standard' | 'everything', Partial<SyncConfig>]> = [
        ['standard', {}],
        ['everything', { objects: [objectConfig({ operation: 'delete' })] }],
      ];
      for (const [mode, asked] of runs) {
        const { orchestratorDeps } = deps({ ...inMode(mode), readClassification: answers });
        await expect(
          new SyncOrchestrator(orchestratorDeps).execute(config(asked)),
        ).resolves.toMatchObject({ status: 'success' });
      }
    });
  });

  it('writes none of an object whose target describe names no field to set, in either mode, nor counts it as one a run would write', async () => {
    for (const mode of ['standard', 'everything'] as const) {
      const { orchestratorDeps } = deps(inMode(mode));
      const write = vi.fn(async () => []);
      const describeTargetFields = async () =>
        targetWriteFieldsOf({
          name: 'Contact',
          fields: [
            { name: 'LastName', type: 'string', createable: false },
            { name: 'Email', type: 'email', createable: false },
          ],
        });
      orchestratorDeps.describeTargetFields = describeTargetFields;
      orchestratorDeps.dataSync = new DataSync({
        insert: write,
        update: write,
        upsert: write,
        delete: write,
        describeTargetFields,
      });

      const result = await new SyncOrchestrator(orchestratorDeps).execute(config());
      const simulation = await new SyncOrchestrator(orchestratorDeps).simulate(config());

      expect(write).not.toHaveBeenCalled();
      expect(result.objectResults[0]).toMatchObject({ success: 0, failed: 1 });
      expect(result.objectResults[0]?.errors[0]).toContain(
        targetRefusalMessage('Contact', 'noFieldToSet'),
      );
      expect(simulation.objects[0]).toMatchObject({
        insert: 0,
        update: 0,
        refused: 1,
        notes: [targetRefusalMessage('Contact', 'noFieldToSet')],
      });
    }
  });

  it('anonymizes the update of a user who may edit the records of the target and create none', async () => {
    const { orchestratorDeps, written } = deps(inMode('everything'));
    orchestratorDeps.describeTargetFields = async () =>
      targetWriteFieldsOf({
        name: 'Contact',
        createable: false,
        updateable: true,
        fields: [
          { name: 'Id', type: 'id', createable: false, updateable: false },
          { name: 'LastName', type: 'string', createable: false, updateable: true, length: 80 },
          { name: 'Email', type: 'email', createable: false, updateable: true, length: 80 },
        ],
      });

    await new SyncOrchestrator(orchestratorDeps).execute(
      config({ objects: [objectConfig({ operation: 'update' })] }),
    );

    expect(written).toHaveLength(1);
    expect(written[0]?.[0]).toMatchObject({
      LastName: ANONYMIZED.LastName,
      Email: ANONYMIZED.Email,
    });
  });

  it('stops before it writes a record when the target names no field at all of an object it anonymizes', async () => {
    const { orchestratorDeps, written } = deps(inMode('everything'));
    orchestratorDeps.describeTargetFields = async () =>
      targetWriteFieldsOf({ name: 'Contact', fields: [] });

    await expect(new SyncOrchestrator(orchestratorDeps).execute(config())).rejects.toThrow();

    expect(written).toEqual([]);
  });

  it('names in the run’s file, before its first call, the fields it anonymizes and the short texts it reads, then those it left out', async () => {
    const { orchestratorDeps } = deps(inMode('everything'));
    const told: unknown[] = [];
    const write = vi.fn(async () => {
      told.push('call');
      return {
        outcomes: [{ id: fakeId('003', 9), success: true, errors: [] }],
        notes: [],
        currencies: [],
        lookupsLeftOut: [],
        writtenWithoutFields: {
          rows: 1,
          fields: [{ field: 'Title', refusedBy: 'validation-rule', reason: 'refused', rows: 1 }],
        },
      };
    });

    await new SyncOrchestrator({
      ...orchestratorDeps,
      dataSync: { write } as unknown as SyncOrchestratorDeps['dataSync'],
      creations: {
        runId: 'run-1',
        note: () => undefined,
        notAsRead: (objectApiName, fields) => {
          told.push({ objectApiName, ...fields });
        },
        flush: async () => undefined,
      },
    }).execute(config());

    expect(told).toEqual([
      {
        objectApiName: 'Contact',
        anonymized: ['Email', 'FirstName', 'LastName', 'MailingCity'],
        shortTexts: ['Title'],
      },
      'call',
      { objectApiName: 'Contact', without: ['Title'] },
    ]);
  });

  it('writes the same pseudonyms on the next run, with the salt kept', async () => {
    const first = deps(inMode('everything'));
    const second = deps(inMode('everything'));

    await new SyncOrchestrator(first.orchestratorDeps).execute(config());
    await new SyncOrchestrator(second.orchestratorDeps).execute(config());

    expect(second.written).toEqual(first.written);
  });

  it('copies as read in the mode standard, a configuration that says nothing', async () => {
    const { orchestratorDeps, written } = deps(inMode('standard'));

    const result = await new SyncOrchestrator(orchestratorDeps).execute(config());

    expect(written).toEqual([READ()]);
    expect(result).not.toHaveProperty('anonymization');
  });

  it('follows the configuration over the mode, either way', async () => {
    const asked = deps(inMode('standard'));
    const refused = deps(inMode('everything'));

    await new SyncOrchestrator(asked.orchestratorDeps).execute(config({ anonymize: true }));
    await new SyncOrchestrator(refused.orchestratorDeps).execute(config({ anonymize: false }));

    expect(asked.written).toEqual([[ANONYMIZED]]);
    expect(refused.written).toEqual([READ()]);
  });

  it('applies the transforms and add-ons of the configuration to what it anonymized', async () => {
    const { orchestratorDeps, written } = deps(inMode('everything'));

    await new SyncOrchestrator(orchestratorDeps).execute(
      config({
        objects: [
          objectConfig({
            transformRules: [{ type: 'prefix', field: 'LastName', config: { prefix: 'T-' } }],
            addOnFields: [
              { fieldApiName: 'Email', value: 'qa@example.com', overwriteExisting: true },
            ],
          }),
        ],
      }),
    );

    expect(written[0][0].LastName).toBe(`T-${String(ANONYMIZED.LastName)}`);
    expect(written[0][0].Email).toBe('qa@example.com');
  });

  it('gives a country picklist the org requires the first value of its list, which it names, and keeps the one a constant writes there', async () => {
    const required = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'LastName', type: 'string', createable: true, length: 80 },
        {
          name: 'Home_Country__c',
          type: 'picklist',
          createable: true,
          nillable: false,
          picklistValues: ['Italy', 'Spain', 'France'],
        },
        { name: 'Ext_Id__c', type: 'string', createable: true, length: 20 },
      ],
    });
    const over = (held: Array<Record<string, unknown>> = []) => {
      const { orchestratorDeps, written } = deps(inMode('everything'), held);
      const orchestrator = new SyncOrchestrator({
        ...orchestratorDeps,
        querySource: vi.fn(async () => [
          { Id: fakeId('003', 1), LastName: 'Roe', Home_Country__c: 'France', Ext_Id__c: 'C-1' },
        ]),
        describeTargetFields: vi.fn(async () => required),
      });
      return { orchestrator, written };
    };
    const run = async (asks: Partial<SyncObjectConfig> = {}) => {
      const { orchestrator, written } = over();
      const { anonymization } = await orchestrator.execute(
        config({ objects: [objectConfig(asks)] }),
      );
      return [written[0][0].Home_Country__c, anonymization?.picklistValuesChanged];
    };

    const given = [
      {
        objectApiName: 'Contact',
        field: 'Home_Country__c',
        reason: 'anonymized',
        values: [],
        rows: 1,
        replacedBy: 'Italy',
        replacement: 'first',
      },
    ];
    expect(await run()).toEqual(['Italy', given]);
    expect((await over().orchestrator.simulate(config())).anonymization).toMatchObject({
      picklistValuesChanged: given,
    });
    // What the configuration writes there itself is none of the anonymization's.
    expect(
      await run({
        fieldMappings: [{ sourceField: 'Spain', targetField: 'Home_Country__c', type: 'constant' }],
      }),
    ).toEqual(['Spain', undefined]);
    expect(
      await run({
        addOnFields: [{ fieldApiName: 'Home_Country__c', value: 'Spain', overwriteExisting: true }],
      }),
    ).toEqual(['Spain', undefined]);

    // The value an earlier run gave the target's copy is no conflict of a later
    // one; another someone chose there is.
    const { orchestrator, written } = over();
    await orchestrator.execute(config());
    const later = async (held: Record<string, unknown>) =>
      (
        await over([{ ...written[0][0], ...held }]).orchestrator.simulate(
          config({ direction: 'bidirectional', conflictStrategy: 'target_wins' }),
        )
      ).objects[0];
    expect(await later({})).toMatchObject({ update: 1, insert: 0, conflicts: 0 });
    expect(await later({ Home_Country__c: 'Spain' })).toMatchObject({ update: 1, conflicts: 1 });
  });

  it('finds no conflict in a bidirectional run whose target holds the pseudonyms of an earlier run', async () => {
    // Compared as read, every personal field differed from the target's on
    // every run, and the strategy settled a conflict nobody had made.
    const earlier = deps(inMode('everything'), [{ ...ANONYMIZED }]);
    const asRead = deps(inMode('everything'), [READ()[0]]);
    const bidirectional = config({ direction: 'bidirectional', conflictStrategy: 'target_wins' });

    const unchanged = await new SyncOrchestrator(earlier.orchestratorDeps).simulate(bidirectional);
    const copiedAsRead = await new SyncOrchestrator(asRead.orchestratorDeps).simulate(
      bidirectional,
    );
    await new SyncOrchestrator(earlier.orchestratorDeps).execute(bidirectional);

    expect(unchanged.objects[0].conflicts).toBe(0);
    // A target an earlier run filled as read differs on each personal field.
    expect(copiedAsRead.objects[0].conflicts).toBe(1);
    expect(earlier.written).toEqual([[ANONYMIZED]]);
  });

  it('draws a salt of its own where none is kept, and says so', async () => {
    const { orchestratorDeps, written } = deps({ mode: 'everything' });

    const result = await new SyncOrchestrator(orchestratorDeps).execute(config());

    expect(written[0][0].LastName).not.toBe('Roe');
    expect(result.anonymization?.saltSource).toBe('run');
  });

  it('says in a simulation which fields a run would anonymize, and replaces no value', async () => {
    const { orchestratorDeps } = deps(inMode('everything'));

    const simulation = await new SyncOrchestrator(orchestratorDeps).simulate(config());

    expect(simulation.error).toBeUndefined();
    expect(simulation.anonymization).toEqual({
      fields: { Contact: ['Email', 'FirstName', 'LastName', 'MailingCity'] },
      shortTexts: { Contact: ['Title'] },
      // The contact every text is read for: no request read it ahead here.
      namesInTexts: { people: 1, companies: 0 },
      saltFingerprint: fingerprintOf(SALT),
      saltSource: 'secretStorage',
      classificationUnread: ['Contact'],
    });
  });
});
