import { describe, expect, it } from 'vitest';
import {
  SF_ALIAS_RE,
  commandLineOf,
  envResourceNameOf,
  fileNameOf,
  sandforgeDryRunLine,
} from './command-line';

/** Node's own, which this package has no types of. */
declare const process: { cpuUsage: (from?: unknown) => { user: number } };

describe('SF_ALIAS_RE', () => {
  it('takes an alias or a username as sf takes either, and no word a shell or sf would read otherwise', () => {
    for (const word of ['DEV', 'my_sb.2', 'ci+dev@example.com', '_x-1']) {
      expect(SF_ALIAS_RE.test(word), word).toBe(true);
    }
    for (const word of ['', 'my sandbox', '-dev', 'a,b', 'a;b', 'a"b', 'x'.repeat(256)]) {
      expect(SF_ALIAS_RE.test(word), word).toBe(false);
    }
  });
});

describe('commandLineOf', () => {
  it('leaves a plain word as it is and double-quotes any other, its quotes and backslashes escaped', () => {
    expect(
      commandLineOf(['sf', 'agent', 'test', '--name', 'My Test', 'a"b\\c', 'user@x.org']),
    ).toBe('sf agent test --name "My Test" "a\\"b\\\\c" user@x.org');
  });
});

describe('sandforgeDryRunLine', () => {
  it('names the command as the npm package runs it, the dry run first, then the words', () => {
    expect(sandforgeDryRunLine(['dataops', 'anonymize'], ['--org', 'dev 1'])).toBe(
      'npx sandforge dataops anonymize --dry-run --org "dev 1"',
    );
  });
});

describe('fileNameOf', () => {
  it('writes a name as lower-case words, accents folded, then the suffix', () => {
    expect(fileNameOf('  Comptes & Contacts — été ', '.sandforge-sync.json', 'sync')).toBe(
      'comptes-contacts-ete.sandforge-sync.json',
    );
  });

  it('falls back on its default for a name with no letter or digit', () => {
    expect(fileNameOf('——', '.json', 'template')).toBe('template.json');
  });

  it('keeps 60 characters at most, without a dash left at the end', () => {
    const name = fileNameOf(`${'a'.repeat(59)} b`, '', 'x');
    expect(name).toBe('a'.repeat(59));
  });

  it('trims a long run of dashes in linear time', () => {
    // The processor's time: a busy machine's clock counts what it gave to others.
    const started = process.cpuUsage();
    fileNameOf(`a${'-'.repeat(200_000)}`, '', 'x');
    expect(process.cpuUsage(started).user).toBeLessThan(1_000_000);
  });
});

describe('envResourceNameOf', () => {
  it('gives a name the file takes: lower-case letters, digits and dashes, a letter first', () => {
    expect(envResourceNameOf('Accounts — and contacts', 'seed')).toBe('accounts-and-contacts');
    expect(envResourceNameOf('2026 run', 'seed')).toBe('seed-2026-run');
    expect(envResourceNameOf('***', 'seed')).toBe('seed');
  });
});
