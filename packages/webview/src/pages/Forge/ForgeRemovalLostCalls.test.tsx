import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import { ForgeRemovalLostCalls } from './ForgeRemovalLostCalls';

describe('ForgeRemovalLostCalls', () => {
  it('says how many rows may be in the org, and opens the list that names them', () => {
    const onListCalls = vi.fn();
    render(
      <ForgeRemovalLostCalls
        result={{ mayHaveBeenWritten: 1_200 }}
        org="DEV-SANDBOX"
        onListCalls={onListCalls}
      />,
    );

    expect(screen.getByTestId('forge-removal-unreachable').textContent).toContain(
      '1,200 records a call of the run may have written before its answer was lost may be in DEV-SANDBOX',
    );
    fireEvent.click(screen.getByTestId('forge-removal-list-calls'));
    expect(onListCalls).toHaveBeenCalledTimes(1);
  });

  it('says where to look in the org when no list can name them', () => {
    render(
      <ForgeRemovalLostCalls
        result={{ notLookedFor: { callsAfterRemoval: 2, notJournaled: 3 } }}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByTestId('forge-removal-not-journaled').textContent).toContain('3');
    expect(screen.getByTestId('forge-removal-calls-not-looked-for').textContent).toContain('2');
    expect(screen.getByTestId('forge-removal-calls-way').textContent).toContain(
      'To find them in DEV-SANDBOX',
    );
    expect(screen.queryByTestId('forge-removal-list-calls')).toBeNull();
  });

  it('says nothing of a run every call of which was answered', () => {
    const { container } = render(<ForgeRemovalLostCalls result={{}} org="DEV-SANDBOX" />);

    expect(container.firstChild).toBeNull();
  });
});
