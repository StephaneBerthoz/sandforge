import { afterEach, describe, expect, it } from 'vitest';
import { forgeNodeError, type ForgeCycleResolution } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { cycleWords, nodeErrorWords } from './forgePageWords';

const inFrench = async (): Promise<void> => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
  await i18n.changeLanguage('fr');
};

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('a cycle of the plan', () => {
  const quote = { object: 'Opportunity', parent: 'Quote' };
  const said: ForgeCycleResolution = {
    objects: ['Opportunity', 'Quote'],
    strategy: 'nullable_lookup',
    description:
      "Written in this order, with Opportunity's lookup to Quote left empty at insert and filled in by the second pass.",
    filledIn: [quote],
  };

  it('is said from its lookups, in the language of the page', async () => {
    expect(cycleWords(i18n.t, said)).toBe(
      'Written in this order, then a second pass fills in what the insert leaves empty: the lookup of Opportunity to Quote.',
    );
    await inFrench();
    expect(cycleWords(i18n.t, said)).toBe(
      "Écrits dans cet ordre, puis un second passage remplit ce que l'insertion laisse vide : le champ de référence de Opportunity vers Quote.",
    );
    expect(
      cycleWords(i18n.t, { ...said, leftEmpty: [{ object: 'Case', parent: 'Asset' }] }),
    ).toContain("aucun ordre n'écrit Asset d'abord : le champ de référence de Case vers Asset.");
  });

  it('that the run cannot break says which objects the org refuses', async () => {
    await inFrench();
    const text = cycleWords(i18n.t, {
      ...said,
      strategy: 'unbreakable',
      filledIn: undefined,
      refused: [quote, { object: 'Opportunity', parent: 'Order' }],
    });
    expect(text).toContain("aucun ordre n'écrit Quote et Order d'abord");
    expect(text).toContain("L'org refuse Opportunity,");
  });

  it('that a version before gave without its lookups keeps its words', () => {
    expect(cycleWords(i18n.t, { ...said, filledIn: undefined })).toBe(said.description);
  });
});

describe('what discovery could not read of an object', () => {
  const REFUSED = 'INVALID_TYPE_FOR_OPERATION: entity type EmailStatus does not support query';

  it('is said in the language of the page, the org’s words after it', async () => {
    const error = forgeNodeError('countUnavailable', REFUSED);
    expect(nodeErrorWords(i18n.t, error)).toBe(error);
    await inFrench();
    expect(nodeErrorWords(i18n.t, error)).toBe(
      `Nombre d'enregistrements indisponible : ${REFUSED}`,
    );
    expect(nodeErrorWords(i18n.t, forgeNodeError('describeUnavailable'))).toBe(
      "Description de l'objet indisponible : l'org n'a pas dit pourquoi",
    );
  });

  it('leaves what the org said alone', () => {
    expect(nodeErrorWords(i18n.t, REFUSED)).toBe(REFUSED);
  });
});
