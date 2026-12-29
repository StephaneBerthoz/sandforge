import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { RunReactionPart } from './RunReactionPart';

const PAGES = join(import.meta.dirname, '..', '..', 'pages');

describe('RunReactionPart', () => {
  beforeEach(() => mockPostMessage.mockClear());

  it('loads the button of the run it is given, and asks nothing', async () => {
    render(<RunReactionPart module="seed" runId="run-1" testId="reaction-it" />);
    expect(await screen.findByTestId('reaction-it')).toBeDefined();
    expect(mockPostMessage).not.toHaveBeenCalled();
  });

  // A run's results that offer its removal offer what the org did because of it.
  it.each([
    ['sync', 'Sync/SyncRunResult.tsx'],
    ['sync', 'Sync/SyncHistoryDetail.tsx'],
    ['seed', 'Seed/SeedResultsStep.tsx'],
    ['seed', 'Seed/QuickSeedFlow.tsx'],
    ['seed', 'Seed/Scenario/ScenarioFlow.tsx'],
    ['seed', 'Seed/CsvUpload/CsvUploadWizard.tsx'],
    ['seed', 'Seed/Clone/CloneResultsPanel.tsx'],
    ['seed', 'Seed/SeedRunHistory.tsx'],
    ['forge', 'Forge/ForgeResultsVerify.tsx'],
  ])('is offered by the %s results of %s', (module, page) => {
    const source = readFileSync(join(PAGES, ...page.split('/')), 'utf8');
    expect(source).toMatch(new RegExp(`<RunReactionPart\\s+module="${module}"`));
  });
});
