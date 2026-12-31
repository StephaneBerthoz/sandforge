import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import {
  developerOrg,
  exportAnswer,
  importReadAnswer,
  previewDiff,
  readyCheckpoint,
} from './testing/checkpointFixtures';

/**
 * When the take, the preview, the run, the choice of fields, and the key of
 * an export or the facts of a file to import load. Each
 * stand-in notes when its module is evaluated: a page that imported one up
 * front would parse what a take asks, a preview shows or a rewind says it did
 * before its list painted.
 */
const evaluated = new Set<string>();

/** The take's chunk could not be fetched, as on a remote window that dropped. */
const takeUnreadable = { value: false };

/*
 * Each test starts as a panel does, none of them in yet: a module comes once
 * for as long as its registry lasts, so each has a registry of its own.
 */
let ExportCheckpoint: (typeof import('./checkpointParts'))['ExportCheckpoint'];
let ImportCheckpoint: (typeof import('./checkpointParts'))['ImportCheckpoint'];
let ReplayCheckpoint: (typeof import('./checkpointParts'))['ReplayCheckpoint'];
let RewindPreview: (typeof import('./checkpointParts'))['RewindPreview'];
let RewindRun: (typeof import('./checkpointParts'))['RewindRun'];
let StopComparingFields: (typeof import('./checkpointParts'))['StopComparingFields'];
let TakeCheckpoint: (typeof import('./checkpointParts'))['TakeCheckpoint'];
beforeEach(async () => {
  vi.resetModules();
  evaluated.clear();
  vi.doMock('./TakeCheckpoint', () => {
    evaluated.add('TakeCheckpoint');
    return {
      TakeCheckpoint: ({ org }: { org: { alias: string } }) => {
        if (takeUnreadable.value) {
          throw new TypeError(
            'Failed to fetch dynamically imported module: https://file+.vscode-resource.vscode-cdn.net/x/assets/chunks/TakeCheckpoint-a1.js',
          );
        }
        return <div data-testid="take-stand-in">{org.alias}</div>;
      },
    };
  });

  vi.doMock('./RewindPreview', () => {
    evaluated.add('RewindPreview');
    return {
      RewindPreview: ({ checkpoint }: { checkpoint: { name: string } }) => (
        <div data-testid="preview-stand-in">{checkpoint.name}</div>
      ),
    };
  });

  vi.doMock('./RewindRun', () => {
    evaluated.add('RewindRun');
    return {
      RewindRun: ({ orgName }: { orgName: string }) => (
        <div data-testid="run-stand-in">{orgName}</div>
      ),
    };
  });

  vi.doMock('./StopComparingFields', () => {
    evaluated.add('StopComparingFields');
    return {
      StopComparingFields: ({ checkpoint }: { checkpoint: { name: string } }) => (
        <div data-testid="stop-comparing-stand-in">{checkpoint.name}</div>
      ),
    };
  });

  vi.doMock('./ReplayCheckpoint', () => {
    evaluated.add('ReplayCheckpoint');
    return {
      ReplayCheckpoint: ({ entry }: { entry: { checkpoint: { name: string } } }) => (
        <div data-testid="replay-stand-in">{entry.checkpoint.name}</div>
      ),
    };
  });

  vi.doMock('./CheckpointTransfer', () => {
    evaluated.add('CheckpointTransfer');
    return {
      ExportCheckpoint: ({ name }: { name: string }) => (
        <div data-testid="export-stand-in">{name}</div>
      ),
      ImportCheckpoint: ({ read }: { read: { fileName: string } }) => (
        <div data-testid="import-stand-in">{read.fileName}</div>
      ),
    };
  });
  ({
    ExportCheckpoint,
    ImportCheckpoint,
    ReplayCheckpoint,
    RewindPreview,
    RewindRun,
    StopComparingFields,
    TakeCheckpoint,
  } = await import('./checkpointParts'));
});

describe('the parts of the Checkpoints page loaded on demand', () => {
  it('loads the take the first time it is shown, with the props it was given', async () => {
    expect([...evaluated]).toEqual([]);
    render(<TakeCheckpoint org={developerOrg()} onClose={vi.fn()} onTaken={vi.fn()} />);
    expect((await screen.findByTestId('take-stand-in')).textContent).toBe('DEV-SB');
    expect([...evaluated]).toEqual(['TakeCheckpoint']);
  });

  it('loads the preview the first time it is shown, apart from the take, with the props it was given', async () => {
    expect([...evaluated]).not.toContain('RewindPreview');
    render(<RewindPreview org={developerOrg()} checkpoint={readyCheckpoint()} onClose={vi.fn()} />);
    expect((await screen.findByTestId('preview-stand-in')).textContent).toBe('Before UAT');
    expect([...evaluated]).toContain('RewindPreview');
  });

  it('loads the run of a rewind the first time one is confirmed, with the props it was given', async () => {
    expect([...evaluated]).not.toContain('RewindRun');
    render(
      <RewindRun
        orgName="DEV-SB"
        checkpoint={readyCheckpoint()}
        run={{ kind: 'rewind', diff: previewDiff() }}
        state={{ loading: true, requestId: 'req-1', result: null, error: null, errorCode: null }}
        onUndo={vi.fn()}
        onRewindAgain={vi.fn()}
        onJobsEnded={vi.fn()}
        onIgnored={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    expect((await screen.findByTestId('run-stand-in')).textContent).toBe('DEV-SB');
    expect([...evaluated]).toContain('RewindRun');
    expect([...evaluated]).not.toContain('StopComparingFields');
  });

  it('loads the fields a checkpoint compares the first time they are to change', async () => {
    render(
      <StopComparingFields checkpoint={readyCheckpoint()} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    expect((await screen.findByTestId('stop-comparing-stand-in')).textContent).toBe('Before UAT');
    expect([...evaluated]).toContain('StopComparingFields');
  });

  it('loads the key of an export the first time an export is saved, with the props it was given', async () => {
    expect([...evaluated]).not.toContain('CheckpointTransfer');
    render(
      <ExportCheckpoint
        exported={exportAnswer()}
        name="Before UAT"
        orgName="DEV-SB"
        onClose={vi.fn()}
      />,
    );
    expect((await screen.findByTestId('export-stand-in')).textContent).toBe('Before UAT');
    expect([...evaluated]).toContain('CheckpointTransfer');
  });

  it('loads the facts of a file to import from the same part, with the props it was given', async () => {
    render(
      <ImportCheckpoint
        read={importReadAnswer()}
        orgs={[developerOrg()]}
        currentOrgId="org-dev"
        onImported={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect((await screen.findByTestId('import-stand-in')).textContent).toBe(
      'before-uat.sfcheckpoint',
    );
  });

  it('loads a replay in another org the first time it is opened, with the props it was given', async () => {
    // Drawn by the page itself, the replay and the words of the Frozen load
    // it runs took the page to 1,000 kB before it painted.
    expect([...evaluated]).not.toContain('ReplayCheckpoint');
    const checkpoint = readyCheckpoint();
    render(
      <ReplayCheckpoint
        org={developerOrg()}
        entry={{
          organizationId: checkpoint.org.organizationId,
          checkpointId: checkpoint.checkpointId,
          valid: true,
          checkpoint,
        }}
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    expect((await screen.findByTestId('replay-stand-in')).textContent).toBe('Before UAT');
    expect([...evaluated]).toContain('ReplayCheckpoint');
  });

  it('says a take that could not load in its place, and leaves the page around it up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    takeUnreadable.value = true;
    try {
      render(
        <div data-testid="page">
          <TakeCheckpoint org={developerOrg()} onClose={vi.fn()} onTaken={vi.fn()} />
        </div>,
      );
      const failed = await screen.findByTestId('part-failed');
      expect(failed.textContent).toContain('This part did not load');
      expect(screen.getByTestId('page').contains(failed)).toBe(true);
    } finally {
      takeUnreadable.value = false;
    }
  });
});
