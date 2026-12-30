import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '../../i18n';
import type { SalesforceOrg } from '@sandforge/shared';
import { SyncConfigFileActions, SyncConfigImport } from './SyncConfigFiles';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';

interface MutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  reset: ReturnType<typeof vi.fn>;
  requestId: string | null;
}

/** The mutation each request type gets, by its type. */
const mutations: Record<string, MutationState> = {};
const save = vi.fn();

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => mutations[type],
}));

vi.mock('../../hooks/useFileSave', () => ({
  useFileSave: () => ({ save, saving: false }),
}));

function mutation(): MutationState {
  return {
    mutate: vi.fn(),
    data: null,
    loading: false,
    error: null,
    errorCode: null,
    reset: vi.fn(),
    requestId: null,
  };
}

function org(id: string, alias: string): SalesforceOrg {
  return {
    id,
    alias,
    username: `${alias}@example.com`,
    orgType: 'Sandbox',
    tags: [],
    metadata: {},
  } as unknown as SalesforceOrg;
}

/** A configuration as the host loads it back. */
const LOADED = {
  id: 'cfg-1',
  name: 'Accounts',
  description: '',
  sourceOrgId: 'org-a',
  targetOrgId: 'org-b',
  direction: 'source_to_target',
  mode: 'full',
  objects: [{ objectApiName: 'Account', fieldMappings: [], transformRules: [], batchSize: 200 }],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  anonymize: false,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

beforeEach(() => {
  save.mockReset();
  mutations['sync:config:load'] = mutation();
  mutations['sync:config:save'] = mutation();
  useOrgStore.setState({ orgs: [org('org-a', 'uat'), org('org-b', 'dev-1')] });
});

describe('SyncConfigFileActions', () => {
  const row = { id: 'cfg-1', name: 'Accounts', sourceOrgId: 'org-a', targetOrgId: 'org-b' };

  it('reads the configuration back, then writes it as a file of the project, its orgs as roles', () => {
    const { rerender } = render(<SyncConfigFileActions config={row} disabled={false} />);
    fireEvent.click(screen.getByTestId('export-config-cfg-1'));
    expect(mutations['sync:config:load']!.mutate).toHaveBeenCalledWith({ id: 'cfg-1' });
    expect(save).not.toHaveBeenCalled();

    mutations['sync:config:load'] = { ...mutation(), data: { config: LOADED } };
    rerender(<SyncConfigFileActions config={row} disabled={false} />);

    expect(save).toHaveBeenCalledTimes(1);
    const [name, text, extensions] = save.mock.calls[0] as [string, string, string[]];
    expect(name).toBe('accounts.sandforge-sync.json');
    expect(extensions).toEqual(['json']);
    const file = JSON.parse(text) as Record<string, unknown>;
    expect(file).toMatchObject({ id: 'cfg-1', sourceOrgId: 'source', targetOrgId: 'target' });
    // The configuration's own choice to anonymize is kept; the dates the editor saved it at are not.
    expect(file['anonymize']).toBe(false);
    expect(file).not.toHaveProperty('createdAt');
  });

  it('says why the configuration could not be read back, and writes nothing', () => {
    mutations['sync:config:load'] = { ...mutation(), error: 'The saved file cannot be read.' };
    render(<SyncConfigFileActions config={row} disabled={false} />);
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByTestId('export-config-error-cfg-1').textContent).toBe(
      'The saved file cannot be read.',
    );
  });

  it('says the configuration is gone when the host no longer holds it, and writes nothing', () => {
    mutations['sync:config:load'] = { ...mutation(), data: { config: null } };
    render(<SyncConfigFileActions config={row} disabled={false} />);
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByTestId('export-config-gone-cfg-1')).not.toBeNull();
  });

  it('copies the line that runs the file between the two orgs by their aliases, as a dry run', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    render(<SyncConfigFileActions config={row} disabled={false} />);
    fireEvent.click(screen.getByTestId('copy-config-line-cfg-1'));
    expect(writeText).toHaveBeenCalledWith(
      'npx sandforge sync --dry-run --source uat --target dev-1 ' +
        '--config-file accounts.sandforge-sync.json --store .sandforge/sync',
    );
  });

  it('copies the line with the mode everything when the editor anonymizes everything', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    useAnonymizationModeStore.setState({ setting: 'everything' });
    try {
      render(<SyncConfigFileActions config={row} disabled={false} />);
      fireEvent.click(screen.getByTestId('copy-config-line-cfg-1'));
    } finally {
      useAnonymizationModeStore.setState({ setting: undefined });
    }
    expect(writeText).toHaveBeenCalledWith(
      'npx sandforge sync --dry-run --source uat --target dev-1 ' +
        '--config-file accounts.sandforge-sync.json --store .sandforge/sync --anonymize-everything',
    );
  });

  it('names an org with no alias of its own <alias> on the line, never by its username, and says how to give it one', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    // The registry keeps the username for the alias of an org that has none.
    useOrgStore.setState({
      orgs: [
        org('org-a', 'uat'),
        {
          ...org('org-b', 'jane.doe@example.com'),
          username: 'jane.doe@example.com',
          organizationName: 'Acme Dev',
        } as SalesforceOrg,
      ],
    });
    render(<SyncConfigFileActions config={row} disabled={false} />);
    fireEvent.click(screen.getByTestId('copy-config-line-cfg-1'));
    expect(writeText).toHaveBeenCalledWith(
      'npx sandforge sync --dry-run --source uat --target "<alias>" ' +
        '--config-file accounts.sandforge-sync.json --store .sandforge/sync',
    );
    const note = screen.getByTestId('copy-config-line-cfg-1-no-alias').textContent;
    expect(note).toContain('Acme Dev');
    expect(note).toContain('sf alias set');
    expect(note).not.toContain('jane.doe');
  });

  it('says nothing of an alias when both orgs have one', () => {
    render(<SyncConfigFileActions config={row} disabled={false} />);
    expect(screen.queryByTestId('copy-config-line-cfg-1-no-alias')).toBeNull();
  });

  it('offers no line for a configuration whose orgs this machine does not hold', () => {
    render(<SyncConfigFileActions config={{ ...row, targetOrgId: 'org-gone' }} disabled={false} />);
    expect(screen.queryByTestId('copy-config-line-cfg-1')).toBeNull();
  });
});

describe('SyncConfigImport', () => {
  const pick = (text: string, name = 'accounts.sandforge-sync.json'): void => {
    fireEvent.change(screen.getByTestId('sync-config-import-input'), {
      target: { files: [new File([text], name, { type: 'application/json' })] },
    });
  };
  const fileOf = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({ ...LOADED, sourceOrgId: 'source', targetOrgId: 'target', ...extra });

  it('saves the file between the two orgs picked, whatever orgs it names', async () => {
    render(<SyncConfigImport saved={[]} disabled={false} />);
    pick(fileOf());
    await screen.findByTestId('sync-config-import-orgs');
    expect((screen.getByTestId('sync-config-import-save') as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.change(screen.getByTestId('sync-config-import-source'), {
      target: { value: 'org-a' },
    });
    fireEvent.change(screen.getByTestId('sync-config-import-target'), {
      target: { value: 'org-b' },
    });
    fireEvent.click(screen.getByTestId('sync-config-import-save'));

    const sent = mutations['sync:config:save']!.mutate.mock.calls[0]?.[0] as {
      config: Record<string, unknown>;
    };
    expect(sent.config).toMatchObject({
      id: 'cfg-1',
      name: 'Accounts',
      sourceOrgId: 'org-a',
      targetOrgId: 'org-b',
    });
    // The file as it is goes beside it: the host names a key of it no run reads.
    expect((sent as { file?: unknown }).file).toEqual(JSON.parse(fileOf()));
  });

  it('numbers a name another saved configuration has, and replaces one of the same id: the file wins', async () => {
    const { rerender } = render(
      <SyncConfigImport
        saved={[
          { id: 'cfg-other', name: 'Accounts' },
          { id: 'cfg-1', name: 'Old name' },
        ]}
        disabled={false}
      />,
    );
    pick(fileOf());
    await screen.findByTestId('sync-config-import-orgs');
    fireEvent.change(screen.getByTestId('sync-config-import-source'), {
      target: { value: 'org-a' },
    });
    fireEvent.change(screen.getByTestId('sync-config-import-target'), {
      target: { value: 'org-b' },
    });
    fireEvent.click(screen.getByTestId('sync-config-import-save'));
    const sent = mutations['sync:config:save']!.mutate.mock.calls[0]?.[0] as {
      config: Record<string, unknown>;
    };
    expect(sent.config['name']).toBe('Accounts (2)');

    mutations['sync:config:save'] = { ...mutation(), data: { success: true, id: 'cfg-1' } };
    rerender(
      <SyncConfigImport
        saved={[
          { id: 'cfg-other', name: 'Accounts' },
          { id: 'cfg-1', name: 'Old name' },
        ]}
        disabled={false}
      />,
    );
    expect(screen.getByTestId('sync-config-imported').textContent).toContain('Accounts (2)');
    expect(screen.getByTestId('sync-config-imported').textContent).toContain('replaced');
  });

  it('refuses, saving nothing, a file that is not JSON or holds no configuration', async () => {
    render(<SyncConfigImport saved={[]} disabled={false} />);
    pick('{', 'broken.json');
    await waitFor(() =>
      expect(screen.getByTestId('sync-config-import-error').textContent).toContain('broken.json'),
    );
    pick('{"rows":[]}', 'rows.json');
    await waitFor(() =>
      expect(screen.getByTestId('sync-config-import-error').textContent).toContain('rows.json'),
    );
    expect(screen.queryByTestId('sync-config-import-orgs')).toBeNull();
    expect(mutations['sync:config:save']!.mutate).not.toHaveBeenCalled();
  });

  it('says why the host refused the configuration the file holds', () => {
    mutations['sync:config:save'] = {
      ...mutation(),
      error: 'Invalid payload — config.objects.0.objectApiName: Invalid Salesforce API name',
    };
    render(<SyncConfigImport saved={[]} disabled={false} />);
    expect(screen.getByTestId('sync-config-import-error').textContent).toContain(
      'config.objects.0.objectApiName',
    );
  });

  it.each(['INVALID_PAYLOAD', 'TRANSFORM_RULE_NO_FIELD', 'TRANSFORM_RULE_BAD_PATTERN'])(
    'says that the file was not imported when what it holds is refused: %s',
    (errorCode) => {
      mutations['sync:config:save'] = { ...mutation(), error: 'A rule names no field.', errorCode };
      render(<SyncConfigImport saved={[]} disabled={false} />);
      expect(screen.getByTestId('sync-config-import-error').textContent).toBe(
        'A rule names no field. The file was not imported.',
      );
    },
  );

  it('does not say so of a save whose answer never came', () => {
    mutations['sync:config:save'] = { ...mutation(), error: 'No answer came.', errorCode: null };
    render(<SyncConfigImport saved={[]} disabled={false} />);
    expect(screen.getByTestId('sync-config-import-error').textContent).toBe('No answer came.');
  });
});
