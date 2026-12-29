import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { FieldsReadMasked } from './FieldsReadMasked';

const said = (): string | null => screen.getByTestId('control-encrypted-left-out').textContent;

describe('FieldsReadMasked', () => {
  afterEach(() => cleanup());

  it('names the encrypted fields a run left out, with the permission that copies them', () => {
    render(
      <FieldsReadMasked leftOut={[{ objectApiName: 'Contact', fields: ['Badge__c', 'Pin__c'] }]} />,
    );

    expect(said()).toContain('Contact.Badge__c, Contact.Pin__c');
    expect(said()).toContain('View Encrypted Data');
  });

  it('says why the org would not tell, in its words', () => {
    render(
      <FieldsReadMasked
        leftOut={[
          { objectApiName: 'Contact', fields: ['Badge__c'], encryptedUnread: 'INVALID_SESSION_ID' },
        ]}
      />,
    );

    expect(said()).toContain('INVALID_SESSION_ID');
  });

  it('shows nothing of a run that left none out', () => {
    const { container } = render(<FieldsReadMasked />);
    expect(container.textContent).toBe('');
  });
});
