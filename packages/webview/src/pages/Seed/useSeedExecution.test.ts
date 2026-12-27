import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { TFunction } from 'i18next';
import type { SeedFitProposal, SeedTemplate } from '@sandforge/shared';

import { useSeedExecution } from './useSeedExecution';
import { WRITE_RUN_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import type { ObjectFieldConfig } from './Step3_ConfigureFields';
import type { CheckedRelation } from './seedRelationDrafts';

const bridge = vi.hoisted(() => ({
  mutate: vi.fn(),
  loading: false,
  requestId: null as string | null,
  /** operation:progress entries, by operationId. */
  progress: new Map<
    string,
    {
      operationId: string;
      percentage: number;
      processedRecords: number;
      totalRecords: number;
      currentStep: string;
    }
  >(),
}));

/** The options each mutation was set up with, by request type. */
const mutationOptions = vi.hoisted(() => new Map<string, unknown>());

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string, options: unknown) => {
    mutationOptions.set(type, options);
    return {
      mutate: bridge.mutate,
      data: null,
      loading: bridge.loading,
      error: null,
      reset: vi.fn(),
      requestId: bridge.requestId,
    };
  },
}));

vi.mock('../../hooks/useOperationProgress', () => ({
  useOperationProgress: () => ({ getProgress: (id: string) => bridge.progress.get(id) }),
}));

const FIELD_CONFIGS: ObjectFieldConfig[] = [
  {
    objectApiName: 'Case',
    objectLabel: 'Case',
    fields: [
      {
        fieldApiName: 'Description',
        label: 'Description',
        type: 'textarea',
        required: false,
        ruleType: 'ai_generate',
        config: { aiPrompt: 'Customer complaint' },
      },
      {
        fieldApiName: 'Priority',
        label: 'Priority',
        type: 'picklist',
        required: false,
        ruleType: 'picklist_random',
        config: { picklistValues: ['High', 'Low'] },
      },
    ],
  },
];

describe('useSeedExecution', () => {
  beforeEach(() => {
    bridge.mutate.mockClear();
    bridge.loading = false;
    bridge.requestId = null;
    bridge.progress.clear();
  });

  it('waits on its run as long as a write run takes, and says the run may still be writing when it stops waiting', () => {
    // Held to 120 s, a long run lost its page and said "Try again" while it
    // went on writing in the extension.
    renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Account'],
        {},
        [],
        ((key: string) => key) as unknown as TFunction,
      ),
    );

    expect(mutationOptions.get('seed:execute')).toMatchObject({
      timeoutMs: WRITE_RUN_TIMEOUT_MS,
      runOutlivesWait: true,
    });
  });

  it('shows the progress of the run it started, not of another run reporting at the same time', () => {
    // Every open panel receives every operation:progress. The bar used to read
    // the last event from any run, so a second seed made this one jump around.
    bridge.loading = true;
    bridge.requestId = 'wv-own-run';
    bridge.progress.set('wv-own-run', {
      operationId: 'wv-own-run',
      percentage: 25,
      processedRecords: 1,
      totalRecords: 4,
      currentStep: 'Insert Case',
    });
    bridge.progress.set('wv-other-run', {
      operationId: 'wv-other-run',
      percentage: 90,
      processedRecords: 9,
      totalRecords: 10,
      currentStep: 'Insert Account',
    });

    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Case'],
        { Case: { count: 4, batchSize: 200 } },
        FIELD_CONFIGS,
        ((key: string) => key) as unknown as TFunction,
      ),
    );

    expect(result.current.overallPercent).toBe(25);
    expect(result.current.progressLabel).toBe('Insert Case');
    expect(result.current.operationId).toBe('wv-own-run');
  });

  it('names no operation to stop before its run has reported progress', () => {
    bridge.loading = true;
    bridge.requestId = 'wv-own-run';
    bridge.progress.set('wv-other-run', {
      operationId: 'wv-other-run',
      percentage: 90,
      processedRecords: 9,
      totalRecords: 10,
      currentStep: 'Insert Account',
    });

    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Case'],
        { Case: { count: 4, batchSize: 200 } },
        FIELD_CONFIGS,
        ((key: string) => key) as unknown as TFunction,
      ),
    );

    expect(result.current.overallPercent).toBe(0);
    expect(result.current.operationId).toBeNull();
  });

  it('sends the type of each field with its rule, so the run can refuse a rule the field cannot hold', () => {
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Case'],
        { Case: { count: 5, batchSize: 200 } },
        FIELD_CONFIGS,
        ((key: string) => key) as unknown as TFunction,
      ),
    );

    act(() => {
      result.current.handleExecute();
    });

    expect(bridge.mutate).toHaveBeenCalledTimes(1);
    const payload = bridge.mutate.mock.calls[0][0] as { template: SeedTemplate };
    expect(payload.template.objects[0].fieldRules).toEqual([
      {
        fieldApiName: 'Description',
        fieldType: 'textarea',
        ruleType: 'ai_generate',
        config: { aiPrompt: 'Customer complaint' },
      },
      {
        fieldApiName: 'Priority',
        fieldType: 'picklist',
        ruleType: 'picklist_random',
        config: { picklistValues: ['High', 'Low'] },
      },
    ]);
  });

  it('sends the locale chosen, and none when the org’s own is kept', () => {
    const run = (locale?: string): Record<string, unknown> => {
      bridge.mutate.mockClear();
      const { result } = renderHook(() =>
        useSeedExecution(
          'org-1',
          ['Case'],
          { Case: { count: 5, batchSize: 200 } },
          FIELD_CONFIGS,
          ((key: string) => key) as unknown as TFunction,
          [],
          {},
          locale,
        ),
      );
      act(() => {
        result.current.handleExecute();
      });
      return bridge.mutate.mock.calls[0][0] as Record<string, unknown>;
    };

    expect(run('pt_BR')).toMatchObject({ orgId: 'org-1', locale: 'pt_BR' });
    expect(run('')).not.toHaveProperty('locale');
    expect(run()).not.toHaveProperty('locale');
  });

  it('mutes the org’s automation for the run only once the box beside what it runs is ticked', () => {
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Case'],
        { Case: { count: 5, batchSize: 200 } },
        FIELD_CONFIGS,
        ((key: string) => key) as unknown as TFunction,
      ),
    );
    act(() => {
      result.current.handleExecute();
    });
    expect(bridge.mutate.mock.calls[0][0]).not.toHaveProperty('muteAutomation');

    act(() => {
      result.current.setMuteAutomation(true);
    });
    act(() => {
      result.current.handleExecute();
    });
    expect(result.current.muteAutomation).toBe(true);
    expect(bridge.mutate.mock.calls[1][0]).toMatchObject({ orgId: 'org-1', muteAutomation: true });
  });

  it('asks the run to take a checkpoint first only once its box is ticked, a fitted run too', () => {
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Case'],
        { Case: { count: 5, batchSize: 200 } },
        FIELD_CONFIGS,
        ((key: string) => key) as unknown as TFunction,
      ),
    );
    act(() => {
      result.current.handleExecute();
    });
    expect(result.current.checkpointFirst).toBe(false);
    expect(bridge.mutate.mock.calls[0][0]).not.toHaveProperty('checkpointFirst');

    act(() => {
      result.current.setCheckpointFirst(true);
    });
    act(() => {
      result.current.handleExecute();
    });
    expect(bridge.mutate.mock.calls[1][0]).toMatchObject({ orgId: 'org-1', checkpointFirst: {} });
  });

  it('keeps the addresses its rules set only once the box is ticked, unticked for the next run', () => {
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Case'],
        { Case: { count: 5, batchSize: 200 } },
        FIELD_CONFIGS,
        ((key: string) => key) as unknown as TFunction,
      ),
    );
    act(() => {
      result.current.handleExecute();
    });
    expect(bridge.mutate.mock.calls[0][0].template).not.toHaveProperty('keepContactPoints');

    act(() => {
      result.current.setKeepContactPoints(true);
    });
    act(() => {
      result.current.handleExecute();
    });
    expect(bridge.mutate.mock.calls[1][0].template).toMatchObject({ keepContactPoints: true });
    act(() => {
      result.current.startAgain();
    });
    expect(result.current.keepContactPoints).toBe(false);
  });

  it('sends no lookup rule to an object the run does not seed', () => {
    const configs: ObjectFieldConfig[] = [
      {
        objectApiName: 'Contact',
        objectLabel: 'Contact',
        fields: [
          {
            fieldApiName: 'OwnerId',
            label: 'Owner',
            type: 'reference',
            required: false,
            ruleType: 'reference',
            config: { referenceObject: 'User' },
          },
          {
            fieldApiName: 'AccountId',
            label: 'Account',
            type: 'reference',
            required: false,
            ruleType: 'reference',
            config: { referenceObject: 'Account' },
          },
        ],
      },
    ];
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Account', 'Contact'],
        { Contact: { count: 5, batchSize: 200 } },
        configs,
        ((key: string) => key) as unknown as TFunction,
      ),
    );

    act(() => {
      result.current.handleExecute();
    });

    const payload = bridge.mutate.mock.calls[0][0] as { template: SeedTemplate };
    const contact = payload.template.objects.find((o) => o.objectApiName === 'Contact');
    expect(contact?.fieldRules.map((r) => r.fieldApiName)).toEqual(['AccountId']);
  });

  it('keeps a required lookup to an object the run does not seed', () => {
    const configs: ObjectFieldConfig[] = [
      {
        objectApiName: 'Invoice_Line__c',
        objectLabel: 'Invoice Line',
        fields: [
          {
            fieldApiName: 'Invoice__c',
            label: 'Invoice',
            type: 'reference',
            required: true,
            ruleType: 'reference',
            config: { referenceObject: 'Invoice__c' },
          },
        ],
      },
    ];
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Invoice_Line__c'],
        { Invoice_Line__c: { count: 5, batchSize: 200 } },
        configs,
        ((key: string) => key) as unknown as TFunction,
      ),
    );

    act(() => {
      result.current.handleExecute();
    });

    const payload = bridge.mutate.mock.calls[0][0] as { template: SeedTemplate };
    const line = payload.template.objects.find((o) => o.objectApiName === 'Invoice_Line__c');
    expect(line?.fieldRules.map((r) => r.fieldApiName)).toEqual(['Invoice__c']);
  });

  it('sends no optional lookup to the object itself, which the insert that writes it cannot fill', () => {
    // Account.ParentId and Contact.ReportsToId are described as reference
    // rules to their own object, and the run refused every template carrying
    // one as a circular dependency: no Account or Contact could be seeded.
    const selfLookup = (fieldApiName: string, object: string, required: boolean) => ({
      fieldApiName,
      label: fieldApiName,
      type: 'reference',
      required,
      ruleType: 'reference' as const,
      config: { referenceObject: object },
    });
    const configs: ObjectFieldConfig[] = [
      {
        objectApiName: 'Account',
        objectLabel: 'Account',
        fields: [
          {
            fieldApiName: 'Name',
            label: 'Account Name',
            type: 'string',
            required: true,
            ruleType: 'faker',
            config: { fakerMethod: 'company.name' },
          },
          selfLookup('ParentId', 'Account', false),
        ],
      },
      {
        objectApiName: 'Contact',
        objectLabel: 'Contact',
        fields: [
          selfLookup('ReportsToId', 'Contact', false),
          selfLookup('AccountId', 'Account', false),
        ],
      },
      {
        objectApiName: 'Node__c',
        objectLabel: 'Node',
        fields: [selfLookup('Root__c', 'Node__c', true)],
      },
    ];
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Account', 'Contact', 'Node__c'],
        {},
        configs,
        ((key: string) => key) as unknown as TFunction,
      ),
    );

    act(() => {
      result.current.handleExecute();
    });

    const payload = bridge.mutate.mock.calls[0][0] as { template: SeedTemplate };
    const rulesOf = (name: string) =>
      payload.template.objects
        .find((o) => o.objectApiName === name)
        ?.fieldRules.map((r) => r.fieldApiName);
    expect(rulesOf('Account')).toEqual(['Name']);
    expect(rulesOf('Contact')).toEqual(['AccountId']);
    // A required one is still sent, so the run refuses it before writing.
    expect(rulesOf('Node__c')).toEqual(['Root__c']);
  });

  it('leaves out the optional lookup that would make two objects of the run wait on each other', () => {
    // A sandbox whose accounts carry a custom lookup to a contact refused every
    // run holding Account and Contact: "Circular dependency detected".
    const lookup = (fieldApiName: string, object: string) => ({
      fieldApiName,
      label: fieldApiName,
      type: 'reference',
      required: false,
      ruleType: 'reference' as const,
      config: { referenceObject: object },
    });
    const configs: ObjectFieldConfig[] = [
      {
        objectApiName: 'Account',
        objectLabel: 'Account',
        fields: [
          {
            fieldApiName: 'Name',
            label: 'Account Name',
            type: 'string',
            required: true,
            ruleType: 'faker',
            config: { fakerMethod: 'name' },
          },
          lookup('Key_Contact__c', 'Contact'),
        ],
      },
      {
        objectApiName: 'Contact',
        objectLabel: 'Contact',
        fields: [lookup('AccountId', 'Account')],
      },
    ];
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Account', 'Contact'],
        {},
        configs,
        ((key: string) => key) as unknown as TFunction,
      ),
    );

    act(() => {
      result.current.handleExecute();
    });

    const payload = bridge.mutate.mock.calls[0][0] as { template: SeedTemplate };
    const rulesOf = (name: string) =>
      payload.template.objects
        .find((o) => o.objectApiName === name)
        ?.fieldRules.map((r) => r.fieldApiName);
    expect(rulesOf('Account')).toEqual(['Name']);
    expect(rulesOf('Contact')).toEqual(['AccountId']);
  });

  describe('relations', () => {
    const CONTACT_CONFIGS: ObjectFieldConfig[] = [
      {
        objectApiName: 'Contact',
        objectLabel: 'Contact',
        fields: [
          {
            fieldApiName: 'LastName',
            label: 'Last Name',
            type: 'string',
            required: true,
            ruleType: 'faker',
            config: { fakerMethod: 'person.lastName' },
          },
          {
            fieldApiName: 'AccountId',
            label: 'Account ID',
            type: 'reference',
            required: false,
            ruleType: 'reference',
            config: { referenceObject: 'Account' },
          },
        ],
      },
    ];

    /** Three contacts for each of the five accounts the run creates, as the editor checked it. */
    const threePerAccount: CheckedRelation = {
      relation: {
        childObject: 'Contact',
        lookupField: 'AccountId',
        parentObject: 'Account',
        parents: { kind: 'generated' },
        distribution: { mode: 'perParent', count: 3 },
      },
      parents: 5,
      children: 15,
      problem: null,
    };

    /** The template sent for Account and Contact with the relations given. */
    function sentWith(relations: CheckedRelation[]): SeedTemplate {
      const { result } = renderHook(() =>
        useSeedExecution(
          'org-1',
          ['Account', 'Contact'],
          { Account: { count: 5, batchSize: 200 }, Contact: { count: 100, batchSize: 200 } },
          CONTACT_CONFIGS,
          ((key: string) => key) as unknown as TFunction,
          relations,
        ),
      );
      act(() => {
        result.current.handleExecute();
      });
      return (bridge.mutate.mock.calls[0][0] as { template: SeedTemplate }).template;
    }

    it('sends the relation, and the child count it plans in place of the one set on the first step', () => {
      const template = sentWith([threePerAccount]);

      expect(template.relations).toEqual([threePerAccount.relation]);
      expect(template.objects.find((o) => o.objectApiName === 'Contact')?.recordCount).toBe(15);
      expect(template.objects.find((o) => o.objectApiName === 'Account')?.recordCount).toBe(5);
    });

    it('leaves the lookup to the relation, not to a rule that would pick a parent at random', () => {
      const template = sentWith([threePerAccount]);

      const contact = template.objects.find((o) => o.objectApiName === 'Contact');
      expect(contact?.fieldRules.map((r) => r.fieldApiName)).toEqual(['LastName']);
    });

    it('sends no relation row that has a problem', () => {
      const template = sentWith([
        { relation: null, parents: 5, children: 0, problem: 'noChildren' },
      ]);

      expect(template).not.toHaveProperty('relations');
      expect(template.objects.find((o) => o.objectApiName === 'Contact')?.recordCount).toBe(100);
    });

    it('counts the progress of a child against what its relation plans', () => {
      const { result } = renderHook(() =>
        useSeedExecution(
          'org-1',
          ['Account', 'Contact'],
          { Account: { count: 5, batchSize: 200 } },
          CONTACT_CONFIGS,
          ((key: string) => key) as unknown as TFunction,
          [threePerAccount],
        ),
      );

      expect(result.current.objectProgress.map((p) => p.total)).toEqual([5, 15]);
    });
  });

  it('keeps the template the run was sent, for Save as template to store', () => {
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Case'],
        { Case: { count: 5, batchSize: 200 } },
        FIELD_CONFIGS,
        ((key: string) => key) as unknown as TFunction,
      ),
    );

    expect(result.current.lastTemplate).toBeNull();

    act(() => {
      result.current.handleExecute();
    });

    const payload = bridge.mutate.mock.calls[0][0] as { template: SeedTemplate };
    expect(result.current.lastTemplate).toEqual(payload.template);
  });

  it('gives an object the record types chosen, in place of the lookup the describe gave it', () => {
    const PERSON_TYPE = '012000000000001AAA';
    const accounts: ObjectFieldConfig[] = [
      {
        objectApiName: 'Account',
        objectLabel: 'Account',
        fields: [
          {
            fieldApiName: 'LastName',
            label: 'Last Name',
            type: 'string',
            required: false,
            ruleType: 'faker',
            config: { fakerMethod: 'lastName' },
          },
          {
            fieldApiName: 'RecordTypeId',
            label: 'Record Type ID',
            type: 'reference',
            required: true,
            ruleType: 'reference',
            config: { referenceObject: 'RecordType' },
          },
        ],
      },
    ];
    const { result } = renderHook(() =>
      useSeedExecution(
        'org-1',
        ['Account'],
        { Account: { count: 5, batchSize: 200 } },
        accounts,
        ((key: string) => key) as unknown as TFunction,
        [],
        { Account: [PERSON_TYPE] },
      ),
    );

    act(() => {
      result.current.handleExecute();
    });

    const payload = bridge.mutate.mock.calls[0][0] as { template: SeedTemplate };
    expect(payload.template.objects[0].fieldRules).toEqual([
      expect.objectContaining({ fieldApiName: 'LastName' }),
      {
        fieldApiName: 'RecordTypeId',
        fieldType: 'reference',
        ruleType: 'static',
        config: { staticValue: PERSON_TYPE },
      },
    ]);
  });

  it('sends an account the fields the Configure step listed for the kind of account chosen', () => {
    const PERSON_TYPE = '012000000000001AAA';
    const rule = (fieldApiName: string) => ({
      fieldApiName,
      label: fieldApiName,
      type: 'string',
      required: false,
      ruleType: 'faker' as const,
      config: { fakerMethod: 'lastName' },
    });
    const accounts: ObjectFieldConfig[] = [
      {
        objectApiName: 'Account',
        objectLabel: 'Account',
        fields: [rule('Name'), rule('LastName'), rule('PersonEmail')],
        recordTypes: [
          {
            recordTypeId: PERSON_TYPE,
            developerName: 'PersonAccount',
            label: 'Person Account',
            person: true,
            isDefault: false,
          },
        ],
      },
    ];
    const run = (choices: Record<string, string[]>) => {
      const { result } = renderHook(() =>
        useSeedExecution(
          'org-1',
          ['Account'],
          { Account: { count: 5, batchSize: 200 } },
          accounts,
          ((key: string) => key) as unknown as TFunction,
          [],
          choices,
        ),
      );
      act(() => {
        result.current.handleExecute();
      });
      const payload = bridge.mutate.mock.calls.at(-1)?.[0] as { template: SeedTemplate };
      return payload.template.objects[0].fieldRules.map((r) => r.fieldApiName);
    };

    expect(run({ Account: [PERSON_TYPE] })).toEqual(['LastName', 'PersonEmail', 'RecordTypeId']);
    expect(run({})).toEqual(['Name']);
  });
});

describe('useSeedExecution — a run refused for what its org has left', () => {
  /** The extension's fit of 100 accounts and 100 contacts to an org with room for 80 records. */
  const PROPOSAL: SeedFitProposal = {
    share: 0.4,
    budget: {
      budgetMB: 0.16,
      remainingMB: 1,
      maxMB: 5,
      share: 0.8,
      roundingMB: 0.5,
      limitedBy: 'storage',
      automationMB: 0,
    },
    objects: [
      { objectApiName: 'Account', before: 100, after: 40 },
      { objectApiName: 'Contact', before: 100, after: 40 },
    ],
    estimateMB: 0.15625,
  };
  const OBJECTS = ['Account', 'Contact'];
  const VOLUMES = {
    Account: { count: 100, batchSize: 200 },
    Contact: { count: 100, batchSize: 200 },
  };
  const t = ((key: string) => key) as unknown as TFunction;
  /** No fields described, no relation, no record type: held by reference, as the wizard's state is. */
  const FIELDS: ObjectFieldConfig[] = [];
  const RELATIONS: CheckedRelation[] = [];
  const CHOICES: Record<string, string[]> = {};

  beforeEach(() => {
    bridge.mutate.mockClear();
    bridge.loading = false;
    bridge.requestId = null;
  });

  /** The extension refusing the request `id` for its storage, with `fit`. */
  function refused(id: string, fit: unknown = PROPOSAL): void {
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'seed:error',
            id: `err-${id}`,
            correlationId: id,
            payload: { code: 'SEED_STORAGE_EXCEEDED', message: 'Too big.', fit },
          },
        }),
      );
    });
  }

  /** The wizard's hook, its inputs held by reference as the wizard holds them; refused once. */
  function refusedRun() {
    const hook = renderHook(
      ({ volumes }) =>
        useSeedExecution('org-1', OBJECTS, volumes, FIELDS, t, RELATIONS, CHOICES, 'fr_FR'),
      { initialProps: { volumes: VOLUMES } },
    );
    act(() => {
      hook.result.current.handleExecute();
    });
    bridge.requestId = 'run-1';
    hook.rerender({ volumes: VOLUMES });
    refused('run-1');
    return hook;
  }

  it('offers the counts its refusal carried, and sends nothing more until they are seeded', () => {
    const { result } = refusedRun();

    expect(result.current.fitProposal).toEqual(PROPOSAL);
    expect(result.current.fitApplied).toBeNull();
    // Nothing goes back to the org on its own: a person seeds the counts.
    expect(bridge.mutate).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.seedFitted();
    });

    expect(bridge.mutate).toHaveBeenCalledTimes(2);
    const first = bridge.mutate.mock.calls[0][0] as { template: SeedTemplate };
    const fitted = bridge.mutate.mock.calls[1][0] as {
      orgId: string;
      locale: string;
      template: SeedTemplate;
      fit: unknown;
    };
    expect(fitted).toMatchObject({ orgId: 'org-1', locale: 'fr_FR' });
    expect(fitted.template.objects.map((o) => [o.objectApiName, o.recordCount])).toEqual([
      ['Account', 40],
      ['Contact', 40],
    ]);
    // The refused run's template, its counts alone changed.
    expect(fitted.template.objects.map((o) => o.fieldRules)).toEqual(
      first.template.objects.map((o) => o.fieldRules),
    );
    expect(fitted.template.id).toBe(first.template.id);
    expect(fitted.fit).toEqual({ share: 0.4, before: 200 });
    expect(result.current.fitApplied).toMatchObject({ records: 80, fit: { before: 200 } });
    expect(result.current.lastTemplate).toEqual(fitted.template);
  });

  it('counts the progress of a fitted run against its fitted counts', () => {
    const { result, rerender } = refusedRun();
    act(() => {
      result.current.seedFitted();
    });
    bridge.loading = true;
    bridge.requestId = 'run-2';
    rerender({ volumes: VOLUMES });

    expect(result.current.objectProgress.map((o) => o.total)).toEqual([40, 40]);
  });

  it('drops the counts once the wizard changes what the refused run was built from', () => {
    // They were of a run the wizard would no longer send.
    const { result, rerender } = refusedRun();
    expect(result.current.fitProposal).not.toBeNull();

    rerender({ volumes: { ...VOLUMES, Account: { count: 60, batchSize: 200 } } });
    expect(result.current.fitProposal).toBeNull();
    act(() => {
      result.current.seedFitted();
    });
    expect(bridge.mutate).toHaveBeenCalledTimes(1);
  });

  it('says no fit for a run sent from the wizard after a fitted one', () => {
    const { result, rerender } = refusedRun();
    act(() => {
      result.current.seedFitted();
    });
    bridge.requestId = 'run-2';
    rerender({ volumes: VOLUMES });
    act(() => {
      result.current.handleExecute();
    });

    expect(bridge.mutate.mock.calls[2][0]).not.toHaveProperty('fit');
    expect(result.current.fitApplied).toBeNull();
  });

  it('seeds nothing from a refusal that cannot be fitted', () => {
    const hook = renderHook(() => useSeedExecution('org-1', OBJECTS, VOLUMES, FIELDS, t));
    act(() => {
      hook.result.current.handleExecute();
    });
    bridge.requestId = 'run-1';
    hook.rerender();
    refused('run-1', { ...PROPOSAL, cannotFit: 'the least it can be cut to takes 0.1 MB' });

    expect(hook.result.current.fitProposal?.cannotFit).toBeDefined();
    act(() => {
      hook.result.current.seedFitted();
    });
    expect(bridge.mutate).toHaveBeenCalledTimes(1);
  });
});
