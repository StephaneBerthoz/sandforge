import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import type { PiiInventoryResult } from '@sandforge/shared';
import { DraftNotes, TemplateFromOrg, draftFromInventory } from './TemplateFromOrg';

interface MutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  reset: ReturnType<typeof vi.fn>;
  requestId: string | null;
}

const idle = (): MutationState => ({
  mutate: vi.fn(),
  data: null,
  loading: false,
  error: null,
  errorCode: null,
  reset: vi.fn(),
  requestId: null,
});

let inventory: MutationState;

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => (type === 'dataops:pii-inventory' ? inventory : idle()),
}));

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: () => ({
    data: {
      objects: [
        { apiName: 'Contact', label: 'Contact' },
        { apiName: 'Lead', label: 'Lead' },
        { apiName: 'User', label: 'User' },
        { apiName: 'Organization', label: 'Company' },
      ],
    },
    loading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

/** An inventory of Contact, a field without a rule among its fields, and Lead refused. */
const RESULT: PiiInventoryResult = {
  orgId: 'org-1',
  scannedAt: '2026-12-02T10:00:00.000Z',
  sampleSize: 200,
  objects: [
    {
      status: 'scanned',
      objectApiName: 'Contact',
      label: 'Contact',
      sampled: 12,
      nameField: null,
      fields: [
        {
          fieldApiName: 'Email',
          label: 'Email',
          classification: 'PII',
          detectedBy: 'type',
          pattern: 'email_type',
          filled: 10,
          suggestedRule: { ruleType: 'fake' },
        },
        {
          fieldApiName: 'Birthdate',
          label: 'Birthdate',
          classification: 'PII',
          detectedBy: 'name',
          pattern: 'birthdate',
          filled: 4,
          suggestedRule: { ruleType: 'nullify' },
        },
        {
          fieldApiName: 'Email_Copy__c',
          label: 'Email copy',
          classification: 'PII',
          detectedBy: 'type',
          pattern: 'email_type',
          filled: 0,
        },
      ],
    },
    { status: 'failed', objectApiName: 'Lead', message: 'Refused.' },
  ],
};

beforeEach(() => {
  inventory = idle();
});

describe('draftFromInventory', () => {
  it('gives a rule to each field found, names those given none, and the objects read and not', () => {
    expect(draftFromInventory(RESULT)).toEqual({
      from: 'inventory',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'Contact.Birthdate', ruleType: 'nullify' },
      ],
      objects: ['Contact'],
      unruled: ['Contact.Email_Copy__c'],
      unread: ['Lead'],
    });
  });
});

describe('DraftNotes', () => {
  it('says where the rules come from and the fields given none', () => {
    render(<DraftNotes draft={draftFromInventory(RESULT)} />);
    expect(screen.getByTestId('template-draft-notes').textContent).toContain(
      'One rule per personal field the inventory found on Contact',
    );
    expect(screen.getByTestId('template-draft-unruled').textContent).toBe(
      'No rule for Contact.Email_Copy__c: a run cannot write them.',
    );
    expect(screen.getByTestId('template-draft-unread').textContent).toBe('Not read: Lead.');
  });

  it('says the classified fields hidden from the user that it gives no rule', () => {
    render(
      <DraftNotes draft={{ ...draftFromInventory(RESULT), hidden: ['Contact.Hidden_Ref__c'] }} />,
    );
    expect(screen.getByTestId('template-draft-hidden').textContent).toBe(
      'Not added, classified by the org and hidden from you: Contact.Hidden_Ref__c. A rule ' +
        'cannot mask them until you can read and edit them.',
    );
  });

  it('names the hidden classified fields an inventory found among what it gives no rule', () => {
    const contact = RESULT.objects[0];
    if (contact?.status !== 'scanned') throw new Error('the fixture reads Contact');
    const draft = draftFromInventory({
      ...RESULT,
      objects: [
        {
          ...contact,
          hiddenClassified: [
            {
              fieldApiName: 'Hidden_Ref__c',
              orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
            },
          ],
        },
      ],
    });
    expect(draft.hidden).toEqual(['Contact.Hidden_Ref__c']);
    expect(draft.rules.map((rule) => rule.fieldPattern)).not.toContain('Contact.Hidden_Ref__c');
  });

  it('says first that an inventory read without a classification is not whole', () => {
    const [contact, ...others] = RESULT.objects;
    const draft = draftFromInventory({
      ...RESULT,
      objects: [
        { ...contact, classificationError: 'insufficient access' } as typeof contact,
        ...others,
      ],
    });
    expect(draft.notWhole).toEqual([{ objects: ['Contact'], message: 'insufficient access' }]);

    render(<DraftNotes draft={draft} />);
    const line = screen.getByTestId('template-draft-not-whole');
    expect(line.textContent).toContain('This list is not whole for Contact:');
    expect(screen.getByTestId('template-draft-notes').firstElementChild).toBe(line);
  });

  it('says a copy of a template, its name and how many rules it holds', () => {
    render(
      <DraftNotes
        draft={{
          from: 'copy',
          templateName: 'GDPR Standard',
          rules: [
            { fieldPattern: 'Contact.Email', ruleType: 'fake' },
            { fieldPattern: 'Contact.Birthdate', ruleType: 'nullify' },
          ],
          objects: ['Contact'],
          unruled: [],
          unread: [],
        }}
      />,
    );
    expect(screen.getByTestId('template-draft-notes').textContent).toContain(
      'A copy of GDPR Standard, rules: 2',
    );
    expect(screen.queryByTestId('template-draft-unruled')).toBeNull();
  });
});

describe('TemplateFromOrg', () => {
  it('reads the objects picked, and nothing before one is', () => {
    render(<TemplateFromOrg orgId="org-1" onDraft={vi.fn()} onCancel={vi.fn()} />);

    expect((screen.getByTestId('template-from-org-run') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('template-from-org-object-option-Contact'));
    fireEvent.click(screen.getByTestId('template-from-org-run'));

    expect(inventory.mutate).toHaveBeenCalledWith({ orgId: 'org-1', objects: ['Contact'] });
  });

  it('offers neither the users nor what sets up the org, and says why', () => {
    render(<TemplateFromOrg orgId="org-1" onDraft={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByTestId('template-from-org-object-option-Lead')).toBeTruthy();
    expect(screen.queryByTestId('template-from-org-object-option-User')).toBeNull();
    expect(screen.queryByTestId('template-from-org-object-option-Organization')).toBeNull();
    expect(screen.getByTestId('template-from-org-not-listed').textContent).toContain(
      'no masking writes them',
    );
  });

  it('hands the draft over once, as the inventory answers', () => {
    const onDraft = vi.fn();
    const { rerender } = render(
      <TemplateFromOrg orgId="org-1" onDraft={onDraft} onCancel={vi.fn()} />,
    );
    inventory = { ...inventory, data: RESULT };
    rerender(<TemplateFromOrg orgId="org-1" onDraft={onDraft} onCancel={vi.fn()} />);
    rerender(<TemplateFromOrg orgId="org-1" onDraft={onDraft} onCancel={vi.fn()} />);

    expect(onDraft).toHaveBeenCalledTimes(1);
    expect(onDraft.mock.calls[0]?.[0]).toMatchObject({ from: 'inventory', objects: ['Contact'] });
  });

  it('says an inventory that found no field to give a rule, and opens nothing', () => {
    const onDraft = vi.fn();
    inventory = {
      ...inventory,
      data: { ...RESULT, objects: [{ ...RESULT.objects[0]!, fields: [] }] },
    };
    render(<TemplateFromOrg orgId="org-1" onDraft={onDraft} onCancel={vi.fn()} />);

    expect(onDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId('template-from-org-none').textContent).toContain('Contact');
  });

  it('says of an inventory that found nothing that it is not whole, where it is not', () => {
    const [contact] = RESULT.objects;
    inventory.data = {
      ...RESULT,
      objects: [{ ...contact, fields: [], classificationError: 'insufficient access' }],
    };
    render(<TemplateFromOrg orgId="org-1" onDraft={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId('template-from-org-not-whole').textContent).toContain(
      'This list is not whole for Contact:',
    );
    expect(screen.getByTestId('template-from-org-none')).toBeDefined();
  });

  it('says why the inventory was refused', () => {
    inventory = { ...inventory, error: 'No View Setup permission.' };
    render(<TemplateFromOrg orgId="org-1" onDraft={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId('template-from-org-error').textContent).toContain(
      'No View Setup permission.',
    );
  });
});
