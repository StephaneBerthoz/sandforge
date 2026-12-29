import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { restoreEndedWords } from './restoreEnded';

const ENDED = {
  org: 'uat',
  written: 1200,
  broughtBack: 0,
  unchanged: 0,
  failed: 0,
};
const words = (ended: Parameters<typeof restoreEndedWords>[0], told: string[] = []) =>
  restoreEndedWords(ended, i18n.t.bind(i18n), told);

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr);
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('restoreEndedWords', () => {
  it('says each count it has, the org’s refusal, and what its caller words of the rest', () => {
    expect(
      words(
        {
          ...ENDED,
          broughtBack: 2,
          unchanged: 1,
          failed: 3,
          refusal: { objectApiName: 'Contact', said: 'Name is required.' },
          maskingCounts: true,
          listed: true,
        },
        ['A duplicate rule wrote 3 sets.'],
      ),
    ).toBe(
      'The restore of uat ended. 1,200 records written back. 2 brought back from the recycle ' +
        "bin. 1 already held the backup's values. The org refused 3, which stay as they are. " +
        'The org said, of Contact: Name is required. The masking its backup was taken for still ' +
        'counts: a rewind, an undo and a replay still ask about it. The Backups tab of DataOps ' +
        'says what is left as it was, or could not be read back, and why. A duplicate rule wrote 3 sets.',
    );
  });

  it('says that you stopped it, in the interface language', async () => {
    await i18n.changeLanguage('fr');
    const said = words({ ...ENDED, written: 1, cancelled: true });
    expect(said).toContain(
      'Vous avez arrêté la restauration de uat avant la fin : la même restauration remet le reste.',
    );
    expect(said).toContain('1 enregistrement réécrit.');
    expect(said).not.toContain('corbeille');
    // Its page lists nothing of it: it is not sent there.
    expect(said).not.toContain('Sauvegardes');
  });

  it('names the slices to put back after those of a masking it did', async () => {
    const left = {
      ...ENDED,
      leftMasked: {
        objectApiName: 'Account',
        slices: [3],
        after: { objectApiName: 'Contact', slices: [1, 2] },
      },
    };
    expect(words(left)).toMatch(
      /what it put back of Account \(slices: 3\) is still masked.* Restore Contact \(slices: 1, 2\) after it/,
    );
    await i18n.changeLanguage('fr');
    expect(words(left)).toMatch(
      /comptes personnels.* Account \(tranches : 3\).* Contact \(tranches : 1, 2\)/,
    );
  });

  it('says how many records it took for what an update of the Sync run wrote late', async () => {
    const late = {
      ...ENDED,
      landedLate: [
        { objectApiName: 'Contact', count: 1200 },
        { objectApiName: 'Lead', count: 3 },
      ],
    };
    expect(words(late)).toMatch(/not for changes made since: Contact \(1,200\), Lead \(3\)\.$/);
    await i18n.changeLanguage('fr');
    expect(words(late)).toMatch(
      /Une mise à jour de l'exécution Sync est restée sans réponse.* : Contact \(1\s200\), Lead \(3\)\.$/u,
    );
  });

  it('says of which objects the backup had only part, of how many records, and why', async () => {
    const short = {
      ...ENDED,
      shortfall: [
        { objectApiName: 'Contact', held: 550, of: 1000, why: 'not_found' as const },
        { objectApiName: 'Lead', held: 5000, of: 12345, why: 'cap' as const },
        { objectApiName: 'Case', held: 200, why: 'failure' as const },
        { objectApiName: 'Task', held: 0, why: 'not_reached' as const },
        { objectApiName: 'Event', held: 40 },
      ],
      listed: true as const,
    };
    expect(words(short)).toBe(
      'The restore of uat ended. 1,200 records written back. The backup had only part of the ' +
        'records of these objects, and the others stay as they are: Contact, 550 of the 1,000 it ' +
        'lists (the others are no longer on this machine); Lead, 5,000 of 12,345 (the backup ' +
        'stopped at its cap); Case, the first 200 (the read failed as the backup was taken); ' +
        'Task, none (the backup stopped before it); Event, the first 40. The Backups tab of ' +
        'DataOps says what is left as it was, or could not be read back, and why.',
    );

    await i18n.changeLanguage('fr');
    const said = words(short);
    expect(said).toContain("La sauvegarde n'avait qu'une partie des enregistrements");
    expect(said).toMatch(/Contact, 550 sur les 1\s000 qu'elle liste/u);
    expect(said).toContain("Task, aucun (la sauvegarde s'est arrêtée avant)");
    expect(said).not.toMatch(/\{\{|common\./u);
  });
});
