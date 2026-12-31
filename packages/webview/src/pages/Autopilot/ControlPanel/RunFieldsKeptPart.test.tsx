import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';

const fetched = vi.hoisted(() => vi.fn());
vi.mock('./RunFieldsKept', async (importActual) => {
  fetched();
  return importActual();
});

import { RunFieldsKeptPart } from './RunFieldsKeptPart';

describe('<RunFieldsKeptPart>', () => {
  it('fetches nothing for a run with no such field, and names them once one has', async () => {
    const { container, rerender } = render(<RunFieldsKeptPart encryptedLeftOut={[]} />);
    expect(container.childElementCount).toBe(0);
    expect(fetched).not.toHaveBeenCalled();

    rerender(<RunFieldsKeptPart heldInKeys={{ Case: { Ticket_Key__c: 2 } }} />);
    expect((await screen.findByTestId('held-in-keys-fields')).textContent).toBe(
      'Case.Ticket_Key__c: personal data on 2 records',
    );
    rerender(<RunFieldsKeptPart textsCut={{ Case: { Subject: 2 } }} />);
    expect((await screen.findByTestId('texts-cut-fields')).textContent).toBe(
      'Case.Subject: 2 texts',
    );
    expect(fetched).toHaveBeenCalledOnce();
  });
});
