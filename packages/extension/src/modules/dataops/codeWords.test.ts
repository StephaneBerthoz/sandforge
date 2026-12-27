import { describe, expect, it } from 'vitest';
import { namesACode } from './codeWords.js';

describe('namesACode', () => {
  it('knows the words that name an order, a ticket, a reference or a serial number, right before it', () => {
    for (const before of [
      'La commande ',
      'Order no. ',
      'Ticket #',
      'Référence interne : ',
      'Policy number is ',
      'Kundennummer: ',
      'customer number ',
      'N° de série n° ',
      'Zip code ',
    ]) {
      expect(namesACode(before), before).toBe(true);
    }
  });

  it('knows none where another word stands between, or where the word says a phone', () => {
    for (const before of [
      '',
      'Rappeler ',
      'La commande est prête, rappeler ',
      'Commande : tel ',
      // Whose number it is, alone, says a phone as often.
      'Client ',
      'customer: ',
      'Rufnummer: ',
      'Mobilnummer ',
      'Reorder ',
    ]) {
      expect(namesACode(before), before).toBe(false);
    }
  });
});
