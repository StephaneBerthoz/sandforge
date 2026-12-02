import { describe, expect, it } from 'vitest';

import {
  ANONYMIZATION_ENV,
  ANONYMIZATION_MODE_SETTINGS,
  anonymizationModeSettingOf,
  commandLineRunMode,
  isAnonymizationModeSetting,
  runModeOf,
} from './anonymization-mode.js';

describe('anonymization mode', () => {
  it('knows the three values of the setting, the question first', () => {
    expect(ANONYMIZATION_MODE_SETTINGS).toEqual(['ask', 'standard', 'everything']);
    expect(isAnonymizationModeSetting('everything')).toBe(true);
    expect(isAnonymizationModeSetting('all')).toBe(false);
    expect(isAnonymizationModeSetting(undefined)).toBe(false);
  });

  it('reads a value a settings.json edited by hand gives as the question', () => {
    expect(anonymizationModeSettingOf('standard')).toBe('standard');
    expect(anonymizationModeSettingOf('Everything')).toBe('ask');
    expect(anonymizationModeSettingOf(42)).toBe('ask');
  });

  it('runs everything only when the setting says everything', () => {
    expect(runModeOf('everything')).toBe('everything');
    expect(runModeOf('standard')).toBe('standard');
    expect(runModeOf('ask')).toBe('standard');
  });

  it('runs a command line in everything with the flag or the variable, and standard otherwise', () => {
    expect(commandLineRunMode(true, {})).toBe('everything');
    expect(commandLineRunMode(false, { [ANONYMIZATION_ENV]: 'everything' })).toBe('everything');
    expect(commandLineRunMode(false, { [ANONYMIZATION_ENV]: ' EVERYTHING ' })).toBe('everything');
    expect(commandLineRunMode(false, { [ANONYMIZATION_ENV]: 'standard' })).toBe('standard');
    expect(commandLineRunMode(false, { [ANONYMIZATION_ENV]: 'yes' })).toBe('standard');
    expect(commandLineRunMode(false, {})).toBe('standard');
  });
});
