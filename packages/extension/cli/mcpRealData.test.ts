import { afterEach, describe, it, expect, vi } from 'vitest';
import { anonymizationWords } from './anonymizationWords';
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
  everythingFlagOf,
  modeOfPlan,
  planBelowTheServer,
  realDataRefusalOf,
  scopedRealDataWords,
} from './mcpRealData';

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
        `all the same. ${anonymizationWords('standard', 'anonymizeEverything: true')} Nothing was run.`,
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
    const byDefault = anonymizationWords('standard', 'anonymizeEverything: true');
    for (const words of [CLONES_ANONYMIZE_WORDS, ANONYMIZED_SOURCE_WORDS, ANONYMIZED_ORG_WORDS]) {
      expect(words).toContain(byDefault);
      expect(words).toMatch(/ask the person (?:using you )?which they want/);
      expect(words).not.toMatch(/every personal field|its personal fields/i);
    }
    expect(ANONYMIZED_SOURCE_WORDS).toContain('production org');
    expect(ANONYMIZED_SOURCE_WORDS).toContain('is anonymized, always');
    expect(ANONYMIZE_EVERYTHING_WORDS).toContain(anonymizationWords('everything'));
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
        'without it. clone_org_plan again with the same parameters plans with everything ' +
        'anonymized: show the person its question, then clone_org with its plan. Refused: ' +
        'nothing was read or written.',
    });
    expect(planBelowTheServer(plan, true)?.message).toContain(
      'run_remove with module "forge" takes it back, then clone_org_plan plans again',
    );
  });
});

describe('what the server adds to the answer of a clone', () => {
  it('names the fields copied as they are, of the objects written alone, then asks the person', () => {
    const said = anonymizationOf(answer(), WRITTEN);

    expect(anonymizationLines(said, { source: 'SRC', asks: true })).toEqual([
      `This clone is anonymized. ${anonymizationWords('standard')}`,
      'Fields that may hold personal data, copied as SRC holds them:',
      '  Account: BillingCity, Name',
      '  Contact: Description',
      'Ask the person using you before you confirm, and wait for the answer: should these fields ' +
        'be replaced too (anonymizeEverything: true in the dry run and in the clone), or copied ' +
        'as they are?',
    ]);
  });

  it('asks nothing of a clone that wrote, of one that leaves none, or of one asked for everything', () => {
    const asked = (said: ReturnType<typeof anonymizationOf>, asks: boolean) =>
      anonymizationLines(said, { source: 'SRC', asks }).filter((line) => line.endsWith('?'));

    expect(asked(anonymizationOf(answer(), WRITTEN), false)).toEqual([]);
    expect(asked(anonymizationOf(answer(), new Set(['Case'])), true)).toEqual([]);
    expect(asked(anonymizationOf(answer('everything'), WRITTEN), true)).toEqual([]);
  });

  it('says of a clone in the mode everything who asked for it, when no parameter did', () => {
    const said = anonymizationOf(answer('everything'), WRITTEN);

    expect(anonymizationLines(said, { source: 'SRC', asks: true })).toEqual([
      `This clone is anonymized. ${anonymizationWords('everything')} ` +
        'SANDFORGE_ANONYMIZATION=everything, set for this server, asks for it.',
    ]);
    expect(
      anonymizationLines(said, { source: 'SRC', asks: true, anonymizeEverything: true }),
    ).toEqual([`This clone is anonymized. ${anonymizationWords('everything')}`]);
  });

  it('says nothing of a clone that does not anonymize, or did not say, and holds a long list short', () => {
    expect(anonymizationOf({ anonymize: false, anonymizationMode: 'standard' }, WRITTEN)).toBe(
      undefined,
    );
    expect(anonymizationLines(undefined, { source: 'SRC', asks: true })).toEqual([]);

    const fields = Array.from({ length: 30 }, (_, i) => `Field_${i}__c`);
    const many = Object.fromEntries(
      Array.from({ length: 14 }, (_, i) => [`Object_${i}__c`, fields]),
    );
    const lines = anonymizationLines(
      { mode: 'standard', copied: many },
      { source: 'SRC', asks: true },
    );
    expect(lines.filter((line) => line.startsWith('  Object_'))).toHaveLength(10);
    expect(lines.join('\n')).toContain('Field_19__c and 10 more');
    expect(lines).toContain('  and of 4 more objects: answer.personalFieldsCopied names each.');
    expect(Buffer.byteLength(lines.join('\n'))).toBeLessThan(5_000);
  });
});
