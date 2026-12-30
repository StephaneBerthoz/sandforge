import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '../../i18n';
import { PREBUILT_SEED_TEMPLATES, seedTemplateFileText } from '@sandforge/shared';
import type { SalesforceOrg, SeedTemplate } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { SeedResultAsCode, SeedTemplateImport } from './SeedTemplateFiles';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

interface MutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  reset: ReturnType<typeof vi.fn>;
  requestId: string | null;
}

let importing: MutationState;
const save = vi.fn();
let saving = false;

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: () => importing,
}));

vi.mock('../../hooks/useFileSave', () => ({
  useFileSave: () => ({ save, saving }),
}));

/** A template the Seed panel ran: accounts, and contacts under each. */
const TEMPLATE: SeedTemplate = {
  id: 'run-1',
  name: 'Accounts and contacts',
  description: '',
  version: 1,
  strategy: 'faker',
  objects: [
    {
      objectApiName: 'Account',
      recordCount: 3,
      fieldRules: [],
      excludedFields: [],
      insertOrder: 0,
      batchSize: 200,
    },
  ],
  tags: [],
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

beforeEach(() => {
  save.mockReset();
  saving = false;
  importing = {
    mutate: vi.fn(),
    data: null,
    loading: false,
    error: null,
    errorCode: null,
    reset: vi.fn(),
    requestId: null,
  };
  useOrgStore.setState({
    orgs: [{ id: 'org-dev', alias: 'dev-1', tags: [] } as unknown as SalesforceOrg],
  });
});

describe('SeedTemplateImport', () => {
  const pick = (text: string, name = 'accounts.sandforge-seed.json'): void => {
    fireEvent.change(screen.getByTestId('seed-template-import-input'), {
      target: { files: [new File([text], name, { type: 'application/json' })] },
    });
  };

  it('sends the file picked, its name and its text, for the host to check and save', async () => {
    render(<SeedTemplateImport onImported={vi.fn()} />);
    const text = seedTemplateFileText(TEMPLATE);
    pick(text);
    await waitFor(() =>
      expect(importing.mutate).toHaveBeenCalledWith({
        fileName: 'accounts.sandforge-seed.json',
        content: text,
      }),
    );
  });

  it('sends nothing for a file that is not JSON or holds no objects, and says which', async () => {
    render(<SeedTemplateImport onImported={vi.fn()} />);
    pick('{', 'broken.json');
    await waitFor(() =>
      expect(screen.getByTestId('seed-template-import-error').textContent).toContain('broken.json'),
    );
    pick('{"name":"x"}', 'nothing.json');
    await waitFor(() =>
      expect(screen.getByTestId('seed-template-import-error').textContent).toContain(
        'nothing.json',
      ),
    );
    expect(importing.mutate).not.toHaveBeenCalled();
  });

  it('lists the template saved, and says one of the same id was replaced', () => {
    const onImported = vi.fn();
    importing = {
      ...importing,
      data: { success: true, id: 'tpl-9', name: 'Accounts and contacts', replaced: true },
    };
    render(<SeedTemplateImport onImported={onImported} />);
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('seed-template-imported').textContent).toContain(
      'Accounts and contacts',
    );
    expect(screen.getByTestId('seed-template-imported').textContent).toContain('replaced');
    expect(screen.getByTestId('seed-template-imported').textContent).not.toContain('blank');
  });

  it('names the fields the file leaves blank, which the org gives their default', () => {
    importing = {
      ...importing,
      data: {
        success: true,
        id: 'tpl-9',
        name: 'Accounts and contacts',
        replaced: false,
        blankFields: ['Contact.Title', 'Contact.Phone'],
      },
    };
    render(<SeedTemplateImport onImported={vi.fn()} />);
    expect(screen.getByTestId('seed-template-imported').textContent).toContain(
      'Left blank in the file: Contact.Title, Contact.Phone. The org gives each its default ' +
        'value, if it has one.',
    );
  });

  it('names where the host refused the file, and lists nothing new', () => {
    const onImported = vi.fn();
    importing = {
      ...importing,
      data: { success: false, issues: ['objects.0.objectApiName: Invalid Salesforce API name'] },
    };
    render(<SeedTemplateImport onImported={onImported} />);
    expect(onImported).not.toHaveBeenCalled();
    expect(screen.getByTestId('seed-template-import-refused').textContent).toContain(
      'objects.0.objectApiName',
    );
  });
});

describe('SeedResultAsCode', () => {
  it('exports the run’s template as the file --template-file reads', () => {
    render(<SeedResultAsCode template={TEMPLATE} orgId="org-dev" />);
    fireEvent.click(screen.getByTestId('btn-export-run-template'));
    const [name, text] = save.mock.calls[0] as [string, string];
    expect(name).toBe('accounts-and-contacts.sandforge-seed.json');
    expect(JSON.parse(text)).toMatchObject({ id: 'run-1', objects: TEMPLATE.objects });
  });

  it('keeps the keyboard on the export while VS Code asks where to save', () => {
    const { rerender } = render(<SeedResultAsCode template={TEMPLATE} orgId="org-dev" />);
    pressFromTheKeyboard(screen.getByTestId('btn-export-run-template'));
    saving = true;
    rerender(<SeedResultAsCode template={TEMPLATE} orgId="org-dev" />);

    fireEvent.click(screen.getByTestId('btn-export-run-template'));

    expect(save).toHaveBeenCalledTimes(1);
    expect(keyboardOn()).toBe('btn-export-run-template');
  });

  it('shows the line that seeds the org again from the template’s file, a dry run first', () => {
    render(<SeedResultAsCode template={TEMPLATE} orgId="org-dev" />);
    expect(screen.getByTestId('seed-result-code-text').textContent).toBe(
      'npx sandforge seed --dry-run --target dev-1 ' +
        '--template-file accounts-and-contacts.sandforge-seed.json',
    );
    expect(screen.getByTestId('seed-result-code-hint').textContent).toContain(
      'accounts-and-contacts.sandforge-seed.json',
    );
  });

  it('copies the resource of sandforge.yaml, its objects in its own words', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    render(<SeedResultAsCode template={TEMPLATE} orgId="org-dev" />);
    fireEvent.click(screen.getByTestId('seed-result-code-yaml'));
    expect(writeText).toHaveBeenCalledWith(
      [
        'resources:',
        '  accounts-and-contacts:',
        '    kind: "seed"',
        '    objects:',
        '      - object: "Account"',
        '        count: 3',
        '',
      ].join('\n'),
    );
  });

  it('gives no line for an org no longer in the registry, and still exports the template', () => {
    render(<SeedResultAsCode template={TEMPLATE} orgId="org-gone" />);
    expect(screen.queryByTestId('seed-result-code')).toBeNull();
    expect(screen.getByTestId('btn-export-run-template')).toBeDefined();
  });

  it('names a built-in template run as it ships by its id, and its file by the name the gallery shows', () => {
    const [builtIn] = PREBUILT_SEED_TEMPLATES;
    if (builtIn === undefined) throw new Error('no built-in template');
    render(<SeedResultAsCode template={builtIn} orgId="org-dev" />);
    expect(screen.getByTestId('seed-result-code-text').textContent).toBe(
      `npx sandforge seed --dry-run --target dev-1 --template ${builtIn.id}`,
    );
    fireEvent.click(screen.getByTestId('btn-export-run-template'));
    const [name] = save.mock.calls[0] as [string];
    expect(name).not.toContain('seed-templates');
    expect(name.endsWith('.sandforge-seed.json')).toBe(true);
  });
});
