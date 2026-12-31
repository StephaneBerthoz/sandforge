import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rowFingerprint } from './ForgeInFlight.js';
import { ForgeRunStore, nodeRunFile } from './ForgeRunStore.js';
import { insertCallsIn } from './insertCallJournal.js';
import { keyPathOf, memoryJournalKey, nodeJournalKey } from './journalKey.js';

const SOURCE = '003000000000001AAA';
/** A row of one field: what a hash of it gives back once each value was tried. */
const ROW = { Email: 'marked@example.com.invalid' };

let dir: string;
let journal: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'journal-key-'));
  journal = join(dir, 'run.ndjson');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A run whose call of one row went; `answered` once its answer came. */
function runOfOneCall(options: { answered?: boolean; path?: string } = {}): void {
  const store = ForgeRunStore.open(nodeRunFile(options.path ?? journal));
  store.beginPart(new Date('2026-12-30T10:00:00.000Z'));
  const calls = insertCallsIn(store);
  const call = calls.sending('Lead', [{ sourceId: SOURCE, payload: ROW }]);
  if (options.answered) calls.answered(call ?? '');
  store.close();
}

/** The prints the journal keeps of the rows its calls sent. */
const printsOf = (path = journal): unknown[] =>
  readFileSync(path, 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown)
    .filter((line): line is unknown[] => Array.isArray(line) && line[0] === 'x')
    .flatMap((line) => (line[5] as unknown[][]).map((row) => row[1]));

describe('the key the rows of a journal are printed under', () => {
  it('leaves nothing in the journal alone that says which value a row of one field held', () => {
    runOfOneCall();

    const [print] = printsOf();
    // Whoever tries the value with what the journal holds and no more.
    expect(print).not.toBe(rowFingerprint(ROW, ['Email'], undefined));
    const key = nodeJournalKey(journal).read();
    expect(print).toBe(rowFingerprint(ROW, ['Email'], key));
    expect(readFileSync(journal, 'utf8')).not.toContain(key);
  });

  it('prints the same row otherwise in another run, so that no two journals compare', () => {
    const other = join(dir, 'other.ndjson');
    runOfOneCall();
    runOfOneCall({ path: other });

    expect(printsOf(other)).not.toEqual(printsOf());
  });

  it.runIf(process.platform !== 'win32')('is its owner’s alone, as the journal is', () => {
    runOfOneCall();

    expect(statSync(keyPathOf(journal)).mode & 0o777).toBe(0o600);
    expect(statSync(journal).mode & 0o777).toBe(0o600);
  });

  it('goes once every call is answered, and stays for a run stopped during one', () => {
    runOfOneCall({ answered: true });
    expect(existsSync(keyPathOf(journal))).toBe(false);

    runOfOneCall();
    expect(existsSync(keyPathOf(journal))).toBe(true);
    const kept = nodeJournalKey(journal).read();

    // The part that goes on prints under the same one, and leaves it: the
    // call stopped before is still looked for.
    runOfOneCall({ answered: true });
    expect(nodeJournalKey(journal).read()).toBe(kept);
  });

  it('is made again over one that does not read, and says so of none', () => {
    const key = nodeJournalKey(journal);
    expect(key.path).toBe(join(dir, 'run.key.json'));
    expect(key.read()).toBeUndefined();

    writeFileSync(keyPathOf(journal), '{"version":1,"ke');
    expect(key.read()).toBeUndefined();
    const made = key.make();
    expect(key.read()).toBe(made);

    key.forget();
    key.forget();
    expect(key.read()).toBeUndefined();
  });

  it('is made by no reading that writes nothing, which leaves the one there', () => {
    const made = nodeJournalKey(journal).make();
    const key = nodeJournalKey(journal, { readOnly: true });
    expect(key.read()).toBe(made);
    expect(() => key.make()).toThrow('a file opened to be read keeps no key');
    key.forget();
    expect(key.read()).toBe(made);
  });

  it('opens with the text of a journal held in memory, whichever holds it', () => {
    expect(memoryJournalKey().read()).toBe(memoryJournalKey().make());
    memoryJournalKey().forget();
    expect(memoryJournalKey().read()).toBeDefined();
    expect(memoryJournalKey().path).toBeUndefined();
  });

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'keeps a call from going when the disk will not keep it',
    () => {
      const store = ForgeRunStore.open(nodeRunFile(journal));
      store.beginPart(new Date('2026-12-30T10:00:00.000Z'));
      store.flush();
      chmodSync(dir, 0o500);
      try {
        expect(() =>
          insertCallsIn(store).sending('Lead', [{ sourceId: SOURCE, payload: ROW }]),
        ).toThrow(/EACCES/);
      } finally {
        chmodSync(dir, 0o700);
      }
      store.close();
      expect(printsOf()).toEqual([]);
    },
  );
});
