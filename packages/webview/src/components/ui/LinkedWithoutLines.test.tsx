import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { LinkedWithoutLines } from './LinkedWithoutLines';

describe('LinkedWithoutLines', () => {
  it('says each field, how many records went without it, and why', () => {
    render(
      <LinkedWithoutLines
        left={[
          {
            objectApiName: 'EventRelation',
            field: 'IsInvitee',
            records: 2,
            why: 'refused',
            refusal: 'this relation takes no invitee',
          },
          { objectApiName: 'EventRelation', field: 'Status', records: 1, why: 'fixed' },
          { objectApiName: 'EventRelation', field: 'Response', records: 1, why: 'stopped' },
        ]}
      />,
    );

    expect(screen.getAllByRole('listitem').map((line) => line.textContent)).toEqual([
      '2 EventRelation records linked without IsInvitee: the target org refused the update. ' +
        "The target's words: this relation takes no invitee",
      '1 EventRelation record linked without Status, which the target org does not let be updated.',
      '1 EventRelation record linked without Response: the run was stopped before the update.',
    ]);
  });

  it('is nothing when no record went without a field', () => {
    render(<LinkedWithoutLines left={[]} />);
    expect(screen.queryByTestId('linked-without')).toBeNull();
  });
});
