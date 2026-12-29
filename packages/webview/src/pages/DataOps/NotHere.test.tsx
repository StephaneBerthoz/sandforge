import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { NotHere } from './NotHere';

describe('NotHere', () => {
  it('says nothing of a backup whose records are all on this host', () => {
    const { container } = render(<NotHere data-testid="not-here" />);
    expect(container.textContent).toBe('');
  });

  it('names the window that can put the records back when none is here, and never says to delete it', () => {
    render(<NotHere objects={['Account', 'Contact']} nothing data-testid="not-here" />);

    const said = screen.getByTestId('not-here').textContent ?? '';
    expect(said).toBe(
      'Its records are not on this host, so nothing can be put back from here. A window on the ' +
        'host where this backup was taken can put them back: this computer, WSL, an SSH host or ' +
        'a container.',
    );
    expect(said).not.toMatch(/delete/i);
  });

  it('names the objects, or the slices, a restore from here leaves out', () => {
    const { rerender } = render(<NotHere objects={['Account']} data-testid="not-here" />);
    expect(screen.getByTestId('not-here').textContent).toBe(
      'The records of Account are not on this host: a restore from here puts back the others only.',
    );

    rerender(<NotHere slices={[2]} data-testid="not-here" />);
    expect(screen.getByTestId('not-here').textContent).toContain('The records of slice 2 are not');
    rerender(<NotHere slices={[2, 5]} data-testid="not-here" />);
    expect(screen.getByTestId('not-here').textContent).toContain(
      'The records of slices 2, 5 are not',
    );
  });
});
