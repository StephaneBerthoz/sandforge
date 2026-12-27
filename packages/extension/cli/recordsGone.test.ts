import { describe, expect, it } from 'vitest';
import { goneWords, recordsGoneOf } from './recordsGone.js';
import { ConfigStore } from '../src/core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../src/test/InMemoryConfigStoreBackend.js';

function listOf(...ids: string[]): ConfigStore {
  const list = new ConfigStore(new InMemoryConfigStoreBackend());
  list.initialize();
  for (const id of ids) {
    list.set(`backup:${id}`, {
      operationId: id,
      objects: [
        { objectApiName: 'Contact', recordCount: 2 },
        { objectApiName: 'Lead', recordCount: 0 },
      ],
    });
  }
  return list;
}

const namesOf = (id: string, object: string): string[] => [
  `${id}__${object}.ndjson`,
  `${id}__${object}.json`,
];

describe('recordsGoneOf', () => {
  it('names the objects a snapshot held records of and has no file of, in one form or the other', async () => {
    const files = {
      namesOf,
      fileNames: async () => new Set(['whole__Contact.ndjson', 'older__Contact.json']),
    };
    expect([...(await recordsGoneOf(listOf('whole', 'older', 'lost'), files))]).toEqual([
      ['lost', ['Contact']],
    ]);
  });

  it('leaves a snapshot whose records are in the list itself, as they were before the files', async () => {
    const list = listOf('oldest');
    list.set('backup:oldest:Contact', [{ Id: '003a' }, { Id: '003b' }]);
    const files = { namesOf, fileNames: async () => new Set<string>() };
    expect((await recordsGoneOf(list, files)).size).toBe(0);
  });

  it('says nothing is gone when the folder cannot be read', async () => {
    const files = {
      namesOf,
      fileNames: async (): Promise<ReadonlySet<string>> => {
        throw new Error('EACCES');
      },
    };
    expect((await recordsGoneOf(listOf('unknown'), files)).size).toBe(0);
  });

  it('says what cannot be put back', () => {
    expect(goneWords('Contact')).toBe('no longer on this machine: Contact, nothing to put back');
  });
});
