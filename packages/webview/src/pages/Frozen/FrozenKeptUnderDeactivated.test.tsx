import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { FrozenKeptUnderDeactivated } from './FrozenKeptUnderDeactivated';

describe('FrozenKeptUnderDeactivated', () => {
  it('says nothing of a reload that keeps no record so', () => {
    const { container } = render(<FrozenKeptUnderDeactivated testId="kept" />);
    expect(container.textContent).toBe('');
  });

  it('counts the records kept, and nothing more when all that hangs from them is the loads’', () => {
    render(<FrozenKeptUnderDeactivated kept={{ Account: 2 }} testId="kept" />);
    expect(screen.getByTestId('kept').textContent).toContain('Account (2)');
    expect(screen.queryByTestId('kept-someones')).toBeNull();
    expect(screen.queryByTestId('kept-untold')).toBeNull();
  });

  it('counts what someone made under them, and what cannot be told', () => {
    render(
      <FrozenKeptUnderDeactivated
        kept={{ Account: 2 }}
        others={{ someones: { Contact: 1 }, untold: { Contact: 3 } }}
        testId="kept"
      />,
    );
    expect(screen.getByTestId('kept-someones').textContent).toBe(
      "Of the records hanging from them, someone's, written by no load of this sas: Contact (1)",
    );
    expect(screen.getByTestId('kept-untold').textContent).toBe(
      'Of the records hanging from them, inactive and written by no load this sas still names: ' +
        'Contact (3). An earlier reload deactivated them, or someone did: this sas holds loads ' +
        'from before that was recorded.',
    );
  });
});
