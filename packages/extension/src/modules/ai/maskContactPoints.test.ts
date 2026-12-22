import { describe, it, expect } from 'vitest';
import {
  EMAIL_STAND_IN,
  PHONE_STAND_IN,
  contactPointMasker,
  withoutContactPoints,
} from './maskContactPoints.js';

describe('withoutContactPoints', () => {
  it('takes out every address and number someone may hold, whatever form they are written in', () => {
    const text =
      'Refused: jane.doe@acme.com, +33 6 12 34 56 78, 06 12 34 56 78 and (415) 734-2918.';

    expect(withoutContactPoints(text)).toBe(
      `Refused: ${EMAIL_STAND_IN}, ${PHONE_STAND_IN}, ${PHONE_STAND_IN} and ${PHONE_STAND_IN}.`,
    );
  });

  it('leaves amounts, dates, codes and API names as they are', () => {
    const text = 'Amount__c 1 250,00 € on 2026-12-22 for Phone__c, code FIELD_INTEGRITY_EXCEPTION';

    expect(withoutContactPoints(text)).toBe(text);
  });
});

describe('contactPointMasker', () => {
  it('keeps an address and a number in shape and reaching nobody, the same number the same way', () => {
    const mask = contactPointMasker();
    const masked = mask.deep({
      body: 'Write to jane@acme.com or call +33 6 12 34 56 78.',
      phone: '+33 6 12 34 56 78',
      again: '+33 6 12 34 56 78',
    });

    expect(masked.body).toContain('jane@acme.example');
    expect(masked.body).not.toContain('12 34 56 78');
    expect(masked.phone).not.toBe('+33 6 12 34 56 78');
    expect(masked.again).toBe(masked.phone);
    expect(masked.body).toContain(masked.phone);
  });
});
