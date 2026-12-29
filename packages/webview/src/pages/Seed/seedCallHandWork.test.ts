import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { callHandWorkSaid } from './seedCallHandWork';

const STARTED = '2026-10-17T08:00:00';

describe('callHandWorkSaid', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says of an object people fill by hand that the sweep leaves it, from when to look, and what to do', () => {
    expect(
      callHandWorkSaid(
        i18n.t,
        { objectApiName: 'Contact', rows: 2, at: '2026-10-17T08:05:00' },
        STARTED,
      ),
    ).toBe(
      'Of Contact, the sweep deletes the records it knows by the values the call sent, once the call ' +
        'can no longer run, and lists without deleting them the others created from 2026-10-17 08:05 on ' +
        "that nothing ties to this seed: they may be someone's work. Look at those in the org, and delete " +
        'there only what you know this seed wrote. That removal then gives the command that settles the ' +
        'call at your word.',
    );
  });

  it('dates them from the start of the seed when nothing dates the call, in French', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    expect(callHandWorkSaid(i18n.t, { objectApiName: 'Account', rows: 2 }, STARTED)).toContain(
      'créés à partir du 2026-10-17 08:00',
    );
  });

  it('says nothing of an object the sweep takes', () => {
    for (const objectApiName of ['Task', 'Invoice__c', 'Account__c']) {
      expect(callHandWorkSaid(i18n.t, { objectApiName, rows: 2 }, STARTED)).toBeUndefined();
    }
  });
});
