import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import { ConfigPutAway, NotInSource } from './SyncSetNotes';

describe('NotInSource', () => {
  it('names the objects the source org does not hold, and takes them off the set when asked', () => {
    const onRemove = vi.fn();
    render(<NotInSource objects={['Asset', 'Order']} org="QA" onRemove={onRemove} />);

    expect(screen.getByTestId('sync-not-in-source').textContent).toContain(
      'QA does not have these objects of the set, or its user may not read them: Asset, Order.',
    );
    fireEvent.click(screen.getByTestId('sync-not-in-source-remove'));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('says nothing of a source that holds them all', () => {
    const { container } = render(<NotInSource objects={[]} org="QA" onRemove={vi.fn()} />);
    expect(container.textContent).toBe('');
  });
});

describe('ConfigPutAway', () => {
  it('says whose orgs and objects the steps show, how to run it elsewhere, and opens it again', () => {
    const onReopen = vi.fn();
    render(<ConfigPutAway name="Nightly accounts" onReopen={onReopen} />);

    const said = screen.getByTestId('sync-config-put-away').textContent ?? '';
    expect(said).toContain('The saved configuration Nightly accounts is closed, and unchanged');
    expect(said).toContain("the wizard's own draft");
    expect(said).toContain('export it on the Saved tab');
    fireEvent.click(screen.getByTestId('sync-config-put-away-reopen'));
    expect(onReopen).toHaveBeenCalledTimes(1);
  });
});
