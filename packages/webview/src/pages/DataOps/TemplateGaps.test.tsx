import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import type { ListedAnonymizationTemplate, MaskingTemplateGaps } from '@sandforge/shared';
import { TemplateGaps } from './TemplateGaps';

interface MutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  reset: ReturnType<typeof vi.fn>;
  requestId: string | null;
}

let gaps: MutationState;

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: () => gaps,
}));

const GDPR: ListedAnonymizationTemplate = {
  id: 'tpl-gdpr-standard',
  name: 'GDPR Standard',
  description: '',
  complianceFramework: 'gdpr',
  rules: [
    { fieldPattern: 'Contact.Email', ruleType: 'fake', description: 'Fake email.' },
    {
      fieldPattern: 'Contact.Phone',
      ruleType: 'mask',
      description: 'Mask.',
      config: { maskKeepLast: 4 },
    },
  ],
};

/** What the host answers for GDPR Standard: Contact leaves two fields, Lead none, Case unread. */
const ANSWER: MaskingTemplateGaps = {
  orgId: 'org-1',
  templateId: 'tpl-gdpr-standard',
  scannedAt: '2026-12-02T10:00:00.000Z',
  sampleSize: 200,
  requests: 6,
  notRead: ['Object10__c'],
  proposed: [{ fieldPattern: 'Contact.MobilePhone', ruleType: 'fake' }],
  objects: [
    {
      status: 'scanned',
      objectApiName: 'Contact',
      label: 'Contact',
      sampled: 12,
      personal: 9,
      uncovered: [
        {
          fieldApiName: 'MobilePhone',
          label: 'Mobile',
          classification: 'PII',
          detectedBy: 'type',
          pattern: 'phone_type',
          filled: 4,
          suggestedRule: { ruleType: 'fake' },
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
    {
      status: 'scanned',
      objectApiName: 'Lead',
      label: 'Lead',
      sampled: 3,
      personal: 4,
      uncovered: [],
    },
    { status: 'failed', objectApiName: 'Case', message: 'Refused.' },
  ],
};

beforeEach(() => {
  gaps = {
    mutate: vi.fn(),
    data: null,
    loading: false,
    error: null,
    errorCode: null,
    reset: vi.fn(),
    requestId: null,
  };
});

describe('TemplateGaps', () => {
  it('reads what the template leaves in the org when asked, and not before', () => {
    render(<TemplateGaps orgId="org-1" template={GDPR} onCopy={vi.fn()} />);
    expect(gaps.mutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('template-gaps-btn'));

    expect(gaps.mutate).toHaveBeenCalledWith({ orgId: 'org-1', templateId: 'tpl-gdpr-standard' });
  });

  it('reads it again each time Preview raises it', () => {
    const { rerender } = render(
      <TemplateGaps orgId="org-1" template={GDPR} readWith={1} onCopy={vi.fn()} />,
    );
    rerender(<TemplateGaps orgId="org-1" template={GDPR} readWith={1} onCopy={vi.fn()} />);
    expect(gaps.mutate).toHaveBeenCalledTimes(1);

    rerender(<TemplateGaps orgId="org-1" template={GDPR} readWith={2} onCopy={vi.fn()} />);
    expect(gaps.mutate).toHaveBeenCalledTimes(2);
  });

  it('names, object by object, the fields no rule masks, and those a run cannot write', () => {
    gaps.data = ANSWER;
    render(<TemplateGaps orgId="org-1" template={GDPR} onCopy={vi.fn()} />);

    expect(screen.getByTestId('template-gaps-Contact').textContent).toBe(
      'Contact: no rule for MobilePhone, Email_Copy__c (no rule proposed: a run cannot write it).',
    );
    expect(screen.getByTestId('template-gaps-Lead').textContent).toBe(
      'Lead: every personal field found has a rule.',
    );
    expect(screen.getByTestId('template-gaps-Case').textContent).toBe(
      'Case was not read: Refused.',
    );
    expect(screen.getByTestId('template-gaps-not-read').textContent).toContain('Object10__c');
    expect(screen.getByTestId('template-gaps-result').textContent).toContain(
      'Read from the last 200 records of each object it masks, in 6 requests',
    );
  });

  it('says in one line a template that leaves nothing, and offers no copy', () => {
    gaps.data = {
      ...ANSWER,
      notRead: [],
      proposed: [],
      objects: [ANSWER.objects[1]],
    };
    render(<TemplateGaps orgId="org-1" template={GDPR} onCopy={vi.fn()} />);

    expect(screen.getByTestId('template-gaps-none').textContent).toBe(
      'Every personal field the inventory found on Lead has a rule.',
    );
    expect(screen.queryByTestId('template-gaps-copy')).toBeNull();
  });

  it('opens a copy of the template with a rule more for each field it leaves', () => {
    gaps.data = ANSWER;
    const onCopy = vi.fn();
    render(<TemplateGaps orgId="org-1" template={GDPR} onCopy={onCopy} />);

    fireEvent.click(screen.getByTestId('template-gaps-copy'));

    expect(onCopy).toHaveBeenCalledWith({
      from: 'copy',
      templateName: 'GDPR Standard',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 4 } },
        { fieldPattern: 'Contact.MobilePhone', ruleType: 'fake' },
      ],
      objects: ['Contact', 'Lead'],
      unruled: ['Contact.Email_Copy__c'],
      unread: ['Case', 'Object10__c'],
    });
  });

  it('names a classified field hidden from the user apart, and adds no rule for it to the copy, saying so', () => {
    const contact = ANSWER.objects[0];
    if (contact?.status !== 'scanned') throw new Error('the fixture reads Contact');
    gaps.data = {
      ...ANSWER,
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
    };
    const onCopy = vi.fn();
    render(<TemplateGaps orgId="org-1" template={GDPR} onCopy={onCopy} />);

    expect(screen.getByTestId('template-gaps-hidden-Contact').textContent).toBe(
      'Contact: classified by the org, hidden from you: Hidden_Ref__c (GDPR). A rule cannot mask ' +
        'them until you can read and edit them (field-level security, in a permission set).',
    );
    fireEvent.click(screen.getByTestId('template-gaps-copy'));
    const draft = onCopy.mock.calls[0]?.[0] as {
      rules: Array<{ fieldPattern: string }>;
      hidden?: string[];
    };
    expect(draft.rules.map((rule) => rule.fieldPattern)).not.toContain('Contact.Hidden_Ref__c');
    expect(draft.hidden).toEqual(['Contact.Hidden_Ref__c']);
  });

  it('shows no answer read for another template or another org', () => {
    gaps.data = { ...ANSWER, templateId: 'tpl-ccpa-california' };
    const { rerender } = render(<TemplateGaps orgId="org-1" template={GDPR} onCopy={vi.fn()} />);
    expect(screen.queryByTestId('template-gaps-result')).toBeNull();

    gaps.data = ANSWER;
    rerender(<TemplateGaps orgId="org-2" template={GDPR} onCopy={vi.fn()} />);
    expect(screen.queryByTestId('template-gaps-result')).toBeNull();
  });

  it('says the org refused its classification, and says no “every field has a rule” over it', () => {
    gaps.data = {
      ...ANSWER,
      notRead: [],
      proposed: [],
      objects: [
        {
          status: 'scanned',
          objectApiName: 'Lead',
          label: 'Lead',
          sampled: 3,
          personal: 4,
          uncovered: [],
          classificationError: 'View Setup and Configuration is required',
        },
      ],
    };
    render(<TemplateGaps orgId="org-1" template={GDPR} onCopy={vi.fn()} />);

    expect(screen.queryByTestId('template-gaps-none')).toBeNull();
    const line = screen.getByTestId('template-gaps-not-whole');
    expect(line.textContent).toBe(
      'This list is not whole for Lead: a field that only the org classifies as personal, in ' +
        'Setup, is not in it. Why that classification was not read: View Setup and ' +
        'Configuration is required',
    );
    expect(screen.getByTestId('template-gaps-result').firstElementChild).toBe(line);
  });

  it('says a classification the org refused by what to do, never by its statement', () => {
    gaps.data = {
      ...ANSWER,
      objects: [
        {
          ...{ status: 'scanned', objectApiName: 'Lead', label: 'Lead' },
          ...{ sampled: 3, personal: 4, uncovered: [] },
          classificationError:
            "INVALID_FIELD: \nSELECT QualifiedApiName, SecurityClassification FROM FieldDefinition\n                         ^\nERROR at Row:1:Column:26\nNo such column 'SecurityClassification' on entity 'FieldDefinition'.",
        },
      ],
    };
    render(<TemplateGaps orgId="org-1" template={GDPR} onCopy={vi.fn()} />);

    expect(screen.getByTestId('template-gaps-not-whole').textContent).toBe(
      'This list is not whole for Lead: a field that only the org classifies as personal, in ' +
        'Setup, is not in it. Why that classification was not read: The user SandForge connects to this org as does not see ' +
        'the field SecurityClassification of FieldDefinition (INVALID_FIELD). Give this user ' +
        'access to it in Setup, then start again.',
    );
  });

  it('says why the read was refused', () => {
    gaps.error = 'Template "tpl-gone" not found.';
    render(<TemplateGaps orgId="org-1" template={GDPR} onCopy={vi.fn()} />);
    expect(screen.getByTestId('template-gaps-error').textContent).toContain('tpl-gone');
  });
});
