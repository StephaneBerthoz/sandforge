import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { EarlierCopiesNotice } from './EarlierCopiesNotice';

const copies = {
  startedAt: '2026-12-01T10:00:00.000Z',
  objects: [
    { objectApiName: 'Account', count: 1 },
    { objectApiName: 'Contact', count: 1200 },
  ],
  asked: true,
};

describe('EarlierCopiesNotice', () => {
  it('says of a simulated clone what the last one left, how many of each, and that the history deletes it', () => {
    render(<EarlierCopiesNotice copies={copies} run="clone" target="DEV" testId="copies" />);

    const said = screen.getByTestId('copies').textContent;
    expect(said).toContain('The last clone of these records between these two orgs');
    expect(said).toContain('still in DEV: Account (1) and Contact (1,200)');
    expect(said).toContain('remove that run from the history first');
  });

  it('says what the last run sent no answer came for, alone where it left nothing else', () => {
    const lost = { ...copies, objects: [], mayHold: [{ objectApiName: 'Case', count: 2100 }] };
    render(<EarlierCopiesNotice copies={lost} run="clone" target="DEV" testId="copies" />);

    const said = screen.getByTestId('copies').textContent;
    expect(said).toContain(
      'sent records it got no answer for, and DEV may hold them: Case (2,100)',
    );
    expect(said).toContain('with “Sweep first” ticked');
    expect(said).not.toContain('still in DEV');
  });

  it('says each of several runs, the last one first, with what deletes its records', () => {
    const { startedAt, objects } = copies;
    const several = {
      startedAt: '2026-12-02T10:00:00.000Z',
      objects: [],
      mayHold: [{ objectApiName: 'Account', count: 1 }],
      asked: true,
      takeBack: 'npx sandforge sync --remove last.ndjson',
      olderRuns: [{ startedAt, objects, takeBack: 'npx sandforge sync --remove older.ndjson' }],
    };
    render(<EarlierCopiesNotice copies={several} run="autopilot" target="DEV" testId="copies" />);

    expect(screen.getByTestId('copies').textContent).toMatch(
      /^The last run between these two orgs, started 2026-12-02 .* DEV may hold them: Account \(1\)\..*last\.ndjsonAn earlier run between these two orgs, started 2026-12-01 .*, created records that are still in DEV: Account \(1\) and Contact \(1,200\)\..*older\.ndjson$/,
    );
  });

  it('sends an Autopilot run that has no line to the org itself, never to a history it is not in', () => {
    render(<EarlierCopiesNotice copies={copies} run="autopilot" target="PROD" testId="copies" />);

    const said = screen.getByTestId('copies').textContent;
    expect(said).toContain('delete those records in PROD itself first');
    expect(said).not.toContain('history');
  });

  it('gives the line that deletes what an Autopilot run created, and says when the counts are not the org’s', () => {
    render(
      <EarlierCopiesNotice
        copies={{
          ...copies,
          takeBack: 'npx sandforge sync --remove r.ndjson',
          unread: 'no session',
        }}
        run="autopilot"
        target="DEV"
        testId="copies"
      />,
    );

    const said = screen.getByTestId('copies').textContent;
    expect(said).toContain('The last Autopilot run between these two orgs');
    expect(said).toContain('DEV could not be asked which are still there (no session)');
    expect(said).toContain('npx sandforge sync --remove r.ndjson');
  });
});
