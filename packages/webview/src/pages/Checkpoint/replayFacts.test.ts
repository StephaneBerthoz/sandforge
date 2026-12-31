import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { CheckpointReplaySummary, FrozenReplayInfo } from '@sandforge/shared';
import {
  defaultReplayChoices,
  holdsFileContent,
  plannedRecords,
  refusedBesideWords,
  replayAskKey,
  replayChoicesSent,
  replayInto,
  replayLines,
  replayObjectsOf,
  replaySourceDataOf,
  replayTargetsOf,
} from './replayFacts';
import {
  developerOrg,
  listEntry,
  productionOrg,
  readyCheckpoint,
} from './testing/checkpointFixtures';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options);

/** A sandbox's checkpoint, with the data storage its take read, or none before 1.81. */
function sandboxCheckpoint(dataStorageMaxMB?: number, staging = false) {
  const base = readyCheckpoint();
  return readyCheckpoint({
    org: {
      ...base.org,
      isSandbox: true,
      organizationType: 'Enterprise Edition',
      tier: 'sandbox',
      ...(dataStorageMaxMB !== undefined ? { dataStorageMaxMB } : {}),
      ...(staging ? { staging: true as const } : {}),
    },
  });
}

/** What a replay says when nothing is out of the ordinary but its records and owners. */
function plainSummary(over: Partial<CheckpointReplaySummary> = {}): CheckpointReplaySummary {
  return {
    records: { toCreate: 2412, linkedById: 0, linkedByKey: 0, refusedBeforeWrite: 0 },
    owners: {
      kept: 0,
      toRunningUser: 2412,
      reasons: { notInTarget: 2412, inactive: 0, queueMissing: 0 },
    },
    recordTypes: [],
    notReplayed: [],
    lookupsEmptied: [],
    refused: [],
    fieldsNotInTarget: [],
    currencies: { refused: [] },
    masked: { fields: [] },
    contactPoints: 'neutralized',
    degraded: [],
    auditDates: 'new',
    ...over,
  };
}

/** A replay's info around `summary`. */
function infoOf(
  summary: CheckpointReplaySummary,
  more: Partial<FrozenReplayInfo> = {},
): FrozenReplayInfo {
  return {
    checkpoint: {
      checkpointId: 'ck-20261020-140512-a1b2',
      name: 'Before UAT',
      organizationId: '00Dxx0000001234AAA',
      takenAt: '2026-10-20T14:06:03.000Z',
      tier: 'sandbox',
      annex: true,
    },
    target: { organizationId: '00D000000000022EAA', name: 'QA' },
    choices: defaultReplayChoices(readyCheckpoint()),
    summary,
    filesLeft: [],
    requests: 4,
    ...more,
  };
}

describe('what a checkpoint says of the data it holds', () => {
  it('tells a Staging sandbox and a Partial Copy or Full one by their mark and data storage, past a Developer Pro’s', () => {
    expect(replaySourceDataOf(sandboxCheckpoint(200, true).org)).toEqual({
      kind: 'real',
      why: 'staging',
    });
    expect(replaySourceDataOf(sandboxCheckpoint(5120).org)).toEqual({
      kind: 'real',
      why: 'storage',
      mb: 5120,
    });
    expect(replaySourceDataOf(sandboxCheckpoint(1024).org)).toEqual({ kind: 'free' });
    expect(replaySourceDataOf(sandboxCheckpoint(200).org)).toEqual({ kind: 'free' });
  });

  it('says a sandbox’s checkpoint taken before 1.81 does not say, and a scratch or Developer Edition org’s holds none', () => {
    expect(replaySourceDataOf(sandboxCheckpoint().org)).toEqual({ kind: 'unknown' });
    expect(replaySourceDataOf(readyCheckpoint().org)).toEqual({ kind: 'free' });
    expect(replaySourceDataOf({ ...readyCheckpoint().org, tier: 'scratch' })).toEqual({
      kind: 'free',
    });
  });
});

describe('the choices a replay starts with and sends', () => {
  it('masks by default the data that may be real or does not say, and nothing else', () => {
    expect(defaultReplayChoices(sandboxCheckpoint(5120)).mask).toBe(true);
    expect(defaultReplayChoices(sandboxCheckpoint(200, true)).mask).toBe(true);
    expect(defaultReplayChoices(sandboxCheckpoint()).mask).toBe(true);
    expect(defaultReplayChoices(readyCheckpoint())).toEqual({
      owners: 'same',
      customSettings: false,
      mask: false,
      contactPoints: 'neutralized',
      objects: [],
      excluded: [],
      link: [],
    });
  });

  it('masks by default and sends the mode everything when sandforge.anonymization.mode says it, a masking replay’s alone', () => {
    const free = readyCheckpoint();
    expect(defaultReplayChoices(free, 'everything').mask).toBe(true);
    expect(defaultReplayChoices(free, 'standard').mask).toBe(false);
    const masked = { ...defaultReplayChoices(free), mask: true };
    expect(replayChoicesSent(free, masked, 'everything').anonymizationMode).toBe('everything');
    expect(replayChoicesSent(free, masked, 'standard')).not.toHaveProperty('anonymizationMode');
    expect(replayChoicesSent(free, masked)).not.toHaveProperty('anonymizationMode');
    // Unmasked, there is no masking for a mode to change.
    expect(replayChoicesSent(free, { ...masked, mask: false }, 'everything')).not.toHaveProperty(
      'anonymizationMode',
    );
  });

  it('sends the declaration of no real data only where it lifts the refusal: unmasked, of a sandbox that does not say', () => {
    const unknown = sandboxCheckpoint();
    const declared = { ...defaultReplayChoices(unknown), mask: false, noRealData: true as const };
    expect(replayChoicesSent(unknown, declared).noRealData).toBe(true);
    expect(replayChoicesSent(unknown, { ...declared, mask: true })).not.toHaveProperty(
      'noRealData',
    );
    expect(replayChoicesSent(sandboxCheckpoint(5120), declared)).not.toHaveProperty('noRealData');
    expect(replayChoicesSent(readyCheckpoint(), declared)).not.toHaveProperty('noRealData');
  });

  it('asks for another simulation when the org, a choice or Replace changes, never for the order objects were ticked in', () => {
    const choices = { ...defaultReplayChoices(readyCheckpoint()), excluded: ['Case', 'Account'] };
    const key = replayAskKey('org-qa', choices, false);
    expect(replayAskKey('org-qa', { ...choices, excluded: ['Account', 'Case'] }, false)).toBe(key);
    expect(replayAskKey('org-uat', choices, false)).not.toBe(key);
    expect(replayAskKey('org-qa', { ...choices, owners: 'me' }, false)).not.toBe(key);
    expect(replayAskKey('org-qa', { ...choices, mask: true }, false)).not.toBe(key);
    expect(replayAskKey('org-qa', choices, true)).not.toBe(key);
  });

  it('holds a replay to the records its simulation counts to create', () => {
    expect(
      plannedRecords({
        perObject: [{ toInsert: 400 } as never, { toInsert: 2012 } as never],
      }),
    ).toBe(2412);
  });
});

describe('the objects a replay offers', () => {
  it('offers the objects that hold records, a file’s content set apart, a custom setting marked', () => {
    const base = readyCheckpoint();
    const files = { ...base.objects[0], objectApiName: 'ContentDocument', records: 2 };
    const setting = {
      ...base.objects[0],
      objectApiName: 'Feature__c',
      records: 1,
      customSetting: 'list' as const,
    };
    const offered = replayObjectsOf(
      readyCheckpoint({ objects: [...base.objects, files, setting] }),
    );
    expect(offered).toEqual([
      { objectApiName: 'Account', records: 400, fileContent: false, customSetting: false },
      { objectApiName: 'Contact', records: 2012, fileContent: false, customSetting: false },
      { objectApiName: 'ContentDocument', records: 2, fileContent: true, customSetting: false },
      { objectApiName: 'Feature__c', records: 1, fileContent: false, customSetting: true },
    ]);
    expect(['contentversion', 'Attachment', 'Document'].every(holdsFileContent)).toBe(true);
  });
});

describe('the orgs a replay goes into', () => {
  const page = developerOrg({ id: 'org-dev', alias: 'DEV-SB', orgType: 'Sandbox' });
  const qa = developerOrg({ id: 'org-qa', alias: 'QA', orgType: 'Scratch' });
  const staging = developerOrg({ id: 'org-uat', alias: 'UAT', orgType: 'Sandbox', staging: true });
  const gone = developerOrg({ id: 'org-gone', alias: 'GONE', status: 'expired' });
  const orgs = [qa, page, staging, productionOrg(), gone];

  it('offers the sandbox a checkpoint was of, refreshed since, first, a sandbox marked Staging marked so, and never a production org or a disconnected one', () => {
    const targets = replayTargetsOf(orgs, page, { valid: false, why: 'refreshed' });
    expect(targets.offered.map((org) => org.id)).toEqual(['org-dev', 'org-qa', 'org-uat']);
    expect(targets.refreshed?.id).toBe('org-dev');
    expect(targets.own).toBeUndefined();
    expect(targets.staging).toEqual(['org-uat']);
  });

  it('sets apart the org a checkpoint still rewinds: Rewind brings it back instead', () => {
    const targets = replayTargetsOf(orgs, page, { valid: true });
    expect(targets.offered.map((org) => org.id)).toEqual(['org-qa', 'org-uat']);
    expect(targets.own?.id).toBe('org-dev');
    expect(targets.refreshed).toBeUndefined();
  });

  it('offers a sandbox marked Staging refreshed since first, as the sandbox the checkpoint was of, still marked', () => {
    const targets = replayTargetsOf(orgs, staging, { valid: false, why: 'refreshed' });
    expect(targets.offered.map((org) => org.id)).toEqual(['org-uat', 'org-qa', 'org-dev']);
    expect(targets.refreshed?.id).toBe('org-uat');
    expect(targets.staging).toEqual(['org-uat']);
  });

  it('keeps the org picked once its session has ended, still marked Staging, and offers no other such org', () => {
    const ended = orgs.map((org) => ({ ...org, status: 'expired' as const }));
    const targets = replayTargetsOf(ended, page, { valid: false, why: 'refreshed' }, 'org-uat');
    expect(targets.offered.map((org) => org.id)).toEqual(['org-uat']);
    expect(targets.staging).toEqual(['org-uat']);
    expect(targets.refreshed).toBeUndefined();
  });

  it('finds a checkpoint’s replay into a registered org', () => {
    const entry = listEntry(readyCheckpoint(), {
      replays: [{ target: { organizationId: '00D000000000022EAA', orgId: 'org-qa' }, inPlace: 3 }],
    });
    expect(replayInto(entry, 'org-qa')?.inPlace).toBe(3);
    expect(replayInto(entry, 'org-dev')).toBeUndefined();
  });
});

describe('what a replay says beside its plan', () => {
  it('says the records it creates, whom it gives them to and why, the contact points and the dates, every time', () => {
    const lines = replayLines(infoOf(plainSummary()), 'QA', t);
    expect(lines.map((line) => line.text)).toEqual([
      'Creates copies of 2,412 of its records in QA, parents first, with new Ids; nothing QA holds is changed or deleted.',
      'Owners: kept on 0 (the same user in QA); you on 2,412.',
      '2,412 of them: their user is not in QA.',
      'Emails and phone numbers are made unreachable.',
      'Created and modified dates and users are the replay’s own: the platform sets them.',
    ]);
  });

  it('says every record that does not go across as it was, and flags it', () => {
    const lines = replayLines(
      infoOf(
        plainSummary({
          records: { toCreate: 10, linkedById: 1, linkedByKey: 2, refusedBeforeWrite: 70 },
          recordTypes: [
            { object: 'Account', recordType: 'ns__Retail', outcome: 'byName', records: 4 },
            { object: 'Case', recordType: 'Support', outcome: 'default', records: 6 },
          ],
          notReplayed: [{ object: 'ContentDocument', records: 2, reason: 'fileContentNotKept' }],
          lookupsEmptied: [
            { field: 'Opportunity.Pricebook2Id', records: 3, reason: 'objectNotReplayed' },
          ],
          refused: [
            {
              object: 'Account',
              records: 70,
              reason: 'personAccountsUnsupported',
            },
            { object: 'Account', records: 5, reason: 'inactiveCurrency', path: 'activate GBP' },
            { object: 'Account', records: 2, reason: 'inactiveCurrency', path: 'set one' },
          ],
          fieldsNotInTarget: [{ object: 'Account', fields: ['Tier__c'] }],
          customSettings: { inserted: 1, alreadyThere: 2 },
          currencies: {
            refused: [
              { code: 'GBP', records: 5 },
              { code: '000', records: 2 },
            ],
            singleCurrencyTarget: true,
          },
          standardPricebook: 'ambiguous',
          masked: { fields: ['Contact.Email'], unmaskedFreeText: ['Case.Description'] },
          contactPoints: 'kept',
          archivedActivities: 8,
          degraded: ['recordTypes', 'users'],
        }),
        {
          filesLeft: [
            { objectApiName: 'ContentDocument', name: 'Quote.pdf' },
            { objectApiName: 'Attachment' },
          ],
          storage: { estimateMB: 4.2, remainingMB: 180, maxMB: 200 },
        },
      ),
      'QA',
      t,
    );
    const said = Object.fromEntries(lines.map((line) => [line.id, line]));
    expect(said['linked-by-id'].text).toBe(
      '1 record is in QA under the same Id: linked, not changed.',
    );
    expect(said['linked-by-key'].text).toBe(
      '2 records are in QA with the same values of the fields a link names: linked, not created.',
    );
    expect(said['record-type-Account-ns__Retail']).toEqual({
      id: 'record-type-Account-ns__Retail',
      text: 'Account (4): record type ns__Retail, found in QA by its name.',
    });
    expect(said['record-type-Case-Support'].warn).toBe(true);
    expect(said['not-replayed-ContentDocument'].text).toBe(
      'ContentDocument (2): not replayed, a checkpoint keeps no file’s content.',
    );
    expect(said['emptied-Opportunity.Pricebook2Id'].text).toContain('Tick it to keep the link');
    expect(said['refused-Account-personAccountsUnsupported'].text).toBe(
      'Account (70): refused before anything is written, person accounts are not turned on in QA. Turn them on, or leave Account out.',
    );
    expect(said['fields-Account'].text).toBe('Account: fields QA lacks, left out: Tier__c.');
    expect(said['custom-settings'].text).toContain('rows set up: 1; already in QA, kept: 2');
    expect(said['currency-GBP']).toMatchObject({
      text:
        'GBP (5): QA has not activated it, and these records are refused before anything is ' +
        'written. Activate it, or leave them out.',
      warn: true,
    });
    expect(said['currency-000']).toMatchObject({
      text:
        '000 (2): no valid currency, and these records are refused before anything is written. ' +
        'Set one on them in the checkpoint’s org and take the checkpoint again, or leave them out.',
      warn: true,
    });
    expect(new Set(lines.map((line) => line.id)).size).toBe(lines.length);
    expect(said['single-currency']).toBeDefined();
    expect(said['standard-pricebook'].warn).toBe(true);
    expect(said['masked'].text).toBe('Masked: Contact.Email.');
    expect(said['unmasked-free-text'].text).toContain('Case.Description');
    expect(said['contact-points'].text).toBe('Emails and phone numbers go as they are.');
    expect(said['archived'].text).toContain('8 archived tasks and events');
    expect(said['degraded'].text).toBe(
      'Taken before SandForge 1.81, this checkpoint keeps no record types, users: their records take what QA gives by default.',
    );
    expect(said['files-left'].text).toBe(
      '2 files are not replayed, a checkpoint keeping no file’s content: Quote.pdf (ContentDocument), Attachment.',
    );
    expect(said['storage'].text).toBe(
      'Data storage: about 4.2 MB, with 180 MB left in QA of 200 MB.',
    );
  });

  it('says why a classification was not read in the words of the page that asks', () => {
    const lines = replayLines(
      infoOf(
        plainSummary({
          masked: {
            fields: ['Contact.Email'],
            unmaskedFreeText: [],
            classification: {
              checkpoint: [],
              target: [],
              detectorOnly: [{ object: 'Case', reason: 'the org listed no field there' }],
            },
          },
        }),
      ),
      'QA',
      t,
      (answer) => `<${answer}>`,
    );
    expect(lines.find(({ id }) => id === 'classification-not-read-Case')?.text).toContain(
      '<the org listed no field there>',
    );
  });

  it('says what a masking replay masks, redacts, and where it read the org’s classification, as the command line does', () => {
    const lines = replayLines(
      infoOf(
        plainSummary({
          masked: {
            fields: ['Account.Name', 'Contact.Badge__c', 'Contact.Email'],
            unmaskedFreeText: [],
            redactedFreeText: ['Case.Description'],
            hiddenNames: { checkpoint: ['Contact.FirstName'], target: ['Lead.LastName'] },
            peopleNotRead: [
              { object: 'Contact', people: 3 },
              { object: 'User', people: 1 },
            ],
            peopleNamedByTarget: [{ object: 'Contact', people: 2 }],
            optOuts: ['Contact.Refus_Contact__c'],
            personObjects: ['Patient__c'],
            shortTexts: ['Contact.Badge_Note__c', 'Task.Subject'],
            heldInKeys: { Contact: { Legacy_Id__c: 1200 } },
            textsCut: { Task: { Subject: 3 } },
            classified: ['Contact.Badge__c'],
            classification: {
              checkpoint: ['Contact'],
              target: ['Account'],
              detectorOnly: [{ object: 'Case', reason: 'insufficient access rights on object id' }],
            },
          },
        }),
        {
          choices: {
            ...defaultReplayChoices(readyCheckpoint()),
            mask: true,
            anonymizationMode: 'everything',
          },
        },
      ),
      'QA',
      t,
    );
    const said = Object.fromEntries(lines.map((line) => [line.id, line]));
    expect(said['masked-everything'].text).toBe(
      'Masked in the mode everything: account and company names, an assistant’s name, the rest of most addresses, a person’s number in a Number field such as Mobile__c and a birthdate under a name such as Born_On__c too.',
    );
    expect(said['opt-outs'].text).toBe(
      'Checkboxes that say what a person chose (an opt-out, a refusal or a consent), replayed as the checkpoint holds them: Contact.Refus_Contact__c. Unticked, the record would say they chose otherwise.',
    );
    expect(said['person-objects'].text).toMatch(
      /^Replaced as a person's name: Patient__c\.Name\. The object has a first or last name, /,
    );
    expect(said['masked-classified'].text).toBe(
      'Classified as personal by the org, masked: Contact.Badge__c.',
    );
    expect(said['short-texts'].text).toBe(
      'Texts of one line read for the personal data they hold, which is replaced where it stands: Contact.Badge_Note__c, Task.Subject.',
    );
    expect(said['held-in-keys']).toEqual({
      id: 'held-in-keys',
      text: 'Written as read though personal data was found in them, with how many records of each: Contact.Legacy_Id__c (1,200). An External ID, or a field QA holds unique, is a key a write finds records by. To have one masked, classify it as personal (Setup, Compliance Categorization) in the checkpoint’s org before its take, or in QA when the checkpoint keeps no classification.',
      warn: true,
    });
    expect(said['texts-cut'].text).toBe(
      'Cut to the length their field takes in QA, their end left out, with how many records of each: Task.Subject (3). A made-up address or number can be longer than the one it replaces.',
    );
    expect(said['classification-kept'].text).toBe(
      'The org’s classification of Contact: as the take kept it.',
    );
    expect(said['classification-target'].text).toBe(
      'The org’s classification of Account: as QA holds it, the checkpoint keeping none of it.',
    );
    expect(said['classification-not-read-Case']).toEqual({
      id: 'classification-not-read-Case',
      text: 'Case: the org’s classification could not be read, so it is masked by the detector alone: insufficient access rights on object id.',
      warn: true,
    });
    expect(said['hidden-names-checkpoint'].warn).toBe(true);
    expect(said['hidden-names-checkpoint'].text).toMatch(
      /the checkpoint does not hold.*: Contact\.FirstName\. A text may still say them\./,
    );
    expect(said['hidden-names-target'].warn).toBe(true);
    expect(said['hidden-names-target'].text).toMatch(
      /^Names of people QA hides from you: Lead\.LastName\. They are not written/,
    );
    expect(said['people-not-read']).toEqual({
      id: 'people-not-read',
      text: 'People and companies its records point at whose name neither the checkpoint nor QA gives: Contact (3), User (1). A text may still say them. Replay a checkpoint that holds their records, or read these texts again once replayed.',
      warn: true,
    });
    expect(said['people-named-by-target']).toEqual({
      id: 'people-named-by-target',
      text: 'People and companies its records point at whose name QA alone gives: Contact (2). The texts are read for the name they have there, which may be made up, as in a sandbox masked before, or changed since: a text may still say the real one. Replay a checkpoint that holds their records, or read these texts again once replayed.',
      warn: true,
    });
    expect(said['redacted-free-text'].text).toBe(
      'Free text redacted where it stands, its emails, phone numbers and identifiers replaced: Case.Description.',
    );
    expect(said['unmasked-free-text']).toBeUndefined();
  });

  it('writes megabytes as every other page does: rounded up, in the numbers of the interface language', async () => {
    const said = (storage: { estimateMB: number; remainingMB: number; maxMB: number }) =>
      replayLines(infoOf(plainSummary(), { storage }), 'QA', t).find(({ id }) => id === 'storage')
        ?.text;
    // A few records: the simulation said "about 0.01171875 MB".
    const few = { estimateMB: 0.01171875, remainingMB: 10_240, maxMB: 10_240 };
    expect(said(few)).toBe('Data storage: about 0.02 MB, with 10,240 MB left in QA of 10,240 MB.');
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      expect(said(few)?.replace(/\s/g, ' ')).toBe(
        'Stockage de données : environ 0,02 Mo, avec 10 240 Mo restants dans QA sur 10 240 Mo.',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says the refusal its simulation found for the data storage, and the way out, as the command line does', () => {
    // Run for real: 13 MB of a checkpoint into an org with 5 MB left; the
    // simulation said the figures alone, and only a Replay met the refusal.
    const lines = replayLines(
      infoOf(plainSummary(), {
        storage: {
          estimateMB: 12.98,
          remainingMB: 5,
          maxMB: 5,
          refusal: {
            code: 'FROZEN_STORAGE_EXCEEDED',
            message: 'The replay was refused before it wrote anything: …',
          },
        },
      }),
      'QA',
      t,
    );

    expect(lines.find((line) => line.id === 'storage')).toEqual({
      id: 'storage',
      text:
        'A replay would be refused, nothing written: the checkpoint’s records take about 13 MB ' +
        'of data storage, and QA has 5 MB left of 5 MB. Untick some objects, or free data ' +
        'storage in QA.',
      warn: true,
    });
  });

  it('says what the gate of its simulation took off what the other org has left: what runs from this machine wrote that it has not counted yet', () => {
    const uncountedWrites = { mb: 4.8, runs: 1, minutes: 2, writing: 1 };
    const said = (storage: Record<string, unknown>) =>
      replayLines(
        infoOf(plainSummary(), {
          storage: { estimateMB: 0.5, remainingMB: 5, maxMB: 5, ...storage },
        } as Parameters<typeof infoOf>[1]),
        'QA',
        t,
      ).find((line) => line.id === 'storage')?.text;
    const takenOff =
      ' Of what the org says it has left, about 4.8 MB is taken by what runs from this machine';

    expect(
      said({
        uncountedWrites,
        refusal: { code: 'FROZEN_STORAGE_EXCEEDED', message: 'The replay was refused…' },
      }),
    ).toContain(takenOff);
    expect(said({ uncountedWrites })).toContain(takenOff);
    expect(said({})).not.toContain('Of what the org says');
  });

  it('says nothing of the standard price book when the annex told it', () => {
    const lines = replayLines(infoOf(plainSummary({ standardPricebook: 'annex' })), 'QA', t);
    expect(lines.some((line) => line.id === 'standard-pricebook')).toBe(false);
  });
});

describe('what else a replay refused for its fields would be refused for', () => {
  const aliasOf = (orgId: string): string => (orgId === 'org-qa' ? 'QA' : orgId);

  it('words each refusal the simulation found beside the fields as the page words it alone, and keeps the words of the host for one it has none of', () => {
    const words = refusedBesideWords(
      {
        code: 'LOAD_CONFIG',
        gaps: ['Account.Region__c'],
        refusedBeside: [
          {
            code: 'API_BUDGET_EXCEEDED',
            message: 'host words of the requests',
            orgId: 'org-qa',
            apiRequests: { estimate: 900, remaining: 20, max: 15_000 },
          },
          { code: 'SOME_LATER_GATE', message: 'The replay would be refused for a later gate.' },
          { code: 'FROZEN_STORAGE_EXCEEDED' },
          'not a refusal',
        ],
      },
      t,
      aliasOf,
    );

    expect(words).toEqual([
      t('frozen.replay.refusal.apiBudget', {
        org: 'QA',
        estimate: 900,
        remaining: 20,
        max: 15_000,
      }),
      'The replay would be refused for a later gate.',
    ]);
  });

  it('says nothing beside any other refusal, nor beside fields alone', () => {
    expect(
      refusedBesideWords({ code: 'LOAD_CONFIG', gaps: ['Account.Region__c'] }, t, aliasOf),
    ).toEqual([]);
    expect(
      refusedBesideWords(
        { code: 'MAX_RECORDS', refusedBeside: [{ code: 'X', message: 'words' }] },
        t,
        aliasOf,
      ),
    ).toEqual([]);
    expect(refusedBesideWords(null, t, aliasOf)).toEqual([]);
  });
});

describe('one record a replay counts', () => {
  const line = (over: Partial<CheckpointReplaySummary>, id: string): string | undefined =>
    replayLines(infoOf(plainSummary(over)), 'QA', t).find((said) => said.id === id)?.text;

  it('is written as one, and several as several', async () => {
    const emptied = (records: number) =>
      line(
        { lookupsEmptied: [{ field: 'Case.OwnerId', records, reason: 'userNotInTarget' }] },
        'emptied-Case.OwnerId',
      );
    expect(emptied(1)).toBe('Case.OwnerId emptied on 1 record: its user is not in QA.');
    expect(emptied(2)).toBe('Case.OwnerId emptied on 2 records: its user is not in QA.');
    expect(line({ archivedActivities: 1 }, 'archived')).toBe(
      '1 archived task or event is replayed, which QA holds live.',
    );

    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    try {
      expect(emptied(1)).toBe(
        "Case.OwnerId vidé sur 1 enregistrement : son utilisateur n'est pas dans QA.",
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});

describe('the words of a replay', () => {
  /** How a Frozen Dataset is named in each language, which a replay never says. */
  const DATASET_WORDS: Readonly<Record<string, RegExp>> = {
    en: /dataset/i,
    fr: /jeu de données/i,
    de: /dataset/i,
    es: /conjunto de datos|dataset/i,
    'pt-BR': /conjunto de dados|dataset/i,
    ja: /データセット/,
  };

  it.each(Object.keys(DATASET_WORDS))('never says “dataset” in %s', (locale) => {
    const catalogue = JSON.parse(
      readFileSync(join(__dirname, '../../i18n/locales', `${locale}.json`), 'utf8'),
    ) as {
      checkpoint: { replay: unknown; list: Record<string, unknown> };
      frozen: { replay: unknown };
      home: { checkpoint: Record<string, unknown> };
    };
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === 'string') strings.push(value);
      else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk(catalogue.checkpoint.replay);
    walk(catalogue.checkpoint.list.why);
    walk(catalogue.checkpoint.list.scratchExpiresSoon);
    walk(catalogue.frozen.replay);
    walk(catalogue.home.checkpoint.replayRefreshed);
    expect(strings.length).toBeGreaterThan(100);
    expect(strings.filter((text) => DATASET_WORDS[locale].test(text))).toEqual([]);
  });
});
