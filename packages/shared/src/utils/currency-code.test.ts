import { describe, expect, it } from 'vitest';
import { isCurrencyCode } from './currency-code.js';

describe('isCurrencyCode', () => {
  it('takes three capital letters for a currency, and nothing else', () => {
    expect(['EUR', 'GBP', 'JPY'].every(isCurrencyCode)).toBe(true);
    expect(['000', '', 'EU', 'EURO', 'eur', 'EUR '].some(isCurrencyCode)).toBe(false);
  });
});
