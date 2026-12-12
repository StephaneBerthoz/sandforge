import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { PipelineDefinition } from '@sandforge/shared';
import { PipelineHeader, PIPELINE_NAME_MAX } from './PipelineHeader';
import type { PipelineHeaderProps } from './PipelineHeader';

const PIPELINE: PipelineDefinition = {
  id: 'pipe-1',
  name: 'Nightly refresh',
  description: '',
  version: 1,
  steps: [],
  triggers: [],
  variables: [],
  tags: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

function renderHeader(overrides: Partial<PipelineHeaderProps> = {}) {
  const props: PipelineHeaderProps = {
    pipeline: PIPELINE,
    stepCount: 3,
    unsaved: false,
    saving: false,
    running: false,
    runBlocked: false,
    blockedNoticeId: 'blocked-note',
    listOpen: false,
    listId: 'saved-list',
    onCreate: vi.fn(),
    onToggleList: vi.fn(),
    onRename: vi.fn(),
    onSave: vi.fn(),
    onRun: vi.fn(),
    ...overrides,
  };
  render(<PipelineHeader {...props} />);
  return props;
}

describe('PipelineHeader', () => {
  afterEach(async () => {
    await act(() => i18n.changeLanguage('en'));
  });

  it('offers only New pipeline, and no name, while no pipeline is open', () => {
    const props = renderHeader({ pipeline: undefined, stepCount: 0 });

    // One name for one action: it read Create Pipeline here and New beside a
    // pipeline, two buttons that do the same thing.
    expect(screen.getByTestId('create-pipeline-btn').textContent).toBe('New pipeline');
    fireEvent.click(screen.getByTestId('create-pipeline-btn'));

    expect(props.onCreate).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('pipeline-name-input')).toBeNull();
    for (const id of ['new-pipeline-btn', 'open-pipeline-btn', 'save-pipeline-btn']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    // The launcher's phrase for Automation, under its bolt.
    expect(screen.getByTestId('page-header-subtitle').textContent).toBe(
      'Chain steps into a pipeline, run on demand, on a schedule or after a refresh',
    );
    expect(screen.getByTestId('icon-zap')).toBeDefined();
  });

  it('holds the name of the pipeline in a labelled field, and renames it as it is typed', () => {
    const props = renderHeader();

    const field = screen.getByLabelText('Pipeline name') as HTMLInputElement;
    expect(field.value).toBe('Nightly refresh');
    expect(field.maxLength).toBe(PIPELINE_NAME_MAX);
    fireEvent.change(field, { target: { value: 'Nightly refresh of UAT' } });

    expect(props.onRename).toHaveBeenCalledWith('Nightly refresh of UAT');
    expect(screen.getByTestId('pipeline-meta').textContent).toBe('v1 · 3 steps');
  });

  it('puts New, Open…, Save and Run side by side, each to its own handler', () => {
    const props = renderHeader();

    fireEvent.click(screen.getByRole('button', { name: 'New pipeline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Pipeline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run Pipeline' }));

    expect(props.onCreate).toHaveBeenCalledTimes(1);
    expect(props.onToggleList).toHaveBeenCalledTimes(1);
    expect(props.onSave).toHaveBeenCalledTimes(1);
    expect(props.onRun).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('create-pipeline-btn')).toBeNull();
  });

  it('says when the pipeline holds unsaved changes, and only then', () => {
    renderHeader({ unsaved: true });
    expect(screen.getByTestId('pipeline-unsaved').textContent).toBe('Unsaved changes');
  });

  it('shows no unsaved mark on a pipeline as saved', () => {
    renderHeader({ unsaved: false });
    expect(screen.queryByTestId('pipeline-unsaved')).toBeNull();
  });

  it('refuses to save or run a pipeline whose name is blank, and says why', () => {
    renderHeader({ pipeline: { ...PIPELINE, name: '   ' } });

    const error = screen.getByRole('alert');
    expect(error.textContent).toBe('Name the pipeline to save or run it.');
    const save = screen.getByTestId('save-pipeline-btn');
    const run = screen.getByTestId('run-pipeline-btn');
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect((run as HTMLButtonElement).disabled).toBe(true);
    expect(save.getAttribute('aria-describedby')).toBe(error.id);
    expect(run.getAttribute('aria-describedby')).toBe(error.id);
    expect(screen.getByLabelText('Pipeline name').getAttribute('aria-invalid')).toBe('true');
  });

  it('ties Run to both reasons when a blank name and a blocked step both hold it', () => {
    renderHeader({ pipeline: { ...PIPELINE, name: '' }, runBlocked: true });

    const error = screen.getByRole('alert');
    expect(screen.getByTestId('run-pipeline-btn').getAttribute('aria-describedby')).toBe(
      `blocked-note ${error.id}`,
    );
  });

  it('ties Run to the note naming the steps that block it, and keeps Save on', () => {
    renderHeader({ runBlocked: true });

    const run = screen.getByTestId('run-pipeline-btn') as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    expect(run.getAttribute('aria-describedby')).toBe('blocked-note');
    expect((screen.getByTestId('save-pipeline-btn') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says Open… controls the saved list only while that list is there', () => {
    renderHeader({ listOpen: false });
    const open = screen.getByTestId('open-pipeline-btn');
    expect(open.getAttribute('aria-expanded')).toBe('false');
    expect(open.hasAttribute('aria-controls')).toBe(false);
  });

  it('points Open… at the saved list once it is open', () => {
    renderHeader({ listOpen: true });
    const open = screen.getByTestId('open-pipeline-btn');
    expect(open.getAttribute('aria-expanded')).toBe('true');
    expect(open.getAttribute('aria-controls')).toBe('saved-list');
  });

  it('exports the pipeline as saved: Export… is on once what the canvas holds is saved', () => {
    const onExport = vi.fn();
    renderHeader({ exportable: true, onExport });

    const exportButton = screen.getByRole('button', { name: 'Export…' }) as HTMLButtonElement;
    expect(exportButton.disabled).toBe(false);
    expect(exportButton.hasAttribute('aria-describedby')).toBe(false);
    expect(screen.queryByTestId('export-save-first')).toBeNull();
    fireEvent.click(exportButton);
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it('keeps Export… off until the pipeline is saved, and says so beside it', () => {
    renderHeader({ exportable: false, onExport: vi.fn() });

    const exportButton = screen.getByTestId('export-pipeline-btn') as HTMLButtonElement;
    const hint = screen.getByTestId('export-save-first');
    expect(exportButton.disabled).toBe(true);
    expect(hint.textContent).toBe('Save first: the export takes the saved pipeline.');
    expect(exportButton.getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('simulates the pipeline beside Run, held by what holds Run', () => {
    // Simulate, as Forge, Sync and the replay name a run that writes nothing:
    // it read "Dry run" here alone.
    const onDryRun = vi.fn();
    renderHeader({ onDryRun });
    fireEvent.click(screen.getByRole('button', { name: 'Simulate' }));
    expect(onDryRun).toHaveBeenCalledTimes(1);
  });

  it('keeps Simulate off for a step that cannot run, saying which, and for a blank name', () => {
    renderHeader({ onDryRun: vi.fn(), runBlocked: true });
    const dry = screen.getByTestId('dry-run-pipeline-btn') as HTMLButtonElement;
    expect(dry.disabled).toBe(true);
    expect(dry.getAttribute('aria-describedby')).toBe('blocked-note');
  });

  it('says a simulation is going on its own button, and keeps Run off meanwhile', () => {
    renderHeader({ onDryRun: vi.fn(), running: true, dryRunning: true });
    expect(screen.getByTestId('dry-run-pipeline-btn').textContent).toContain('Simulating…');
    const run = screen.getByTestId('run-pipeline-btn') as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    expect(run.textContent).toContain('Run Pipeline');
  });

  it('keeps Simulate off while a run goes', () => {
    renderHeader({ onDryRun: vi.fn(), running: true });
    expect((screen.getByTestId('dry-run-pipeline-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps New and Open… off while a run draws its progress on the pipeline', () => {
    renderHeader({ running: true });

    expect((screen.getByTestId('new-pipeline-btn') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('open-pipeline-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('run-pipeline-btn').textContent).toContain('Running pipeline...');
  });

  it('names its buttons in French as the rest of SandForge does', async () => {
    // "Sauvegarder" was read as the Backup step, "Sauvegarde"; "Essai à blanc"
    // had also named Forge's rehearsal, which writes.
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(() => i18n.changeLanguage('fr'));
    renderHeader({ onDryRun: vi.fn() });

    expect(screen.getByTestId('new-pipeline-btn').textContent).toBe('Nouveau pipeline');
    expect(screen.getByTestId('save-pipeline-btn').textContent).toBe('Enregistrer le pipeline');
    expect(screen.getByTestId('dry-run-pipeline-btn').textContent).toBe(
      i18n.t('sync.simulation.start'),
    );
    expect(screen.getByTestId('dry-run-pipeline-btn').textContent).toBe('Simuler');
  });
});
