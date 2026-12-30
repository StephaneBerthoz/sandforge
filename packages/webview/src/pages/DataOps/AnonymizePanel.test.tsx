import { describe, it, expect, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { confirmFromTheKeyboard, keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { AnonymizePanel } from './AnonymizePanel';
import type { MaskingEndedSaid } from './readMaskingEnded';
import type { ListedAnonymizationTemplate, RunNotice } from '@sandforge/shared';

/** What a masking that wrote every record it went through says at its end. */
const ENDED: MaskingEndedSaid = {
  why: 'ended',
  processed: 2,
  notMasked: 0,
  inPart: [],
  nothingToMask: 0,
  refused: 0,
  wroteNothing: false,
  refusals: [],
};

/** Templates the way `dataops:anonymization-templates:response` carries them. */
const templates: ListedAnonymizationTemplate[] = [
  {
    id: 'tpl-1',
    name: 'GDPR Template',
    description: 'Anonymize PII for GDPR compliance',
    complianceFramework: 'gdpr',
    rules: [
      { fieldPattern: 'Contact.Email', ruleType: 'mask', description: 'Mask the email.' },
      { fieldPattern: 'Contact.Phone', ruleType: 'fake', description: 'A fake phone number.' },
    ],
  },
  {
    id: 'tpl-saved-1',
    name: 'Support desk',
    description: '',
    complianceFramework: 'custom',
    rules: [{ fieldPattern: 'Case.SuppliedEmail', ruleType: 'nullify', description: '' }],
    saved: true,
  },
];

describe('AnonymizePanel', () => {
  it('should render the panel', () => {
    render(<AnonymizePanel orgName="dev1" />);
    expect(screen.getByTestId('anonymize-panel')).toBeDefined();
  });

  it('should show empty state when no templates', () => {
    render(<AnonymizePanel orgName="dev1" />);
    expect(screen.getByText('No templates available')).toBeDefined();
  });

  it('should show template selector', () => {
    render(<AnonymizePanel orgName="dev1" templates={templates} />);
    expect(screen.getByTestId('template-select')).toBeDefined();
  });

  it('marks a template the user saved in the picker', () => {
    render(<AnonymizePanel orgName="dev1" templates={templates} />);
    const labels = Array.from(
      (screen.getByTestId('template-select') as HTMLSelectElement).options,
    ).map((option) => option.textContent);
    expect(labels).toContain('GDPR Template');
    expect(labels).toContain('Support desk (saved)');
  });

  it('should call onSelectTemplate when template selected', () => {
    const onSelect = vi.fn();
    render(<AnonymizePanel orgName="dev1" templates={templates} onSelectTemplate={onSelect} />);
    fireEvent.change(screen.getByTestId('template-select'), { target: { value: 'tpl-1' } });
    expect(onSelect).toHaveBeenCalledWith('tpl-1');
  });

  it('should show template detail when selected', () => {
    render(<AnonymizePanel orgName="dev1" templates={templates} selectedTemplateId="tpl-1" />);
    expect(screen.getByTestId('template-detail')).toBeDefined();
    expect(screen.getAllByText('GDPR Template').length).toBeGreaterThan(0);
  });

  it('should show compliance badge', () => {
    render(<AnonymizePanel orgName="dev1" templates={templates} selectedTemplateId="tpl-1" />);
    expect(screen.getByText('GDPR')).toBeDefined();
  });

  it('names each rule by the field it masks and its method, as the host sends them', () => {
    // The badges read `fieldApiName` and `method`, which no listed template
    // carries: against the host's templates, each one read ": ".
    render(<AnonymizePanel orgName="dev1" templates={templates} selectedTemplateId="tpl-1" />);
    expect(screen.getByText('Contact.Email: Mask')).toBeDefined();
    expect(screen.getByText('Contact.Phone: Fake')).toBeDefined();
  });

  it('counts the rules in the reader’s language, one and many', () => {
    const { rerender } = render(
      <AnonymizePanel orgName="dev1" templates={templates} selectedTemplateId="tpl-1" />,
    );
    expect(screen.getByTestId('template-rule-count').textContent).toBe('2 rules');
    rerender(
      <AnonymizePanel orgName="dev1" templates={templates} selectedTemplateId="tpl-saved-1" />,
    );
    expect(screen.getByTestId('template-rule-count').textContent).toBe('1 rule');
  });

  describe('previewing a template', () => {
    // Preview and Apply were wired to one handler, so "Preview" ran the
    // irreversible org write; then it sat disabled under "Coming soon", and
    // then it was gone. It asks a read-only request of its own now.
    const preview = {
      templateId: 'tpl-1',
      objects: [
        {
          objectApiName: 'Contact',
          fields: ['Email', 'Phone'],
          rows: [
            {
              id: '003000000000001',
              before: { Email: 'ada@example.org', Phone: null },
              after: { Email: '***@*******.***', Phone: null },
            },
          ],
        },
        { objectApiName: 'Lead', fields: [], rows: [], error: 'INVALID_TYPE: no Lead here' },
      ],
      fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Loyalty__c' }],
    };

    it('asks for a preview of the template on screen, with no confirmation, since it writes nothing', () => {
      const onPreview = vi.fn();
      const onApply = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onPreview={onPreview}
          onApply={onApply}
        />,
      );
      fireEvent.click(screen.getByTestId('preview-btn'));
      expect(onPreview).toHaveBeenCalledWith('tpl-1');
      expect(onApply).not.toHaveBeenCalled();
      expect(screen.queryByTestId('danger-title')).toBeNull();
      expect(screen.queryByText('Coming soon')).toBeNull();
    });

    it('shows each masked field of each record, the original beside the masked value', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onPreview={vi.fn()}
          preview={preview}
        />,
      );
      const contact = within(screen.getByTestId('preview-object-Contact'));
      const headers = contact.getAllByRole('columnheader').map((th) => th.textContent);
      expect(headers).toEqual(['Record', 'Field', 'Original', 'Masked']);
      const emailRow = contact.getByText('ada@example.org').closest('tr') as HTMLElement;
      expect(within(emailRow).getByText('003000000000001')).toBeDefined();
      expect(within(emailRow).getByText('***@*******.***')).toBeDefined();
      // An empty field says so on both sides: Apply writes nothing into it.
      const phoneRow = contact.getByText('Phone').closest('tr') as HTMLElement;
      expect(within(phoneRow).getAllByText('(empty)')).toHaveLength(2);
      expect(screen.getByTestId('preview-object-Lead').textContent).toContain(
        'Not read: INVALID_TYPE: no Lead here',
      );
      expect(screen.getByTestId('preview-fields-not-found').textContent).toContain(
        'Contact.Loyalty__c',
      );
    });

    it('says before the click that Apply will be refused for a field, what may hide it and what to do, in the preview and again in the confirmation', () => {
      // It said only that Apply masked nothing in that field, which read as if
      // the rest could go ahead; the run then masked the rest and ended partial.
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onPreview={vi.fn()}
          onApply={vi.fn()}
          preview={preview}
        />,
      );
      const said =
        'Apply will be refused, and will mask nothing. This template masks Contact.Loyalty__c, ' +
        'which the org does not show the user SandForge connects as: the org has no such field, ' +
        'or field-level security hides it. A run masks every field its template names, or ' +
        'nothing: give that user read and edit access to the field, or take the field out of ' +
        'the template.';
      expect(screen.getByTestId('preview-fields-not-found').textContent).toBe(said);
      expect(screen.queryByTestId('confirm-fields-not-found')).toBeNull();

      fireEvent.click(screen.getByTestId('apply-btn'));

      expect(screen.getByTestId('confirm-fields-not-found').textContent).toBe(said);
    });

    it('says of an object with rows and no field left that Apply is refused for it, never that it holds no records', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          preview={{
            templateId: 'tpl-1',
            objects: [
              {
                objectApiName: 'Lead',
                fields: [],
                notCovered: true,
                rows: [{ id: '00Q000000000001', before: {}, after: {} }],
              },
            ],
            fieldsNotFound: [{ objectApiName: 'Lead', fieldApiName: 'Email' }],
          }}
        />,
      );
      expect(screen.getByTestId('preview-fields-not-found').textContent).toContain(
        'No field of Lead can be masked.',
      );
      const lead = screen.getByTestId('preview-object-Lead').textContent;
      expect(lead).toContain('No field of Lead can be masked.');
      expect(lead).not.toContain('No records to mask.');
    });

    it('says what Apply is refused for when its rules mask nothing and no field is hidden', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          preview={{
            templateId: 'tpl-1',
            objects: [{ objectApiName: 'Account', fields: [], notCovered: true, rows: [] }],
            fieldsNotFound: [],
          }}
        />,
      );
      expect(screen.getByTestId('preview-fields-not-found').textContent).toContain(
        'Apply will be refused, and will mask nothing. This template masks no field of Account',
      );
    });

    it('says before the click that Apply will be refused for what the user may not edit, in the preview and again in the confirmation', () => {
      // A field shown read-only passed Preview without a word, and Apply was
      // then refused, CRUD_FLS_DENIED.
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onPreview={vi.fn()}
          onApply={vi.fn()}
          preview={{
            templateId: 'tpl-1',
            objects: [
              {
                objectApiName: 'Contact',
                fields: ['Email', 'Birthdate'],
                writeDenied: { deniedFields: ['Birthdate'] },
                rows: [],
              },
              {
                objectApiName: 'Lead',
                fields: ['Email'],
                writeDenied: { deniedFields: [] },
                rows: [],
              },
            ],
            fieldsNotFound: [],
          }}
        />,
      );
      const said =
        'Apply will be refused, and will mask nothing. The user SandForge connects as may not ' +
        'edit Contact.Birthdate and Lead: give that user edit access, or take it out of the ' +
        'template.';
      expect(screen.getByTestId('preview-fields-not-found').textContent).toBe(said);

      fireEvent.click(screen.getByTestId('apply-btn'));

      expect(screen.getByTestId('confirm-fields-not-found').textContent).toBe(said);
    });

    it('says nothing of a refusal for a preview that found nothing to refuse', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          preview={{ ...preview, fieldsNotFound: [] }}
        />,
      );
      expect(screen.queryByTestId('preview-fields-not-found')).toBeNull();
    });

    it('shows no preview taken for another template', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-saved-1"
          onPreview={vi.fn()}
          preview={preview}
        />,
      );
      expect(screen.queryByTestId('preview-data')).toBeNull();
    });

    it('holds Preview while a run masks the org', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onPreview={vi.fn()}
          isApplying
        />,
      );
      expect((screen.getByTestId('preview-btn') as HTMLButtonElement).disabled).toBe(true);
    });

    it('names the org a run under way masks when it is another one', () => {
      const panel = (applyingElsewhere?: string) => (
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onApply={vi.fn()}
          isApplying
          {...(applyingElsewhere !== undefined ? { applyingElsewhere } : {})}
        />
      );
      const { rerender } = render(panel());
      expect(screen.queryByTestId('anonymize-elsewhere')).toBeNull();

      rerender(panel('uat'));
      expect(screen.getByTestId('anonymize-elsewhere').textContent).toContain('uat');
      expect(screen.getByTestId('apply-btn').getAttribute('aria-disabled')).toBe('true');
    });
  });

  it('keeps the keyboard on the masking under way until what it left says how it ended', async () => {
    const panel = (more: Partial<ComponentProps<typeof AnonymizePanel>> = {}) => (
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        onApply={vi.fn()}
        onStop={vi.fn()}
        {...more}
      />
    );
    const { rerender } = render(panel());
    pressFromTheKeyboard(screen.getByTestId('apply-btn'));
    const confirmed = confirmFromTheKeyboard('dev1');
    rerender(panel({ isApplying: true }));
    await confirmed;

    expect(keyboardOn()).toBe('anonymize-running');
    const running = screen.getByRole('group', { name: en.dataops.slices.progress.label });
    expect(running.contains(screen.getByTestId('anonymize-stop'))).toBe(true);

    // On its Stop, which goes with the run, the end has the keyboard all the same.
    pressFromTheKeyboard(screen.getByTestId('anonymize-stop'));
    rerender(panel({ isApplying: true, stopRequested: true }));
    expect(keyboardOn()).toBe('anonymize-stop');
    rerender(panel({ ended: ENDED }));
    expect(keyboardOn()).toBe('anonymize-ended');
  });

  it('should not anonymize on the apply click alone', () => {
    const onApply = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        onApply={onApply}
      />,
    );
    fireEvent.click(screen.getByTestId('apply-btn'));
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByTestId('danger-title')).toBeDefined();
  });

  it('should anonymize once the confirmation word is typed', () => {
    const onApply = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        onApply={onApply}
      />,
    );
    fireEvent.click(screen.getByTestId('apply-btn'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    // Keeping the values first unless unticked, as the command line does.
    expect(onApply).toHaveBeenCalledWith('tpl-1', { snapshot: true });
  });

  it('masks with no snapshot only once the box that keeps the values is unticked', () => {
    // The panel took none: a run on an org with no backup had no way back,
    // where the command line's took one every time.
    const onApply = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        onApply={onApply}
      />,
    );
    fireEvent.click(screen.getByTestId('apply-btn'));

    const keep = screen.getByTestId('confirm-keep-values-toggle') as HTMLInputElement;
    expect(keep.checked).toBe(true);
    fireEvent.click(keep);
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(onApply).toHaveBeenCalledWith('tpl-1', { snapshot: false });
  });

  it('offers no snapshot on a resume, which the run it resumes took', () => {
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        onResume={vi.fn()}
        coverage={{
          templateId: 'tpl-1',
          objects: [],
          checkpoint: { id: 'run-1', savedAt: '2026-10-01T10:00:00.000Z' },
        }}
      />,
    );
    fireEvent.click(screen.getByTestId('resume-btn'));

    expect(screen.queryByTestId('confirm-keep-values')).toBeNull();
  });

  it('offers Stop while a run masks, and says what a refused snapshot left and how to go on', () => {
    const onStop = vi.fn();
    const { rerender } = render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        isApplying
        onStop={onStop}
      />,
    );
    fireEvent.click(screen.getByTestId('anonymize-stop'));
    expect(onStop).toHaveBeenCalledTimes(1);

    rerender(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        snapshotRefused
      />,
    );
    expect(screen.queryByTestId('anonymize-stop')).toBeNull();
    expect(screen.getByTestId('anonymize-snapshot-refused').textContent).toContain(
      'untick “Keep the values first”',
    );
    // Past what one backup holds, the values are kept a slice at a time.
    expect(screen.getByTestId('anonymize-snapshot-refused').textContent).toContain(
      'tick “Mask in slices” in the confirmation',
    );
    // A backup, as its hint and the Restore tab call it: "snapshot" named the
    // same thing here, and Compare's live object lists elsewhere.
    expect(screen.getByTestId('anonymize-snapshot-refused').textContent).toMatch(
      /^No backup could be kept, so nothing was masked\./,
    );
  });

  it('says, of a backup refused over an encrypted field, the permission that keeps its value, never the slices refused as well', () => {
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        snapshotRefused
        snapshotRefusedFields={['Contact.SSN__c', 'Lead.SSN__c']}
      />,
    );

    const line = screen.getByTestId('anonymize-snapshot-refused').textContent;
    expect(line).toMatch(/^No backup could be kept, so nothing was masked\./);
    expect(line).toContain('Contact.SSN__c, Lead.SSN__c');
    expect(line).toContain('Give that user View Encrypted Data');
    expect(line).toContain('untick “Keep the values first”');
    // A run in slices keeps the values too, and is refused over the same fields.
    expect(line).not.toContain('Mask in slices');
  });

  it('says, of a backup refused as the org would not say who sees encrypted fields, its code and why, never its statement', () => {
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        snapshotRefused
        snapshotRefusedFields={['Contact.SSN__c']}
        snapshotRefusedUnread={
          "INVALID_FIELD: \nSELECT PermissionsViewEncryptedData FROM UserPermissionAccess\n       ^\nERROR at Row:1:Column:8\nNo such column 'PermissionsViewEncryptedData'."
        }
      />,
    );

    const line = screen.getByTestId('anonymize-snapshot-refused').textContent;
    expect(line).toContain("(INVALID_FIELD: No such column 'PermissionsViewEncryptedData'.)");
    expect(line).not.toMatch(/SELECT|\^|Row:/);
    expect(line).toContain('Apply again once the org answers');
  });

  it('points to the snapshot a run took, which Restore opens on', () => {
    const onOpenRestore = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        snapshotTaken={{ operationId: 'an-1-snapshot', totalRecords: 1220 }}
        onOpenRestore={onOpenRestore}
      />,
    );

    expect(screen.getByTestId('anonymize-snapshot-taken').textContent).toContain(
      'The values before masking are kept in a backup of 1,220 records: Restore puts them back.',
    );
    fireEvent.click(screen.getByTestId('anonymize-open-restore'));
    expect(onOpenRestore).toHaveBeenCalledWith('an-1-snapshot');
  });

  it('offers to verify the masking against what the last run kept, and says when it kept nothing', () => {
    const { unmount } = render(
      <AnonymizePanel
        orgName="dev1"
        orgId="org-1"
        templates={templates}
        selectedTemplateId="tpl-1"
        verifyFrom="an-1-snapshot"
      />,
    );
    expect(screen.getByTestId('masking-verify-an-1-snapshot')).toBeDefined();
    unmount();

    render(
      <AnonymizePanel
        orgName="dev1"
        orgId="org-1"
        templates={templates}
        selectedTemplateId="tpl-1"
        verifyFrom={null}
      />,
    );
    expect(screen.queryByTestId('masking-verify-btn')).toBeNull();
    expect(screen.getByTestId('masking-verify-not-kept').textContent).toContain(
      'it cannot be verified',
    );
  });

  it('applies a template the user saved the way it applies one that ships', () => {
    const onApply = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-saved-1"
        onApply={onApply}
      />,
    );
    fireEvent.click(screen.getByTestId('apply-btn'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onApply).toHaveBeenCalledWith('tpl-saved-1', { snapshot: true });
  });

  describe('the confirmation of a run', () => {
    it('names the org and the template, and each field the template masks', () => {
      // It was titled "Apply" over "Anonymize sensitive data".
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onApply={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId('apply-btn'));

      expect(screen.getByTestId('danger-title').textContent).toBe(
        'Mask dev1 with “GDPR Template”?',
      );
      expect(screen.getByRole('dialog').textContent).toContain(
        'Overwrites these fields wherever a record holds a value: Contact.Email (Mask), Contact.Phone (Fake).',
      );
    });

    it('asks for the org’s name, not a word of the interface language', () => {
      // The word was Anonymize, 匿名化 in Japanese, typed only through an
      // input method; Rewind and Deploy ask for the org's name.
      const onApply = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onApply={onApply}
        />,
      );
      fireEvent.click(screen.getByTestId('apply-btn'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'Anonymize' } });
      expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(true);

      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(onApply).toHaveBeenCalledWith('tpl-1', { snapshot: true });
    });

    it('offers no Apply with no org to name', () => {
      render(<AnonymizePanel templates={templates} selectedTemplateId="tpl-1" onApply={vi.fn()} />);

      const apply = screen.getByTestId('apply-btn') as HTMLButtonElement;
      expect(apply.disabled).toBe(true);
      fireEvent.click(apply);
      expect(screen.queryByTestId('danger-title')).toBeNull();
    });
  });

  it('should not anonymize when the typed confirmation does not match', () => {
    const onApply = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        onApply={onApply}
      />,
    );
    fireEvent.click(screen.getByTestId('apply-btn'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onApply).not.toHaveBeenCalled();
  });

  describe('what a restore can bring back', () => {
    // A backup reads each object up to a cap of rows, and a masking run masks
    // every row: the rows past the cap stay masked whatever is restored.
    const coverage = {
      templateId: 'tpl-1',
      backup: { operationId: 'bk-1', timestamp: '2026-10-01T10:00:00.000Z' },
      objects: [
        { objectApiName: 'Contact', count: 30000, backedUp: 2000, truncated: true },
        { objectApiName: 'Lead', count: null, backedUp: 0, truncated: false },
        { objectApiName: 'Account', count: 120, backedUp: 120, truncated: false },
      ],
    };

    it('says, before Apply, that a fixed value cannot go into a field the org holds unique', () => {
      const [contact] = coverage.objects;
      const otherValues = [
        {
          field: 'Badge__c',
          method: 'constant' as const,
          by: 'repeats' as const,
          methods: ['nullify' as const],
        },
      ];
      const { rerender } = render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{ ...coverage, objects: [{ ...contact, otherValues }] }}
        />,
      );
      expect(screen.getByTestId('anonymize-values-ahead').textContent).toContain(
        'Contact.Badge__c: Constant writes one value for several records',
      );

      rerender(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={coverage}
        />,
      );
      expect(screen.queryByTestId('anonymize-values-ahead')).toBeNull();
    });

    it('says, before Apply and in its confirmation, the emails no one may change and that it will be refused for them', () => {
      const emails = {
        objectApiName: 'EmailMessage',
        count: 0,
        neverChanged: 2,
        backedUp: 0,
        truncated: false,
      };
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{
            ...coverage,
            objects: [emails],
            nothingToChange: { code: 'RECORDS_NEVER_CHANGED', message: 'Nothing was masked.' },
          }}
          onApply={vi.fn()}
        />,
      );
      const said = 'There is nothing else to mask: Apply will be refused';
      expect(screen.getByTestId('anonymize-never-changed').textContent).toContain(said);

      fireEvent.click(screen.getByTestId('apply-btn'));
      expect(screen.getByTestId('confirm-never-changed').textContent).toContain(said);
      expect(screen.getByTestId('confirm-never-changed').textContent).toContain('2 EmailMessage');
    });

    it('sets, before Apply, each object’s rows in the org against those the latest backup holds', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={coverage}
        />,
      );

      const box = screen.getByTestId('restore-coverage');
      expect(within(box).getByText('What a restore can bring back')).toBeDefined();
      expect(screen.getByTestId('restore-coverage-backup').textContent).toMatch(
        /^Latest backup of this org: .+\. A restore brings back the rows it holds, and no others\.$/,
      );
      const contact = within(screen.getByTestId('restore-coverage-Contact'));
      expect(contact.getByText('30,000')).toBeDefined();
      expect(contact.getByText('2,000')).toBeDefined();
      expect(
        within(screen.getByTestId('restore-coverage-Lead')).getByText('Not counted'),
      ).toBeDefined();
      // Named where a restore leaves rows masked: past the cap, and only there.
      // The run keeps their values first, unless it is asked not to.
      expect(screen.getByTestId('restore-coverage-shortfall').textContent).toBe(
        'Past what the backup holds: Contact. With “Keep the values first”, Apply keeps these ' +
          'values before it writes; without it, they are masked for good.',
      );
      // Said ahead of the button that masks.
      expect(
        box.compareDocumentPosition(screen.getByTestId('apply-btn')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it.each([
      [undefined, ''],
      [
        true as const,
        ' A copy whose event the filter leaves out keeps what it holds: mask the event itself, or widen the filter.',
      ],
    ])(
      'says how many of the rows Salesforce archived, which a run masks with the others, and how many are copies of an event, which it does not write (under a filter: %s)',
      (under, keeps) => {
        const { rerender } = render(
          <AnonymizePanel
            orgName="dev1"
            templates={templates}
            selectedTemplateId="tpl-1"
            coverage={{
              ...coverage,
              objects: [
                {
                  objectApiName: 'Event',
                  count: 3000,
                  archived: 1200,
                  copies: 850,
                  copiesUnderFilter: under,
                  backedUp: 0,
                  truncated: false,
                },
                { objectApiName: 'Task', count: 40, archived: null, backedUp: 0, truncated: false },
              ],
            }}
          />,
        );
        expect(screen.getByTestId('restore-coverage-archived').textContent).toBe(
          'Records Salesforce archived are among them, and the run masks them too: Event 1,200, ' +
            'Task (Not counted).',
        );
        expect(screen.getByTestId('restore-coverage-copies').textContent).toBe(
          'Copies of events in invitees’ calendars are among them, and the run does not write them: ' +
            `Salesforce writes them with the event: Event 850.${keeps}`,
        );

        rerender(
          <AnonymizePanel
            orgName="dev1"
            templates={templates}
            selectedTemplateId="tpl-1"
            coverage={{
              ...coverage,
              objects: [
                { objectApiName: 'Task', count: 3000, archived: 0, backedUp: 0, truncated: false },
                { objectApiName: 'Contact', count: 5, backedUp: 5, truncated: false },
              ],
            }}
          />,
        );
        expect(screen.queryByTestId('restore-coverage-archived')).toBeNull();
        expect(screen.queryByTestId('restore-coverage-copies')).toBeNull();
      },
    );

    it('names the fields the backup keeps and a restore leaves as the org holds them', () => {
      const panel = (notWritable?: string[]) => (
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{
            ...coverage,
            objects: [
              {
                objectApiName: 'Case',
                count: 5,
                backedUp: 5,
                truncated: false,
                ...(notWritable ? { notWritable } : {}),
              },
            ],
          }}
        />
      );
      const { rerender } = render(panel(['ClosedDate', 'Tier__c']));
      expect(screen.getByTestId('restore-coverage-not-writable').textContent).toBe(
        'A restore leaves these fields as the org holds them, as the user SandForge connects as ' +
          'may not write them: Case.ClosedDate, Case.Tier__c.',
      );
      rerender(panel());
      expect(screen.queryByTestId('restore-coverage-not-writable')).toBeNull();
    });

    it('says which objects the backup stopped at its cap, or on a read that failed, and which setting raises the cap', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{
            templateId: 'tpl-1',
            backup: { operationId: 'bk-2', timestamp: '2026-10-01T10:00:00.000Z' },
            objects: [
              {
                objectApiName: 'Contact',
                count: 1234,
                backedUp: 700,
                truncated: true,
                stoppedAt: 'cap' as const,
              },
              {
                objectApiName: 'Lead',
                count: 900,
                backedUp: 300,
                truncated: true,
                stoppedAt: 'failure' as const,
              },
              { objectApiName: 'Account', count: 120, backedUp: 120, truncated: false },
            ],
          }}
        />,
      );

      expect(
        within(screen.getByTestId('restore-coverage-Contact')).getByText(
          '700 (stopped at the cap)',
        ),
      ).toBeDefined();
      expect(
        within(screen.getByTestId('restore-coverage-Lead')).getByText('300 (read failed)'),
      ).toBeDefined();
      // A whole object reads as a number, both columns of it.
      expect(
        within(screen.getByTestId('restore-coverage-Account')).getAllByText('120'),
      ).toHaveLength(2);
      expect(screen.getByTestId('restore-coverage-cap').textContent).toBe(
        'The backup stopped at its cap of rows per object for Contact: raise ' +
          'sandforge.backup.maxRecordsPerObject in Settings and back up again to hold every row.',
      );
    });

    it('says past a million rows of an object that nothing raises a backup, and that Apply masks it in slices', () => {
      // It said to raise the setting, which holds 1,000,000 rows at most;
      // then to mask from the command line, a slice a run.
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{
            templateId: 'tpl-1',
            backup: { operationId: 'bk-3', timestamp: '2026-10-01T10:00:00.000Z' },
            objects: [
              {
                objectApiName: 'Contact',
                count: 1_250_000,
                backedUp: 1_000_000,
                truncated: true,
                stoppedAt: 'cap' as const,
              },
            ],
          }}
        />,
      );

      expect(screen.getByTestId('restore-coverage-cap').textContent).toBe(
        'No backup holds more than 1,000,000 rows of one object, for Contact: with “Keep the ' +
          'values first”, Apply masks it in slices, each backed up just before it is masked.',
      );
    });

    it('says nothing of a cap when no object stopped at it', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={coverage}
        />,
      );
      expect(screen.queryByTestId('restore-coverage-cap')).toBeNull();
    });

    it('says the org has no backup to bring anything back from', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{
            templateId: 'tpl-1',
            objects: [{ objectApiName: 'Contact', count: 5, backedUp: 0, truncated: false }],
          }}
        />,
      );

      expect(screen.getByTestId('restore-coverage-backup').textContent).toBe(
        'This org has no backup on this machine. With “Keep the values first”, Apply keeps the ' +
          'values it masks before it writes; without it, none can be brought back.',
      );
    });

    it('shows no answer given for another template than the one on screen', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-saved-1"
          coverage={coverage}
        />,
      );
      expect(screen.queryByTestId('restore-coverage')).toBeNull();
    });

    it('names in the confirmation the objects and records a restore can never bring back', () => {
      // 1 220 contacts on a Developer Edition, 500 backed up: the confirmation
      // said only 'Anonymize sensitive data'.
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{
            templateId: 'tpl-1',
            backup: { operationId: 'bk-1', timestamp: '2026-10-01T10:00:00.000Z' },
            objects: [
              { objectApiName: 'Contact', count: 1220, backedUp: 500, truncated: true },
              { objectApiName: 'Lead', count: 1, backedUp: 0, truncated: false },
              { objectApiName: 'Account', count: 120, backedUp: 120, truncated: false },
            ],
          }}
        />,
      );

      fireEvent.click(screen.getByTestId('apply-btn'));
      // A run that keeps the values first writes nothing unless it keeps them all.
      expect(screen.queryByTestId('confirm-unrestorable')).toBeNull();
      fireEvent.click(screen.getByTestId('confirm-keep-values-toggle'));

      expect(screen.getByTestId('restore-coverage-shortfall').textContent).toBe(
        'Masked for good past what the backup holds: Contact, Lead.',
      );
      const lost = screen.getByTestId('confirm-unrestorable');
      expect(lost.textContent).toContain(
        'Once masked, these records can never be brought back by a restore:',
      );
      expect(
        within(lost)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['Contact: 720 records', 'Lead: 1 record']);
    });

    it('names an object the org did not count when no backup holds it', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={coverage}
        />,
      );

      fireEvent.click(screen.getByTestId('apply-btn'));
      fireEvent.click(screen.getByTestId('confirm-keep-values-toggle'));

      expect(
        within(screen.getByTestId('confirm-unrestorable'))
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['Contact: 28,000 records', 'Lead: Not counted']);
    });

    it.each([
      [8, 'Lead: up to 8 records'],
      [20, 'Lead: up to 20 records'],
      [1, 'Lead: up to 1 record'],
      [null, 'Lead: Not counted'],
    ])(
      'names in the confirmation of a run that keeps nothing the %s rows the backup may not hold, and why',
      (count, said) => {
        const underFilter = { condition: "Company LIKE '…'", otherRows: true as const };
        const lead = { objectApiName: 'Lead', count, backedUp: 8, truncated: false };
        render(
          <AnonymizePanel
            orgName="dev1"
            templates={templates}
            selectedTemplateId="tpl-1"
            coverage={{ ...coverage, objects: [{ ...lead, filtered: true, underFilter }] }}
          />,
        );

        fireEvent.click(screen.getByTestId('apply-btn'));
        expect(screen.queryByTestId('confirm-other-rows')).toBeNull();
        fireEvent.click(screen.getByTestId('confirm-keep-values-toggle'));
        expect(screen.getByTestId('confirm-other-rows').textContent).toBe(
          'The backup holds Lead under another condition than this masking: how many of the rows ' +
            'to mask it holds is not known.',
        );
        expect(
          within(screen.getByTestId('confirm-unrestorable'))
            .getAllByRole('listitem')
            .map((item) => item.textContent),
        ).toEqual([said]);
      },
    );

    it('says nothing more in the confirmation when the backup holds every record', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{
            templateId: 'tpl-1',
            backup: { operationId: 'bk-1', timestamp: '2026-10-01T10:00:00.000Z' },
            objects: [{ objectApiName: 'Contact', count: 120, backedUp: 120, truncated: false }],
          }}
        />,
      );

      fireEvent.click(screen.getByTestId('apply-btn'));

      expect(screen.getByTestId('danger-title')).toBeDefined();
      expect(screen.queryByTestId('confirm-unrestorable')).toBeNull();
    });
  });

  describe('a run that stopped short', () => {
    const stopped = {
      templateId: 'tpl-1',
      objects: [{ objectApiName: 'Contact', count: 2500, backedUp: 2500, truncated: false }],
      checkpoint: { id: 'run-1', savedAt: '2026-10-09T10:00:00.000Z' },
    };

    it('offers to resume it beside Apply, and resumes it once the confirmation word is typed', () => {
      const onApply = vi.fn();
      const onResume = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={stopped}
          onApply={onApply}
          onResume={onResume}
        />,
      );
      expect(screen.getByTestId('resume-hint').textContent).toMatch(
        /^The run of .+ stopped before the end\. Resume masks only what it left; Apply masks every record again\.$/,
      );

      fireEvent.click(screen.getByTestId('resume-btn'));
      expect(onResume).not.toHaveBeenCalled();
      expect(screen.getByTestId('danger-title').textContent).toBe(
        'Resume masking dev1 with “GDPR Template”?',
      );
      expect(screen.getByRole('dialog').textContent).toContain(
        'Overwrites these fields in the records the stopped run left: Contact.Email (Mask), Contact.Phone (Fake).',
      );
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(onResume).toHaveBeenCalledWith('tpl-1', 'run-1');
      expect(onApply).not.toHaveBeenCalled();
    });

    it('names the fields a resume leaves where Resume is offered and where it is confirmed', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{
            ...stopped,
            checkpoint: {
              id: 'run-1',
              savedAt: '2026-10-01T10:00:00.000Z',
              recognizedSince: ['Contact.Title'],
            },
          }}
          onApply={vi.fn()}
          onResume={vi.fn()}
        />,
      );
      expect(screen.getByTestId('resume-leaves').textContent).toContain('Contact.Title');

      fireEvent.click(screen.getByTestId('apply-btn'));
      expect(screen.queryByTestId('confirm-resume-leaves')).toBeNull();
      fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
      fireEvent.click(screen.getByTestId('resume-btn'));
      expect(screen.getByTestId('confirm-resume-leaves').textContent).toContain('Contact.Title');
    });

    it('says of a run whose place was made again that records may be masked twice', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{ ...stopped, checkpoint: { ...stopped.checkpoint, rebuilt: true } }}
          onApply={vi.fn()}
          onResume={vi.fn()}
        />,
      );
      expect(screen.getByTestId('resume-hint').textContent).toMatch(
        /^The run of .+ stopped before the end, and what it kept does not say whole where\. Resume goes on from what this machine still holds of it: a record it may have masked past there is masked again\. Apply masks every record again\.$/,
      );
      expect(screen.getByTestId('resume-btn')).toBeDefined();
    });

    it('still applies the template whole from Apply', () => {
      const onApply = vi.fn();
      const onResume = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={stopped}
          onApply={onApply}
          onResume={onResume}
        />,
      );

      fireEvent.click(screen.getByTestId('apply-btn'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(onApply).toHaveBeenCalledWith('tpl-1', { snapshot: true });
      expect(onResume).not.toHaveBeenCalled();
    });

    it('offers no resume without a run that stopped, nor for another template', () => {
      const { rerender } = render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{ ...stopped, checkpoint: undefined }}
          onResume={vi.fn()}
        />,
      );
      expect(screen.queryByTestId('resume-btn')).toBeNull();

      rerender(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-saved-1"
          coverage={stopped}
          onResume={vi.fn()}
        />,
      );
      expect(screen.queryByTestId('resume-btn')).toBeNull();
      expect(screen.queryByTestId('resume-hint')).toBeNull();
    });

    it('holds Resume while a run goes on', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={stopped}
          onResume={vi.fn()}
          isApplying
        />,
      );
      expect((screen.getByTestId('resume-btn') as HTMLButtonElement).disabled).toBe(true);
    });
  });

  describe('creating a template', () => {
    it('no longer says Create Template is coming', () => {
      render(<AnonymizePanel orgName="dev1" templates={templates} onSaveTemplate={vi.fn()} />);
      const button = screen.getByTestId('create-template-btn') as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      expect(button.title).toBe('');
      expect(screen.queryByText('Coming soon')).toBeNull();
    });

    it('opens the editor on the rules of the template on screen', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onSaveTemplate={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId('create-template-btn'));

      const editor = screen.getByTestId('template-editor');
      expect(editor.textContent).toContain('Starts from the rules of GDPR Template');
      expect((screen.getByTestId('template-rule-field-0') as HTMLInputElement).value).toBe(
        'Contact.Email',
      );
      expect((screen.getByTestId('template-rule-method-1') as HTMLSelectElement).value).toBe(
        'fake',
      );
      expect(screen.queryByTestId('template-detail')).toBeNull();
    });

    it('saves the rules on screen under the name given', () => {
      const onSave = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onSaveTemplate={onSave}
        />,
      );
      fireEvent.click(screen.getByTestId('create-template-btn'));
      fireEvent.change(screen.getByTestId('template-name-input'), {
        target: { value: 'Support desk v2' },
      });
      fireEvent.click(screen.getByTestId('template-save'));

      expect(onSave).toHaveBeenCalledWith({
        name: 'Support desk v2',
        rules: [
          { fieldPattern: 'Contact.Email', ruleType: 'mask' },
          { fieldPattern: 'Contact.Phone', ruleType: 'fake' },
        ],
      });
    });

    it('closes the editor once the host has saved the template', () => {
      const props = { templates, onSaveTemplate: vi.fn() };
      const { rerender } = render(<AnonymizePanel orgName="dev1" {...props} />);
      fireEvent.click(screen.getByTestId('create-template-btn'));

      rerender(<AnonymizePanel orgName="dev1" {...props} savingTemplate />);
      expect(screen.getByTestId('template-editor')).toBeDefined();
      rerender(<AnonymizePanel orgName="dev1" {...props} savingTemplate={false} />);

      expect(screen.queryByTestId('template-editor')).toBeNull();
    });

    it('keeps the editor, and what was typed, when the host refuses the save', () => {
      const props = { templates, onSaveTemplate: vi.fn() };
      const { rerender } = render(<AnonymizePanel orgName="dev1" {...props} />);
      fireEvent.click(screen.getByTestId('create-template-btn'));
      fireEvent.change(screen.getByTestId('template-name-input'), { target: { value: 'Mine' } });

      rerender(<AnonymizePanel orgName="dev1" {...props} savingTemplate />);
      rerender(
        <AnonymizePanel
          orgName="dev1"
          {...props}
          savingTemplate={false}
          saveTemplateError='A template named "Mine" already exists. Pick another name.'
        />,
      );

      expect((screen.getByTestId('template-name-input') as HTMLInputElement).value).toBe('Mine');
    });

    it('goes back to the templates on Cancel, saving nothing', () => {
      const onSave = vi.fn();
      render(<AnonymizePanel orgName="dev1" templates={templates} onSaveTemplate={onSave} />);
      fireEvent.click(screen.getByTestId('create-template-btn'));
      fireEvent.click(within(screen.getByTestId('template-editor')).getByText('Cancel'));

      expect(screen.queryByTestId('template-editor')).toBeNull();
      expect(screen.getByTestId('template-select')).toBeDefined();
      expect(onSave).not.toHaveBeenCalled();
    });
  });

  describe('deleting a template', () => {
    it('offers no delete for a template that ships', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onDeleteTemplate={vi.fn()}
        />,
      );
      expect(screen.queryByTestId('delete-template-btn')).toBeNull();
      expect(screen.queryByTestId('template-saved-badge')).toBeNull();
    });

    it('deletes a template the user saved once the delete is confirmed', () => {
      const onDelete = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-saved-1"
          onDeleteTemplate={onDelete}
        />,
      );
      expect(screen.getByTestId('template-saved-badge').textContent).toBe('Saved');

      fireEvent.click(screen.getByTestId('delete-template-btn'));
      expect(onDelete).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('delete-template-confirm'));

      expect(onDelete).toHaveBeenCalledWith('tpl-saved-1');
    });

    it('asks a question naming the template, its button saying it deletes the template, on a line of its own below Apply', () => {
      // A bare red Confirm took the Delete's place on the row of Preview and
      // Apply, and read as confirming Apply.
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-saved-1"
          onApply={vi.fn()}
          onDeleteTemplate={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId('delete-template-btn'));

      const question = screen.getByTestId('delete-template-question');
      expect(question.querySelector('p')?.textContent).toBe(
        'Delete the template “Support desk”? Its rules are gone from this machine.',
      );
      const confirm = screen.getByTestId('delete-template-confirm');
      expect(confirm.textContent).toBe('Delete template');
      expect(confirm.getAttribute('aria-describedby')).toBe(question.querySelector('p')?.id);
      // Not on the row of Apply: the row holds Apply, the question does not.
      const applyRow = screen.getByTestId('apply-btn').parentElement as HTMLElement;
      expect(applyRow.contains(confirm)).toBe(false);
      expect(within(applyRow).queryByText('Confirm')).toBeNull();
    });

    it('gives the keyboard back to Delete template on Cancel, deleting nothing', () => {
      const onDelete = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-saved-1"
          onDeleteTemplate={onDelete}
        />,
      );
      fireEvent.click(screen.getByTestId('delete-template-btn'));
      fireEvent.click(screen.getByTestId('delete-template-cancel'));

      expect(screen.queryByTestId('delete-template-question')).toBeNull();
      expect(document.activeElement).toBe(screen.getByTestId('delete-template-btn'));
      expect(onDelete).not.toHaveBeenCalled();
    });

    it('does not carry a delete asked about one template over to the next one picked', () => {
      const second: ListedAnonymizationTemplate = {
        ...templates[1],
        id: 'tpl-saved-2',
        name: 'Other',
      };
      const all = [...templates, second];
      const { rerender } = render(
        <AnonymizePanel
          orgName="dev1"
          templates={all}
          selectedTemplateId="tpl-saved-1"
          onDeleteTemplate={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId('delete-template-btn'));
      expect(screen.getByTestId('delete-template-confirm')).toBeDefined();

      rerender(
        <AnonymizePanel
          orgName="dev1"
          templates={all}
          selectedTemplateId="tpl-saved-2"
          onDeleteTemplate={vi.fn()}
        />,
      );

      expect(screen.queryByTestId('delete-template-confirm')).toBeNull();
      expect(screen.getByTestId('delete-template-btn')).toBeDefined();
    });
  });

  describe('masking in slices', () => {
    /** What a coverage answers of an org whose contacts hold more rows than one backup does. */
    const sliced = {
      templateId: 'tpl-1',
      objects: [
        {
          objectApiName: 'Contact',
          count: 3_002,
          backedUp: 0,
          truncated: false,
          slicePlan: { objectApiName: 'Contact', size: 1_000, slices: 4 },
        },
        {
          objectApiName: 'Lead',
          count: 12,
          backedUp: 0,
          truncated: false,
          slicePlan: { objectApiName: 'Lead', size: 1_000, slices: 1 },
        },
      ],
      plan: {
        requests: 40,
        parts: { snapshots: 6, updates: 17, reads: 17 },
        bulkBatches: 0 as const,
        diskBytes: 1_258_291,
        diskFree: 412 * 1024 ** 3,
        seconds: 190,
        apiBudget: { verdict: 'fits' as const, remaining: 4_861_233, max: 5_000_000 },
      },
    };

    /** The same org with a run of the template in slices left open on it. */
    const open = {
      ...sliced,
      checkpoint: { id: 'ck-1', savedAt: '2026-11-14T10:00:00.000Z' },
      sliceSet: {
        setId: 'set-1',
        savedAt: '2026-11-14T10:00:00.000Z',
        done: 2,
        total: 4,
        state: 'open' as const,
        size: 1_000,
      },
    };

    /** Open Apply's confirmation and type the org's name. */
    function confirmApply(): void {
      fireEvent.click(screen.getByTestId('apply-btn'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    }

    it('counts the slices of each object in the coverage, with what the run would cost', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={sliced}
        />,
      );

      expect(screen.getByTestId('restore-coverage-slices-Contact').textContent).toBe('4 slices');
      expect(screen.getByTestId('restore-coverage-slices-Lead').textContent).toBe('1 slice');
      expect(screen.getByTestId('coverage-slice-plan-Contact').textContent).toBe(
        'Contact: 4 slices of up to 1,000 records',
      );
      expect(screen.getByTestId('coverage-slice-plan-requests').textContent).toBe(
        'Requests: about 40 (backups 6, updates 17, reads 17) of the 4,861,233 the org has ' +
          'left today: they fit.',
      );
      expect(screen.getByTestId('coverage-slice-plan-bulk').textContent).toBe(
        'Bulk API batches: none. The run writes over REST, 200 records a call.',
      );
      expect(screen.getByTestId('coverage-slice-plan-disk').textContent).toBe(
        'Disk: about 1.2 MB on this machine, 412 GB free.',
      );
    });

    it('asks for the slices before Apply masks an object past one backup, the plan above the box', () => {
      const onApply = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={sliced}
          onApply={onApply}
        />,
      );
      confirmApply();

      expect(screen.getByTestId('confirm-slice-plan-Contact')).toBeDefined();
      const box = screen.getByTestId('confirm-slices-toggle') as HTMLInputElement;
      expect(box.checked).toBe(false);
      // The name typed does not arm it: the box is asked for first.
      expect(screen.getByTestId('danger-held').textContent).toContain('Tick “Mask in slices”');
      expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(true);

      fireEvent.click(box);
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(onApply).toHaveBeenCalledWith('tpl-1', { snapshot: true, slices: true });
    });

    it('says the confirmation holds the org in this window alone, not against the command line', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={sliced}
        />,
      );
      confirmApply();

      expect(screen.getByTestId('confirm-slices-lock').textContent).toBe(
        'While the run goes, this window refuses any other backup or restore of dev1. That ' +
          'hold lives in this window alone: a restore from the command line or from another ' +
          'window is not held off, so start none until the run ends.',
      );
    });

    it('asks for no slice of a run that keeps no value, which says what it cannot bring back', () => {
      const onApply = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={sliced}
          onApply={onApply}
        />,
      );
      confirmApply();
      fireEvent.click(screen.getByTestId('confirm-keep-values-toggle'));

      expect(screen.queryByTestId('confirm-slices')).toBeNull();
      expect(screen.getByTestId('confirm-unrestorable')).toBeDefined();
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(onApply).toHaveBeenCalledWith('tpl-1', { snapshot: false });
    });

    it('asks for no slice when every object fits one backup', () => {
      const onApply = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{ ...sliced, objects: [sliced.objects[1]] }}
          onApply={onApply}
        />,
      );
      confirmApply();

      expect(screen.queryByTestId('confirm-slices')).toBeNull();
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(onApply).toHaveBeenCalledWith('tpl-1', { snapshot: true });
    });

    it('holds Apply while a run in slices is open, saying why where the keyboard lands', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={open}
          onResume={vi.fn()}
          onAbandon={vi.fn()}
        />,
      );

      const apply = screen.getByTestId('apply-btn');
      expect(apply.getAttribute('aria-disabled') ?? String(apply.hasAttribute('disabled'))).toBe(
        'true',
      );
      const reason = document.getElementById(apply.getAttribute('aria-describedby') ?? '');
      expect(reason?.textContent).toContain('2 of 4 slices of up to 1,000 records gone through');
      expect(reason?.textContent).toContain(
        'Apply waits until it is resumed to its end or abandoned.',
      );
      fireEvent.click(apply);
      expect(screen.queryByTestId('danger-title')).toBeNull();
    });

    it('resumes the set in slices, with no snapshot of its own', () => {
      const onResume = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={open}
          onResume={onResume}
        />,
      );
      expect(screen.getByTestId('resume-btn').textContent).toBe('Resume the run in slices');
      fireEvent.click(screen.getByTestId('resume-btn'));
      expect(screen.queryByTestId('confirm-keep-values')).toBeNull();
      expect(screen.getByTestId('confirm-slices-lock')).toBeDefined();
      // Each slice left is backed up as it goes: its records were said lost.
      expect(screen.queryByTestId('confirm-unrestorable')).toBeNull();
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(onResume).toHaveBeenCalledWith('tpl-1', 'ck-1', undefined, { slices: true });
    });

    it('says how many records put back since the open run masks again, once it can be resumed', () => {
      const panel = (coverage: typeof open & { sliceSet: { putBack?: number } }) => (
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={coverage}
          onResume={vi.fn()}
          onAbandon={vi.fn()}
        />
      );
      const { rerender } = render(panel(open));
      expect(screen.getByTestId('slices-open').textContent).not.toContain('put back');

      rerender(panel({ ...open, sliceSet: { ...open.sliceSet, putBack: 1_200 } }));
      expect(screen.getByTestId('slices-open').textContent).toContain(
        '1,200 records its slices had masked were put back since: resumed, it masks them again. ' +
          'Apply waits until it is resumed to its end or abandoned.',
      );
    });

    it('offers no Resume of an open run whose backup is lost, says why, and that it is abandoned', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{ ...open, checkpoint: undefined, resumeRefused: 'Its file is gone.' }}
          onResume={vi.fn()}
          onAbandon={vi.fn()}
        />,
      );

      expect(screen.queryByTestId('resume-btn')).toBeNull();
      expect(screen.getByTestId('resume-refused').textContent).toContain('Its file is gone.');
      const notice = screen.getByTestId('slices-open').textContent;
      expect(notice).toContain(
        'It can no longer be resumed: Apply waits until it is abandoned, then masks every ' +
          'record again.',
      );
      expect(notice).not.toContain('rules having changed');
      expect(screen.getByTestId('abandon-btn')).toBeDefined();
    });

    it('gives the open run up only once its question is answered', () => {
      const onAbandon = vi.fn();
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={open}
          onAbandon={onAbandon}
        />,
      );
      // No checkpoint to resume from here: Abandon is the way out, said so.
      expect(screen.getByTestId('slices-open').textContent).toContain(
        'Apply waits until it is resumed to its end or abandoned.',
      );
      fireEvent.click(screen.getByTestId('abandon-btn'));
      expect(onAbandon).not.toHaveBeenCalled();
      expect(screen.getByTestId('danger-title').textContent).toBe(
        'Abandon the run in slices of “GDPR Template” on dev1?',
      );
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(onAbandon).toHaveBeenCalledWith('tpl-1', 'set-1');
    });

    it('says before the open run is given up which records the org may still mask', () => {
      const until = new Date(Date.now() + 5 * 60_000).toISOString();
      const unanswered = { records: 200, until, inBackup: true as const };
      const of = { templateId: 'tpl-1', objects: ['Contact'] };
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          coverage={{
            ...open,
            waiting: [
              { ...of, id: 'run-9', unanswered: { records: 7 } },
              { ...of, id: 'run-2', setId: 'set-1', unanswered },
            ],
          }}
          onAbandon={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId('abandon-btn'));
      expect(screen.getByText(/those no slice reached, keep their values/).textContent).toMatch(
        /the org may still mask the 200 records it was sent\. Restore its backup from then on/,
      );
    });

    it('says the slice a run backs up, then the one it masks, in the reader’s words', () => {
      const { rerender } = render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          isApplying
          progress={{ percentage: 30, step: 'Backing up Contact slice 2 of about 4' }}
        />,
      );
      expect(screen.getByTestId('anonymize-progress-step').textContent).toBe(
        'Backing up Contact, slice 2 of about 4',
      );

      rerender(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          isApplying
          progress={{ percentage: 37, step: 'Anonymized Contact slice 2 of about 4 (412/1000)' }}
        />,
      );
      expect(screen.getByTestId('anonymize-progress-step').textContent).toBe(
        'Masking Contact, slice 2 of about 4, records: 412 of 1,000',
      );

      rerender(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          isApplying
          progress={{ percentage: 48, step: 'Anonymized Lead (401/831)' }}
        />,
      );
      expect(screen.getByTestId('anonymize-progress-step').textContent).toBe(
        'Masking Lead, records: 401 of 831',
      );
    });

    it('lists what a run in slices left, the rows created late, and the way to its set', () => {
      const onOpenSet = vi.fn();
      const slice = (index: number, state: 'masked' | 'pending') => ({
        index,
        objectApiName: 'Contact',
        snapshotId: `set-1-s000${index}`,
        rows: state === 'masked' ? 1_000 : 0,
        masked: state === 'masked' ? 1_000 : 0,
        refused: 0,
        deletedSince: index === 2 ? 1 : 0,
        nothingToMask: 0,
        state,
      });
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          onOpenSet={onOpenSet}
          sliceRun={{
            result: {
              setId: 'set-1',
              size: 1_000,
              state: 'open',
              objects: [
                {
                  objectApiName: 'Contact',
                  slices: [
                    slice(1, 'masked'),
                    // A rule of the org took none of its records.
                    { ...slice(2, 'masked'), masked: 0, refused: 1_000 },
                    slice(3, 'pending'),
                  ],
                },
              ],
              lateRecords: 1,
              requestsSpent: 40,
              stoppedOnBudget: true,
              slicesLeft: true,
            },
          }}
        />,
      );

      expect(screen.getByTestId('anonymize-slices-summary').textContent).toBe(
        '2 of 3 slices of up to 1,000 records gone through, each backed up just before it was ' +
          'masked. The org refused 1,000 records of these slices, which keep their values.',
      );
      expect(
        within(screen.getByTestId('anonymize-slices-table-2')).getAllByRole('cell')[4].textContent,
      ).toBe('1');
      expect(screen.getByTestId('anonymize-slices-late').textContent).toContain(
        '1 record was created during the run in a range a slice had masked',
      );
      expect(screen.getByTestId('anonymize-slices-budget')).toBeDefined();
      expect(screen.getByTestId('anonymize-slices-left')).toBeDefined();
      fireEvent.click(screen.getByTestId('anonymize-open-set'));
      expect(onOpenSet).toHaveBeenCalledWith('set-1');
    });

    it('says what stopped a run between two slices, and offers Resume but where it would stop there again', () => {
      const shown = (stoppedFor: RunNotice): React.ReactElement => (
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          sliceRun={{
            result: {
              setId: 'set-1',
              size: 1_000,
              state: 'open',
              objects: [{ objectApiName: 'Contact', slices: [] }],
              lateRecords: 0,
              requestsSpent: 40,
              stoppedFor,
              slicesLeft: true,
            },
          }}
        />
      );
      const { rerender } = render(
        shown({
          code: 'SLICE_DISK_SHORT',
          params: { needed: 4 * 1024 ** 3, free: 1024 ** 3 },
          message: 'host words',
        }),
      );
      expect(screen.getByTestId('anonymize-slices-stopped').textContent).toContain(
        'takes about 4 GB, and the disk has 1 GB free',
      );
      expect(screen.getByTestId('anonymize-slices-left')).toBeDefined();

      rerender(
        shown({
          code: 'SLICES_EXCEEDED',
          params: { object: 'Contact', most: 2_000, size: 1_000 },
          message: 'host words',
        }),
      );
      expect(screen.getByTestId('anonymize-slices-stopped').textContent).toContain(
        'Contact grew while it ran, and holds more rows than 2,000 slices of 1,000 do',
      );
      expect(screen.queryByTestId('anonymize-slices-left')).toBeNull();
    });

    it('says that what came during a run was not counted, and that Resume counts and masks it', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          sliceRun={{
            result: {
              setId: 'set-1',
              size: 1_000,
              state: 'open',
              objects: [{ objectApiName: 'Contact', slices: [] }],
              lateRecords: 0,
              lateNotCounted: ['Contact', 'Lead'],
              requestsSpent: 40,
              slicesLeft: false,
            },
          }}
        />,
      );

      expect(screen.getByTestId('anonymize-slices-late-not-counted').textContent).toBe(
        'Records created during the run in a range a slice had masked, or past the last, could ' +
          'not be counted for Contact, Lead: none of them was masked. Resume counts them again, ' +
          'and masks those it finds.',
      );
      expect(screen.queryByTestId('anonymize-slices-left')).toBeNull();
    });

    it('says of a run whose slices all went through that its last check alone is left, and what Resume takes to make it', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          sliceRun={{
            result: {
              setId: 'set-1',
              size: 1_000,
              state: 'open',
              objects: [{ objectApiName: 'Contact', slices: [] }],
              lateRecords: 0,
              lateNotCounted: ['Contact'],
              requestsSpent: 95_000,
              stoppedOnBudget: true,
              lastCheckLeft: { requests: 23 },
              slicesLeft: false,
            },
          }}
        />,
      );

      expect(screen.getByTestId('anonymize-slices-last-check').textContent).toBe(
        'Every record the run counted is in a slice it went through. One check is left, of the ' +
          'records created while it ran, which no slice holds: the run stopped after 95,000 ' +
          "requests, before it went past what it was given, or past the share of the org's day " +
          'it leaves to integrations. Resume makes it (requests: about 23).',
      );
      // Said once, and not as a slice to come.
      for (const other of ['budget', 'late-not-counted', 'left']) {
        expect(screen.queryByTestId(`anonymize-slices-${other}`)).toBeNull();
      }
    });

    it('says of a last check left with records the org refused that Resume sends them again first', () => {
      const slices = [1, 4].map((refused, index) => ({
        index,
        objectApiName: 'Contact',
        snapshotId: `set-1-${index}`,
        state: 'masked' as const,
        rows: 200,
        masked: 200 - refused,
        refused,
        deletedSince: 0,
        nothingToMask: 0,
      }));
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          sliceRun={{
            result: {
              setId: 'set-1',
              size: 200,
              state: 'open',
              objects: [{ objectApiName: 'Contact', slices }],
              lateRecords: 0,
              lateNotCounted: ['Contact'],
              requestsSpent: 40,
              stoppedOnBudget: true,
              lastCheckLeft: { requests: 28 },
              slicesLeft: false,
            },
          }}
        />,
      );

      const said = screen.getByTestId('anonymize-slices-last-check').textContent;
      expect(said).toContain('in a slice it went through, 5 of them refused by the org. One check');
      expect(said).toContain(
        'Resume sends the refused records again, then makes the check (requests: about 28).',
      );
    });

    it('says what giving a run up left', () => {
      render(
        <AnonymizePanel
          orgName="dev1"
          templates={templates}
          selectedTemplateId="tpl-1"
          sliceRun={{
            abandoned: true,
            unanswered: { records: 200, inBackup: true },
            result: {
              setId: 'set-1',
              size: 1_000,
              state: 'abandoned',
              objects: [
                {
                  objectApiName: 'Contact',
                  slices: [
                    {
                      index: 1,
                      objectApiName: 'Contact',
                      snapshotId: 'set-1-s0001',
                      rows: 1_000,
                      masked: 1_000,
                      refused: 0,
                      deletedSince: 0,
                      nothingToMask: 0,
                      state: 'masked',
                    },
                  ],
                },
              ],
              lateRecords: 0,
              requestsSpent: 0,
              slicesLeft: true,
            },
          }}
        />,
      );

      expect(screen.getByTestId('anonymize-slices-summary').textContent).toBe(
        'Run given up: nothing more is masked. The records masked by the 1 slice it went through ' +
          'stay masked with its backup, which Restore puts back until it expires; those the org ' +
          'refused, and those no slice reached, keep their values. The call it stopped during got ' +
          'no answer: the org may have masked the 200 records it was sent. Restore its backup to ' +
          'get their values back.',
      );
      expect(screen.queryByTestId('anonymize-slices-left')).toBeNull();
    });
  });
});
