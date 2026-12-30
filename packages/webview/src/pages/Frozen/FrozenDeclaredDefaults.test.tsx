import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import '../../i18n';
import { FrozenDeclaredDefaults } from './FrozenDeclaredDefaults';

describe('FrozenDeclaredDefaults', () => {
  afterEach(cleanup);

  it('names each field a declared default fills, with how many records', () => {
    render(
      <FrozenDeclaredDefaults
        testId="defaults"
        defaults={[
          { objectApiName: 'Opportunity', field: 'StageName', affectedRecords: 2 },
          { objectApiName: 'Contact', field: 'LastName', affectedRecords: 1 },
        ]}
      />,
    );

    expect(screen.getByTestId('defaults').textContent).toBe(
      'Declared defaults, and the records each fills: Opportunity.StageName (2), Contact.LastName (1)',
    );
  });

  it('says nothing when none is declared', () => {
    const { container } = render(<FrozenDeclaredDefaults testId="defaults" defaults={[]} />);
    expect(container.textContent).toBe('');
  });
});
