import { describe, expect, it } from 'vitest';
import { DeterministicPseudonymizer } from './DeterministicPseudonymizer.js';
import { isGeneralFormOf, isGeneralizing } from './generalForm.js';

const written = new DeterministicPseudonymizer('general-form-salt');

describe('isGeneralFormOf', () => {
  it.each([
    ['postalCodeGeneralize', '75012'],
    ['postalCodeGeneralize', ' SW1A 1AA '],
    ['postalCodeGeneralize', '94043-1351'],
    ['postalCodeGeneralize', '7'],
    ['postalCodeGeneralize', 75012],
    ['dateMonthStart', '1985-06-12'],
    ['dateMonthStart', '1985-06-01'],
    ['dateMonthStart', '2026-03-31T23:30:00.000+0200'],
    ['dateMonthStart', 'some day in June'],
    ['geoRound1', 48.8566],
    ['geoRound1', 48.85],
    ['geoRound1', '-0.04'],
    ['geoRound1', -12.25],
    ['kmRound10', 123456],
    ['kmRound10', 125],
    ['kmRound10', '-125'],
    ['kmRound10', 'unknown'],
  ] as const)('holds what %s writes of %j', (generator, original) => {
    expect(isGeneralFormOf(generator, original, written.pseudonymize(generator, original))).toBe(
      true,
    );
  });

  it.each([
    ['postalCodeGeneralize', '75012', '75010'],
    ['postalCodeGeneralize', '75012', '7500'],
    ['postalCodeGeneralize', 'SW1A 1AA', 'SW0X 0XA'],
    ['dateMonthStart', '1985-06-12', '1985-06-12'],
    ['dateMonthStart', '1985-06-12', '1985-05-01'],
    ['dateMonthStart', '1985-06-12T08:30:00.000Z', '1985-06-01T08:30:00.000Z'],
    ['dateMonthStart', 'some day in June', 'some day in June'],
    ['geoRound1', 48.8566, 48.86],
    ['geoRound1', 48.8566, 48.8],
    ['geoRound1', 48.8566, '48.9'],
    ['kmRound10', 123456, 123456],
    ['kmRound10', 123456, 123450],
    ['kmRound10', '123456', 'unknown'],
  ] as const)('%s: of %j, %j says more, or something else', (generator, original, other) => {
    expect(isGeneralFormOf(generator, original, other)).toBe(false);
  });

  it('knows no general form of nothing, nor of another generator', () => {
    expect(isGeneralFormOf('dateMonthStart', null, null)).toBe(false);
    expect(isGeneralFormOf('dateShift', '1985-06-01', '1985-06-01')).toBe(false);
    expect(isGeneralizing('dateShift')).toBe(false);
    expect(isGeneralizing('kmRound10')).toBe(true);
  });
});
