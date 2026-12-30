import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { FrozenConfigFiles } from './FrozenConfigFile';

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

const TEXT = '{\n  "rootObject": "Case",\n  "axes": [],\n  "edgeCases": []\n}\n';

beforeEach(() => {
  save.mockReset();
  mutations['frozen:config:export'] = mutation();
  mutations['frozen:config:import'] = mutation();
});

describe('FrozenConfigFiles — export', () => {
  it('writes the file the host made of the saved configuration, once, and says what it left out', () => {
    const onImported = vi.fn();
    const { rerender } = render(<FrozenConfigFiles disabled={false} onImported={onImported} />);
    fireEvent.click(screen.getByTestId('frozen-config-export'));
    expect(mutations['frozen:config:export']!.mutate).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();

    mutations['frozen:config:export'] = {
      ...mutation(),
      data: {
        fileName: 'case.sandforge-frozen.json',
        text: TEXT,
        leftOut: ['sasDir', 'datasetDir'],
        rulesFile: { kind: 'relative', path: 'frozen/rules.json' },
      },
    };
    rerender(<FrozenConfigFiles disabled={false} onImported={onImported} />);
    rerender(<FrozenConfigFiles disabled={false} onImported={onImported} />);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('case.sandforge-frozen.json', TEXT, ['json']);
    const note = screen.getByTestId('frozen-config-export-note').textContent ?? '';
    expect(note).toContain('sasDir, datasetDir');
    expect(note).toContain('frozen/rules.json');
  });

  it('says why the extension gave no file, and writes none', () => {
    mutations['frozen:config:export'] = { ...mutation(), error: 'The settings cannot be read.' };
    render(<FrozenConfigFiles disabled={false} onImported={vi.fn()} />);
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByTestId('frozen-config-export-error').textContent).toBe(
      'The settings cannot be read.',
    );
  });

  it('says a rules file outside the workspace is left out, and what reads rules then', () => {
    mutations['frozen:config:export'] = {
      ...mutation(),
      data: {
        fileName: 'case.sandforge-frozen.json',
        text: TEXT,
        leftOut: [],
        rulesFile: { kind: 'leftOut' },
      },
    };
    render(<FrozenConfigFiles disabled={false} onImported={vi.fn()} />);
    expect(screen.getByTestId('frozen-config-export-note').textContent).toContain(
      'outside the workspace',
    );
  });

  it('writes nothing for a configuration the schema refuses, and says where', async () => {
    mutations['frozen:config:export'] = {
      ...mutation(),
      data: { refusals: [{ path: 'maxNodes', message: 'Too small: expected number to be >=10' }] },
    };
    render(<FrozenConfigFiles disabled={false} onImported={vi.fn()} />);
    expect(save).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId('frozen-config-export-refused').textContent).toContain(
        'maxNodes: It is too low: 10 at least.',
      ),
    );
  });

  it('offers no export while the configuration is not saved', () => {
    render(<FrozenConfigFiles disabled heldBy="why" onImported={vi.fn()} />);
    const button = screen.getByTestId('frozen-config-export');
    expect(
      button.getAttribute('aria-disabled') ?? String((button as HTMLButtonElement).disabled),
    ).toBe('true');
    fireEvent.click(button);
    expect(mutations['frozen:config:export']!.mutate).not.toHaveBeenCalled();
  });
});

describe('FrozenConfigFiles — import', () => {
  const pick = (text: string, name = 'case.sandforge-frozen.json'): void => {
    fireEvent.change(screen.getByTestId('frozen-config-import-input'), {
      target: { files: [new File([text], name, { type: 'application/json' })] },
    });
  };

  it('sends the file to the host, then says it replaced the configuration and what stayed', async () => {
    const onImported = vi.fn();
    const { rerender } = render(<FrozenConfigFiles disabled={false} onImported={onImported} />);
    pick(TEXT);
    await waitFor(() =>
      expect(mutations['frozen:config:import']!.mutate).toHaveBeenCalledWith({
        config: { rootObject: 'Case', axes: [], edgeCases: [] },
      }),
    );

    mutations['frozen:config:import'] = {
      ...mutation(),
      data: { saved: true, kept: ['sasDir'], rulesFilePath: '/work/project/frozen/rules.json' },
    };
    rerender(<FrozenConfigFiles disabled={false} onImported={onImported} />);

    const said = screen.getByTestId('frozen-config-imported').textContent ?? '';
    expect(said).toContain('case.sandforge-frozen.json');
    expect(said).toContain('sasDir');
    expect(said).toContain('/work/project/frozen/rules.json');
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it('names where the host refused the file, the file as a whole included', async () => {
    const { rerender } = render(<FrozenConfigFiles disabled={false} onImported={vi.fn()} />);
    pick(TEXT);
    await waitFor(() => expect(mutations['frozen:config:import']!.mutate).toHaveBeenCalled());
    mutations['frozen:config:import'] = {
      ...mutation(),
      data: {
        saved: false,
        refusals: [
          { path: '', message: 'Unrecognized key: "sasDirectory"' },
          { path: 'budgetMaxRecords', message: 'Too small: expected number to be >=1' },
        ],
      },
    };
    rerender(<FrozenConfigFiles disabled={false} onImported={vi.fn()} />);

    const refused = screen.getByTestId('frozen-config-import-error');
    await waitFor(() =>
      expect([...refused.querySelectorAll('li')].map((line) => line.textContent)).toEqual([
        'It holds what SandForge does not know: "sasDirectory".',
        'budgetMaxRecords: It is too low: 1 at least.',
      ]),
    );
  });

  it('says why the host refused the file in the language of the page', async () => {
    // It printed the English of the schema under a French title.
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    try {
      const { rerender } = render(<FrozenConfigFiles disabled={false} onImported={vi.fn()} />);
      pick(TEXT);
      await waitFor(() => expect(mutations['frozen:config:import']!.mutate).toHaveBeenCalled());
      mutations['frozen:config:import'] = {
        ...mutation(),
        data: {
          saved: false,
          refusals: [
            { path: 'budgetMaxRecords', message: 'Too small: expected number to be >=1' },
            {
              path: 'rulesFilePath',
              message:
                "frozen/rules.json is named from the workspace's root, and no folder is open: open " +
                "the project's folder, or give the rules file from the root of the disk",
            },
          ],
        },
      };
      rerender(<FrozenConfigFiles disabled={false} onImported={vi.fn()} />);

      const refused = screen.getByTestId('frozen-config-import-error');
      await waitFor(() =>
        expect([...refused.querySelectorAll('li')].map((line) => line.textContent)).toEqual([
          'budgetMaxRecords : Trop petit : 1 au moins.',
          "rulesFilePath : frozen/rules.json est nommé depuis la racine de l'espace de travail, et " +
            "aucun dossier n'est ouvert. Ouvrez le dossier du projet, ou donnez le fichier de règles " +
            'depuis la racine du disque.',
        ]),
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('sends nothing for a file that is no configuration', async () => {
    render(<FrozenConfigFiles disabled={false} onImported={vi.fn()} />);
    pick('{"axes":', 'broken.json');
    expect((await screen.findByTestId('frozen-config-import-error')).textContent).toContain(
      'broken.json',
    );
    pick('{"axes":[]}', 'other.json');
    expect((await screen.findByTestId('frozen-config-import-error')).textContent).toContain(
      'rootObject',
    );
    expect(mutations['frozen:config:import']!.mutate).not.toHaveBeenCalled();
  });
});
