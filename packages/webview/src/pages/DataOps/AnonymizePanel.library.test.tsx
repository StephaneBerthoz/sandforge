import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import type { ListedAnonymizationTemplate } from '@sandforge/shared';
import { AnonymizePanel } from './AnonymizePanel';
import type { TemplateDraft } from './TemplateFromOrg';

/**
 * The template bar of Masking: rules drawn from the org open the editor, a
 * template's file goes out and comes in, and Preview reads what the template
 * leaves. Each request through the bridge is a mutation, held here by type.
 */

const mutations = new Map<string, { mutate: ReturnType<typeof vi.fn> }>();

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    let held = mutations.get(type);
    if (!held) {
      held = { mutate: vi.fn() };
      mutations.set(type, held);
    }
    return {
      ...held,
      data: null,
      loading: false,
      error: null,
      errorCode: null,
      reset: vi.fn(),
      requestId: null,
    };
  },
}));

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: () => ({
    data: { objects: [{ apiName: 'Contact', label: 'Contact' }] },
    loading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

const templates: ListedAnonymizationTemplate[] = [
  {
    id: 'tpl-1',
    name: 'GDPR Template',
    description: '',
    complianceFramework: 'gdpr',
    rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' }],
  },
];

const DRAFT: TemplateDraft = {
  from: 'inventory',
  rules: [
    { fieldPattern: 'Contact.Email', ruleType: 'fake' },
    { fieldPattern: 'Contact.Birthdate', ruleType: 'nullify' },
  ],
  objects: ['Contact'],
  unruled: ['Contact.Email_Copy__c'],
  unread: [],
};

beforeEach(() => {
  mutations.clear();
});

describe('AnonymizePanel — the template library', () => {
  it('opens the editor on rules drawn from the org, says where they come from, and lets the draft go', () => {
    const onDraftTaken = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        orgId="org-1"
        templates={templates}
        onSaveTemplate={vi.fn()}
        draft={DRAFT}
        onDraftTaken={onDraftTaken}
      />,
    );

    expect(screen.getByTestId('template-editor')).toBeDefined();
    expect((screen.getByTestId('template-rule-field-0') as HTMLInputElement).value).toBe(
      'Contact.Email',
    );
    expect((screen.getByTestId('template-rule-method-1') as HTMLSelectElement).value).toBe(
      'nullify',
    );
    expect(screen.getByTestId('template-draft-unruled').textContent).toContain(
      'Contact.Email_Copy__c',
    );
    expect(onDraftTaken).toHaveBeenCalledTimes(1);
  });

  it('saves nothing before the editor’s Save: the name is the user’s to give', () => {
    const onSave = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        orgId="org-1"
        templates={templates}
        onSaveTemplate={onSave}
        draft={DRAFT}
      />,
    );

    expect(onSave).not.toHaveBeenCalled();
    expect((screen.getByTestId('template-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('template-name-input'), {
      target: { value: 'From the org' },
    });
    fireEvent.click(screen.getByTestId('template-save'));

    expect(onSave).toHaveBeenCalledWith({
      name: 'From the org',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'Contact.Birthdate', ruleType: 'nullify' },
      ],
    });
  });

  it('asks From this org… for the objects to draw a template from', () => {
    render(
      <AnonymizePanel
        orgName="dev1"
        orgId="org-1"
        templates={templates}
        onSaveTemplate={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('template-from-org-btn'));
    fireEvent.click(screen.getByTestId('template-from-org-object-option-Contact'));
    fireEvent.click(screen.getByTestId('template-from-org-run'));

    expect(mutations.get('dataops:pii-inventory')?.mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      objects: ['Contact'],
    });
  });

  it('offers From this org… only with an org to read', () => {
    render(<AnonymizePanel orgName="dev1" templates={templates} onSaveTemplate={vi.fn()} />);
    expect(screen.queryByTestId('template-from-org-btn')).toBeNull();
  });

  it('reads what the template leaves as Preview reads its first records', () => {
    const onPreview = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        orgId="org-1"
        templates={templates}
        selectedTemplateId="tpl-1"
        onSaveTemplate={vi.fn()}
        onPreview={onPreview}
      />,
    );

    fireEvent.click(screen.getByTestId('preview-btn'));

    expect(onPreview).toHaveBeenCalledWith('tpl-1');
    expect(mutations.get('dataops:anonymize:gaps')?.mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      templateId: 'tpl-1',
    });
  });

  it('offers Export on a template that ships, and Import beside Create template', () => {
    render(
      <AnonymizePanel
        orgName="dev1"
        orgId="org-1"
        templates={templates}
        selectedTemplateId="tpl-1"
        onSaveTemplate={vi.fn()}
        onTemplateImported={vi.fn()}
      />,
    );

    expect(screen.getByTestId('template-export-btn')).toBeDefined();
    expect(screen.getByTestId('template-import-btn')).toBeDefined();
  });
});
