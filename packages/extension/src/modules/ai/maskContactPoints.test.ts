import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EMAIL_STAND_IN,
  PHONE_STAND_IN,
  contactPointMasker,
  withoutContactPoints,
} from './maskContactPoints.js';

describe('withoutContactPoints', () => {
  it('takes out every address and the numbers someone may hold written in the usual forms', () => {
    const text =
      'Refused: jane.doe@acme.com, +33 6 12 34 56 78, 06 12 34 56 78 and (415) 734-2918.';

    expect(withoutContactPoints(text)).toBe(
      `Refused: ${EMAIL_STAND_IN}, ${PHONE_STAND_IN}, ${PHONE_STAND_IN} and ${PHONE_STAND_IN}.`,
    );
  });

  it('leaves a number written in one block of digits, as the texts that promise the rest say', () => {
    // A US or a Spanish number is written so at times; promised gone, it went to the model.
    const text = 'Refused: 4155552671 and 612345678.';
    const root = join(__dirname, '..', '..', '..', '..', '..');
    const said: Record<string, string> = {
      '': 'a number written without separators may remain',
      '.fr': 'un numéro écrit sans séparateurs peuvent y rester',
      '.de': 'eine ohne Trennzeichen geschriebene Nummer',
      '.es': 'un número escrito sin separadores',
      '.pt-br': 'um número escrito sem separadores',
      '.ja': '区切りなしで書かれた番号は残る場合があります',
    };

    expect(withoutContactPoints(text)).toBe(text);
    for (const [suffix, words] of Object.entries(said)) {
      const nls = JSON.parse(
        readFileSync(join(root, 'packages', 'extension', `package.nls${suffix}.json`), 'utf8'),
      ) as Record<string, string>;
      expect(nls['config.ai.errorResolution.description'], suffix).toContain(words);
    }
    expect(readFileSync(join(root, 'docs', 'faq.md'), 'utf8')).toContain(
      'a name, another value or a number in one block of digits may remain',
    );
    expect(readFileSync(join(root, 'docs', 'configuration.md'), 'utf8')).toContain(
      'names, values, unspaced numbers may remain',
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
