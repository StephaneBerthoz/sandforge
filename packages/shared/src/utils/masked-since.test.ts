import { describe, expect, it } from 'vitest';

import { lastMaskedAt } from './masked-since.js';

const maskedSince = {
  fields: ['Contact.LastName', 'Contact.Email'],
  notCompared: ['Account.Industry'],
  at: '2026-11-21T10:20:00.000Z',
  maskedAt: {
    'Contact.LastName': '2026-11-21T10:00:00.000Z',
    'Contact.Email': '2026-11-21T10:05:00.000Z',
    'Account.Industry': '2026-11-21T10:20:00.000Z',
  },
};

describe('lastMaskedAt', () => {
  it('dates a list of fields by the last masking of one of them, not by that of another list', () => {
    expect(lastMaskedAt(maskedSince, maskedSince.fields)).toBe('2026-11-21T10:05:00.000Z');
    expect(lastMaskedAt(maskedSince, maskedSince.notCompared)).toBe(maskedSince.at);
  });

  it('gives the last of all where the fields have no date of their own', () => {
    const { fields, at } = maskedSince;
    expect(lastMaskedAt({ at }, fields)).toBe(at);
    expect(lastMaskedAt(maskedSince, ['Lead.Email'])).toBe(maskedSince.at);
  });
});
