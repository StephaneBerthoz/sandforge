import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { PersonaMsg } from '@sandforge/shared';
import { resolveFakerMethod } from '@sandforge/shared';

import { useSeedWizardStore } from '../../stores/useSeedWizardStore';
import { useSeedFieldRules } from './useSeedFieldRules';

/** Same shapes as the built-in "Assureur français" persona. */
const ASSUREUR_FR: PersonaMsg = {
  id: 'assureur-fr',
  name: 'Assureur français',
  description: "Compagnie d'assurance française",
  industry: 'Insurance',
  locale: 'fr-FR',
  dataPatterns: {
    FirstName: {
      fieldType: 'string',
      generator: 'faker',
      params: { method: 'person.firstName', locale: 'fr' },
      examples: ['Jean'],
    },
    Premium__c: {
      fieldType: 'currency',
      generator: 'range',
      params: { min: 200, max: 5000, currency: 'EUR' },
      examples: ['450.00'],
    },
    Contract_Type__c: {
      fieldType: 'picklist',
      generator: 'random_pick',
      params: { values: ['Auto', 'Habitation', 'Santé'] },
      examples: ['Auto'],
    },
  },
};

function describedField(fieldApiName: string, type: string): Record<string, unknown> {
  return {
    fieldApiName,
    label: fieldApiName,
    type,
    required: false,
    picklistValues: [],
    referenceTo: [],
    length: 0,
  };
}

const CONTRACT_DESCRIBE = {
  objectApiName: 'Contract__c',
  objectLabel: 'Contract',
  fields: [
    describedField('Premium__c', 'currency'),
    describedField('Contract_Type__c', 'picklist'),
    describedField('Notes__c', 'textarea'),
  ],
};

/* ------------------------------------------------------------------ */
/* Mock bridge hooks                                                   */
/* ------------------------------------------------------------------ */
const bridge = vi.hoisted(() => ({
  mutate: vi.fn(),
  /* describe-object response replayed by the hook's mapping effect */
  data: null as unknown,
  /* why the last describe failed, as the mutation reports it */
  error: null as string | null,
  /* whether a describe is on its way, as the mutation reports it */
  loading: false,
  reset: vi.fn(),
}));

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: () => ({
    mutate: bridge.mutate,
    data: bridge.data,
    loading: bridge.loading,
    error: bridge.error,
    reset: bridge.reset,
  }),
}));

/** The objects the hook asked the extension to describe, in order. */
function describedAsked(): string[] {
  return bridge.mutate.mock.calls.map(
    (call) => (call[0] as { objectApiName: string }).objectApiName,
  );
}

describe('useSeedFieldRules', () => {
  beforeEach(() => {
    bridge.mutate.mockReset();
    bridge.reset.mockClear();
    bridge.data = null;
    bridge.error = null;
    bridge.loading = false;
    useSeedWizardStore.getState().resetSeedWizard();
  });

  /** The describe the mutation answers, as `object` with one text field. */
  function describeOf(objectApiName: string): Record<string, unknown> {
    return {
      objectApiName,
      objectLabel: objectApiName,
      fields: [describedField('Name', 'string')],
    };
  }

  it('describes the selected objects on the execute step too, which a small run reaches directly', () => {
    // Below five objects the wizard goes from the selection to the execute
    // step, and a describe asked for on the configure step alone never came.
    const { rerender } = renderHook(() => useSeedFieldRules('org-1', ['Account', 'Contact'], 2));
    expect(describedAsked()).toEqual(['Account']);

    bridge.data = describeOf('Account');
    rerender();

    expect(describedAsked()).toEqual(['Account', 'Contact']);
  });

  it('asks for each object once, the next one when the last one has answered', () => {
    // The mutation hears the answer to its last request only. Asking for every
    // missing object at once heard one answer per round and asked for all the
    // others again each time: fifteen describes for five objects.
    const objects = ['Account', 'Contact', 'Opportunity', 'Case', 'Lead'];
    // As the mutation does: a request clears the last answer and is on its way.
    bridge.mutate.mockImplementation(() => {
      bridge.loading = true;
      bridge.data = null;
    });
    const { rerender } = renderHook(() => useSeedFieldRules('org-1', objects, 2));

    for (const [index, objectApiName] of objects.entries()) {
      expect(describedAsked()).toEqual(objects.slice(0, index + 1));
      rerender();
      expect(bridge.mutate).toHaveBeenCalledTimes(index + 1);
      bridge.loading = false;
      bridge.data = describeOf(objectApiName);
      rerender();
    }

    expect(describedAsked()).toEqual(objects);
  });

  it('asks for no describe while the objects are still being picked', () => {
    renderHook(() => useSeedFieldRules('org-1', ['Account'], 0));

    expect(bridge.mutate).not.toHaveBeenCalled();
  });

  it('is ready once every selected object is described, and not before', () => {
    bridge.data = CONTRACT_DESCRIBE;
    const { result, rerender } = renderHook(() =>
      useSeedFieldRules('org-1', ['Contract__c', 'Contact'], 2),
    );
    expect(result.current.fieldsReady).toBe(false);

    bridge.data = {
      objectApiName: 'Contact',
      objectLabel: 'Contact',
      fields: [describedField('LastName', 'string')],
    };
    rerender();

    expect(result.current.fieldsReady).toBe(true);
  });

  it('draws a number within what the org says the field holds, and leaves a coordinate blank', () => {
    // A wizard run with the default rules had every account of a real sandbox
    // refused, on a two-digit score at 518 and on a billing latitude at 966.
    bridge.data = {
      objectApiName: 'Account',
      objectLabel: 'Account',
      fields: [
        { ...describedField('Score__c', 'double'), integerDigits: 2 },
        { ...describedField('BillingLatitude', 'double'), integerDigits: 3 },
      ],
    };
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Account'], 2));

    const [score, latitude] = result.current.fieldConfigs[0].fields;
    expect(score).toMatchObject({
      ruleType: 'faker',
      config: { fakerMethod: 'integer', maxValue: 99 },
    });
    expect(latitude).toMatchObject({ ruleType: 'static', config: {} });
  });

  it('draws a number within what the field holds again once its rule is back on Faker', () => {
    bridge.data = {
      objectApiName: 'Event',
      objectLabel: 'Event',
      fields: [
        { ...describedField('Score__c', 'double'), integerDigits: 2 },
        { ...describedField('Rank__c', 'int'), integerDigits: 3, unique: true },
        { ...describedField('DurationInMinutes', 'int'), integerDigits: 8, objectApiName: 'Event' },
      ],
    };
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Event'], 2));
    const described = result.current.fieldConfigs[0].fields.map(({ config }) => config);
    expect(described).toEqual([
      { fakerMethod: 'integer', maxValue: 99 },
      { fakerMethod: 'uniqueNumber', maxValue: 999 },
      { fakerMethod: 'integer', minValue: 30, maxValue: 90 },
    ]);

    act(() => {
      for (const field of ['Score__c', 'Rank__c', 'DurationInMinutes']) {
        result.current.handleChangeFieldRule('Event', field, 'static');
        result.current.handleChangeFieldRule('Event', field, 'faker');
      }
    });

    expect(result.current.fieldConfigs[0].fields.map(({ config }) => config)).toEqual(described);
  });

  it('gives the reason a describe failed while an object waits, and asks again on retry', () => {
    const { result, rerender } = renderHook(() => useSeedFieldRules('org-1', ['Account'], 2));
    expect(describedAsked()).toEqual(['Account']);
    bridge.error = 'INVALID_SESSION_ID';
    rerender();
    expect(result.current.fieldsError).toBe('INVALID_SESSION_ID');
    bridge.mutate.mockClear();

    act(() => {
      result.current.retryFieldDescribes();
    });
    // The retry clears the failure the mutation holds.
    expect(bridge.reset).toHaveBeenCalled();
    bridge.error = null;
    rerender();

    expect(describedAsked()).toEqual(['Account']);
  });

  it('counts the fields a persona configures even when another update is still pending', () => {
    bridge.data = CONTRACT_DESCRIBE;
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Contract__c'], 1));

    /* The wizard applies a persona from an effect that runs right after a
       fieldConfigs update, which is when React defers the state updater. */
    let count = 0;
    act(() => {
      result.current.handleChangeFieldConfig('Contract__c', 'Notes__c', 'staticValue', 'x');
      count = result.current.applyPersona(ASSUREUR_FR);
    });

    expect(count).toBe(2);
    // The notes keep their own rule: an optional text field starts blank.
    expect(result.current.fieldConfigs[0].fields.map((f) => f.ruleType)).toEqual([
      'random',
      'picklist_random',
      'static',
    ]);
  });

  it('applies the selected persona to an object described after the persona was applied', () => {
    useSeedWizardStore.getState().setSelectedPersona(ASSUREUR_FR);
    bridge.data = CONTRACT_DESCRIBE;
    const { result, rerender } = renderHook(() =>
      useSeedFieldRules('org-1', ['Contract__c', 'Contact'], 1),
    );
    act(() => {
      result.current.applyPersona(ASSUREUR_FR);
    });

    bridge.data = {
      objectApiName: 'Contact',
      objectLabel: 'Contact',
      fields: [describedField('FirstName', 'string'), describedField('Email', 'email')],
    };
    rerender();

    const contact = result.current.fieldConfigs.find((c) => c.objectApiName === 'Contact');
    expect(contact?.fields[0]).toMatchObject({
      ruleType: 'faker',
      config: { fakerMethod: 'firstName', fakerLocale: 'fr' },
    });
    expect(contact?.fields[1]).toMatchObject({
      ruleType: 'faker',
      config: { fakerMethod: 'email' },
    });
  });

  it('leaves the default rule on a field whose type a persona AI pattern cannot fill', () => {
    const persona: PersonaMsg = {
      ...ASSUREUR_FR,
      dataPatterns: {
        Premium__c: {
          fieldType: 'string',
          generator: 'ai_generate',
          params: { prompt: 'Premium' },
          examples: [],
        },
        Notes__c: {
          fieldType: 'textarea',
          generator: 'ai_generate',
          params: { prompt: 'Claim notes' },
          examples: [],
        },
      },
    };
    bridge.data = CONTRACT_DESCRIBE;
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Contract__c'], 1));

    let count = 0;
    act(() => {
      count = result.current.applyPersona(persona);
    });

    expect(count).toBe(1);
    const [premium, , notes] = result.current.fieldConfigs[0].fields;
    expect(premium).toMatchObject({ ruleType: 'faker', config: { fakerMethod: 'integer' } });
    expect(notes).toMatchObject({ ruleType: 'ai_generate', config: { aiPrompt: 'Claim notes' } });
  });

  it('gives each described field a rule the run accepts, with a faker method it generates', () => {
    bridge.data = {
      objectApiName: 'Contact',
      objectLabel: 'Contact',
      fields: [
        // The describe names the object, which makes Title a job title.
        { ...describedField('Title', 'string'), length: 80, objectApiName: 'Contact' },
        describedField('Email', 'email'),
        describedField('Phone', 'phone'),
        describedField('Birthdate', 'date'),
        describedField('Score__c', 'double'),
        describedField('Active__c', 'boolean'),
      ],
    };
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Contact'], 1));

    const [title, email, phone, birthdate, score, active] = result.current.fieldConfigs[0].fields;
    for (const f of [title, email, phone, birthdate, score]) {
      expect(f.ruleType).toBe('faker');
      expect(resolveFakerMethod(String(f.config['fakerMethod']))).toBeDefined();
    }
    expect(title.config['maxLength']).toBe(80);
    expect(active.ruleType).not.toBe('faker');
  });

  it('keeps the field length when a persona or a rule change replaces the config', () => {
    bridge.data = {
      objectApiName: 'Case',
      objectLabel: 'Case',
      fields: [{ ...describedField('Subject', 'string'), length: 80 }],
    };
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Case'], 1));

    act(() => {
      result.current.applyPersona({
        ...ASSUREUR_FR,
        dataPatterns: {
          Subject: {
            fieldType: 'string',
            generator: 'ai_generate',
            params: { prompt: 'Claim subject' },
            examples: [],
          },
        },
      });
    });
    expect(result.current.fieldConfigs[0].fields[0].config).toEqual({
      aiPrompt: 'Claim subject',
      maxLength: 80,
    });

    act(() => {
      result.current.handleChangeFieldRule('Case', 'Subject', 'faker');
    });
    // A case's subject is one a customer would write: the lorem sentence
    // said nothing anyone could triage.
    expect(result.current.fieldConfigs[0].fields[0].config).toEqual({
      fakerMethod: 'caseSubject',
      maxLength: 80,
    });
  });

  it("gives a contact's own name field a person's name when its rule comes back to faker", () => {
    bridge.data = {
      objectApiName: 'Contact',
      objectLabel: 'Contact',
      fields: [describedField('Preferred_Name__c', 'string')],
    };
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Contact'], 1));

    act(() => {
      result.current.handleChangeFieldRule('Contact', 'Preferred_Name__c', 'static');
    });
    act(() => {
      result.current.handleChangeFieldRule('Contact', 'Preferred_Name__c', 'faker');
    });

    expect(result.current.fieldConfigs[0].fields[0].config).toMatchObject({ fakerMethod: 'name' });
  });

  it('restores the described picklist values when the rule comes back to a random pick', () => {
    bridge.data = {
      objectApiName: 'Contract__c',
      objectLabel: 'Contract',
      fields: [
        { ...describedField('Contract_Type__c', 'picklist'), picklistValues: ['Auto', 'Sante'] },
      ],
    };
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Contract__c'], 1));

    act(() => {
      result.current.handleChangeFieldRule('Contract__c', 'Contract_Type__c', 'static');
    });
    act(() => {
      result.current.handleChangeFieldRule('Contract__c', 'Contract_Type__c', 'picklist_random');
    });

    expect(result.current.fieldConfigs[0].fields[0].config).toEqual({
      picklistValues: ['Auto', 'Sante'],
    });
  });

  it('gives a lookup the object it points at when its rule comes back to a reference', () => {
    bridge.data = {
      objectApiName: 'Contact',
      objectLabel: 'Contact',
      fields: [{ ...describedField('AccountId', 'reference'), referenceTo: ['Account'] }],
    };
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Contact'], 1));
    const described = result.current.fieldConfigs[0].fields[0].config['referenceObject'];

    act(() => {
      result.current.handleChangeFieldRule('Contact', 'AccountId', 'static');
    });
    act(() => {
      result.current.handleChangeFieldRule('Contact', 'AccountId', 'reference');
    });

    expect(result.current.fieldConfigs[0].fields[0].config).toMatchObject({
      referenceObject: 'Account',
    });
    expect(described).toBe('Account');
  });

  it('gives a field the org holds unique values that never repeat, whichever way its rule comes', () => {
    bridge.data = {
      objectApiName: 'Invoice__c',
      objectLabel: 'Invoice',
      fields: [
        { ...describedField('Number__c', 'string'), required: true, length: 20, unique: true },
      ],
    };
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Invoice__c'], 1));
    const expected = { fakerMethod: 'uniqueText', maxLength: 20 };
    expect(result.current.fieldConfigs[0].fields[0].config).toEqual(expected);

    for (const rule of ['static', 'faker'] as const) {
      act(() => {
        result.current.handleChangeFieldRule('Invoice__c', 'Number__c', rule);
      });
    }
    expect(result.current.fieldConfigs[0].fields[0].config).toEqual(expected);
  });

  it('keeps every object a lookup points at, whatever rule the field is given', () => {
    // A relation fills the lookup from one of these; the rule keeps only the first.
    bridge.data = {
      objectApiName: 'Task',
      objectLabel: 'Task',
      fields: [{ ...describedField('WhoId', 'reference'), referenceTo: ['Contact', 'Lead'] }],
    };
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Task'], 1));

    act(() => {
      result.current.handleChangeFieldRule('Task', 'WhoId', 'static');
    });

    expect(result.current.fieldConfigs[0].fields[0].referenceTo).toEqual(['Contact', 'Lead']);
  });

  it('marks the fields whose rule or value the user changed, which Set by me lists, and no other', () => {
    bridge.data = CONTRACT_DESCRIBE;
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Contract__c'], 1));
    const setByUser = (): string[] =>
      result.current.fieldConfigs[0].fields
        .filter((field) => field.setByUser === true)
        .map((field) => field.fieldApiName);
    // What the describe gave is what the step opened on.
    expect(setByUser()).toEqual([]);

    act(() => {
      result.current.handleChangeFieldRule('Contract__c', 'Notes__c', 'static');
    });
    act(() => {
      result.current.handleChangeFieldConfig('Contract__c', 'Premium__c', 'staticValue', '300');
    });
    expect(setByUser()).toEqual(['Premium__c', 'Notes__c']);

    // A persona's pattern replaces the user's rule: the field is the persona's.
    act(() => {
      result.current.applyPersona(ASSUREUR_FR);
    });
    expect(setByUser()).toEqual(['Notes__c']);
  });

  it('should initialize with empty field configs', () => {
    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Account'], 0));

    expect(result.current.fieldConfigs).toEqual([]);
  });

  it('should expose handleChangeFieldRule that updates rule type and resets config', () => {
    const { result } = renderHook(() => useSeedFieldRules('org-1', [], 0));

    /* Manually seed a field config to test the handler */
    act(() => {
      /* We simulate by directly calling the hook with initial state — since
         describe mutation is mocked to return null, we test the handlers
         by first verifying the function exists and is callable. */
      result.current.handleChangeFieldRule('Account', 'Name', 'faker');
    });

    /* Should not throw — the handler works on an empty array gracefully */
    expect(result.current.fieldConfigs).toEqual([]);
  });

  it('should expose handleChangeFieldConfig that updates field config params', () => {
    const { result } = renderHook(() => useSeedFieldRules('org-1', [], 0));

    act(() => {
      result.current.handleChangeFieldConfig('Account', 'Name', 'pattern', '###');
    });

    /* Should not throw — operates on empty array gracefully */
    expect(result.current.fieldConfigs).toEqual([]);
  });

  it('should return stable callback references', () => {
    const { result, rerender } = renderHook(() => useSeedFieldRules('org-1', [], 0));

    const firstRuleRef = result.current.handleChangeFieldRule;
    const firstConfigRef = result.current.handleChangeFieldConfig;

    rerender();

    expect(result.current.handleChangeFieldRule).toBe(firstRuleRef);
    expect(result.current.handleChangeFieldConfig).toBe(firstConfigRef);
  });

  it('should expose applyPersona that returns 0 on empty configs', () => {
    const { result } = renderHook(() => useSeedFieldRules('org-1', [], 0));

    const persona: PersonaMsg = {
      id: 'test-persona',
      name: 'Test',
      description: 'Test persona',
      industry: 'tech',
      locale: 'en_US',
      dataPatterns: {
        Name: {
          fieldType: 'string',
          generator: 'faker',
          params: { method: 'company.name' },
          examples: ['Acme'],
        },
      },
    };

    let count = 0;
    act(() => {
      count = result.current.applyPersona(persona);
    });

    expect(count).toBe(0);
  });

  it('should carry a persona ai_generate instruction to the aiPrompt config key', () => {
    bridge.data = {
      objectApiName: 'Product_Review__c',
      objectLabel: 'Product Review',
      fields: [
        {
          fieldApiName: 'Review_Text__c',
          label: 'Review Text',
          type: 'textarea',
          required: false,
          picklistValues: [],
          referenceTo: [],
          length: 32768,
        },
      ],
    };

    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Product_Review__c'], 1));

    /* Same pattern shape as the built-in "E-commerce B2C" persona: the
       instruction sits under the persona-side `prompt` param. */
    const persona: PersonaMsg = {
      id: 'ecommerce-b2c',
      name: 'E-commerce B2C',
      description: 'Online retail with products, orders, customers, and reviews.',
      industry: 'Retail',
      locale: 'en-US',
      dataPatterns: {
        Review_Text__c: {
          fieldType: 'textarea',
          generator: 'ai_generate',
          params: { prompt: 'Product review, 1-3 sentences, realistic tone' },
          examples: ['Great product, fast shipping!'],
        },
      },
    };

    act(() => {
      result.current.applyPersona(persona);
    });

    const field = result.current.fieldConfigs[0].fields[0];
    expect(field.ruleType).toBe('ai_generate');
    /* Only `config.aiPrompt` is forwarded to the model (AIDataGenerator.buildPrompt)
       and it is the only prompt key the seed contract carries (FieldRuleConfig). */
    expect(field.config['aiPrompt']).toBe('Product review, 1-3 sentences, realistic tone');
  });

  it('should write persona bounds and picklists under the keys the seed contract reads', () => {
    bridge.data = {
      objectApiName: 'Contract__c',
      objectLabel: 'Contract',
      fields: [
        {
          fieldApiName: 'Premium__c',
          label: 'Premium',
          type: 'currency',
          required: false,
          picklistValues: [],
          referenceTo: [],
          length: 0,
        },
        {
          fieldApiName: 'Contract_Type__c',
          label: 'Contract Type',
          type: 'picklist',
          required: false,
          picklistValues: [],
          referenceTo: [],
          length: 0,
        },
      ],
    };

    const { result } = renderHook(() => useSeedFieldRules('org-1', ['Contract__c'], 1));

    /* Same pattern shapes as the built-in "Assureur français" persona. */
    const persona: PersonaMsg = {
      id: 'assureur-fr',
      name: 'Assureur français',
      description: "Compagnie d'assurance française",
      industry: 'Insurance',
      locale: 'fr-FR',
      dataPatterns: {
        Premium__c: {
          fieldType: 'currency',
          generator: 'range',
          params: { min: 200, max: 5000, currency: 'EUR' },
          examples: ['450.00'],
        },
        Contract_Type__c: {
          fieldType: 'picklist',
          generator: 'random_pick',
          params: { values: ['Auto', 'Habitation', 'Santé'] },
          examples: ['Auto'],
        },
      },
    };

    act(() => {
      result.current.applyPersona(persona);
    });

    const [premium, contractType] = result.current.fieldConfigs[0].fields;
    expect(premium.ruleType).toBe('random');
    expect(premium.config).toEqual({ minValue: 200, maxValue: 5000 });
    expect(contractType.ruleType).toBe('picklist_random');
    expect(contractType.config).toEqual({ picklistValues: ['Auto', 'Habitation', 'Santé'] });
  });
});
