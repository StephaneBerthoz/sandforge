/**
 * Tests for listing-rank.mjs: the place it prints is the extension's own in the
 * order the gallery gives, an extension taken down is asked to be left out, and
 * a gallery that does not answer is not read as a listing nobody finds.
 *
 * Run: node --test scripts/listing-rank.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEPTH, QUERIES, rankOf, searchBody, table } from './listing-rank.mjs';

const ID = 'Some.extension';
const extension = (publisherName, extensionName) => ({
  publisher: { publisherName },
  extensionName,
});
const others = (count) => Array.from({ length: count }, (_, i) => extension('Other', `e${i}`));

const noWait = async () => {};
const answer = (body) => ({ ok: true, status: 200, json: async () => body });

/** A gallery holding these extensions, in this order, as its search pages through them. */
function gallery(all) {
  const asked = [];
  const fetchImpl = async (url, init) => {
    const { criteria, pageNumber, pageSize } = JSON.parse(init.body).filters[0];
    asked.push({ url, criteria, pageNumber });
    const from = (pageNumber - 1) * pageSize;
    return answer({
      results: [
        {
          extensions: all.slice(from, from + pageSize),
          resultMetadata: [
            { metadataType: 'Categories', metadataItems: [{ name: 'Other', count: 3 }] },
            {
              metadataType: 'ResultCount',
              metadataItems: [{ name: 'TotalCount', count: all.length }],
            },
          ],
        },
      ],
    });
  };
  return { asked, fetchImpl };
}

test('gives the place of the extension among all that answer, past the first page too', async () => {
  const first = gallery([...others(4), extension('some', 'Extension'), ...others(10)]);
  assert.deepEqual(
    await rankOf('test data', { id: ID, fetchImpl: first.fetchImpl, wait: noWait }),
    { words: 'test data', rank: 5, total: 15 },
  );
  assert.equal(first.asked.length, 1, 'read past the page that holds it');

  const second = gallery([...others(241), extension('Some', 'extension'), ...others(300)]);
  assert.equal(
    (await rankOf('salesforce mcp', { id: ID, fetchImpl: second.fetchImpl, wait: noWait })).rank,
    242,
  );
});

test('an extension the search does not hold has no place, and the reading stops', async () => {
  const short = gallery(others(30));
  assert.deepEqual(await rankOf('sfdmu', { id: ID, fetchImpl: short.fetchImpl, wait: noWait }), {
    words: 'sfdmu',
    rank: null,
    total: 30,
  });
  assert.equal(short.asked.length, 1);

  const long = gallery(others(DEPTH + 500));
  const { rank } = await rankOf('data', { id: ID, fetchImpl: long.fetchImpl, wait: noWait });
  assert.equal(rank, null);
  assert.equal(long.asked.length, 5, 'read past the depth it says');
});

test('asks for VS Code extensions, and leaves out the ones their publisher took down', () => {
  const { criteria, pageNumber } = searchBody('salesforce seed', 2).filters[0];
  assert.deepEqual(criteria, [
    { filterType: 8, value: 'Microsoft.VisualStudio.Code' },
    { filterType: 10, value: 'salesforce seed' },
    // Without it the search also counts extensions the editor does not show.
    { filterType: 12, value: '4096' },
  ]);
  assert.equal(pageNumber, 2);
});

test('a gallery that does not answer is said, after two more tries, never a missing place', async () => {
  let asked = 0;
  const waited = [];
  const wait = async (ms) => {
    waited.push(ms);
  };
  const down = async () => {
    asked += 1;
    return { ok: false, status: 503 };
  };
  await assert.rejects(
    rankOf('test data', { id: ID, fetchImpl: down, wait }),
    /the search "test data" answered 503/,
  );
  assert.equal(asked, 3);
  assert.deepEqual(waited, [5_000, 10_000]);

  // An answer of another shape is one too: no list is not an empty list.
  await assert.rejects(
    rankOf('test data', { id: ID, fetchImpl: async () => answer({ results: [] }), wait }),
    /answered without a list of extensions/,
  );

  // One failure in passing costs a wait, not the measure.
  const { fetchImpl } = gallery([extension('Some', 'extension')]);
  let first = true;
  const flaky = async (...args) => {
    if (first) {
      first = false;
      throw new Error('socket hang up');
    }
    return fetchImpl(...args);
  };
  assert.equal((await rankOf('test data', { id: ID, fetchImpl: flaky, wait })).rank, 1);
});

test('the table puts the place of an earlier measure beside each search', () => {
  const ranks = [
    { words: 'test data', rank: 3, total: 8168 },
    { words: 'salesforce mcp', rank: null, total: 3688 },
    { words: 'sfdmu', rank: 1, total: 1 },
  ];
  assert.deepEqual(table(ranks).split('\n'), [
    'test data           3 of 8168',
    'salesforce mcp   none of 3688',
    'sfdmu               1 of 1',
  ]);
  const before = [
    { words: 'test data', rank: 15 },
    { words: 'salesforce mcp', rank: null },
  ];
  assert.deepEqual(table(ranks, before).split('\n'), [
    'test data           3 of 8168   was 15',
    'salesforce mcp   none of 3688   was none',
    'sfdmu               1 of 1      was not measured',
  ]);
});

test('each search is asked once', () => {
  assert.equal(new Set(QUERIES).size, QUERIES.length);
});
