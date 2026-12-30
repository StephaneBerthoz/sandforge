import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import i18n from '../../i18n';
import type { PiiInventoryObjectResult, PiiInventoryResult } from '@sandforge/shared';
import {
  CompliancePanel,
  classificationRefusals,
  holdsLabel,
  searchableObjects,
} from './CompliancePanel';

interface MutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  reset: ReturnType<typeof vi.fn>;
  requestId: string | null;
}

const idle = (): MutationState => ({
  mutate: vi.fn(),
  data: null,
  loading: false,
  error: null,
  reset: vi.fn(),
  requestId: null,
});

let inventory: MutationState;

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => (type === 'dataops:pii-inventory' ? inventory : idle()),
}));

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string) =>
    type === 'seed:describe-global'
      ? {
          data: {
            objects: [
              { apiName: 'Contact', label: 'Contact' },
              { apiName: 'Product2', label: 'Product' },
            ],
          },
          loading: false,
          error: null,
          refetch: vi.fn(),
        }
      : { data: { entries: [] }, loading: false, error: null, refetch: vi.fn() },
}));

vi.mock('../../hooks/useFileSave', () => ({
  useFileSave: () => ({ save: vi.fn(), saving: false }),
}));

const contact: PiiInventoryObjectResult = {
  status: 'scanned',
  objectApiName: 'Contact',
  label: 'Contact',
  sampled: 18,
  fields: [
    {
      fieldApiName: 'Email',
      label: 'Email',
      classification: 'PII',
      detectedBy: 'name',
      pattern: 'email',
      filled: 17,
      searchedFor: 'email',
    },
    {
      fieldApiName: 'Notes__c',
      label: 'Notes',
      classification: 'PII',
      detectedBy: 'content',
      pattern: 'email_content',
      filled: 12,
      matched: 3,
    },
    {
      fieldApiName: 'Fax',
      label: 'Fax',
      classification: 'PII',
      detectedBy: 'type',
      pattern: 'phone_type',
      filled: 0,
      searchedFor: 'phone',
    },
  ],
  nameField: { fieldApiName: 'Name', label: 'Full Name' },
};

const product: PiiInventoryObjectResult = {
  status: 'scanned',
  objectApiName: 'Product2',
  label: 'Product',
  sampled: 5,
  fields: [],
  nameField: null,
};

const answer = (objects: PiiInventoryObjectResult[]): PiiInventoryResult => ({
  orgId: 'org-1',
  scannedAt: '2026-09-23T10:00:00.000Z',
  sampleSize: 200,
  objects,
});

beforeEach(() => {
  inventory = idle();
});

describe('CompliancePanel', () => {
  it('reads the objects picked for personal data', () => {
    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    fireEvent.click(screen.getByTestId('compliance-object-option-Contact'));
    fireEvent.click(screen.getByTestId('inventory-run-btn'));

    expect(inventory.mutate).toHaveBeenCalledWith({ orgId: 'org-1', objects: ['Contact'] });
  });

  it('lists each field that holds personal data: what, found how, and what the sample says', () => {
    inventory.data = answer([contact, product]);

    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    const email = screen.getByTestId('inventory-field-Email');
    expect(email.textContent).toContain('an email address');
    expect(email.textContent).toContain('its name');
    expect(email.textContent).toContain('17 of 18 filled');
    const notes = screen.getByTestId('inventory-field-Notes__c');
    expect(notes.textContent).toContain('its values');
    expect(notes.textContent).toContain('Values sampled: 18, 3 look like one');
    // Named by the detector, empty on every record sampled: said so.
    expect(screen.getByTestId('inventory-field-Fax').textContent).toContain('Empty in the sample');
    expect(screen.getByTestId('inventory-name-field').textContent).toBe(
      "A request looks for a person's name in Full Name.",
    );
    expect(screen.getByTestId('inventory-object-Product2').textContent).toContain(
      'No field of this object holds personal data',
    );
  });

  it.each([
    ['company_name', 'a company’s name'],
    ['company_identifier', 'a company’s identifier (stock ticker, D-U-N-S)'],
    ['website', 'a website or a social profile'],
    ['free_text', 'a free text'],
  ])('says in words what a field the mode everything adds holds, %s', (pattern, said) => {
    const field = {
      ...(contact.status === 'scanned' ? contact.fields[0] : ({} as never)),
      fieldApiName: 'Added__c',
      pattern,
    };
    inventory.data = answer([{ ...contact, fields: [field] }]);

    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    expect(screen.getByTestId('inventory-field-Added__c').textContent).toContain(said);
  });

  it('lists a field the org classifies though the detector does not name it, and says both for one it names', () => {
    const classified: PiiInventoryObjectResult = {
      ...contact,
      fields: [
        {
          ...(contact.status === 'scanned' ? contact.fields[0] : ({} as never)),
          orgClassification: {
            complianceGroups: ['PII', 'GDPR'],
            sensitivityLevel: 'Restricted',
            classification: 'PII',
          },
        },
        {
          fieldApiName: 'Reference__c',
          label: 'Reference',
          classification: 'PII',
          detectedBy: 'classification',
          pattern: 'org_classification',
          filled: 4,
          orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
        },
      ],
    };
    inventory.data = { ...answer([classified]), classificationRequests: 1 };

    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    const reference = screen.getByTestId('inventory-field-Reference__c');
    expect(reference.textContent).toContain('data the org classifies as personal');
    expect(reference.textContent).toContain("the org's classification: GDPR");
    expect(reference.textContent).not.toContain('its name');
    const email = screen.getByTestId('inventory-field-Email');
    expect(email.textContent).toContain('its name');
    expect(screen.getByTestId('inventory-classified-Email').textContent).toBe(
      "the org's classification: PII, GDPR · Restricted",
    );
    expect(screen.getByTestId('inventory-classification-read').textContent).toContain(
      'in 1 Tooling request',
    );
    expect(screen.queryByTestId('inventory-classification-refused')).toBeNull();
  });

  it('says in one line that the org refused the classification, and lists what the detector names', () => {
    const refused = (objectApiName: string): PiiInventoryObjectResult => ({
      ...contact,
      objectApiName,
      classificationError: 'INSUFFICIENT_ACCESS: View Setup and Configuration is required',
    });
    inventory.data = {
      ...answer([refused('Contact'), refused('Lead')]),
      classificationRequests: 2,
    };

    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    const lines = screen.getAllByTestId('inventory-classification-refused');
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toContain('Contact, Lead');
    expect(lines[0].textContent).toContain('View Setup');
    // Nothing was read: no line says it was.
    expect(screen.queryByTestId('inventory-classification-read')).toBeNull();
    expect(screen.getAllByTestId('inventory-field-Email').length).toBeGreaterThan(0);
  });

  it('says under the emails that a rule on their fields masks the drafts alone', () => {
    inventory.data = answer([
      { ...contact, objectApiName: 'EmailMessage', label: 'Email', neverChanged: true },
    ]);

    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    const said = screen.getByTestId('inventory-never-changed').textContent;
    expect(said).toContain('a rule on these fields masks the drafts alone');
    expect(said).toContain('in the Emptying tab');
  });

  it('names apart the fields the org classifies that the connected user cannot see, and how to reach them', () => {
    inventory.data = {
      ...answer([
        {
          ...contact,
          hiddenClassified: [
            {
              fieldApiName: 'Secret__c',
              orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
            },
          ],
        },
      ]),
      classificationRequests: 1,
    };

    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    const hidden = screen.getByTestId('inventory-hidden-classified');
    expect(hidden.textContent).toContain(
      'Classified by the org, hidden from you: not read, not overwritten: Secret__c (GDPR).',
    );
    expect(hidden.textContent).toContain('Read and Edit access');
    expect(screen.queryByTestId('inventory-field-Secret__c')).toBeNull();
  });

  it('groups the refusals by what the org answered', () => {
    expect(
      classificationRefusals([
        { ...contact, classificationError: 'A' },
        { ...product, classificationError: 'A' },
        { status: 'failed', objectApiName: 'Nope__c', message: 'gone' },
      ]),
    ).toEqual([{ objects: ['Contact', 'Product2'], message: 'A' }]);
  });

  it('points a subject request at the objects the inventory found something to search in', () => {
    inventory.data = answer([contact, product]);

    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    expect(screen.getByTestId('dsr-objects').textContent).toBe('Looks in: Contact');
  });

  it('asks for an inventory before a request can search', () => {
    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    expect(screen.getByTestId('dsr-needs-inventory')).toBeDefined();
  });

  it('keeps an object the org refused, with what it said', () => {
    inventory.data = answer([
      {
        status: 'failed',
        objectApiName: 'Nope__c',
        message: 'INVALID_TYPE: sObject type is not supported.',
      },
    ]);

    render(<CompliancePanel orgId="org-1" orgName="dev1" />);

    expect(screen.getByTestId('inventory-object-Nope__c').textContent).toBe(
      'Could not read Nope__c: INVALID_TYPE: sObject type is not supported.',
    );
  });

  it('names what a pattern finds in the reader’s words, and the pattern itself when it knows none', () => {
    const t = i18n.getFixedT('en');
    expect(holdsLabel(t, 'mobile_phone')).toBe('a phone number');
    expect(holdsLabel(t, 'iban_content')).toBe('a card or bank account number');
    expect(holdsLabel(t, 'person_name')).toBe("a person's name");
    // What an erasure writes over by the words of a field's name alone, and unticks.
    expect(holdsLabel(t, 'national_id')).toBe('an identity number');
    expect(holdsLabel(t, 'bank_account')).toBe('a card or bank account number');
    expect(holdsLabel(t, 'personal_checkbox')).toBe('what a checkbox says of a person');
    expect(holdsLabel(t, 'something_new')).toBe('something_new');
  });

  it('searches only objects with something to search in', () => {
    expect(searchableObjects([contact, product])).toEqual(['Contact']);
  });

  it('builds a masking template from the fields found, a rule for each the extension proposed one for', () => {
    const onBuildTemplate = vi.fn();
    const proposed: PiiInventoryObjectResult = {
      ...contact,
      fields: contact.fields.map((field) =>
        field.fieldApiName === 'Email' ? { ...field, suggestedRule: { ruleType: 'fake' } } : field,
      ),
    };
    inventory.data = answer([proposed, product]);
    render(<CompliancePanel orgId="org-1" orgName="dev1" onBuildTemplate={onBuildTemplate} />);

    fireEvent.click(screen.getByTestId('inventory-build-template'));

    expect(onBuildTemplate).toHaveBeenCalledWith({
      from: 'inventory',
      rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake' }],
      objects: ['Contact', 'Product2'],
      unruled: ['Contact.Notes__c', 'Contact.Fax'],
      unread: [],
    });
  });

  it('offers no template where no field found takes a rule', () => {
    inventory.data = answer([contact, product]);
    render(<CompliancePanel orgId="org-1" orgName="dev1" onBuildTemplate={vi.fn()} />);
    expect(screen.queryByTestId('inventory-build-template')).toBeNull();
  });
});
