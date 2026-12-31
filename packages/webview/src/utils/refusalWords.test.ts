import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { refusalText } from './refusalWords';

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('refusalText', () => {
  it('says a refusal in the language of the page, its figures with it', async () => {
    await i18n.changeLanguage('fr');
    expect(
      refusalText(
        i18n.t,
        'The target holds more than 2,000 records of Account under the same few values of Site: match the object on a field each record holds a value of its own in.',
      ),
    ).toBe(
      "La cible contient plus de 2\u202f000 enregistrements Account avec les mêmes quelques valeurs de Site : faites correspondre l'objet par un champ où chaque enregistrement a sa propre valeur.",
    );
  });

  it('says where a deployment stands in words, not by the code of the Metadata API', async () => {
    await i18n.changeLanguage('fr');
    expect(
      refusalText(
        i18n.t,
        'Deployment 0Af000000000002 was still InProgress after 30 min; it goes on in the target org, and Setup › Deployment Status follows it.',
      ),
    ).toContain("n'était pas terminé après 30 min (En cours).");
  });

  it('says a draw refused, its window in UTC, its figures and the days they count', async () => {
    await i18n.changeLanguage('fr');
    const said = (text: string) => refusalText(i18n.t, text).replace(/[\u00a0\u202f]/g, ' ');
    expect(
      said(
        "No object has a root in the draw: roots made from 2025-01-01T00:00:00Z to before 2025-07-01T00:00:00Z; Account where Rating = 'Hot'. The source holds roots outside them: Account 1500, Contact at most 20. Nothing was written, and the counts sent 12 request(s) of the source. Widen the window (under Which roots), or loosen the filters on the roots (under Which roots), or draw without them.",
      ),
    ).toBe(
      "Aucun objet n'a de racine dans le tirage : racines créées du 1 janv. 2025, 00:00 UTC au 1 juil. 2025, 00:00 UTC exclu ; Account où Rating = 'Hot'. Racines que la source contient hors de ce choix : Account 1 500 ; Contact 20 au plus. Rien n'a été écrit. Requêtes envoyées à la source pour compter : 12. Élargissez la fenêtre, assouplissez les filtres des racines, ou tirez sans eux.",
    );
    expect(
      said(
        'No object has a root in the draw: roots last modified in the last 1 days, from 2025-01-01T00:00:00Z.',
      ),
    ).toBe(
      "Aucun objet n'a de racine dans le tirage : racines modifiées pour la dernière fois le dernier jour, à partir du 1 janv. 2025, 00:00 UTC.",
    );
  });

  it('keeps an org’s refusal of several lines as it came, inside the sentence that quotes it', async () => {
    await i18n.changeLanguage('fr');
    const why = "MALFORMED_QUERY: \nWHERE Nope__c = 'x'\n^\nERROR at Row:1. unexpected token.";
    expect(
      refusalText(
        i18n.t,
        `The source refused to count the roots of Account in the draw: ${why} Nothing was written, and the counts sent 3 request(s) of the source.`,
      ),
    ).toBe(
      `La source a refusé de compter les racines de Account du tirage : ${why} Rien n'a été écrit. Requêtes envoyées à la source pour compter : 3.`,
    );
  });

  it('words the reason in a refusal when it is one of SandForge’s, and leaves the org’s', async () => {
    await i18n.changeLanguage('fr');
    const said = refusalText(
      i18n.t,
      'The schedule was not saved: SandForge cannot read the cron expression "* *" (a schedule takes five fields (minute, hour, day of the month, month, day of the week); this one has 2).',
    );
    expect(said).toContain('« * * »');
    expect(said).toContain('cinq champs');
    expect(said).not.toContain('takes');
    expect(
      refusalText(i18n.t, 'Contact could not be described in the source org: INVALID_TYPE'),
    ).toMatch(/INVALID_TYPE$/);
  });

  it('says why a run that wrote nothing failed, and what a field it cannot match on is', async () => {
    await i18n.changeLanguage('fr');
    expect(refusalText(i18n.t, 'No record could be cloned.')).toBe(
      "Aucun enregistrement n'a pu être cloné.",
    );
    expect(refusalText(i18n.t, 'The org refused the 1200 record(s)')).toBe(
      `L'org a refusé tous les enregistrements envoyés : ${(1200).toLocaleString('fr')}.`,
    );
    expect(
      refusalText(
        i18n.t,
        'Product2 is matched on Family__c, which is a formula. Match it on another field: its ' +
          "externalId in an SFDMU export, or its matchKey under the configuration's matched " +
          'objects.',
      ),
    ).toBe(
      'Product2 est apparié sur Family__c, qui est une formule. Appariez-le sur un autre champ : ' +
        'son externalId dans un export SFDMU, ou son matchKey parmi les objets appariés de la ' +
        'configuration.',
    );
    expect(refusalText(i18n.t, 'INVALID_SESSION_ID: Session expired')).toBe(
      'INVALID_SESSION_ID: Session expired',
    );
  });

  it('says what the last record tried for a combination of Frozen lacked', async () => {
    await i18n.changeLanguage('fr');
    const tried = 'no healthy candidate among the 5 probed (limit 25) — last: ';
    expect(refusalText(i18n.t, `${tried}no Quote record in this dossier`)).toBe(
      'aucun des enregistrements essayés (5) ne convient (25 au plus sont essayés). Le dernier : ' +
        'aucun enregistrement Quote dans son dossier',
    );
    expect(refusalText(i18n.t, `${tried}extraction failed: INVALID_FIELD`)).toMatch(
      /Le dernier : son dossier n'a pas pu être lu \(INVALID_FIELD\)$/,
    );
  });

  it('says which file of a run or of a sas does not read, why when it is one of its reasons, and the way out', async () => {
    await i18n.changeLanguage('fr');
    const file = '/storage/sync-runs/run-1.removal.json';
    const removals = (why: string): string =>
      refusalText(
        i18n.t,
        `What the removals of the run run-1 did is kept in ${file}, which does not read (${why}). ` +
          'Put that file back as it was; without it, move it away, and the run is read as one no ' +
          'removal deleted anything of.',
      );
    expect(removals('it is not JSON')).toBe(
      `Ce que les suppressions de cette exécution ont fait est noté dans ${file}, qui n'est pas ` +
        "lisible (ce n'est pas du JSON). Remettez ce fichier tel qu'il était. Sans copie, " +
        "déplacez-le ailleurs : l'exécution est alors lue comme si rien n'en avait été supprimé.",
    );
    expect(removals('removalSpans.0: Invalid input')).toContain('(removalSpans.0: Invalid input)');
    expect(
      refusalText(
        i18n.t,
        'The mapping of the loads of this sas, /sas/mapping.json, holds what does not read: ' +
          'created.0.referenceIds: Invalid input. The next write of it would lose that. Put back ' +
          'a copy of it from a backup of the sas; without one, move it out of the sas: the loads ' +
          'it recorded are then no longer known, and the records they created stay in the org ' +
          'until you delete them or refresh the sandbox.',
      ),
    ).toMatch(
      /^\/sas\/mapping\.json, qui dit ce que les chargements .* \(created\.0\.referenceIds: Invalid input\)/,
    );
  });

  it('says each thing wrong in a rules file on its own line', async () => {
    await i18n.changeLanguage('fr');
    expect(
      refusalText(
        i18n.t,
        'Invalid rules file:\n- "Contact": key must match "ObjectApiName.FieldApiName"\n- "Contact.Email": rule must be an object with a "generator" property',
      ),
    ).toBe(
      'Le fichier de règles ne se lit pas. Corrigez-le, puis relancez :\n' +
        '- « Contact » ne nomme pas un champ : écrivez Objet.Champ\n' +
        "- Contact.Email n'a pas de générateur",
    );
  });

  it('says what a run went past, with the figures and the units of the language', async () => {
    await i18n.changeLanguage('fr');
    expect(
      refusalText(
        i18n.t,
        "The records to write take about 12.5 MB of data storage, about 0.4 MB of it for what the target's automation creates under them, and UAT has 4 MB left of 1024 MB (about 2.1 MB of it taken by what a run from this machine wrote to UAT in the last 2 minute(s), which Salesforce has not counted yet; up to 0.5 MB of it may be taken already: Salesforce says it to the MB): leave objects out, lower the records per object, or free data storage in UAT.",
      ),
    ).toBe(
      "Les enregistrements à écrire prennent environ 12,5 Mo de stockage de données, dont environ 0,4 Mo pour ce que l'automatisation de la cible crée sous eux, et il reste 4 Mo sur 1\u202f024 Mo à UAT (dont environ 2,1 Mo pris par ce que cette machine a écrit ces 2 dernières minutes, que Salesforce n'a pas encore comptés ; jusqu'à 0,5 Mo sont peut-être déjà pris : Salesforce l'arrondit au Mo). Laissez des objets de côté, baissez le nombre d'enregistrements par objet, ou libérez du stockage de données dans UAT.",
    );
  });

  it('says what an earlier run left open, each way out a sentence', async () => {
    await i18n.changeLanguage('fr');
    const said = refusalText(
      i18n.t,
      'An earlier run of this configuration into this org stopped part way, and Contact is inserted: what it left there would be copied a second time. /runs/run-1.ndjson holds a call of 200 Contact row(s) it stopped during, whose records the target gave no id of, and 3 Contact record(s) it created whose source record no pair of the configuration names: in History on the Sync page, under "Runs the history does not list", delete what it created with "Sweep first" ticked: a call it stopped during is settled once that sweep finds nothing of it left in the call\'s window; when nothing the run created is left in the org to date it, or it holds what the call or someone made, the run\'s card names the command that settles the call at your word: the run\'s removal, which undoes the rest of the run. Nothing was written.',
    );
    expect(said).toContain('/runs/run-1.ndjson contient un appel pendant lequel elle');
    expect(said).toContain('(lignes Contact : 200)');
    expect(said).toContain(
      "« Balayer d'abord ». L'appel est réglé dès que ce balayage n'en trouve plus rien",
    );
    expect(said).toMatch(/Rien n'a été écrit\.$/);
    expect(said).not.toMatch(/\b(the|run's|delete)\b/);
  });

  it('gives the hour a run began at the reader’s clock', async () => {
    await i18n.changeLanguage('fr');
    const said = refusalText(
      i18n.t,
      '"Comptes" is already running into this org: a run in VS Code started at 2026-12-01T20:00:00.000Z (process 4242 on build-01) has not ended, and both would create the same records. Nothing was written. Run this one again once that run ends, or cancel that run first: in Live Operations on the Monitor page.',
    );
    // 20:00 UTC, in Tokyo, where these tests run.
    expect(said).toMatch(/lancée le 2 déc\. 2026.* 05:00/);
    expect(said).toContain('(processus 4242 sur build-01)');
  });

  it.each([
    [
      'today',
      "load again from 2026-12-02T20:00:00.000Z, the org's clock: that load ends it and goes on.",
    ],
    [
      'by an earlier version',
      "from 2026-12-02T20:00:00.000Z, the org's clock, the next load ends it and goes on.",
    ],
  ])(
    'gives the hours of the call an earlier load left open at the reader’s clock, and each way out a sentence, as said %s',
    async (_when, wayOut) => {
      await i18n.changeLanguage('fr');
      const said = refusalText(
        i18n.t,
        'An earlier load of this sas into UAT left a call no answer came back for: the load of ' +
          '2026-12-01T19:58:00.000Z sent Bulk API job 750000000000001AAA of 2000 Contact row(s), ' +
          'sent at 2026-12-01T20:00:00.000Z. UAT may hold records of it whose ids never came back, ' +
          'in no file: this load would write them a second time. Bulk API job 750000000000001AAA ' +
          `is open, never closed: it writes nothing unless it is closed; ${wayOut}`,
      );
      // 19:58 and 20:00 UTC, in Tokyo, where these tests run.
      expect(said).toMatch(/le chargement du 2 déc\. 2026.* 04:58:00 a envoyé le job Bulk API 750/);
      expect(said).toMatch(/lignes Contact : 2\u202f000, envoyées le 2 déc\. 2026.* 05:00:00\)/);
      expect(said).toMatch(/À partir du 3 déc\. 2026.* 05:00:00, le prochain chargement/);
      expect(said).not.toMatch(/\d{4}-\d\d-\d\dT/);
    },
  );

  it('says an org not reached in the reason of a refusal, and where its message stands alone', async () => {
    await i18n.changeLanguage('fr');
    const refused =
      'PROXY_REFUSED: "UAT" was not reached. The proxy HTTPS_PROXY names, ' +
      'http://proxy.example.test:8080, refused the call to uat.my.salesforce.com (HTTP 403 ' +
      'Forbidden). Ask whoever runs that proxy to allow *.salesforce.com on port 443, ' +
      'uat.my.salesforce.com among them. Then try again.';
    const said =
      "« UAT » n'a pas été atteinte. Le proxy indiqué par HTTPS_PROXY " +
      "(http://proxy.example.test:8080) a refusé l'appel vers uat.my.salesforce.com (HTTP 403 " +
      "Forbidden). Demandez à qui gère ce proxy d'autoriser *.salesforce.com sur le port 443, " +
      'dont uat.my.salesforce.com. Puis réessayez.';
    expect(refusalText(i18n.t, refused)).toBe(said);
    const held = `Contact could not be described in the source org: ${refused}`;
    expect(refusalText(i18n.t, held).endsWith(` : ${said}`)).toBe(true);
  });

  it('gives back what an org answered', () => {
    expect(refusalText(i18n.t, 'INVALID_SESSION_ID: Session expired')).toBe(
      'INVALID_SESSION_ID: Session expired',
    );
  });

  it('says why Autopilot planned nothing, and what of an org or of a checkpoint was not read', async () => {
    await i18n.changeLanguage('fr');
    expect(
      refusalText(
        i18n.t,
        'Nothing was planned: part of the selection cannot be copied as asked. The user the ' +
          'target is written as may not create Quote, Case: give that user Create on it. Or ' +
          'leave the object out of the selection, then start again.',
      ),
    ).toBe(
      "Rien n'a été planifié : une partie de la sélection ne peut pas être copiée telle quelle. " +
        "L'utilisateur avec lequel la cible est écrite ne peut pas créer Quote, Case : " +
        'donnez-lui la création sur cet objet. Ou laissez cet objet hors de la sélection, puis ' +
        'recommencez.',
    );
    expect(
      refusalText(i18n.t, 'The recycle bin of Account could not be read whole: QUERY_TIMEOUT'),
    ).toBe("La corbeille n'a pas pu être lue en entier pour Account : QUERY_TIMEOUT");
    expect(
      refusalText(i18n.t, 'The checkpoint’s snapshot of Account is not on this machine.'),
    ).toBe("Ce que ce point de contrôle garde de Account n'est plus sur cette machine.");
  });
});
