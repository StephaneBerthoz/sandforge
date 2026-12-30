import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { TypedSinceStop } from './TypedSinceStop';

const TYPED = [
  { objectApiName: 'Account', count: 1 },
  { objectApiName: 'Contact', count: 1200 },
];

describe('TypedSinceStop', () => {
  it('says, of a rewind taken up, that what was typed is kept for its undo', () => {
    render(<TypedSinceStop typed={TYPED} act="rewind" />);
    const said = screen.getByTestId('checkpoint-result-typed-since-stop').textContent;
    expect(said).toContain('Account (1) and Contact (1,200)');
    expect(said).toContain('What they typed is kept: Undo gives that back');
  });

  it('says, of an undo, that the records hold it', () => {
    render(<TypedSinceStop typed={TYPED} act="undo" />);
    expect(screen.getByTestId('checkpoint-result-typed-since-stop').textContent).toContain(
      'They hold what was typed then, not the values from before the rewind.',
    );
  });

  it('says nothing when nobody typed anything', () => {
    const { container } = render(<TypedSinceStop typed={[]} act="undo" />);
    expect(container.textContent).toBe('');
  });
});
