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

  it('names what someone set in the records of the run while it went on', () => {
    render(
      <RunRelations
        linkedWithout={[]}
        valuesSetSince={[
          { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: ['003A'] },
        ]}
      />,
    );
    expect(screen.getByTestId('autopilot-set-since-Contact-ReportsToId').textContent).toBe(
      'Contact.ReportsToId — 1 record (003A)',
    );
  });

  it('leaves no empty band for a run that linked none', () => {
    const { container } = render(<RunRelations linkedWithout={[]} />);
    expect(container.childElementCount).toBe(0);
  });
});
