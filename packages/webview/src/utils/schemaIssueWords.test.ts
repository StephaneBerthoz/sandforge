import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { notJsonWords, refusedPayloadWords, schemaIssueLineWords } from './schemaIssueWords';

const inFrench = async (): Promise<void> => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
  await i18n.changeLanguage('fr');
};

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('a request the extension refused as it came', () => {
  const twice = {
    path: 'config.objects.0.matchKey',
    message: 'Account is matched on Name twice: name each field once. The sync was not started.',
  };

  it('says where it is wrong and why, in the language of the page', async () => {
    expect(refusedPayloadWords(i18n.t, [twice])).toBe(
      'SandForge refused this before it started. ' +
        'objects[0].matchKey: Account is matched on Name twice: name each field once.',
    );
    await inFrench();
    expect(refusedPayloadWords(i18n.t, [twice])).toBe(
      'SandForge a refusé cette demande avant de commencer. ' +
        'objects[0].matchKey : Account est apparié deux fois sur Name : nommez chaque champ une fois.',
    );
  });

  it('writes the bounds and the values a schema takes as the page writes them', async () => {
    await inFrench();
    expect(
      refusedPayloadWords(i18n.t, [
        {
          path: 'config.objects.0.where',
          message: 'Too big: expected string to have <=2000 characters',
        },
        { path: 'mode', message: 'Invalid option: expected one of "full"|"delta"' },
        { path: 'config.objects', message: 'Invalid input: expected array, received undefined' },
      ]),
    ).toBe(
      'SandForge a refusé cette demande avant de commencer. ' +
        'objects[0].where : Trop long. Caractères au plus : 2\u202f000. ' +
        'mode : On y attend l\'une de ces valeurs : "full", "delta". ' +
        'objects : Absent. On y attend une liste.',
    );
  });

  it('gives a rule no page breaks as it is written, with what to do about it', async () => {
    await inFrench();
    expect(
      refusedPayloadWords(i18n.t, [
        { path: 'digest', message: 'Not a digest: sha256: and 64 hex digits' },
      ]),
    ).toBe(
      'SandForge a refusé cette demande avant de commencer. ' +
        'digest : Not a digest: sha256: and 64 hex digits ' +
        "Si SandForge vient d'être mis à jour, fermez ce panneau et rouvrez-le.",
    );
  });
});

describe('a line of what a file is refused for', () => {
  it('is said in the language of the page, where it is kept', async () => {
    await inFrench();
    expect(
      schemaIssueLineWords(i18n.t, 'objects.0.objectApiName: Invalid Salesforce API name'),
    ).toBe(
      "objects[0].objectApiName : Ce n'est pas un nom d'API : des lettres, des chiffres et des " +
        'traits de soulignement, en commençant par une lettre.',
    );
    expect(schemaIssueLineWords(i18n.t, 'The file is not JSON')).toBe(
      "Le fichier n'est pas du JSON.",
    );
  });

  it('says where a text stops being JSON', async () => {
    await inFrench();
    expect(notJsonWords(i18n.t, "Expected ',' in JSON at position 9 (line 2 column 3)")).toBe(
      "Ce texte n'est pas du JSON : la lecture s'arrête à la ligne 2, colonne 3.",
    );
    expect(notJsonWords(i18n.t, 'Unexpected end of JSON input')).toBe(
      "Ce texte n'est pas du JSON.",
    );
  });
});
