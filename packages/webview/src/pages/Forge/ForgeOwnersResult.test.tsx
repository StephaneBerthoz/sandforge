import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgeOwnersReport } from '@sandforge/shared';
import '../../i18n';
import { ForgeOwnersResult } from './ForgeOwnersResult';

const SAME: ForgeOwnersReport = {
  choice: 'same',
  kept: 4,
  byUsername: 1,
  toRunningUser: 3,
  reasons: { notInTarget: 1, inactive: 0, queueMissing: 2 },
  userLookups: { kept: 2, leftEmpty: 1 },
};

describe('ForgeOwnersResult', () => {
  it('says how many records kept their owner, how many went to the user the run wrote as, and why', () => {
    render(<ForgeOwnersResult report={SAME} />);

    expect(screen.getByRole('heading', { name: 'Owners' })).toBeDefined();
    expect(screen.getByTestId('forge-results-owners-summary').textContent).toBe(
      '4 records kept their owner. 1 of them was found by username. 3 went to the user the run wrote as.',
    );
    expect(screen.getByTestId('forge-results-owners-notInTarget').textContent).toBe(
      '1 record: the target org holds no such user.',
    );
    expect(screen.getByTestId('forge-results-owners-queueMissing').textContent).toBe(
      '2 records: the target org holds no queue of that name that takes the object.',
    );
    // A reason no record had is not said.
    expect(screen.queryByTestId('forge-results-owners-inactive')).toBeNull();
    expect(screen.getByTestId('forge-results-owners-lookups').textContent).toBe(
      'Other lookups at a user: 2 kept for the same user, 1 left empty.',
    );
    expect(screen.getByTestId('forge-results-owners-choice').textContent).toContain(
      'the same user or queue',
    );
  });

  it('names under me the choice that keeps the owners, and says a simulation would', () => {
    render(
      <ForgeOwnersResult
        simulation
        report={{
          choice: 'me',
          kept: 0,
          byUsername: 0,
          toRunningUser: 2,
          reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
        }}
      />,
    );

    expect(screen.getByTestId('forge-results-owners-summary').textContent).toBe(
      '0 records would keep their owner. 2 would go to the user the run writes as.',
    );
    expect(screen.getByTestId('forge-results-owners-summary').textContent).not.toContain(
      'username',
    );
    expect(screen.queryByTestId('forge-results-owners-lookups')).toBeNull();
    expect(screen.getByTestId('forge-results-owners-choice').textContent).toContain(
      'Review → Controls',
    );
  });

  it('names the owners mapped that no record of the run had', () => {
    render(
      <ForgeOwnersResult
        report={{
          choice: 'me',
          kept: 1,
          byUsername: 0,
          toRunningUser: 0,
          reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
          mappedNotMet: ['005000000000001AAA'],
        }}
      />,
    );

    expect(screen.getByTestId('forge-results-owners-not-met').textContent).toBe(
      '1 owner you mapped owns no record of this run: 005000000000001AAA. Check its id if you expected one.',
    );
  });
});
