import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ForgeExecutionResult } from '@sandforge/shared';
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

import { ForgeHistoryMasking, valuesToVerifyOf } from './ForgeHistoryMasking';

/*
 * The values of a past run verified from its line in the history: its results
 * are left as soon as another run starts, its copies stay in the target.
 */

/** A past run that anonymized, as the extension keeps it. */
const PAST: ForgeExecutionResult = {
  forgeId: 'forge-past',
  status: 'success',
  graph: { nodes: [], edges: [], totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 },
  duration: 1000,
  timestamp: '2026-12-01T08:00:00.000Z',
  idRemapCount: 1,
  createdCount: 1,
  idRemapTable: { '003000000000001SRC': '003000000000101AAA' },
  idRemapCreated: [{ objectApiName: 'Contact', sourceIds: ['003000000000001SRC'] }],
  config: {
    inputMode: 'record',
    depth: 'direct',
    anonymizePII: true,
    skipEmpty: true,
    batchSize: 'auto',
  },
  targetOrgId: 'org-target',
  sourceOrgId: 'org-source',
};

describe('ForgeHistoryMasking', () => {
  beforeEach(() => mockPostMessage.mockClear());

  it('offers the verification on the line of a run that anonymized, and names that run', async () => {
    render(<ForgeHistoryMasking entry={PAST} />);

    const button = await screen.findByTestId('forge-results-masking-run');
    expect(button.textContent).toBe('Verify the values');
    fireEvent.click(button);

    const asked = mockPostMessage.mock.calls
      .map(([sent]) => (sent as { payload: { type: string; payload: unknown } }).payload)
      .find((message) => message.type === 'forge:verify-masking:request');
    expect(asked?.payload).toEqual({ forgeId: 'forge-past' });
  });

  it.each<[string, Partial<ForgeExecutionResult>]>([
    ['did not anonymize', { config: { ...PAST.config!, anonymizePII: false } }],
    ['was kept before runs kept their config', { config: undefined }],
    ['was kept before runs said what they created', { idRemapCreated: undefined }],
    ['created nothing', { idRemapCreated: [], createdCount: 0 }],
    ['has its ids in a journal that is gone', { journalGone: true }],
  ])('offers nothing for a run that %s', (_why, over) => {
    const entry = { ...PAST, ...over };

    expect(valuesToVerifyOf(entry)).toBe(false);
    const { container } = render(<ForgeHistoryMasking entry={entry} />);
    expect(container.innerHTML).toBe('');
  });
});
