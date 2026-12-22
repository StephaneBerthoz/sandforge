import { describe, it, expect } from 'vitest';
import { parseArgs } from './clone/args';
import { commandOf } from './invocation';
import {
  ANONYMIZED_SOURCE_WORDS,
  CLONE_RECORDS_QUERY_WORDS,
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
      expect(realDataRefusalOf('clone_record', '--record <id>', raw)).toBe(
        'clone_record: the personal fields of a production source cannot be left as they are. ' +
          "An agent's clone of a production source always anonymizes its personal fields: no " +
          'tool copies them as the source holds them. A person who means to does it on a ' +
          `terminal, ${commandOf('clone')} --record <id> --source <alias> --target <alias> ` +
          '--no-anonymize after its --dry-run, or in a sandforge.yaml whose resource says ' +
          `accept: { realData: true }, applied there with ${commandOf('env')} apply: env_apply ` +
          'refuses it (REAL_DATA_NOT_ALLOWED). Nothing was run.',
      );
    }
    expect(realDataRefusalOf('clone_record', '--record <id>', { source: 'SRC' })).toBeUndefined();
    // anonymize: true asks for what is done anyway: the schema answers it.
    expect(realDataRefusalOf('clone_record', '--record <id>', { anonymize: true })).toBeUndefined();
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

  it('says in a description that a production source is anonymized, always', () => {
    expect(ANONYMIZED_SOURCE_WORDS).toContain('production org');
    expect(ANONYMIZED_SOURCE_WORDS).toContain('anonymized, always');
  });
});
