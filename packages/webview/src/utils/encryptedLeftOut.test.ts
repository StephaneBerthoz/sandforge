import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { encryptedLeftOutText } from './encryptedLeftOut';

describe('encryptedLeftOutText', () => {
  const said = (unread?: string): string =>
    encryptedLeftOutText(i18n.getFixedT('en'), ['Contact.SSN__c', 'Contact.Tax__c'], unread);

  it('says the permission lacks when the org said so', () => {
    expect(said()).toContain('Contact.SSN__c, Contact.Tax__c');
    expect(said()).toContain('lacking View Encrypted Data');
  });

  it('says the permission could not be read, in the org’s words, never that it lacks', () => {
    expect(said('ECONNRESET')).toBe(
      'Contact.SSN__c, Contact.Tax__c: encrypted fields. Whether the user SandForge reads the ' +
        'source org as has View Encrypted Data could not be read (ECONNRESET): left out of every ' +
        'record written, as they may be masks. Run it again once the org answers.',
    );
  });

  it('quotes no statement the org refused', () => {
    const quoted =
      'QUERY_TIMEOUT: \nSELECT Id FROM User\n       ^\nERROR at Row:1:Column:8\ntoo long';
    expect(said(quoted)).toContain('could not be read (QUERY_TIMEOUT: too long)');
  });
});
