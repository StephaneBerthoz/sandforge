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

describe('HeldInPart', () => {
  const other = {
    filtered: true as const,
    underFilter: { condition: '…', otherRows: true as const },
  };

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
  it.each([
    ['not counted, under a condition', { count: null, backedUp: 8, ...UNDER }, [null]],
    ['not counted, and held', { count: null, backedUp: 8 }, []],
    ['not counted, and held by none', { count: null }, [null]],
    ['past a condition', { count: 20, backedUp: 8, ...UNDER }, [12]],
  ])('gives the rows no backup holds of an object %s', (_, object, rows) => {
    expect(unrestorable(coverage(lead(object))).map((o) => o.rows)).toEqual(rows);
  });
});
