import { describe, expect, it } from 'vitest';

import { READERS_OF_EVERYTHING, READERS_OF_STANDARD } from './everyReader.js';

const CONTACT = [
  { name: 'LastName', type: 'string' },
  { name: 'Email', type: 'email' },
  { name: 'MailingCity', type: 'string' },
  { name: 'Reference__c', type: 'string' },
  { name: 'Amount__c', type: 'currency' },
];

describe('the readers', () => {
  it.each(Object.entries(READERS_OF_EVERYTHING))(
    '%s takes the name, the email and the town of a contact, and no reference',
    async (_, reader) => {
      expect([...(await reader('Contact', CONTACT))].sort()).toEqual([
        'Email',
        'LastName',
        'MailingCity',
      ]);
    },
  );

  it.each(Object.entries(READERS_OF_STANDARD))(
    '%s takes the name and the email in the mode standard',
    async (reader, read) => {
      const names = [...(await read('Contact', CONTACT))].sort();
      // An erasure has no mode: where the person lives goes with them.
      const town = reader === 'an erasure' ? ['MailingCity'] : [];
      expect(names).toEqual(['Email', 'LastName', ...town]);
    },
  );
});
