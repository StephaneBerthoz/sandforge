import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '../../i18n';
import { MASKING_TEMPLATE_FILE_MAX_CHARS } from '@sandforge/shared';
import type { ListedAnonymizationTemplate } from '@sandforge/shared';
import { TemplateExportButton, TemplateImportButton } from './TemplateFileButtons';

interface MutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  reset: ReturnType<typeof vi.fn>;
  requestId: string | null;
}

let imported: MutationState;
const save = vi.fn();

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: () => imported,
}));

vi.mock('../../hooks/useFileSave', () => ({
  useFileSave: () => ({ save, saving: false }),
}));

const TEMPLATE: ListedAnonymizationTemplate = {
  id: 'tpl-hipaa-health',
  name: 'HIPAA Health Data',
  description: 'De-identify PHI.',
  complianceFramework: 'hipaa',
  rules: [
    { fieldPattern: 'Contact.Email', ruleType: 'hash', description: 'Hash email address.' },
    {
      fieldPattern: 'Contact.MailingPostalCode',
      ruleType: 'truncate',
      description: 'Truncate to first 3 digits.',
      config: { truncateLength: 3, truncateKeep: 'first' },
    },
  ],
};

beforeEach(() => {
  save.mockReset();
  imported = {
    mutate: vi.fn(),
    data: null,
    loading: false,
    error: null,
    errorCode: null,
    reset: vi.fn(),
    requestId: null,
  };
});

describe('TemplateExportButton', () => {
  it('saves the template as a JSON file of its rules, with no description and no salt', () => {
    render(<TemplateExportButton template={TEMPLATE} />);

    fireEvent.click(screen.getByTestId('template-export-btn'));

    expect(save).toHaveBeenCalledTimes(1);
    const [name, text, extensions] = save.mock.calls[0] as [string, string, string[]];
    expect(name).toBe('hipaa-health-data.masking.json');
    expect(extensions).toEqual(['json']);
    expect(JSON.parse(text)).toEqual({
      name: 'HIPAA Health Data',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'hash' },
        {
          fieldPattern: 'Contact.MailingPostalCode',
          ruleType: 'truncate',
          config: { truncateLength: 3, truncateKeep: 'first' },
        },
      ],
    });
    expect(text).not.toMatch(/salt/i);
  });
});

describe('TemplateImportButton', () => {
  /** Pick a file in the hidden input, as the dialog the button opens does. */
  const pick = (file: File): void => {
    fireEvent.change(screen.getByTestId('template-import-input'), { target: { files: [file] } });
  };

  it('sends the file picked, its name and its text, for the extension to read', async () => {
    render(<TemplateImportButton onImported={vi.fn()} />);
    const text = JSON.stringify({
      name: 'Mine',
      rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
    });

    pick(new File([text], 'mine.masking.json', { type: 'application/json' }));

    await waitFor(() =>
      expect(imported.mutate).toHaveBeenCalledWith({
        fileName: 'mine.masking.json',
        content: text,
      }),
    );
  });

  it('refuses a file larger than any template, and sends nothing', () => {
    render(<TemplateImportButton onImported={vi.fn()} />);

    pick(new File(['x'.repeat(MASKING_TEMPLATE_FILE_MAX_CHARS + 1)], 'huge.json'));

    expect(imported.mutate).not.toHaveBeenCalled();
    expect(screen.getByTestId('template-import-error').textContent).toContain(
      'huge.json is larger than a template file',
    );
  });

  it('hands the template imported over once', () => {
    const onImported = vi.fn();
    const answer = {
      template: { ...TEMPLATE, id: 'tpl-saved-1', name: 'HIPAA Health Data (2)', saved: true },
      renamedFrom: 'HIPAA Health Data',
    };
    const { rerender } = render(<TemplateImportButton onImported={onImported} />);
    imported = { ...imported, data: answer };
    rerender(<TemplateImportButton onImported={onImported} />);
    rerender(<TemplateImportButton onImported={onImported} />);

    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledWith(answer);
  });

  it('says what the extension refused the file for, rule by rule', () => {
    imported.error =
      'broken.json is not a masking template SandForge can import. Rule 2 (Contact.Phone): ' +
      'A Constant rule needs the value it writes, 1 to 255 characters.';
    imported.errorCode = 'TEMPLATE_FILE_INVALID';
    render(<TemplateImportButton onImported={vi.fn()} />);

    expect(screen.getByTestId('template-import-error').textContent).toContain(
      'Rule 2 (Contact.Phone)',
    );
  });
});
