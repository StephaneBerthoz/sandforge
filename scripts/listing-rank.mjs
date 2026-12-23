#!/usr/bin/env node
/**
 * Where the Marketplace puts the extension for the searches people type.
 *
 * The gallery lists first the extensions that hold every word typed, in their
 * title, their description or their keywords: one word the listing does not
 * hold costs some two hundred places. This asks the public search the fixed
 * list below and prints the place of the extension for each, so a change of
 * title or keywords is measured, not guessed.
 *
 *   node scripts/listing-rank.mjs                       # a table
 *   node scripts/listing-rank.mjs --json > before.json  # before a release
 *   node scripts/listing-rank.mjs --against before.json # a day after it
 *
 * Run by hand, not in CI: it needs the network, and places move by a few from
 * one call to the next. The extension that `packages/extension/package.json`
 * names is the one looked for.
 *
 * Exit: 0 every search answered; 1 one did not, or the command line is wrong.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GALLERY = 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery';

/** The searches measured. Every word of each is in the listing: `docs/marketplace-claims.test.mjs`. */
export const QUERIES = [
  'salesforce sandbox',
  'salesforce sandboxes',
  'sandboxes',
  'salesforce sandbox refresh',
  'test data',
  'salesforce test data',
  'seed data',
  'salesforce seed',
  'salesforce sample data',
  'salesforce demo data',
  'salesforce mock data',
  'synthetic data',
  'data masking',
  'salesforce faker',
  'salesforce pii',
  'salesforce anonymization',
  'salesforce data loader',
  'salesforce bulk api',
  'salesforce export',
  'salesforce records',
  'salesforce compare',
  'salesforce restore',
  'salesforce snapshot',
  'salesforce scratch org',
  'sfdmu',
  'salesforce mcp',
  'salesforce claude',
];

/** Extensions read for one search, a page at a time: past them, a place says nothing more. */
export const DEPTH = 1_000;
const PAGE = 200;

/** Fields of a gallery search: the target, the words, and what to leave out. */
const TARGET = 8;
const SEARCH_TEXT = 10;
const EXCLUDE_WITH_FLAGS = 12;
/** The flag of an extension its publisher took down, which the editor's own search does not list. */
const UNPUBLISHED = '4096';

/**
 * The body of one search, as the Extensions view sorts it: by relevance, the
 * extensions taken down left out.
 *
 * @param {string} words - What a person types.
 * @param {number} page - From 1.
 */
export function searchBody(words, page) {
  return {
    filters: [
      {
        criteria: [
          { filterType: TARGET, value: 'Microsoft.VisualStudio.Code' },
          { filterType: SEARCH_TEXT, value: words },
          { filterType: EXCLUDE_WITH_FLAGS, value: UNPUBLISHED },
        ],
        pageNumber: page,
        pageSize: PAGE,
        sortBy: 0,
        sortOrder: 0,
      },
    ],
    assetTypes: [],
    flags: 0,
  };
}

/**
 * The place of an extension for one search.
 *
 * @param {string} words
 * @param {object} options
 * @param {string} options.id - `publisher.name`, in any case.
 * @param {typeof fetch} options.fetchImpl
 * @param {(ms: number) => Promise<void>} options.wait
 * @returns {Promise<{ words: string, rank: number | null, total: number }>} `rank` is null
 *   when the extension is in none of the first {@link DEPTH}. A gallery that
 *   does not answer is thrown, after two more tries: it says nothing of a place.
 */
export async function rankOf(words, { id, fetchImpl, wait }) {
  const ask = async (page) => {
    let said;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await wait(5_000 * attempt);
      try {
        const response = await fetchImpl(GALLERY, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json;api-version=3.0-preview.1',
          },
          body: JSON.stringify(searchBody(words, page)),
        });
        if (!response.ok) {
          said = `answered ${response.status}`;
          continue;
        }
        const result = (await response.json()).results?.[0];
        const total = result?.resultMetadata
          ?.find((entry) => entry.metadataType === 'ResultCount')
          ?.metadataItems?.find((item) => item.name === 'TotalCount')?.count;
        if (Array.isArray(result?.extensions) && Number.isInteger(total)) {
          return { found: result.extensions, total };
        }
        said = 'answered without a list of extensions';
      } catch (error) {
        said = `did not answer: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    throw new Error(`the search "${words}" ${said}`);
  };

  const wanted = id.toLowerCase();
  let read = 0;
  let total = 0;
  for (let page = 1; read < DEPTH; page++) {
    const answer = await ask(page);
    total = answer.total;
    const at = answer.found.findIndex(
      (one) => `${one.publisher.publisherName}.${one.extensionName}`.toLowerCase() === wanted,
    );
    if (at !== -1) return { words, rank: read + at + 1, total };
    read += answer.found.length;
    if (answer.found.length < PAGE) break;
  }
  return { words, rank: null, total };
}

/**
 * The table printed, with the place each search gave in an earlier `--json`.
 *
 * @param {{ words: string, rank: number | null, total: number }[]} ranks
 * @param {{ words: string, rank: number | null }[]} [before]
 */
export function table(ranks, before) {
  const place = (rank) => (rank === null ? 'none' : String(rank));
  const width = Math.max(...ranks.map(({ words }) => words.length));
  return ranks
    .map(({ words, rank, total }) => {
      const earlier = before?.find((one) => one.words === words);
      const was = before ? `  was ${earlier ? place(earlier.rank) : 'not measured'}` : '';
      return `${words.padEnd(width)}  ${place(rank).padStart(5)} of ${String(total).padEnd(5)}${was}`.trimEnd();
    })
    .join('\n');
}

async function main(argv) {
  const against = argv[0] === '--against' ? argv[1] : undefined;
  const json = argv[0] === '--json';
  if (argv.length > 0 && !(json && argv.length === 1) && !(against && argv.length === 2)) {
    throw new Error('usage: node scripts/listing-rank.mjs [--json | --against <file>]');
  }
  const before = against ? JSON.parse(readFileSync(resolve(against), 'utf8')).ranks : undefined;
  const { publisher, name } = JSON.parse(
    readFileSync(join(ROOT, 'packages', 'extension', 'package.json'), 'utf8'),
  );
  const ranks = [];
  // One at a time: the public search is nobody's to hammer.
  for (const words of QUERIES) {
    ranks.push(
      await rankOf(words, {
        id: `${publisher}.${name}`,
        fetchImpl: fetch,
        wait: (ms) => new Promise((done) => setTimeout(done, ms)),
      }),
    );
  }
  console.log(
    json
      ? JSON.stringify({ measuredAt: new Date().toISOString(), ranks }, null, 2)
      : table(ranks, before),
  );
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
