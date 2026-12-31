import { REPLAY_MAX_OBJECTS } from '@sandforge/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EVERYTHING_ADDS, replayMaskingWords } from './anonymizationWords.js';
import {
  REPLAY_EVERYTHING_WORDS,
  acceptReplayUnread,
  replayMaskingFlags,
  replayMaskingLines,
  replayRefusedFirst,
} from './mcpReplayMasking.js';

const MASKED = { choices: { mask: true, owners: 'same' } };
const EVERYTHING = { choices: { mask: true, anonymizationMode: 'everything' } };

afterEach(() => vi.unstubAllEnvs());

describe('the masking of checkpoint_replay', () => {
  it('names what the mode adds in the words of the command, and that the person is asked', () => {
    expect(REPLAY_EVERYTHING_WORDS).toContain(EVERYTHING_ADDS);
    expect(REPLAY_EVERYTHING_WORDS).toContain('Ask the person using you');
  });

  it('writes mask and everything as their flags, and neither on the line of a verification', () => {
    expect(replayMaskingFlags({ dryRun: true })).toEqual([]);
    expect(replayMaskingFlags({ dryRun: true, mask: true })).toEqual(['--mask']);
    expect(replayMaskingFlags({ dryRun: false, anonymizeEverything: true })).toEqual([
      '--anonymize-everything',
    ]);
    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    expect(replayMaskingFlags({ dryRun: true, mask: false })).toEqual(['--anonymize-everything']);
    expect(replayMaskingFlags({ verify: true })).toEqual([]);
  });

  it('takes the objects accepted without their classification, as many as a replay takes', () => {
    const param = acceptReplayUnread();
    const named = (count: number) => Array.from({ length: count }, (_, i) => `Area_${i}__c`);

    expect(param.safeParse(named(REPLAY_MAX_OBJECTS)).success).toBe(true);
    expect(param.safeParse(named(REPLAY_MAX_OBJECTS + 1)).success).toBe(false);
    expect(replayMaskingFlags({ mask: true, acceptUnreadClassification: named(2) })).toEqual([
      '--mask',
      '--accept-unread-classification',
      'Area_0__c,Area_1__c',
    ]);
  });

  it('refuses a key given as an argument without repeating it, and everything turned off', () => {
    const key = replayRefusedFirst({ key: 'a secret value' });
    expect(key).toContain('checkpoint_replay takes no key (key)');
    expect(key).not.toContain('a secret value');
    expect(replayRefusedFirst({ anonymizeEverything: false })).toContain(
      'anonymizeEverything takes true alone',
    );
    expect(replayRefusedFirst({ keyEnv: 'TEAM_KEY', anonymizeEverything: true })).toBeUndefined();
  });

  it('says what a replay masks from its answer, a dry run refused included, and nothing of one that wrote nothing', () => {
    const said = (words: string) => `This replay is masked. ${words}`;
    // Refused, a dry run still says what the replay would copy; the replay itself wrote nothing.
    expect(replayMaskingLines({ dryRun: true, mask: true }, 1, MASKED)[0]).toBe(
      said(replayMaskingWords('standard')),
    );
    expect(replayMaskingLines({ dryRun: false, mask: true }, 1, MASKED)).toEqual([]);
    // Partial, it wrote: what it copied is said, and no question is left to ask.
    expect(replayMaskingLines({ dryRun: false, anonymizeEverything: true }, 3, EVERYTHING)).toEqual(
      [said(replayMaskingWords('everything'))],
    );
    for (const answer of [undefined, 'text', {}]) {
      expect(replayMaskingLines({ dryRun: true }, 0, answer)).toEqual([]);
    }
    expect(replayMaskingLines({ verify: true }, 0, MASKED)).toEqual([]);
  });

  it('says which names of people it did not read, which a text may still say, and the checkboxes it left', () => {
    const answer = {
      ...MASKED,
      target: { alias: 'DEV2' },
      replay: {
        masked: { fields: [], hiddenNames: { checkpoint: [], target: ['Contact.FirstName'] } },
      },
    };
    const [, hidden, ...rest] = replayMaskingLines({ dryRun: false, mask: true }, 0, answer);
    expect(hidden).toMatch(/^Names of people DEV2 hides from the user who replays: /);
    expect(hidden).toContain('Contact.FirstName: not written, and a text may still say them.');
    expect(rest).toEqual([]);

    const left = {
      ...EVERYTHING,
      replay: { masked: { fields: [], optOuts: ['Contact.Refus_Contact__c'] } },
    };
    expect(replayMaskingLines({ dryRun: false, mask: true }, 0, left).slice(1)).toEqual([
      'Left as it is: Contact.Refus_Contact__c, which says what the person chose (an opt-out, a ' +
        'refusal or a consent): unticked, the record would say they chose otherwise.',
    ]);

    const people = {
      ...EVERYTHING,
      replay: { masked: { fields: ['Patient__c.Name'], personObjects: ['Patient__c'] } },
    };
    expect(replayMaskingLines({ dryRun: false, mask: true }, 0, people).slice(1)).toEqual([
      "Replaced as a person's name: Patient__c.Name, since the object has a first or last name, a " +
        'birthdate or a personal email or phone, so its records are treated as people; a number ' +
        'typed there is replaced too.',
    ]);

    const unread = {
      ...EVERYTHING,
      target: { alias: 'DEV2' },
      replay: { masked: { fields: [], peopleNotRead: [{ object: 'Contact', people: 3 }] } },
    };
    expect(replayMaskingLines({ dryRun: true }, 0, unread).slice(1)).toEqual([
      'People and companies its records point at whose name neither the checkpoint nor DEV2 gives: 3 of ' +
        'Contact: a text may still say them. Replay a checkpoint that holds their records, or ' +
        'read these texts again once replayed.',
    ]);

    const guessed = {
      ...EVERYTHING,
      target: { alias: 'DEV2' },
      replay: { masked: { fields: [], peopleNamedByTarget: [{ object: 'Contact', people: 1 }] } },
    };
    const [said, ...others] = replayMaskingLines({ dryRun: false }, 0, guessed).slice(1);
    expect(said).toMatch(
      /^People and companies its records point at whose name DEV2 alone gives: 1 of Contact: .+ a text may still say the real one\./,
    );
    expect(others).toEqual([]);
  });

  it('names the keys it wrote as read that hold personal data, and what has one masked', () => {
    const answer = {
      ...EVERYTHING,
      target: { alias: 'DEV2' },
      replay: { masked: { fields: [], heldInKeys: { Contact: { Legacy_Id__c: 2 } } } },
    };
    expect(replayMaskingLines({ dryRun: false, mask: true }, 0, answer).slice(1)).toEqual([
      'Written as read though personal data was found in it: Contact.Legacy_Id__c (2 record(s)): ' +
        'an External ID, or a field DEV2 holds unique, is a key a write finds records by; one ' +
        'classified as personal (Setup, Compliance Categorization) is masked: classify it in the ' +
        "checkpoint's org before its take, or in DEV2 when the checkpoint keeps no classification.",
    ]);
  });

  it('names the texts it cut to the length of their field', () => {
    const answer = {
      ...EVERYTHING,
      replay: { masked: { fields: [], textsCut: { Task: { Subject: 2 } } } },
    };
    expect(replayMaskingLines({ dryRun: false, mask: true }, 0, answer).slice(1)).toEqual([
      'Text cut to the length of its field, its end left out: Task.Subject (2 record(s)): an org ' +
        'refuses a longer one, and a made-up address or number can be longer than the one it ' +
        'replaces; --json counts them under textsCut.',
    ]);
  });

  it('says of one that masks nothing that it does not, before and after, and names the replay that would, once it did less than its dry run said', () => {
    const asIs = { choices: { mask: false } };
    const words =
      'personal data goes as the checkpoint holds it, its emails and phone numbers made unreachable';
    expect(replayMaskingLines({ dryRun: true }, 0, asIs)).toEqual([
      `This replay does not mask: ${words}.`,
    ]);
    expect(replayMaskingLines({ dryRun: false }, 3, asIs)).toEqual([
      `This replay does not mask: ${words.replace('goes', 'went')}.`,
    ]);
    // Refused, it wrote nothing.
    expect(replayMaskingLines({ dryRun: false }, 1, asIs)).toEqual([]);

    for (const answer of [asIs, MASKED]) {
      expect(replayMaskingLines({ dryRun: false }, 0, answer, true).at(-1)).toContain(
        'The dry run before it asked for everything, this call did not: what it said it would ' +
          'replace was not all replaced. checkpoint_replay with again: true and ' +
          'anonymizeEverything: true, dry-run first,',
      );
    }
  });
});
