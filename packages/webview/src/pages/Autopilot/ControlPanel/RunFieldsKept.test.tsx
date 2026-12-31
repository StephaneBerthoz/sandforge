import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../../i18n';
import { RunFieldsKept } from './RunFieldsKept';

const textOf = (testId: string): string | null => screen.getByTestId(testId).textContent;

describe('<RunFieldsKept>', () => {
  afterEach(() => cleanup());

  it('names the keys written as read that hold personal data', () => {
    render(<RunFieldsKept heldInKeys={{ Case: { Ticket_Key__c: 2 } }} />);

    expect(textOf('held-in-keys')).toContain('Keys kept as read');
    expect(textOf('held-in-keys-fields')).toBe('Case.Ticket_Key__c: personal data on 2 records');
    expect(screen.queryByTestId('control-encrypted-left-out')).toBeNull();
  });

  it('names the encrypted fields the run left out, with the permission that copies them', () => {
    render(
      <RunFieldsKept
        encryptedLeftOut={[{ objectApiName: 'Contact', fields: ['Badge__c', 'Pin__c'] }]}
      />,
    );

    expect(textOf('control-encrypted-left-out')).toContain('Contact.Badge__c, Contact.Pin__c');
    expect(textOf('control-encrypted-left-out')).toContain('View Encrypted Data');
    expect(screen.queryByTestId('held-in-keys')).toBeNull();
  });

  it('names the texts cut to the length of their field', () => {
    render(<RunFieldsKept textsCut={{ Case: { Subject: 1 } }} />);

    expect(textOf('texts-cut-fields')).toBe('Case.Subject: 1 text');
    expect(screen.queryByTestId('held-in-keys')).toBeNull();
  });

  it('says why the org would not tell, in its words', () => {
    render(
      <RunFieldsKept
        encryptedLeftOut={[
          { objectApiName: 'Contact', fields: ['Badge__c'], encryptedUnread: 'INVALID_SESSION_ID' },
        ]}
      />,
    );

    expect(textOf('control-encrypted-left-out')).toContain('INVALID_SESSION_ID');
  });
});
