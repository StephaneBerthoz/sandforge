import { afterEach, describe, expect, it } from 'vitest';
import { MONITOR_KEY_LIMITS } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { limitFigure, limitName } from './limitName';

describe('limitName', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('names every trended limit in words, and keeps the name Salesforce gives another', () => {
    for (const name of MONITOR_KEY_LIMITS) expect(limitName(name, i18n.t)).not.toBe(name);
    expect(limitName('HourlyTimeBasedWorkflow', i18n.t)).toBe('HourlyTimeBasedWorkflow');
  });

  it('names a limit in the language of the interface', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    expect(limitName('DailyApiRequests', i18n.t)).toBe('Requêtes API quotidiennes');
  });
});

describe('limitFigure', () => {
  it('says storage with its unit, and any other limit as a count', () => {
    expect(limitFigure('DataStorageMB', 5120)).toBe('5.0 GB');
    expect(limitFigure('FileStorageMB', 20)).toBe('20.0 MB');
    expect(limitFigure('DailyApiRequests', 15000)).toBe('15,000');
  });
});
