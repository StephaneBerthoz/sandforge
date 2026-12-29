import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  l10n: {
    t: (text: string, ...args: unknown[]) =>
      text.replace(/\{(\d+)\}/g, (_match, n: string) => String(args[Number(n)])),
  },
}));

import { earlierCopiesQuestionLines } from './earlierCopiesLines';

const saidAt = (at: Date): string => at.toISOString().slice(0, 10);

const earlierCopies = {
  startedAt: '2026-12-01T10:00:00.000Z',
  objects: [
    { objectApiName: 'Account', count: 1 },
    { objectApiName: 'Contact', count: 2 },
  ],
  asked: true,
};

describe('earlierCopiesQuestionLines', () => {
  it('says nothing of a run that makes no second copy', () => {
    expect(earlierCopiesQuestionLines({ org: 'DEV' }, saidAt)).toEqual([]);
  });

  it('says of a clone when the last one ran, what it left and how the panel deletes it', () => {
    expect(earlierCopiesQuestionLines({ org: 'DEV', earlierCopies }, saidAt)).toEqual([
      'The last clone of these records between these two orgs, started 2026-12-01, created records that are still in DEV: Account (1), Contact (2). This one inserts them again, and each is then there twice.',
      'To leave no second copy, cancel, then remove that run from Results or the history, which deletes the records it created.',
    ]);
  });

  it('gives an Autopilot run the line that deletes them, and says when the target could not be asked', () => {
    const lines = earlierCopiesQuestionLines(
      {
        org: 'DEV',
        module: 'autopilot',
        earlierCopies: {
          ...earlierCopies,
          takeBack: 'npx sandforge sync --remove r.ndjson --target DEV --preview',
          unread: 'no session',
        },
      },
      saidAt,
    );

    expect(lines[0]).toContain('The last Autopilot run between these two orgs, started 2026-12-01');
    expect(lines[1]).toBe(
      'Counted from what that run kept: DEV could not be asked which are still there (no session).',
    );
    expect(lines[2]).toContain('npx sandforge sync --remove r.ndjson --target DEV --preview');
  });
});
