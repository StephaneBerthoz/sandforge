import { afterEach, describe, it, expect, vi } from 'vitest';
import { anonymizationWords, briefWords } from './anonymizationWords';
import { parseArgs } from './clone/args';
import { commandOf } from './invocation';
import {
  ANONYMIZED_ORG_WORDS,
  ANONYMIZED_SOURCE_WORDS,
  ANONYMIZE_EVERYTHING_WORDS,
  CLONES_ANONYMIZE_WORDS,
  CLONE_RECORDS_QUERY_WORDS,
  REAL_DATA_WORDS,
  anonymizationLines,
  anonymizationOf,
  serverSettingRefusal,
  everythingFlagOf,
  modeOfPlan,
  modeOfUnconfirmed,
  planBelowTheServer,
  realDataRefusalOf,
  scopedRealDataWords,
} from './mcpRealData';
import { keepReplayDryRun } from './mcpReplayDryRuns';

/*
 * What the server's clones of a record and of a query say of a production
 * source, and the way out they give a person: a line the clone reads.
 */

describe('the words of a production source, in a clone of a record or of a query', () => {
  it('refuses an argument that asks for the data as it is, naming the terminal and the file, and lets any other through', () => {
    for (const raw of [
      { anonymize: false },
      { noAnonymize: true },
      { acceptRealData: true },
      { realData: true },
    ]) {
      expect(realDataRefusalOf('clone_record', scopedRealDataWords('--record <id>'), raw)).toBe(
        'clone_record: the anonymization of the source cannot be turned off. ' +
          "An agent's clone of a production source is always anonymized: no tool turns that off. " +
          'A person who means to copy its personal data as it is does it on a ' +
          `terminal, ${commandOf('clone')} --record <id> --source <alias> --target <alias> ` +
          '--no-anonymize after its --dry-run, or in a sandforge.yaml whose resource says ' +
          `accept: { realData: true }, applied there with ${commandOf('env')} apply: env_apply ` +
          'refuses it (REAL_DATA_NOT_ALLOWED). Nothing was run.',
      );
    }
    // Asked for what is done anyway, or for more: the schema answers it.
    for (const raw of [{ source: 'SRC' }, { anonymize: true }, { anonymizeEverything: true }]) {
      expect(realDataRefusalOf('clone_org_plan', REAL_DATA_WORDS, raw)).toBeUndefined();
    }
  });

  it('refuses anonymizeEverything: false, and says what the clone does without it, or that this server asks for it', () => {
    const refused = () =>
      realDataRefusalOf('clone_org_plan', REAL_DATA_WORDS, { anonymizeEverything: false });

    expect(refused()).toBe(
      'clone_org_plan: anonymizeEverything takes true alone. Left out, the clone is anonymized ' +
        `all the same. ${briefWords('anonymizeEverything: true')} Nothing was run.`,
    );

    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    expect(refused()).toBe(
      'clone_org_plan: anonymizeEverything takes true alone. This server is set to anonymize ' +
        'everything (SANDFORGE_ANONYMIZATION=everything), and no call asks for less: leave it ' +
        'out. Nothing was run.',
    );
  });

  it('names a line the clone of a record and the clone of a query take, --no-anonymize included', () => {
    for (const roots of ['--record 001000000000001AAA', CLONE_RECORDS_QUERY_WORDS]) {
      const words = scopedRealDataWords(roots);
      expect(words).toContain(
        `${commandOf('clone')} ${roots} --source <alias> --target <alias> --no-anonymize`,
      );
    }
    // The line those words name, filled in, is one the clone runs: no refusal, exit 2.
    expect(
      parseArgs([
        'node',
        'sandforge-clone.ts',
        '--record',
        '001000000000001AAA',
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--no-anonymize',
        '--dry-run',
      ]),
    ).toMatchObject({ anonymize: false, anonymizeGiven: true, dryRun: true });
    expect(
      parseArgs([
        'node',
        'sandforge-clone.ts',
        '--query',
        "SELECT Id FROM Account WHERE Industry = 'Energy' LIMIT 5",
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--no-anonymize',
        '--dry-run',
      ]),
    ).toMatchObject({ anonymize: false, anonymizeGiven: true });
  });

  it('says in each description what a clone replaces, what it copies as it is, and to ask the person', () => {
    for (const words of [ANONYMIZED_SOURCE_WORDS, ANONYMIZED_ORG_WORDS]) {
      expect(words).toContain(briefWords('anonymizeEverything: true'));
    }
    for (const words of [CLONES_ANONYMIZE_WORDS, ANONYMIZED_SOURCE_WORDS, ANONYMIZED_ORG_WORDS]) {
      expect(words).toMatch(/ask the person (?:using you )?which they want/);
    }
    expect(CLONES_ANONYMIZE_WORDS).toContain('none replaces all that is personal');
    expect(ANONYMIZED_SOURCE_WORDS).toContain('production org');
    expect(ANONYMIZED_SOURCE_WORDS).toContain('is anonymized, always');
    // What the dry run names is what SandForge recognizes, never all of it.
    expect(ANONYMIZED_SOURCE_WORDS).toContain('names the fields it recognizes and would copy');
    expect(ANONYMIZE_EVERYTHING_WORDS).toContain('give it again in the clone');
    for (const words of [
      CLONES_ANONYMIZE_WORDS,
      ANONYMIZED_SOURCE_WORDS,
      ANONYMIZED_ORG_WORDS,
      ANONYMIZE_EVERYTHING_WORDS,
    ]) {
      expect(words).not.toMatch(/(?:every|its|all) personal fields?|company names/i);
    }
  });
});

afterEach(() => vi.unstubAllEnvs());

/** What the clone's --json says of an account and a contact it would write, and of a lead it would not. */
const answer = (mode: 'standard' | 'everything' = 'standard') => ({
  anonymize: true,
  anonymizationMode: mode,
  personalFieldsCopied:
    mode === 'standard'
      ? { Account: ['BillingCity', 'Name'], Contact: ['Description'], Lead: ['Company'] }
      : {},
});
const WRITTEN = new Set(['Account', 'Contact']);

describe('how far a clone of a tool goes', () => {
  it('asks the clone for everything when the call does, or when this server is set to, whatever the call says', () => {
    expect(everythingFlagOf({})).toEqual([]);
    expect(everythingFlagOf({ anonymizeEverything: true })).toEqual(['--anonymize-everything']);

    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    expect(everythingFlagOf({})).toEqual(['--anonymize-everything']);
  });

  it('refuses a plan made for less than this server is set to, with a way out, and no other', () => {
    const plan = { id: 'co-20261223-120000-abcd', target: 'TGT', args: ['--anonymize'] };
    const all = { ...plan, args: ['--anonymize', '--anonymize-everything'] };
    expect(modeOfPlan(plan)).toBe('standard');
    expect(modeOfPlan(all)).toBe('everything');
    expect(planBelowTheServer(plan, false)).toBeUndefined();

    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    expect(planBelowTheServer(all, false)).toBeUndefined();
    expect(planBelowTheServer(plan, false)).toEqual({
      code: 'PLAN_GONE',
      message:
        'clone_org: this server is set to anonymize everything ' +
        '(SANDFORGE_ANONYMIZATION=everything), and plan "co-20261223-120000-abcd" was made ' +
        'without it. clone_org_plan again with the same parameters plans in the mode ' +
        'everything: show the person its question, then clone_org with its plan. Refused: ' +
        'nothing was read or written.',
    });
    // Part of it written: runs_left finds the run, whose journal no one was shown.
    expect(planBelowTheServer(plan, true)?.message).toContain(
      'What its run wrote stays as it is: runs_left with org "TGT" gives the call that deletes ' +
        'it, then clone_org_plan again with the same parameters plans in the mode everything.',
    );
  });

  it('says of a clone called without its confirm the mode it goes in, and of no other tool', () => {
    const all = ['--source', 'SRC', '--anonymize-everything', '--json'];
    for (const tool of ['clone_record', 'clone_records', 'clone_org']) {
      expect(modeOfUnconfirmed(tool, all)).toBe('It goes in the mode everything. ');
    }
    for (const tool of ['clone_record', 'clone_records']) {
      expect(modeOfUnconfirmed(tool, ['--json'])).toBe(
        'It goes in the mode standard: anonymizeEverything: true has it go further, given here too. ',
      );
    }
    expect(modeOfUnconfirmed('clone_org', ['--json'])).toBe('Its plan goes in the mode standard. ');
    expect(modeOfUnconfirmed('env_apply', ['--json'])).toBe('');
    // A replay that masks says its mode as a clone does; one that does not, that it does not.
    expect(modeOfUnconfirmed('checkpoint_replay', ['replay', '--mask', '--json'])).toBe(
      'It goes in the mode standard: anonymizeEverything: true has it go further, given here too. ',
    );
    expect(modeOfUnconfirmed('checkpoint_replay', ['replay', '--anonymize-everything'])).toBe(
      'It goes in the mode everything. ',
    );
    const asIs = ['replay', '--checkpoint', 'ck', '--target', 'SB', '--json'];
    const words =
      'It does not mask: personal data goes as the checkpoint holds it, its emails and phone ' +
      'numbers made unreachable. ';
    expect(modeOfUnconfirmed('checkpoint_replay', asIs)).toBe(words);
    const server = {};
    keepReplayDryRun(server, [...asIs, '--dry-run', '--anonymize-everything']);
    expect(modeOfUnconfirmed('checkpoint_replay', asIs, server)).toBe(
      `${words}The dry run before it asked for everything, this call does not: give ` +
        'anonymizeEverything: true here too for the replay to go as the dry run said. ',
    );
  });

  it('refuses a value of the variable it does not know, which it took for nothing, naming the two it does', () => {
    for (const value of ['all', 'true', '1', 'every', 'ask', '--anonymize-everything']) {
      expect(serverSettingRefusal({ SANDFORGE_ANONYMIZATION: value })).toBe(
        `SANDFORGE_ANONYMIZATION is "${value}": everything has clone_record, clone_records, ` +
          'clone_org_plan and checkpoint_replay go as with anonymizeEverything: true, standard or ' +
          'leaving it out has each go as its call says. The server did not start.',
      );
    }
    for (const value of [undefined, '', ' ', 'standard', 'everything', ' Everything ']) {
      expect(serverSettingRefusal({ SANDFORGE_ANONYMIZATION: value })).toBeUndefined();
    }
  });
});

describe('what the server adds to the answer of a clone', () => {
  it('names the fields copied as they are, of the objects written alone, then asks the person', () => {
    const said = anonymizationOf(answer(), WRITTEN);

    expect(anonymizationLines(said, { source: 'SRC', asks: true })).toEqual([
      `This clone is anonymized. ${anonymizationWords('standard')}`,
      'Fields SandForge recognizes as personal, copied as SRC holds them (one-line texts are ' +
        'copied too, and not named):',
      '  Account: Name, BillingCity',
      '  Contact: Description',
      'Ask the person using you before you confirm, and wait for the answer: should these fields ' +
        'be replaced too (anonymizeEverything: true in the dry run and in the clone), or copied ' +
        'as they are?',
    ]);
  });

  it('names the checkboxes that say what a person chose, which no mode replaces, and asks nothing of them', () => {
    const optOuts = { Contact: ['Refus_Contact__c'], Lead: ['Religion_Opt_Out__c'] };
    const said = anonymizationOf({ ...answer('everything'), optOuts }, WRITTEN);

    expect(anonymizationLines(said, { source: 'SRC', asks: true }).slice(1)).toEqual([
      'Left as it is: Contact.Refus_Contact__c, which says what the person chose (an opt-out, a ' +
        'refusal or a consent): unticked, the record would say they chose otherwise.',
      'No other field SandForge recognizes is copied as it is: an empty personalFieldsCopied ' +
        'does not say that nothing personal is.',
    ]);
  });

  it('names the objects whose Name is replaced as a person’s, of those written alone', () => {
    const personObjects = ['Contact_Person__c', 'Patient__c'];
    const said = anonymizationOf(
      { ...answer('everything'), personObjects },
      new Set([...WRITTEN, 'Patient__c']),
    );

    expect(anonymizationLines(said, { source: 'SRC', asks: true })).toContain(
      "Replaced as a person's name: Patient__c.Name, since the object has a first or last name, a " +
        'birthdate or a personal email or phone, so its records are treated as people; a number ' +
        'typed there is replaced too.',
    );
  });

  /** That no field is named, which is no promise. */
  const NONE_NAMED =
    'No field SandForge recognizes is copied as it is: an empty personalFieldsCopied does not say ' +
    'that nothing personal is.';

  it('asks nothing of a clone that wrote, of one that copies none it recognizes, or of one asked for everything', () => {
    const asked = (said: ReturnType<typeof anonymizationOf>, asks: boolean) =>
      anonymizationLines(said, { source: 'SRC', asks }).filter((line) => line.endsWith('?'));

    expect(asked(anonymizationOf(answer(), WRITTEN), false)).toEqual([]);
    expect(asked(anonymizationOf(answer(), new Set(['Case'])), true)).toEqual([]);
    expect(asked(anonymizationOf(answer('everything'), WRITTEN), true)).toEqual([]);
  });

  it('says of an empty list, in either mode, that it is no promise that nothing personal is copied', () => {
    for (const said of [
      anonymizationOf(answer(), new Set(['Case'])),
      anonymizationOf(answer('everything'), WRITTEN),
    ]) {
      expect(anonymizationLines(said, { source: 'SRC', asks: false })).toContain(NONE_NAMED);
    }
  });

  it('says of a clone in the mode everything who asked for it, when no parameter did', () => {
    const said = anonymizationOf(answer('everything'), WRITTEN);

    expect(anonymizationLines(said, { source: 'SRC', asks: true })).toEqual([
      `This clone is anonymized. ${anonymizationWords('everything')} ` +
        'SANDFORGE_ANONYMIZATION=everything, set for this server, asks for it.',
      NONE_NAMED,
    ]);
  });

  it('has the parameter given again after a dry run it was given to, but where a plan or this server keeps it', () => {
    const said = anonymizationOf(answer('everything'), WRITTEN);
    const asked = { source: 'SRC', asks: true, anonymizeEverything: true };
    const GIVE_IT_AGAIN =
      'Give anonymizeEverything: true again in the clone: without it, it goes in the mode standard.';

    expect(anonymizationLines(said, asked)).toEqual([
      `This clone is anonymized. ${anonymizationWords('everything')}`,
      NONE_NAMED,
      GIVE_IT_AGAIN,
    ]);
    expect(anonymizationLines(said, { ...asked, asks: false })).not.toContain(GIVE_IT_AGAIN);
    expect(anonymizationLines(said, asked, 'clone_org_plan again')).not.toContain(GIVE_IT_AGAIN);
    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    expect(anonymizationLines(said, asked)).not.toContain(GIVE_IT_AGAIN);
  });

  it('names the name of an account first, and last the fields no row it read held anything in', () => {
    const personalFieldsCopied = {
      Account: ['BillingCity', 'BillingCountry', 'BillingState', 'Name', 'Website'],
    };
    const linesOf = (more: object): string[] =>
      anonymizationLines(anonymizationOf({ ...answer(), personalFieldsCopied, ...more }, WRITTEN), {
        source: 'SRC',
        asks: true,
      });
    expect(linesOf({})).toContain(
      '  Account: Name, BillingCity, BillingCountry, BillingState, Website',
    );
    expect(
      linesOf({ personalFieldsEmpty: { Account: ['BillingCity', 'BillingState'] } }),
    ).toContain('  Account: Name, BillingCountry, Website, BillingCity, BillingState');
  });

  it('says nothing of a clone that does not anonymize, or did not say, and holds a long list short', () => {
    expect(anonymizationOf({ anonymize: false, anonymizationMode: 'standard' }, WRITTEN)).toBe(
      undefined,
    );
    expect(anonymizationLines(undefined, { source: 'SRC', asks: true })).toEqual([]);

    const fields = Array.from({ length: 30 }, (_, i) => `Field_${String(i).padStart(2, '0')}__c`);
    const many = Object.fromEntries(
      Array.from({ length: 14 }, (_, i) => [`Object_${i}__c`, fields]),
    );
    const lines = anonymizationLines(
      { mode: 'standard', copied: many, optOuts: { Contact: fields }, personObjects: [] },
      { source: 'SRC', asks: true },
    );
    expect(lines.filter((line) => line.startsWith('  Object_'))).toHaveLength(10);
    // Those cut from a list are never its names first.
    const named = anonymizationLines(
      {
        mode: 'standard',
        copied: { Account: [...fields, 'Name'] },
        optOuts: {},
        personObjects: [],
      },
      { source: 'SRC', asks: true },
    );
    expect(named).toContainEqual(expect.stringMatching(/^ {2}Account: Name, Field_00__c, /));
    expect(lines.join('\n')).toContain('Field_19__c and 10 more');
    expect(lines.join('\n')).toContain('Contact.Field_19__c, and 10 more, which say what');
    expect(lines).toContain('  and of 4 more objects: answer.personalFieldsCopied names each.');
    expect(Buffer.byteLength(lines.join('\n'))).toBeLessThan(5_000);
  });
});
