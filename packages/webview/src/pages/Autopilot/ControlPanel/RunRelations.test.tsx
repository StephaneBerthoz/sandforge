import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';
import { RunRelations } from './RunRelations';

describe('<RunRelations>', () => {
  it('says what the relations of contacts were given, and the field an event went without', () => {
    render(
      <RunRelations
        directRelations={{ records: 3, given: 2 }}
        linkedWithout={[
          { objectApiName: 'EventRelation', field: 'IsInvitee', records: 1, why: 'fixed' },
        ]}
      />,
    );
    expect(screen.getByTestId('forge-results-direct-relations').textContent).toContain(
      '3 relations linked',
    );
    expect(screen.getByTestId('linked-without').textContent).toContain('IsInvitee');
  });

  it('leaves no empty band for a run that linked none', () => {
    const { container } = render(<RunRelations linkedWithout={[]} />);
    expect(container.childElementCount).toBe(0);
  });
});
