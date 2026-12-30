import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../i18n';
import type { DataOpsAnonymizeCoverageResponse } from '@sandforge/shared';
import { HeldInPart, RestoreCoverage, unrestorable } from './RestoreCoverage';

type Coverage = DataOpsAnonymizeCoverageResponse['payload'];

const BACKUP = { operationId: 'bk-1', timestamp: '2026-12-02T10:00:00.000Z' };

const lead = (more: Partial<Coverage['objects'][number]>): Coverage['objects'][number] => ({
  objectApiName: 'Lead',
  count: 8,
  backedUp: 0,
  truncated: false,
  ...more,
});

const coverage = (object: Coverage['objects'][number], backup = true): Coverage => ({
  templateId: 'tpl-1',
  ...(backup ? { backup: BACKUP } : {}),
  objects: [object],
});

const UNDER = { filtered: true as const, underFilter: { condition: "Company LIKE '…'" } };

describe('RestoreCoverage', () => {
  it('says the rows of a backup taken under a condition, with the condition, and nothing masked for good that it holds', () => {
    // It said 0 rows, and "Masked for good", of a backup that holds all 8.
    const held = coverage(lead({ backedUp: 8, ...UNDER }));
    render(<RestoreCoverage coverage={held} keeps="nothing" />);

    const row = within(screen.getByTestId('restore-coverage-Lead'));
    expect(row.getByText("8, under a condition (Company LIKE '…')")).toBeDefined();
    expect(screen.queryByTestId('restore-coverage-shortfall')).toBeNull();
    expect(unrestorable(held)).toEqual([]);
  });

  it('says it of a backup that stopped at its cap too', () => {
    const cut = lead({ count: 900, backedUp: 500, truncated: true, stoppedAt: 'cap', ...UNDER });
    render(<RestoreCoverage coverage={coverage(cut)} keeps="first" />);

    expect(
      screen.getByText("500 (stopped at the cap), under a condition (Company LIKE '…')"),
    ).toBeDefined();
  });

  it.each([
    [
      'first' as const,
      'Past what the backup holds: Lead. With “Keep the values first”, Apply keeps these values ' +
        'before it writes; without it, they are masked for good.',
    ],
    ['nothing' as const, 'Masked for good past what the backup holds: Lead.'],
    // Each slice left is backed up as the run goes.
    ['set' as const, undefined],
  ])('says past the backup what a run that keeps %s masks for good', (keeps, said) => {
    render(<RestoreCoverage coverage={coverage(lead({ backedUp: 3 }))} keeps={keeps} />);

    expect(screen.queryByTestId('restore-coverage-shortfall')?.textContent).toBe(said);
  });

  it.each([
    [
      'first' as const,
      'This org has no backup on this machine. With “Keep the values first”, Apply keeps the ' +
        'values it masks before it writes; without it, none can be brought back.',
    ],
    [
      'nothing' as const,
      'This org has no backup on this machine: once masked, no value can be brought back.',
    ],
    ['set' as const, undefined],
  ])('says, of an org without a backup, what a run that keeps %s leaves', (keeps, said) => {
    render(<RestoreCoverage coverage={coverage(lead({}), false)} keeps={keeps} />);

    expect(screen.queryByTestId('restore-coverage-backup')?.textContent).toBe(said);
    expect(screen.queryByTestId('restore-coverage-shortfall')).toBeNull();
  });

  it('names the backup that holds more than the latest, and counts as lost only what it lacks', () => {
    const elsewhere = { timestamp: '2026-12-01T10:00:00.000Z', backedUp: 8 };
    const { rerender } = render(
      <RestoreCoverage coverage={coverage(lead({ backedUp: 3, elsewhere }))} keeps="nothing" />,
    );
    expect(screen.getByTestId('restore-coverage-elsewhere').textContent).toMatch(
      /^The backup of .*2026.* brings back more: Lead \(8\)\.$/,
    );
    expect(screen.queryByTestId('restore-coverage-shortfall')).toBeNull();

    // A set of slices alone: the org does have what brings them back.
    const past = coverage(lead({ count: 10, elsewhere }), false);
    rerender(<RestoreCoverage coverage={past} keeps="nothing" />);
    expect(screen.queryByTestId('restore-coverage-backup')).toBeNull();
    expect(screen.getByTestId('restore-coverage-shortfall')).toBeDefined();
    expect(unrestorable(past)).toEqual([{ objectApiName: 'Lead', rows: 2 }]);
  });
});

/** The latest backup under another condition than the run's: which rows it holds is not known. */
const OTHER = {
  filtered: true as const,
  underFilter: { condition: "Company LIKE '…'", otherRows: true as const },
};

describe('RestoreCoverage, of a backup that may not hold what the run masks', () => {
  const row = () => within(screen.getByTestId('restore-coverage-Lead'));

  it.each([
    [
      'the rows of another condition',
      { count: 20, backedUp: 8, ...OTHER },
      "8, under a condition (Company LIKE '…')",
    ],
    [
      'the fields of another template',
      { count: 30, backedUp: 30, otherFields: true as const },
      '30',
    ],
    [
      'rows cut before the end',
      {
        count: 20,
        backedUp: 500,
        truncated: true,
        stoppedAt: 'cap' as const,
        rowsCut: true as const,
      },
      '500 (stopped at the cap)',
    ],
    [
      'the fields of another template, not counted',
      { count: null, backedUp: 30, otherFields: true as const },
      '30',
    ],
  ])('keeps the rows it holds in its cell, and names what it may lack: %s', (_, object, cell) => {
    render(<RestoreCoverage coverage={coverage(lead(object))} keeps="nothing" />);

    expect(row().getAllByRole('cell').at(-1)?.textContent).toBe(cell);
    expect(screen.getByTestId('restore-coverage-shortfall').textContent).toBe(
      'Masked for good past what the backup holds: Lead.',
    );
  });

  it('says why it names a backup that holds no more than its own table gives the latest', () => {
    const elsewhere = { timestamp: '2026-12-01T10:00:00.000Z', backedUp: 5 };
    const { rerender } = render(
      <RestoreCoverage
        coverage={coverage(lead({ count: 20, backedUp: 8, ...OTHER, elsewhere }))}
        keeps="nothing"
      />,
    );
    expect(screen.getByTestId('restore-coverage-elsewhere').textContent).toMatch(
      /^The backup of .*2026.* holds for certain rows and fields this masking writes over, where the latest may not: Lead \(5\)\.$/,
    );

    // Past what the latest gives, it does bring back more.
    rerender(
      <RestoreCoverage
        coverage={coverage(
          lead({ count: 20, backedUp: 8, ...OTHER, elsewhere: { ...elsewhere, backedUp: 12 } }),
        )}
        keeps="nothing"
      />,
    );
    expect(screen.getByTestId('restore-coverage-elsewhere').textContent).toMatch(
      / brings back more: Lead \(12\)\.$/,
    );
  });
});

describe('HeldInPart', () => {
  const other = OTHER;

  it('says that the rows a backup holds under another condition may not be those the run masks', () => {
    render(<HeldInPart coverage={coverage(lead({ backedUp: 8, ...other }))} testId="it" />);

    expect(screen.getByTestId('it-other-rows').textContent).toBe(
      'The backup holds Lead under another condition than this masking: how many of the rows to ' +
        'mask it holds is not known.',
    );
  });

  it('says that the latest is the snapshot of another template’s masking, which keeps the fields of that one', () => {
    const kept = coverage(lead({ backedUp: 8, otherFields: true }));
    const { rerender } = render(<HeldInPart coverage={kept} testId="it" />);
    expect(screen.getByTestId('it-other-fields').textContent).toBe(
      'The backup is the snapshot of a masking by another template: of Lead, it holds the fields ' +
        'that one masks, and no others.',
    );
    expect(screen.queryByTestId('it-other-rows')).toBeNull();

    const elsewhere = { timestamp: '2026-12-01T10:00:00.000Z', backedUp: 8 };
    const whole = coverage(lead({ backedUp: 8, otherFields: true, elsewhere }));
    rerender(<HeldInPart coverage={whole} testId="it" />);
    expect(screen.queryByTestId('it-other-fields')).toBeNull();
  });

  it('says that a backup cut before the end of an object may lack the rows of the run’s condition', () => {
    const cut = coverage(lead({ backedUp: 500, truncated: true, rowsCut: true }));
    render(<HeldInPart coverage={cut} testId="it" />);

    expect(screen.getByTestId('it-rows-cut').textContent).toBe(
      'The backup stopped before the end of Lead: how many of the rows to mask it holds is not known.',
    );
  });

  it('says nothing when another backup holds them all, or the condition takes rows of the run alone', () => {
    const elsewhere = { timestamp: '2026-12-01T10:00:00.000Z', backedUp: 8 };
    const whole = coverage(lead({ backedUp: 8, ...other, elsewhere }));
    const { rerender } = render(<HeldInPart coverage={whole} testId="it" />);
    expect(screen.queryByTestId('it-other-rows')).toBeNull();

    rerender(<HeldInPart coverage={coverage(lead({ backedUp: 8, ...UNDER }))} testId="it" />);
    expect(screen.queryByTestId('it-other-rows')).toBeNull();
  });
});

describe('unrestorable', () => {
  const elsewhere = (backedUp: number) => ({
    elsewhere: { timestamp: '2026-12-01T10:00:00.000Z', backedUp },
  });

  it.each([
    ['not counted, under a condition', { count: null, backedUp: 8, ...UNDER }, [{ rows: null }]],
    ['not counted, and held', { count: null, backedUp: 8 }, []],
    ['not counted, and held by none', { count: null }, [{ rows: null }]],
    ['past a condition', { count: 20, backedUp: 8, ...UNDER }, [{ rows: 12 }]],
    // What holds other rows, or other fields, holds none for certain: the most
    // the run may mask for good is said as the most.
    ['under another condition', { count: 20, backedUp: 8, ...OTHER }, [{ rows: 20, upTo: true }]],
    ['all under another condition', { backedUp: 8, ...OTHER }, [{ rows: 8, upTo: true }]],
    [
      'of another template',
      { count: 30, backedUp: 30, otherFields: true as const },
      [{ rows: 30, upTo: true }],
    ],
    [
      'of another template, not counted',
      { count: null, backedUp: 30, otherFields: true as const },
      [{ rows: null }],
    ],
    [
      'cut before the end',
      { count: 20, backedUp: 500, truncated: true, rowsCut: true as const },
      [{ rows: 20, upTo: true }],
    ],
    [
      'under another condition, held in part by a backup before it',
      { count: 20, backedUp: 8, ...OTHER, ...elsewhere(5) },
      [{ rows: 15, upTo: true }],
    ],
    [
      'under another condition, held whole by a backup before it',
      { count: 20, backedUp: 8, ...OTHER, ...elsewhere(20) },
      [],
    ],
    // Of a backup under another condition that holds no row, all are lost.
    ['of which it holds no row', { count: 20, backedUp: 0, ...OTHER }, [{ rows: 20 }]],
  ])('gives the rows no backup holds of an object %s', (_, object, lost) => {
    expect(unrestorable(coverage(lead(object)))).toEqual(
      lost.map((o) => ({ objectApiName: 'Lead', ...o })),
    );
  });
});
