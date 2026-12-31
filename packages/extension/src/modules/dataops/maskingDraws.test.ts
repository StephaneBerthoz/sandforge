import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddressBook } from '../../core/common/contactPointLists.js';
import { MaskingDraws, type MaskingDrawsDeps } from './maskingDraws.js';

const RUN = { id: 'run-1', orgId: 'org-1', templateId: 'tpl-1' };

describe('MaskingDraws', () => {
  let storage: string;
  let folder: string;
  let keys: Map<string, string>;
  let left: string[];
  const log = vi.fn();

  const drawsWith = (more: Partial<MaskingDrawsDeps> = {}): MaskingDraws =>
    new MaskingDraws({
      keys: () => ({
        save: async (id, key) => void keys.set(id, key),
        load: async (id) => keys.get(id),
        delete: async (id) => void keys.delete(id),
      }),
      folder: () => folder,
      left: () => left.map((id) => ({ id })),
      log,
      ...more,
    });

  beforeEach(() => {
    storage = mkdtempSync(path.join(tmpdir(), 'sandforge-masking-draws-'));
    folder = path.join(storage, 'masking-journal');
    keys = new Map();
    left = [];
    log.mockClear();
  });

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true });
  });

  it('gives the run that carries a masking on its key, and the addresses it gave', async () => {
    const first = new AddressBook('key-1');
    const begun = await drawsWith().begin(RUN, first, 'key-1');
    const inTheCase = first.of('ottoline@acme.example', 'written@example.invalid');
    begun.flush();
    left = ['run-1'];
    await begun.ended();

    // Another window: nothing of the first is in its memory.
    const draws = drawsWith();
    expect(await draws.keyOf('run-1')).toBe('key-1');
    const second = new AddressBook('key-1');
    await draws.begin(RUN, second, 'key-1');

    expect(second.own('Ottoline@acme.example', '003-1', 'other@example.invalid')).toBe(inTheCase);
  });

  it('keeps neither an address of the org nor the id of a record', async () => {
    const book = new AddressBook('key-1');
    const begun = await drawsWith().begin(RUN, book, 'key-1');
    book.own('ottoline@acme.example', '003000000000001AAA', 'emery@example.invalid');
    begun.flush();

    const kept = readFileSync(path.join(folder, 'run-1.addresses'), 'utf8');
    expect(kept).toContain('emery@example.invalid');
    expect(kept).not.toMatch(/ottoline|acme|003000000000001/i);
  });

  it.skipIf(process.platform === 'win32')('keeps them for their owner alone', async () => {
    const book = new AddressBook('key-1');
    const begun = await drawsWith().begin(RUN, book, 'key-1');
    book.of('ottoline@acme.example', 'emery@example.invalid');
    begun.flush();

    expect(statSync(path.join(folder, 'run-1.addresses')).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  it('lets go of all it kept once nothing of the masking is left to resume', async () => {
    const book = new AddressBook('key-1');
    const begun = await drawsWith().begin(RUN, book, 'key-1');
    book.of('ottoline@acme.example', 'emery@example.invalid');
    begun.flush();
    expect(readdirSync(folder)).toEqual(['run-1.addresses']);

    await begun.ended();

    expect(keys.size).toBe(0);
    expect(readdirSync(folder)).toEqual([]);
  });

  it('lets go of the maskings a run took the place of, and keeps those still left', async () => {
    left = ['old-1', 'old-2'];
    keys = new Map([
      ['old-1', 'key-a'],
      ['old-2', 'key-b'],
    ]);
    const begun = await drawsWith().begin(RUN, new AddressBook('key-1'), 'key-1');
    left = ['old-2', 'run-1'];
    await begun.ended();

    expect([...keys.keys()]).toEqual(['old-2', 'run-1']);
  });

  it('leaves the key of a set of slices to the set: the end of one of its runs lets go of nothing', async () => {
    const draws = drawsWith();
    await draws.keep('run-1', 'key-1');
    const book = new AddressBook('key-1');
    const begun = await draws.begin(RUN, book);
    book.of('ottoline@acme.example', 'emery@example.invalid');
    await begun.ended();

    expect(keys.get('run-1')).toBe('key-1');
    expect(existsSync(path.join(folder, 'run-1.addresses'))).toBe(true);

    await draws.drop('run-1');
    expect(keys.size).toBe(0);
    expect(existsSync(path.join(folder, 'run-1.addresses'))).toBe(false);
  });

  it('reads what a run killed as it wrote its last line had kept before it', async () => {
    const first = new AddressBook('key-1');
    const begun = await drawsWith().begin(RUN, first, 'key-1');
    first.of('ottoline@acme.example', 'emery@example.invalid');
    begun.flush();
    const file = path.join(folder, 'run-1.addresses');
    writeFileSync(file, `${readFileSync(file, 'utf8')}{"at":"0011`);

    const second = new AddressBook('key-1');
    await drawsWith().begin(RUN, second, 'key-1');

    expect(second.known('ottoline@acme.example')).toBe('emery@example.invalid');
  });

  it('says it once where the disk refuses the addresses, and the run goes on', async () => {
    // A file where the folder goes: nothing is written in it.
    writeFileSync(folder, '');
    const book = new AddressBook('key-1');
    const begun = await drawsWith().begin(RUN, book, 'key-1');
    book.of('a@acme.example', 'one@example.invalid');
    begun.flush();
    book.of('b@acme.example', 'two@example.invalid');
    begun.flush();

    const said = log.mock.calls.map(([line]) => String(line));
    expect(said.filter((line) => line.includes('a resume may give others'))).toHaveLength(1);
    expect(said.join('\n')).not.toMatch(/acme/);
  });

  it.skipIf(process.platform === 'win32')(
    'leaves a folder its owner closed as the run went as they set it',
    async () => {
      const book = new AddressBook('key-1');
      const begun = await drawsWith().begin(RUN, book, 'key-1');
      book.of('a@acme.example', 'one@example.invalid');
      begun.flush();
      chmodSync(folder, 0o500);
      book.of('b@acme.example', 'two@example.invalid');
      begun.flush();
      const mode = statSync(folder).mode & 0o777;
      chmodSync(folder, 0o700);

      expect(mode).toBe(0o500);
    },
  );

  it('says a key the store refuses, and the run goes on with it', async () => {
    const refused = async (): Promise<never> => Promise.reject(new Error('locked'));
    const draws = drawsWith({ keys: () => ({ save: refused, load: refused, delete: refused }) });

    expect(await draws.keyOf('run-1')).toBeUndefined();
    await expect(draws.keep('run-1', 'key-1')).resolves.toBeUndefined();
    await expect(draws.drop('run-1')).resolves.toBeUndefined();

    const said = log.mock.calls.map(([line]) => String(line)).join('\n');
    expect(said).toMatch(/was not read: locked/);
    expect(said).toMatch(/was not kept, so only this window resumes it as it ran: locked/);
    expect(said).not.toContain('key-1');
  });

  it('keeps nothing in a host that keeps neither keys nor backups', async () => {
    const draws = drawsWith({ keys: () => undefined, folder: () => undefined });
    const book = new AddressBook('key-1');
    const begun = await draws.begin(RUN, book, 'key-1');
    book.of('ottoline@acme.example', 'emery@example.invalid');
    begun.flush();
    await begun.ended();

    expect(existsSync(folder)).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });
});
