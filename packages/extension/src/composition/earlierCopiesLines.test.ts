import { describe, expect, it, vi } from 'vitest';

const inFrench = vi.hoisted(() => ({ words: {} as Record<string, string> }));
vi.mock('vscode', () => ({
  env: { language: 'en' },
  l10n: {
    t: (text: string, ...args: unknown[]) =>
      (inFrench.words[text] ?? text).replace(/\{(\d+)\}/g, (_match, n: string) =>
        String(args[Number(n)]),
      ),
  },
}));

import french from '../../l10n/bundle.l10n.fr.json';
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

  it('says what the last run sent no answer came for, and sends to the sweep that looks for it', () => {
    const lost = { ...earlierCopies, mayHold: [{ objectApiName: 'Case', count: 2100 }] };
    const sent =
      'The last run between these two orgs, started 2026-12-01, sent records it got no answer for, and DEV may hold them: Case (2,100). This one inserts them again.';

    expect(
      earlierCopiesQuestionLines({ org: 'DEV', earlierCopies: { ...lost, objects: [] } }, saidAt),
    ).toEqual([sent, expect.stringContaining('with “Sweep first” ticked')]);
    const both = earlierCopiesQuestionLines({ org: 'DEV', earlierCopies: lost }, saidAt);
    expect(both).toHaveLength(3);
    expect(both[1]).toBe(sent);
  });

  it('says each of several runs with its own date and its own way', () => {
    const last = {
      startedAt: '2026-12-02T10:00:00.000Z',
      objects: [],
      mayHold: [{ objectApiName: 'Account', count: 1 }],
      asked: true,
    };
    const { startedAt, objects } = earlierCopies;
    const several = { ...last, olderRuns: [{ startedAt, objects }] };

    expect(earlierCopiesQuestionLines({ org: 'DEV', earlierCopies: several }, saidAt)).toEqual([
      expect.stringContaining('The last run between these two orgs, started 2026-12-02, sent'),
      expect.stringContaining('with “Sweep first” ticked'),
      'An earlier run between these two orgs, started 2026-12-01, created records that are still in DEV: Account (1), Contact (2). This one inserts them again, and each is then there twice.',
      'To leave no second copy, cancel, then remove that run from Results or the history, which deletes the records it created.',
    ]);
    const lostTwice = { ...last, olderRuns: [last] };
    expect(earlierCopiesQuestionLines({ org: 'DEV', earlierCopies: lostTwice }, saidAt)[2]).toBe(
      'An earlier run between these two orgs, started 2026-12-02, sent records it got no answer for, and DEV may hold them: Account (1). This one inserts them again.',
    );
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

  it('sends an Autopilot run that has no such line to the org itself, never to a history it is not in', () => {
    const lines = earlierCopiesQuestionLines(
      { org: 'PROD', module: 'autopilot', earlierCopies },
      saidAt,
    );

    expect(lines.at(-1)).toBe(
      'To leave no second copy, cancel, then delete those records in PROD itself.',
    );
  });

  it('says of an Autopilot run which of those before it could not be read, after the copies of another', () => {
    const earlierRunsUnread = { path: '/runs/r.ndjson', reason: 'EACCES: permission denied' };
    const said =
      'What an earlier Autopilot run created could not be read, in /runs/r.ndjson (EACCES: permission denied): ' +
      'whether one already copied these records is not known. If one did, this run inserts them again, and each is then there twice.';
    const of = { org: 'DEV', module: 'autopilot' as const, earlierRunsUnread };

    expect(earlierCopiesQuestionLines(of, saidAt)).toEqual([said]);
    expect(earlierCopiesQuestionLines({ ...of, earlierCopies }, saidAt).at(-1)).toBe(said);
  });

  it('says why it could not be read in the language of VS Code, where the words are SandForge’s', () => {
    inFrench.words = french;
    const asked = (reason: string): string =>
      earlierCopiesQuestionLines(
        { org: 'DEV', module: 'autopilot', earlierRunsUnread: { path: '/runs', reason } },
        saidAt,
      )[0];
    try {
      expect(asked('it does not read as the file of a run')).toContain(
        "dans /runs (il ne se lit pas comme le fichier d'une exécution) :",
      );
      expect(asked('2 files, r.ndjson the first: it does not read as the file of a run')).toContain(
        "(fichiers : 2, r.ndjson le premier : il ne se lit pas comme le fichier d'une exécution) :",
      );
      expect(asked('3 files, r.ndjson the first: EACCES: permission denied')).toContain(
        '(fichiers : 3, r.ndjson le premier : EACCES: permission denied) :',
      );
    } finally {
      inFrench.words = {};
    }
  });
});
