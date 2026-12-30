import { beforeAll, describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { ForgeExecutionError } from '@sandforge/shared';
import en from '../../i18n/locales/en.json';
import { ForgeResults } from './ForgeResults';
import { loadHintWords } from '../../hooks/useHintWords';

/* `t` echoes its key, so any label still hardcoded in the component shows up
   as English prose instead of a key. */
vi.mock('react-i18next', async (importOriginal) => ({
  // The real module for the rest: the catalogue the error banner's report
  // part loads its English through starts i18n with it.
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { changeLanguage: vi.fn(), language: 'en' },
  }),
}));

const STAGES = ['insert', 'query', 'scope'] as const;

const errors: ForgeExecutionError[] = STAGES.map((stage) => ({
  objectApiName: `Obj_${stage}`,
  stage,
  failedCount: 2,
  attemptedCount: 5,
  samples: [],
}));

const graph = {
  nodes: [],
  edges: [],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const result = {
  id: 'exec-001',
  startedAt: Date.now() - 10_000,
  completedAt: Date.now(),
  totalRecords: 10,
  totalSuccess: 4,
  totalFailures: 6,
  status: 'partial' as const,
  graph,
  idRemapCount: 0,
  duration: 10_000,
  timestamp: '2026-03-20T10:00:00.000Z',
  errors,
};

vi.mock('../../stores/useForgeStore', () => {
  /* Built lazily: the factory is hoisted above `graph` and `result`. */
  const state = (): Record<string, unknown> => ({
    graph,
    result,
    logs: [],
    reset: vi.fn(),
    forgeAgain: vi.fn(),
    setPhase: vi.fn(),
    setGraph: vi.fn(),
  });
  const store = Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector(state()),
    { getState: state },
  );
  return { useForgeStore: store };
});

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('ForgeResults — translated stage badges', () => {
  it('resolves every stage badge through i18n', () => {
    render(<ForgeResults />);
    const rows = screen.getAllByTestId('forge-errors-row');
    expect(rows.length).toBe(STAGES.length);
    for (const [i, stage] of STAGES.entries()) {
      expect(rows[i]?.textContent).toContain(`forgeRun.stage.${stage}`);
    }
  });

  it('writes a sample error message in the error token, legible on light themes', () => {
    errors[0].samples = [{ recordSummary: 'Account 001', messages: ['REQUIRED_FIELD_MISSING'] }];
    try {
      render(<ForgeResults />);
      const message = screen.getByText('└ REQUIRED_FIELD_MISSING');
      expect(message.className).toContain('text-status-error');
      expect(message.className).not.toMatch(/\btext-red-\d+\b/);
    } finally {
      errors[0].samples = [];
    }
  });

  it('backs every rendered key with an entry in the reference locale', () => {
    for (const stage of STAGES) {
      expect(typeof en.forgeRun.stage[stage]).toBe('string');
    }
  });

  it('resolves the notes, apart from the errors, through i18n: their title, what they mean and their hints', () => {
    errors.push({
      objectApiName: 'Obj_note',
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      samples: [
        {
          recordSummary: 'ParentId → Account (1 record)',
          messages: [
            'Written with the lookup empty: the Account record it points at is not in the clone.',
          ],
        },
      ],
    });
    try {
      render(<ForgeResults />);
      const notes = screen.getByTestId('forge-notes-panel');
      expect(within(notes).getByRole('heading').textContent).toBe('forgeRun.notesPanel.title');
      expect(within(notes).getByTestId('forge-notes-hint').textContent).toBe(
        'forgeRun.notesPanel.hint',
      );
      expect(within(notes).getByTestId('error-hint').textContent).toContain(
        'errors.lookupOutsideClone.explanation',
      );
      expect(screen.getAllByTestId('forge-errors-row')).toHaveLength(STAGES.length);
      expect(typeof en.forgeRun.notesPanel.title).toBe('string');
      expect(typeof en.forgeRun.notesPanel.hint).toBe('string');
    } finally {
      errors.pop();
    }
  });
});
