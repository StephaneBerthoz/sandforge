import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import { wholeOrgGraph } from './testing/wholeOrg';
import {
  anonymizationRowSaid,
  automationRowSaid,
  complianceRowSaid,
  controlsSet,
  forgeRunBuckets,
  gapsRowSaid,
  leftToDecide,
  metadataRowSaid,
  personalDataRowSaid,
  runSentence,
} from './reviewSummaries';

function node(objectApiName: string, overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 4,
    fieldCount: 20,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 1,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 15,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
    ...overrides,
  };
}

function graphOf(...nodes: ForgeGraphNode[]): ForgeGraph {
  return { nodes, edges: [], totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 1 };
}

const ORGS = { source: 'DevSandbox', target: 'QASandbox' };

/** The sentence of a graph under a config, in the language i18n is set to. */
function sentence(
  graph: ForgeGraph,
  config: Parameters<typeof runSentence>[1]['config'] = null,
  oneRecord = false,
): string {
  return runSentence(i18n.t as TFunction, {
    graph,
    buckets: forgeRunBuckets(graph),
    config,
    oneRecord,
    ...ORGS,
  });
}

const t = (...args: Parameters<TFunction>): string => (i18n.t as TFunction)(...args);

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
  i18n.addResourceBundle('ja', 'translation', ja, true, true);
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('the run of the whole org in a sentence', () => {
  it('names the whole source, the records counted and the objects they are in', () => {
    const graph = wholeOrgGraph();
    expect(
      runSentence(i18n.t as TFunction, {
        graph,
        buckets: forgeRunBuckets(graph),
        config: null,
        oneRecord: false,
        wholeOrg: true,
        ...ORGS,
      }),
    ).toBe('Copy the whole of DevSandbox into QASandbox: 9,400 records counted (objects: 4).');
  });

  // The heading of Review said "the whole of" a run set to copy a sample.
  it('names a sample that fits the target when the run copies one, not the whole source', () => {
    const graph = wholeOrgGraph();
    expect(
      runSentence(i18n.t as TFunction, {
        graph,
        buckets: forgeRunBuckets(graph),
        config: { sample: { seed: 2 } },
        oneRecord: false,
        wholeOrg: true,
        ...ORGS,
      }),
    ).toBe(
      'Copy a sample of DevSandbox that fits QASandbox, drawn from 9,400 records counted (objects: 4).',
    );
  });
});

describe('the run in a sentence', () => {
  it('says the count and the two orgs, in the singular for one record', () => {
    expect(sentence(graphOf(node('Account', { recordCount: 1 })))).toBe(
      'Copy 1 record from DevSandbox into QASandbox.',
    );
    expect(sentence(graphOf(node('Account'), node('Contact')))).toBe(
      'Copy 8 records from DevSandbox into QASandbox.',
    );
  });

  it('writes the count in the language of the panel', async () => {
    await i18n.changeLanguage('fr');
    expect(sentence(graphOf(node('Account', { recordCount: 1 })))).toBe(
      'Copier 1 enregistrement de DevSandbox vers QASandbox.',
    );
    expect(sentence(graphOf(node('Account', { recordCount: 1234 })))).toBe(
      `Copier ${(1234).toLocaleString('fr')} enregistrements de DevSandbox vers QASandbox.`,
    );
    await i18n.changeLanguage('ja');
    expect(sentence(graphOf(node('Account', { recordCount: 1 })))).toBe(
      'DevSandbox から QASandbox へ 1 件のレコードをコピーします。',
    );
    expect(sentence(graphOf(node('Account'), node('Contact')))).toBe(
      'DevSandbox から QASandbox へ 8 件のレコードをコピーします。',
    );
  });

  it('counts only what the run clones: no empty table, no object left out, no reference data', () => {
    const graph = graphOf(
      node('Account'),
      node('Quote', { recordCount: 0 }),
      node('Case', { included: false, leftOutByUser: true }),
      node('BusinessHours'),
    );
    expect(sentence(graph)).toBe('Copy 4 records from DevSandbox into QASandbox.');
  });

  it('says a cap set after the count as a ceiling, and only when it cuts anything', () => {
    const graph = graphOf(
      node('Account', { recordCount: 10 }),
      node('Contact', { recordCount: 2 }),
    );
    expect(sentence(graph, { maxRecordsPerObject: 5 })).toBe(
      'Copy at most 7 records from DevSandbox into QASandbox.',
    );
    expect(sentence(graph, { maxRecordsPerObject: 100 })).toBe(
      'Copy 12 records from DevSandbox into QASandbox.',
    );
  });

  it('says a filter set after the count as a ceiling, but not the filter of the query it counted', () => {
    const graph = graphOf(node('Account'), node('Contact'));
    expect(sentence(graph, { objectSoqlFilters: { Contact: "LastName = 'A'" } })).toBe(
      'Copy at most 8 records from DevSandbox into QASandbox.',
    );
    expect(
      sentence(graph, {
        soqlQuery: "SELECT Id FROM Account WHERE Name = 'A'",
        objectSoqlFilters: { Account: "Name = 'A'" },
      }),
    ).toBe('Copy 8 records from DevSandbox into QASandbox.');
  });

  it('names no count for a clone of one record, whose counts are the source tables’', () => {
    expect(sentence(graphOf(node('Case', { recordCount: 200_000 })), null, true)).toBe(
      'Copy one record and what it reaches in 1 object, from DevSandbox into QASandbox.',
    );
  });

  it('names no count where nobody took one, whatever the mode', () => {
    expect(sentence(graphOf(node('Account', { recordCountUnknown: true })), null, true)).toBe(
      'Copy the records of 1 object from DevSandbox into QASandbox.',
    );
  });
});

describe('what is left to decide', () => {
  const nothingLeft = { undecided: 0, filesBlocked: false, reading: false, readFailed: false };

  it('counts the gaps left, with the singular and the plural of the language', async () => {
    expect(leftToDecide(i18n.t as TFunction, { ...nothingLeft, undecided: 1 })).toBe(
      '1 decision is left.',
    );
    expect(leftToDecide(i18n.t as TFunction, { ...nothingLeft, undecided: 3 })).toBe(
      '3 decisions are left.',
    );
    await i18n.changeLanguage('fr');
    expect(leftToDecide(i18n.t as TFunction, { ...nothingLeft, undecided: 1 })).toBe(
      'Il reste 1 décision.',
    );
    expect(leftToDecide(i18n.t as TFunction, { ...nothingLeft, undecided: 3 })).toBe(
      'Il reste 3 décisions.',
    );
    await i18n.changeLanguage('ja');
    expect(leftToDecide(i18n.t as TFunction, { ...nothingLeft, undecided: 1 })).toBe(
      '判断が 1 件残っています。',
    );
  });

  it('counts the files waiting to be accepted as a decision', () => {
    expect(leftToDecide(i18n.t as TFunction, { ...nothingLeft, filesBlocked: true })).toBe(
      '1 decision is left.',
    );
  });

  it('says nothing is left only once the target was read', () => {
    expect(leftToDecide(i18n.t as TFunction, nothingLeft)).toBe('Nothing is left to decide.');
    expect(leftToDecide(i18n.t as TFunction, { ...nothingLeft, reading: true })).toBe(
      'Reading what the target org holds against the rows…',
    );
    expect(leftToDecide(i18n.t as TFunction, { ...nothingLeft, readFailed: true })).toBe(
      'What the target org holds against the rows could not be read.',
    );
  });
});

describe('the line of each row', () => {
  const read = { undecided: 0, reading: false, readFailed: false, shown: 0, unread: 0 };

  it('Gaps: asks for a decision first, whatever a read is doing', () => {
    const said = gapsRowSaid(i18n.t as TFunction, { ...read, undecided: 2, reading: true });
    expect(said).toEqual({
      summary: '2 gaps will refuse rows until each is decided.',
      state: 'decide',
    });
  });

  it('Gaps: tells a read that found nothing from one that could not look', () => {
    expect(gapsRowSaid(i18n.t as TFunction, read)).toEqual({
      summary: 'What was read holds nothing against these rows.',
      state: 'ready',
    });
    expect(gapsRowSaid(i18n.t as TFunction, { ...read, unread: 1 }).state).toBe('toRead');
    expect(gapsRowSaid(i18n.t as TFunction, { ...read, readFailed: true }).state).toBe('failed');
    expect(gapsRowSaid(i18n.t as TFunction, { ...read, reading: true }).state).toBe('working');
  });

  it('Gaps: counts in French and in Japanese', async () => {
    await i18n.changeLanguage('fr');
    expect(gapsRowSaid(i18n.t as TFunction, { ...read, undecided: 1 }).summary).toBe(
      "1 écart refusera des lignes tant qu'il n'est pas tranché.",
    );
    expect(gapsRowSaid(i18n.t as TFunction, { ...read, shown: 2 }).summary).toBe(
      '2 écarts trouvés ; aucun ne refusera de lignes sans décision.',
    );
    await i18n.changeLanguage('ja');
    expect(gapsRowSaid(i18n.t as TFunction, { ...read, undecided: 1 }).summary).toBe(
      '1 件の差異が、それぞれ判断されるまで行を拒否します。',
    );
  });

  it('Anonymization: says the fields found and what becomes of them', async () => {
    expect(
      anonymizationRowSaid(i18n.t as TFunction, { personalFields: 0, anonymizes: false }),
    ).toEqual({ summary: 'Discovery found no personal field.', state: 'ready' });
    expect(
      anonymizationRowSaid(i18n.t as TFunction, { personalFields: 1, anonymizes: true }),
    ).toEqual({
      summary: '1 personal field found, anonymized as the run writes it.',
      state: 'ready',
    });
    await i18n.changeLanguage('fr');
    expect(
      anonymizationRowSaid(i18n.t as TFunction, { personalFields: 2, anonymizes: false }).summary,
    ).toBe('2 champs personnels trouvés, écrits tels que la source les détient.');
    await i18n.changeLanguage('ja');
    expect(
      anonymizationRowSaid(i18n.t as TFunction, { personalFields: 1, anonymizes: true }).summary,
    ).toBe('個人情報の項目が 1 件見つかり、書き込み時に匿名化されます。');
  });

  it('Anonymization: says how many of them the run takes, and how many it writes as they are', async () => {
    const said = {
      personalFields: 139,
      anonymizes: true,
      picked: { anonymized: 2, left: 137 },
    };
    expect(anonymizationRowSaid(i18n.t as TFunction, said)).toEqual({
      summary: 'Personal fields found: 139, anonymized: 2, 137 written as the source holds them.',
      state: 'toRead',
    });
    // All of them taken, or none written anonymized: said as before.
    expect(
      anonymizationRowSaid(i18n.t as TFunction, {
        ...said,
        picked: { anonymized: 139, left: 0 },
      }).summary,
    ).toBe('139 personal fields found, anonymized as the run writes them.');
    expect(anonymizationRowSaid(i18n.t as TFunction, { ...said, anonymizes: false }).summary).toBe(
      '139 personal fields found, written as the source holds them.',
    );
    // The emails and phone numbers of those it does not take are neutralized: said, once.
    const neutralized =
      ' Email addresses and phone numbers among them are neutralized all the same.';
    const reaching = { ...said, neutralizesContactPoints: true };
    expect(anonymizationRowSaid(i18n.t as TFunction, reaching).summary).toBe(
      `Personal fields found: 139, anonymized: 2, 137 written as the source holds them.${neutralized}`,
    );
    expect(
      anonymizationRowSaid(i18n.t as TFunction, { ...reaching, anonymizes: false }).summary,
    ).toBe(`139 personal fields found, written as the source holds them.${neutralized}`);
    expect(
      anonymizationRowSaid(i18n.t as TFunction, {
        ...reaching,
        picked: { anonymized: 139, left: 0 },
      }).summary,
    ).toBe('139 personal fields found, anonymized as the run writes them.');
    await i18n.changeLanguage('fr');
    expect(anonymizationRowSaid(i18n.t as TFunction, said).summary).toBe(
      'Champs personnels trouvés : 139, anonymisés : 2, 137 écrits tels que la source les détient.',
    );
  });

  it('Compliance: says the verdict of the framework chosen', () => {
    expect(
      complianceRowSaid(i18n.t as TFunction, {
        step: 'report',
        framework: 'GDPR',
        verdict: 'Partial',
        passed: false,
      }),
    ).toEqual({ summary: 'GDPR: Partial', state: 'toRead' });
    expect(
      complianceRowSaid(i18n.t as TFunction, { step: 'failed', framework: 'GDPR' }).state,
    ).toBe('failed');
    expect(
      complianceRowSaid(i18n.t as TFunction, {
        step: 'report',
        framework: 'GDPR',
        verdict: 'Pass',
        passed: true,
      }).state,
    ).toBe('ready');
  });

  it('Personal data: says the anonymization alone while no framework is chosen', () => {
    // A framework of None was a row of its own: "No framework selected", Ready.
    const t = i18n.t as TFunction;
    expect(
      personalDataRowSaid(t, { personalFields: 3, anonymizes: true }, { step: 'none' }),
    ).toEqual(anonymizationRowSaid(t, { personalFields: 3, anonymizes: true }));
    expect(
      personalDataRowSaid(t, { personalFields: 2, anonymizes: false }, { step: 'none' }).state,
    ).toBe('toRead');
  });

  it('Personal data: is to read where a text no rule replaces reads as a name, on a run that anonymizes', () => {
    const t = i18n.t as TFunction;
    const said = { personalFields: 3, anonymizes: true, textsLikeNames: 2 };
    expect(anonymizationRowSaid(t, said)).toEqual({
      summary:
        '3 personal fields found, anonymized as the run writes them. ' +
        '2 text fields hold what reads as a name.',
      state: 'toRead',
    });
    expect(anonymizationRowSaid(t, { ...said, textsLikeNames: 0 }).state).toBe('ready');
    expect(anonymizationRowSaid(t, { ...said, anonymizes: false }).summary).not.toContain('reads');
    expect(anonymizationRowSaid(t, { ...said, personalFields: 0 }).state).toBe('toRead');
  });

  it('Personal data: is never ready where the texts were not read, all of them or those of some objects', () => {
    const t = i18n.t as TFunction;
    const said = { personalFields: 3, anonymizes: true };
    const fields = '3 personal fields found, anonymized as the run writes them. ';
    expect(anonymizationRowSaid(t, { ...said, textsNotRead: 'all' })).toEqual({
      summary: `${fields}The texts were not read for names.`,
      state: 'toRead',
    });
    expect(anonymizationRowSaid(t, { ...said, textsNotRead: 1 }).summary).toBe(
      `${fields}The texts of 1 object were not read for names.`,
    );
    expect(anonymizationRowSaid(t, { ...said, textsLikeNames: 2, textsNotRead: 4 })).toEqual({
      summary:
        `${fields}2 text fields hold what reads as a name. ` +
        'The texts of 4 objects were not read for names.',
      state: 'toRead',
    });
    expect(anonymizationRowSaid(t, { ...said, textsNotRead: 0 }).state).toBe('ready');
    expect(
      anonymizationRowSaid(t, { ...said, anonymizes: false, textsNotRead: 'all' }).summary,
    ).not.toContain('names');
  });

  it('Personal data: is not ready before the texts are read for names', () => {
    const t = i18n.t as TFunction;
    const said = { personalFields: 3, anonymizes: true, textsReading: true };
    expect(anonymizationRowSaid(t, said)).toEqual({
      summary:
        '3 personal fields found, anonymized as the run writes them. ' +
        'The texts are being read for names…',
      state: 'working',
    });
    expect(anonymizationRowSaid(t, { ...said, anonymizes: false }).summary).not.toContain('names');
  });

  it('Personal data: says none was found only of fields that were read', () => {
    const t = i18n.t as TFunction;
    const none = { personalFields: 0, anonymizes: true };
    const reading = { reading: true, notRead: [], unticked: [] };
    expect(anonymizationRowSaid(t, none).summary).toBe('Discovery found no personal field.');
    for (const said of [
      { ...none, fieldsRead: reading },
      // Those found so far, the ones the org classifies, are not all of them.
      { ...none, personalFields: 1, fieldsRead: reading, textsReading: true },
    ]) {
      expect(anonymizationRowSaid(t, said)).toEqual({
        summary: 'The personal fields of these objects are being read from the source org…',
        state: 'working',
      });
    }

    const notRead = {
      reading: false,
      notRead: ['Contact', 'Lead'],
      unticked: ['Lead.A', 'Lead.B'],
    };
    expect(anonymizationRowSaid(t, { ...none, fieldsRead: notRead })).toEqual({
      summary:
        'The personal fields of 2 objects could not be read. ' +
        'The run anonymizes those it recognizes there as it writes. ' +
        '2 fields you had unticked there are anonymized with them.',
      state: 'toRead',
    });
    expect(
      anonymizationRowSaid(t, {
        ...none,
        personalFields: 3,
        fieldsRead: { ...notRead, unticked: [] },
      }),
    ).toEqual({
      summary:
        '3 personal fields found, anonymized as the run writes them. ' +
        'The personal fields of 2 objects could not be read. ' +
        'The run anonymizes those it recognizes there as it writes.',
      state: 'toRead',
    });
    expect(anonymizationRowSaid(t, { ...none, anonymizes: false, fieldsRead: notRead })).toEqual({
      summary:
        'The personal fields of 2 objects could not be read. ' +
        'The run writes them as the source holds them.',
      state: 'toRead',
    });
  });

  it('Personal data: adds the verdict of the framework chosen, its row standing where the more pressing part stands', () => {
    const t = i18n.t as TFunction;
    const anonymized = { personalFields: 3, anonymizes: true };
    expect(
      personalDataRowSaid(t, anonymized, {
        step: 'report',
        framework: 'GDPR',
        verdict: 'Partial',
        passed: false,
      }),
    ).toEqual({
      summary: '3 personal fields found, anonymized as the run writes them. GDPR: Partial',
      state: 'toRead',
    });
    expect(personalDataRowSaid(t, anonymized, { step: 'loading', framework: 'GDPR' }).state).toBe(
      'working',
    );
    expect(personalDataRowSaid(t, anonymized, { step: 'failed', framework: 'GDPR' }).state).toBe(
      'failed',
    );
    // Fields written as the source holds them stay to read, whatever the report says.
    expect(
      personalDataRowSaid(
        t,
        { personalFields: 3, anonymizes: false },
        { step: 'report', framework: 'GDPR', verdict: 'Pass', passed: true },
      ).state,
    ).toBe('toRead');
  });

  it('Metadata: never says "no difference" before the comparison answered', async () => {
    const asked = { pending: false, failed: false, differences: 0 };
    expect(metadataRowSaid(i18n.t as TFunction, { ...asked, pending: true }).state).toBe('working');
    expect(metadataRowSaid(i18n.t as TFunction, { ...asked, failed: true }).state).toBe('failed');
    expect(metadataRowSaid(i18n.t as TFunction, asked).summary).toBe(
      'No metadata differences detected.',
    );
    await i18n.changeLanguage('fr');
    expect(metadataRowSaid(i18n.t as TFunction, { ...asked, differences: 1 }).state).toBe('toRead');
  });

  it('Automation: counts what fires at insert, says whether emails may go, and what it could not see', async () => {
    const asked = {
      failed: false,
      read: true,
      blind: false,
      firedAtInsert: 0,
      objectsWithAutomation: 0,
      sendsEmails: false,
    };
    expect(automationRowSaid(i18n.t as TFunction, { ...asked, read: false }).state).toBe('working');
    expect(automationRowSaid(i18n.t as TFunction, { ...asked, failed: true }).state).toBe('failed');
    expect(automationRowSaid(i18n.t as TFunction, asked)).toEqual({
      summary: 'Nothing the target org automates runs on these objects.',
      state: 'ready',
    });
    // Nothing listed is not nothing running, when a part could not be read.
    expect(automationRowSaid(i18n.t as TFunction, { ...asked, blind: true }).state).toBe('toRead');
    expect(
      automationRowSaid(i18n.t as TFunction, { ...asked, objectsWithAutomation: 1 }).summary,
    ).toBe('Nothing fires as the run inserts its records; read what runs on its updates.');
    expect(
      automationRowSaid(i18n.t as TFunction, {
        ...asked,
        firedAtInsert: 1,
        objectsWithAutomation: 1,
        sendsEmails: true,
      }),
    ).toEqual({
      summary: '1 automation fires as the run inserts its records. Emails may go out.',
      state: 'toRead',
    });
    await i18n.changeLanguage('fr');
    expect(
      automationRowSaid(i18n.t as TFunction, {
        ...asked,
        firedAtInsert: 2,
        objectsWithAutomation: 1,
      }).summary,
    ).toBe("2 automatisations se déclenchent quand l'exécution insère ses enregistrements.");
    await i18n.changeLanguage('ja');
    expect(
      automationRowSaid(i18n.t as TFunction, {
        ...asked,
        firedAtInsert: 1,
        objectsWithAutomation: 1,
      }).summary,
    ).toBe('レコードの挿入時に 1 件の自動化が起動します。');
  });

  it('counts the settings Controls holds, the cap among them', () => {
    expect(controlsSet(null)).toBe(0);
    expect(controlsSet({})).toBe(0);
    expect(
      controlsSet({
        maxRecordsPerObject: 100,
        fieldExclusions: { Account: ['Phone'] },
        objectSoqlFilters: { Contact: "LastName = 'A'" },
        fieldMappings: { Case: { Subject: 'Title__c' } },
        ownerMappings: { '005AAA': '005BBB' },
        excludedObjects: ['Task', 'Event'],
      }),
    ).toBe(7);
    expect(t('forgeRun.review.row.controls.set', { count: 1 })).toBe('1 setting on this run.');
  });
});
