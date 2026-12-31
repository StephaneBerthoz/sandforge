/**
 * Gate for the surfaces a buyer reads before installing: the extension
 * manifest, the two READMEs, and the DataOps module page.
 *
 * The sibling gates (`product-claims.test.mjs`,
 * `automation-scheduler-claims.test.mjs`) pin prose that outran the code. This
 * one pins the opposite failures found in the same review — prose and manifest
 * that lag the code, plus manifest entries that ship broken to the user:
 *
 *   - `sandforge.openOrgInBrowser` was in the Command Palette with a 100%
 *     failure rate: it needed an org id the palette cannot supply. It now
 *     asks for the org itself, and the palette entry is back.
 *   - `capabilities.untrustedWorkspaces` had no `description`, so VS Code
 *     disabled the extension in a restricted workspace without saying why.
 *   - the three `sandforge.grappe.*` descriptions were raw English inside a
 *     fully localized Settings block.
 *   - the Get Started walkthrough had four steps and no action button.
 *   - the bundle carried a `sourceMappingURL` to a map `.vscodeignore`
 *     excludes, so every load looked for a file that is not in the VSIX.
 *   - the listing buys the "sfdmu" and "data loader" keywords and never
 *     answered "why switch".
 *   - DataOps Restore ships since v1.18.0 and the docs still called it unbuilt.
 *
 * Localizing Grappe also moved its wording out of `package.json` and into the
 * six `package.nls.*` files. The honesty checks the sibling gate applied to the
 * manifest are re-applied here to the resolved locale values, on the same
 * anchor, so localizing a setting cannot buy Grappe an exemption; the
 * resolution itself is shared, in `claims-surfaces.mjs`.
 *
 *   node --test docs/marketplace-claims.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { QUERIES } from '../scripts/listing-rank.mjs';
import { parallelAssertions, resolveNls } from './claims-surfaces.mjs';

const docsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(docsDir, '..');
const read = (...p) => readFileSync(join(repoRoot, ...p), 'utf8');
const readJson = (...p) => JSON.parse(read(...p));

const EXT = ['packages', 'extension'];
const manifest = () => readJson(...EXT, 'package.json');
/** The English catalogue of the webview: the labels the screens show. */
const catalogue = () => readJson('packages', 'webview', 'src', 'i18n', 'locales', 'en.json');

// ── the listing sold an automation that does not run ──────────────────────

/**
 * What the Marketplace description may not promise, language by language.
 *
 * The listing's one paragraph sold "automate pipelines, with streaming
 * execution for large datasets" while no pipeline step touched an org, and
 * Seed and Sync write their batches one after the other. A pipeline now backs
 * up, compares and checks orgs, and starts by hand, on a schedule or on a
 * sandbox refresh — while VS Code is open, which is no automation service —
 * writes only as Sync, Seed, DataOps and Checkpoints write, and streams nothing. An English denylist
 * would have passed on all five translations, which said the same thing in
 * their own words, so each locale carries its own.
 */
const DESCRIPTION_OVERCLAIM = {
  en: /automate pipelines|streaming execution/i,
  fr: /automatis|exécution streaming/i,
  de: /automatisier|Streaming-Ausführung/i,
  es: /automatiza|ejecución en streaming|streaming/i,
  ja: /自動化|ストリーミング/,
  'pt-br': /automatiza|execução em streaming|streaming/i,
};

/**
 * The step types that write to an org. Four run in a pipeline, each only as
 * its page writes: Sync a saved configuration, behind Production Guard and an
 * Approval step where the guard asks; Seed and Anonymize a template of their
 * pages, never in a production org; Rewind a checkpoint, once confirmed with
 * the org's alias. Restore and Delete run from their own pages.
 */
const WRITE_STEP_TYPES = ['seed', 'sync', 'restore', 'anonymize', 'delete', 'rewind'];

/**
 * The step types a pipeline runs: the executor's own, and the ones the
 * extension registers through a module's flow.
 */
function handledStepTypes() {
  const executor = read(...EXT, 'src', 'modules', 'automation', 'StepExecutor.ts');
  const defaults = /private registerDefaults\(\): void \{([\s\S]*?)\n {2}\}/.exec(executor);
  assert.ok(defaults, 'registerDefaults moved — re-point this anchor');
  const own = [...defaults[1].matchAll(/this\.handlers\.set\('([a-z_]+)'/g)].map((m) => m[1]);
  const steps = read(...EXT, 'src', 'bridge', 'handlers', 'pipelineSteps.ts');
  const registration = /export function registerPipelineSteps\([\s\S]*?\n\}/.exec(steps);
  assert.ok(registration, 'registerPipelineSteps moved — re-point this anchor');
  const viaModules = [...registration[0].matchAll(/registerHandler\(\s*'([a-z_]+)'/g)].map(
    (m) => m[1],
  );
  return [...own, ...viaModules];
}

test('anchor: no step that writes to an org runs in a pipeline but Sync, Seed, Anonymize and Rewind', () => {
  const handled = handledStepTypes();
  // Positive control: an anchor that reads no handler would pass on anything,
  // and one blind to the module steps would miss a write step registered there.
  assert.ok(handled.includes('delay'), 'the anchor reads no handler in registerDefaults');
  assert.ok(
    handled.includes('backup'),
    'the anchor does not see the steps registerPipelineSteps adds',
  );
  assert.deepEqual(
    handled.filter((type) => WRITE_STEP_TYPES.includes(type)).sort(),
    ['anonymize', 'rewind', 'seed', 'sync'],
    'another step that writes to an org runs in a pipeline now — re-read what the description ' +
      'and NO_SYNC_ONLY_CLAIM say a pipeline writes through',
  );
  // And Sync only with an Approval before it where the guard would ask.
  const steps = read(...EXT, 'src', 'bridge', 'handlers', 'pipelineSteps.ts');
  assert.match(
    steps,
    /verdict\.decision === 'asks' && !approvalBefore\(context\)/,
    'a Sync step no longer needs an Approval before a target Production Guard asks about',
  );
});

test('the Marketplace description promises no automation and no streaming, in six languages', () => {
  const offenders = [];
  for (const [locale, text] of Object.entries(resolveNls(manifest().description))) {
    const hit = DESCRIPTION_OVERCLAIM[locale]?.exec(text);
    assert.ok(DESCRIPTION_OVERCLAIM[locale], `${locale}: no rule written for this locale`);
    if (hit) offenders.push(`${locale}: "${hit[0]}" in the listing's one paragraph`);
  }
  assert.deepEqual(
    offenders,
    [],
    'the listing sells a pipeline runner and a streaming engine the extension does not have:\n  ' +
      offenders.join('\n  '),
  );
});

/**
 * Neither `delay` nor `condition` is handed anything that reaches an org, so
 * the listing may not credit those two with acting on it, in any language.
 */
const STEPS_CREDITED_WITH_THE_ORG = {
  en: /\b(?:delay|condition)\b[^.]*\bacts? on your org/i,
  fr: /(?:délai|condition)[^.]*\bagiss\w* sur votre org/i,
  de: /(?:\bwirk\w*[^.]*(?:Verzögerung|Bedingung)|(?:Verzögerung|Bedingung)[^.]*\bwirk\w*)[^.]*auf Ihre Org/i,
  es: /(?:espera|condición)[^.]*\bactúa\w* sobre tu org/i,
  ja: /(?:待機|条件)[^。]*(?:組織|Org ?)に作用|(?:組織|Org ?)に作用[^。]*(?:待機|条件)/,
  'pt-br': /(?:espera|condição)[^.]*\bagem na sua org/i,
};

/**
 * That a pipeline writes to the org only through a saved Sync, as each
 * language once said it: no longer true, since a Seed, an Anonymize and a
 * confirmed Rewind step write too. A description that brings pipelines up
 * may not say it.
 */
const ONLY_SYNC_WRITES_TO_THE_ORG = {
  en: /a pipeline writes to your org only through a saved Sync, approved first/i,
  fr: /un pipeline n'écrit dans votre org que par un Sync enregistré, approuvé d'abord/i,
  de: /eine Pipeline schreibt nur über einen gespeicherten Sync in Ihre Org, zuvor genehmigt/i,
  es: /un pipeline solo escribe en tu org mediante un Sync guardado, aprobado antes/i,
  ja: /パイプラインが組織に書き込むのは保存済みの Sync を通じてのみ[^。]*承認/,
  'pt-br': /um pipeline só grava na sua org por meio de um Sync salvo, aprovado antes/i,
};

/** How each language names a pipeline. */
const NAMES_A_PIPELINE = {
  en: /pipeline/i,
  fr: /pipeline/i,
  de: /pipeline/i,
  es: /pipeline/i,
  ja: /パイプライン/,
  'pt-br': /pipeline/i,
};

test('anchor: the delay and condition steps are handed nothing that reaches an org', () => {
  const executor = read(...EXT, 'src', 'modules', 'automation', 'StepExecutor.ts');
  const context = /export interface StepContext \{([^}]*)\}/.exec(executor);
  assert.ok(context, 'StepContext moved — re-point this anchor');
  assert.doesNotMatch(
    context[1],
    /conn|org|client|adapter/i,
    'a step is handed something that reaches an org now — re-read what the listing says steps do',
  );
  for (const factory of ['createDelayHandler', 'createConditionHandler']) {
    const body = new RegExp(`private ${factory}\\(\\)[\\s\\S]*?\\n  \\}\\n`).exec(executor);
    assert.ok(body, `${factory} is gone — re-point this anchor`);
    assert.doesNotMatch(
      body[0],
      /conn|jsforce|orgId|adapter|this\.(?!evaluateSimpleCondition)\w+/i,
      `${factory} reaches past its step and variables now — the listing may say it acts`,
    );
  }
});

test('a Marketplace description credits no step but its own with the org, and never says a pipeline writes only through a Sync, in six languages', () => {
  const offenders = [];
  for (const [locale, text] of Object.entries(resolveNls(manifest().description))) {
    assert.ok(STEPS_CREDITED_WITH_THE_ORG[locale], `${locale}: no rule written for this locale`);
    assert.ok(NAMES_A_PIPELINE[locale], `${locale}: no pipeline word written for this locale`);
    const hit = STEPS_CREDITED_WITH_THE_ORG[locale].exec(text);
    if (hit) offenders.push(`${locale}: "${hit[0]}"`);
    if (NAMES_A_PIPELINE[locale].test(text) && ONLY_SYNC_WRITES_TO_THE_ORG[locale].test(text)) {
      offenders.push(
        `${locale}: says a pipeline writes to the org only through a Sync, which Seed, ` +
          'Anonymize and Rewind steps also do',
      );
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'a pipeline backs up, compares and checks an org, and writes to one through a saved Sync, ' +
      'a Seed or masking template, or a confirmed rewind; delay waits and condition reads ' +
      'variables:\n  ' +
      offenders.join('\n  '),
  );
});

/**
 * The Marketplace keeps the first 300 characters of the description. At
 * 1.52.0 the English one ran to 440: the listing page, its meta description
 * and the preview of a shared link all stopped at "…on a schedule or when a
 * sandbo", and the five translations ran longer still (French: 532). What the
 * listing says has to fit in what it keeps, in every language.
 */
const LISTING_KEEPS = 300;

test('the Marketplace description fits in the 300 characters the listing keeps, in six languages', () => {
  const cut = Object.entries(resolveNls(manifest().description))
    .filter(([, text]) => text.length > LISTING_KEEPS)
    .map(([locale, text]) => `${locale}: ${text.length} characters`);
  assert.deepEqual(cut, [], `the listing would cut these mid-word:\n  ${cut.join('\n  ')}`);
});

// ── ID remapping, sold without its one exception ──────────────────────────

/** The six walkthrough languages, as their file suffixes spell them. */
const WALKTHROUGH_LOCALES = ['en', 'fr', 'de', 'es', 'ja', 'pt-br'];

/**
 * Every surface outside the webview that tells a reader what Forge does to
 * Ids, as `[label, locale, text]`: both READMEs, both getting started guides,
 * and the Forge walkthrough body in six languages.
 */
const REMAP_SURFACES = () => [
  ['README.md', 'en', read('README.md')],
  ['packages/extension/README.md', 'en', read(...EXT, 'README.md')],
  ['docs/getting-started.md', 'en', read('docs', 'getting-started.md')],
  ['docs/forge-quickstart.md', 'en', read('docs', 'forge-quickstart.md')],
  ...WALKTHROUGH_LOCALES.map((locale) => [
    `walkthrough/forge-clone${locale === 'en' ? '' : `.nls.${locale}`}.md`,
    locale,
    read(...EXT, 'walkthrough', `forge-clone${locale === 'en' ? '' : `.nls.${locale}`}.md`),
  ]),
];

/**
 * "Every ID is remapped", in the shapes the six languages published it: the
 * Id first ("every ID is remapped", "every inserted record gets its IDs
 * remapped"), the verb first ("remapping every ID"), German's separable verb
 * ("vergibt jede ID neu") and the two Japanese orders. A span may cross a line
 * break, since a code block wraps the sentence. A record type Id is a lookup
 * too, so "every lookup is remapped" makes the same promise.
 */
const UNQUALIFIED_REMAP = [
  /(?:every|chaque|jede[rnms]?|cada|todos?)\s[^.。;]{0,60}?\bIDs?\b[^.。;]{0,40}?(?:remap|neu zugeordnet|reasign|réattribu)/iu,
  /(?:remapp?ing|réattribuant|reasignando|remapeando)\s+(?:every|chaque|cada)\s+IDs?\b/iu,
  /\bremaps?\s+(?:every|all)\s+IDs?\b/iu,
  /\b(?:every|all)\s+lookups?\s+(?:is|are|gets?)\s+remapped\b/iu,
  /jede[rnms]?\s[^.;]{0,60}?(?:neu zugeordnete\s+IDs|ID\s+neu)/iu,
  /(?:すべての\s*ID|ID\s*はすべて)[^。\n]*(?:再マッピング|マッピングし直|付け替え)/u,
];

/**
 * What the exception has to carry in each language: that it is about a record
 * type, that the match is on the API name, and that the log says so — the log
 * line is what explains the refusal that follows.
 */
const REMAP_EXCEPTION = {
  en: { recordType: /record type/i, apiName: /API name/i, log: /\blog\b/i },
  fr: { recordType: /type d'enregistrement/i, apiName: /nom d'API/i, log: /journal/i },
  de: { recordType: /Datensatztyp/i, apiName: /API-Namen/i, log: /Protokoll/i },
  es: { recordType: /tipo de registro/i, apiName: /nombre de API/i, log: /\blog de SandForge/i },
  ja: { recordType: /レコードタイプ/, apiName: /API 参照名/, log: /ログ/ },
  'pt-br': { recordType: /tipo de registro/i, apiName: /nome de API/i, log: /\blog\b/i },
};

test('anchor: a record type with no counterpart on the target keeps its source Id', () => {
  const mapper = read(...EXT, 'src', 'modules', 'sync', 'RecordTypeMapper.ts');
  assert.match(
    mapper,
    /export function warnUnmappedRecordType/,
    'the unmapped-record-type warning is gone — either every Id really is remapped now, or the ' +
      'exception below is no longer reported anywhere',
  );
  assert.match(
    mapper,
    /Records keep the source Id/,
    'the warning no longer says the record keeps its source Id — re-read the quick start below',
  );
  assert.match(
    mapper,
    /record type with the same API name/,
    'the warning no longer matches on the API name — re-read what the surfaces below say',
  );
  const executor = read(...EXT, 'src', 'modules', 'forge', 'ForgeExecutor.ts');
  assert.match(
    executor,
    /warnUnmappedRecordType\(/,
    'Forge no longer reports an unmapped record type, so nothing tells the user why the insert ' +
      'was refused',
  );
});

test('the unqualified remap rule refuses what shipped and leaves the qualified sentence alone', () => {
  const refuses = (text) => UNQUALIFIED_REMAP.some((rule) => rule.test(text));
  for (const shipped of [
    'Every ID is remapped automatically.',
    'Review the plan, then run it: every inserted record gets its IDs remapped',
    'into your sandbox, remapping every ID.',
    'SandForge discovers the relationship graph and remaps every ID on write.',
    'BFS discovery walks the relationship graph for you and every lookup is remapped on write.',
    'records are inserted into your target sandbox with every ID\n       remapped',
    'Jeder eingefügte Datensatz erhält neu zugeordnete IDs',
    'in Ihre Sandbox und vergibt dabei jede ID neu.',
    'vers votre sandbox, en réattribuant chaque ID.',
    'cada registro insertado recibe sus ID reasignados',
    'hacia su sandbox, reasignando cada ID.',
    'para sua sandbox, remapeando cada ID.',
    '挿入されるレコードの ID はすべて再マッピングされます',
    'サンドボックスへ複製し、すべてのIDを自動で付け替えます。',
  ]) {
    assert.ok(refuses(shipped), `the rule lets through: ${shipped}`);
  }
  assert.ok(
    !refuses(
      'IDs are remapped as the records are written; a record type with no active record type ' +
        'of the same API name on the target keeps its source Id, and the SandForge log names it.',
    ),
    'the rule refuses the qualified sentence',
  );
});

test('no surface promises that every ID is remapped, in six languages', () => {
  const offenders = [];
  for (const [label, , text] of REMAP_SURFACES()) {
    for (const rule of UNQUALIFIED_REMAP) {
      const hit = rule.exec(text);
      if (hit) offenders.push(`${label}: "${hit[0].replace(/\s+/g, ' ').trim()}"`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'a record type with no active record type of the same API name on the target keeps its ' +
      'source Id, and these surfaces promise otherwise:\n  ' +
      offenders.join('\n  '),
  );
});

/**
 * Whether a surface speaks of remapping Ids at all, in its language. The Forge
 * walkthrough step spent its fourth step on the record type edge case and now
 * follows the page's order, saying nothing of Ids: the exception travels with
 * the claim, and a surface that makes none owes none.
 */
const SPEAKS_OF_REMAPPING = {
  en: /remap/i,
  fr: /remapp|réattribu/i,
  de: /neu zugeordnet|neu zuordne|vergibt[^.]*neu/i,
  es: /reasign/i,
  ja: /再マッピング|マッピングし直|付け替え/,
  'pt-br': /remape/i,
};

test('every surface that remaps IDs says what happens to a record type the target does not have', () => {
  const missing = [];
  const speaking = REMAP_SURFACES().filter(([, locale, text]) =>
    SPEAKS_OF_REMAPPING[locale].test(text),
  );
  // Positive control: the quick starts still remap, so the filter leaves them in.
  for (const page of ['README.md', 'packages/extension/README.md', 'docs/getting-started.md']) {
    assert.ok(
      speaking.some(([label]) => label === page),
      `${page} no longer speaks of remapping — re-read this gate`,
    );
  }
  for (const [label, locale, text] of speaking) {
    const rules = REMAP_EXCEPTION[locale];
    assert.ok(rules, `${label}: no rule written for ${locale}`);
    for (const [part, rule] of Object.entries(rules)) {
      if (!rule.test(text)) missing.push(`${label}: the exception does not carry its ${part}`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    'the exception has to travel with the claim:\n  ' + missing.join('\n  '),
  );
});

// ── what the store search and the palette show ────────────────────────────

/** What the listing's title says in each language: the phrases a search looks for. */
const TITLE_SAYS = {
  en: [/Salesforce Sandbox/, /Test Data/, /Seeding/],
  fr: [/sandboxes Salesforce/, /données de test/, /seeding/],
  de: [/Salesforce-Sandboxes/, /Testdaten/, /Seeding/],
  es: [/sandboxes de Salesforce/, /datos de prueba/, /seeding/],
  ja: [/Salesforce Sandbox/, /テストデータ/, /シード/],
  'pt-br': [/sandboxes do Salesforce/, /dados de teste/, /seeding/],
};

test('the title names Salesforce sandboxes, test data and seeding, and the README opens on the same one', () => {
  const titles = resolveNls(manifest().displayName);
  for (const [locale, title] of Object.entries(titles)) {
    assert.ok(TITLE_SAYS[locale], `${locale}: no rule written for this locale`);
    assert.match(title, /^SandForge ?: /, `${locale}: the title does not open on SandForge`);
    for (const phrase of TITLE_SAYS[locale]) {
      // A search puts first the titles that hold its words side by side.
      assert.match(title, phrase, `${locale}: "${title}" does not say ${phrase}`);
    }
  }
  assert.equal(/^# (.+)$/m.exec(read('README.md'))?.[1], titles.en, "the README's own title");
});

/**
 * The Marketplace files a listing under its categories, and the Command
 * Palette shows every command that is not hidden. Both were left as they were
 * written: the listing sat under "Visualization", which it is not, and the
 * palette offered "SandForge: Cheers!" — an easter egg that shows a mojito —
 * beside "SandForge: Open Grappe", a word a Salesforce consultant has no
 * reason to know.
 */
test('the listing is filed under what it does', () => {
  const categories = manifest().categories ?? [];
  assert.ok(categories.length > 0, 'the categories are gone — re-read this gate');
  assert.ok(
    !categories.includes('Visualization'),
    "Monitor's charts and Compare's diff serve the data work; the listing is not a " +
      'visualization tool, and the category brings browsers it disappoints',
  );
  assert.deepEqual(categories, ['Other', 'Testing'], 'the filed categories changed');
});

/** How many keywords the Marketplace keeps of an extension's manifest. */
const MARKETPLACE_TAGS = 30;

/**
 * The words the listing is searched by, past the ones the release measures
 * (`scripts/listing-rank.mjs`). The search puts the extensions that hold every
 * word typed ahead of all others, wherever they hold it: a word missing from
 * the title, the description and the keywords costs some two hundred places,
 * while the order of the keywords costs none: the gallery sorts them by name.
 * A keyword of two words answers for each, so a word goes in beside another
 * rather than in place of one.
 */
const SEARCHED_BY = [
  ['the org filled', 'scratch org developer edition empty agentforce sfdx sfdc'],
  ['the data written', 'test data generator seeding sample demo synthetic mock fake faker'],
  ['the data moved', 'migration import export loader sync clone cloning copy records csv bulk api'],
  ['the data protected', 'masking anonymize anonymization gdpr pii'],
  ['the org given back', 'backup restore checkpoint snapshot rewind refresh compare'],
  ['the other ways in', 'mcp server claude sfdmu'],
];

/** The words of a text, as the search takes them apart. */
const searchWords = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

test('the listing holds every word it is searched by, in its title, its description or its 30 keywords', () => {
  const keywords = manifest().keywords ?? [];
  assert.ok(
    keywords.length <= MARKETPLACE_TAGS,
    `${keywords.length} keywords, the Marketplace keeps ${MARKETPLACE_TAGS}`,
  );
  assert.equal(new Set(keywords).size, keywords.length, 'a keyword is given twice');
  const held = new Set(
    searchWords(
      [
        resolveNls(manifest().displayName).en,
        resolveNls(manifest().description).en,
        ...keywords,
      ].join(' '),
    ),
  );
  const searched = [...SEARCHED_BY, ...QUERIES.map((query) => ['the searches measured', query])];
  const missing = searched.flatMap(([about, words]) =>
    searchWords(words)
      .filter((word) => !held.has(word))
      .map((word) => `${word} (${about})`),
  );
  assert.deepEqual(
    [...new Set(missing)],
    [],
    'a search with one of these words puts SandForge behind every extension that holds it',
  );
});

/** Words a palette entry may not be named after, with what would redeem them. */
const PALETTE_JARGON = {
  // The module's own name, which says nothing about what the view shows.
  grappe: /progress|progression|fortschritt|progreso|progresso|進捗/iu,
  // The easter egg. Nothing redeems it in the palette: it is not a feature.
  cheers: null,
  prost: null,
  salud: null,
  saúde: null,
  乾杯: null,
};

test('every command the palette shows is named after what it does, in six languages', () => {
  const m = manifest();
  const hidden = new Set(
    (m.contributes?.menus?.commandPalette ?? [])
      .filter((entry) => entry.when === 'false')
      .map((entry) => entry.command),
  );
  const visible = (m.contributes?.commands ?? []).filter((c) => !hidden.has(c.command));
  // Positive control: the palette really is being read, not an empty list.
  assert.ok(visible.length > 10, `only ${visible.length} commands read — re-point this gate`);

  const offenders = [];
  for (const command of visible) {
    for (const [locale, title] of Object.entries(resolveNls(command.title))) {
      for (const [word, redeemed] of Object.entries(PALETTE_JARGON)) {
        if (!new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, 'iu').test(title)) continue;
        if (redeemed && redeemed.test(title)) continue;
        offenders.push(`${locale} ${command.command}: "${title}"`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'these palette entries are named after something only this codebase knows:\n  ' +
      offenders.join('\n  '),
  );
});

// ── a palette command that could not succeed ──────────────────────────────

test('anchor: openOrgInBrowser asks for the org when none is passed', () => {
  const src = read(...EXT, 'src', 'extension.ts');
  const start = src.indexOf("'sandforge.openOrgInBrowser',");
  assert.notEqual(start, -1, 'the command registration moved — re-read this gate');
  const handler = src.slice(start, src.indexOf('\n  );', start));
  assert.match(
    handler,
    /showQuickPick\(/,
    'without an org id the command no longer asks for one: from the palette it is a dead end ' +
      'again, so either restore the picker or hide the palette entry',
  );
});

test('openOrgInBrowser is offered in the Command Palette', () => {
  const entries = manifest().contributes?.menus?.commandPalette ?? [];
  const entry = entries.find((e) => e.command === 'sandforge.openOrgInBrowser');
  assert.ok(
    !entry || entry.when !== 'false',
    'the command picks the org itself; hiding it leaves the launcher dropdown as the only way in',
  );
});

// ── Restricted Mode with no explanation ───────────────────────────────────

test('untrustedWorkspaces says why the extension is disabled, in six languages', () => {
  const untrusted = manifest().capabilities?.untrustedWorkspaces;
  assert.equal(untrusted?.supported, false, 'the capability declaration moved — re-read this gate');
  assert.ok(
    typeof untrusted.description === 'string' && untrusted.description.length > 0,
    'VS Code shows this line in the Restricted Mode panel; without it a consultant opening an ' +
      'untrusted client repo sees the extension disabled with no reason given',
  );
  for (const [locale, text] of Object.entries(resolveNls(untrusted.description))) {
    assert.ok(text.trim().length > 20, `${locale}: the restricted-mode reason is not a sentence`);
  }
});

// ── the Grappe settings were the only untranslated block ──────────────────

const GRAPPE_KEYS = [
  'sandforge.grappe.enabled',
  'sandforge.grappe.autoActivateThreshold',
  'sandforge.grappe.grappeSize',
];

test('every sandforge.grappe.* description is localized', () => {
  const props = manifest().contributes?.configuration?.properties ?? {};
  for (const key of GRAPPE_KEYS) {
    const description = props[key]?.description;
    assert.ok(description, `${key} has no description`);
    assert.match(
      description,
      /^%[\w.]+%$/,
      `${key} carries raw English inside a Settings block where every other line is translated`,
    );
    resolveNls(description); // throws unless all six locales define it
  }
});

test('localizing Grappe did not smuggle the claims product-claims.test.mjs bans', () => {
  // The sibling gate now resolves `%key%` too, so this is deliberate overlap
  // rather than the only cover: the same two assertions, on the same anchor,
  // written against the three keys that were localized. Same direction, so the two
  // can only ever fail together.
  const orchestrator = read(...EXT, 'src', 'modules', 'autopilot', 'AutopilotOrchestrator.ts');
  assert.doesNotMatch(
    orchestrator,
    /grappeAdapter\s*\.\s*partition\s*\(/,
    'an autopilot run may really be partitioned now — re-read the six locale descriptions, which ' +
      'say that path reports only its start and its end',
  );
  assert.match(orchestrator, /grappeActive/, 'nothing activates Grappe any more');

  const props = manifest().contributes?.configuration?.properties ?? {};
  const offenders = [];
  for (const key of GRAPPE_KEYS) {
    for (const [locale, text] of Object.entries(resolveNls(props[key].description))) {
      // Concurrency is what cannot be claimed while every grappe path is a
      // sequential `for await`; a sentence that denies it is honest and passes.
      for (const sentence of parallelAssertions(text)) {
        offenders.push(`${locale} ${key}: ${sentence}`);
      }
      if (/no operation activates|aucune opération ne l/i.test(text)) {
        offenders.push(`${locale} ${key}: ${text}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'these locale strings resell Grappe as concurrent execution:\n  ' + offenders.join('\n  '),
  );
});

// ── a walkthrough with no buttons ─────────────────────────────────────────

test('every Get Started step offers a command button, in six languages', () => {
  const m = manifest();
  const walkthrough = (m.contributes?.walkthroughs ?? []).find(
    (w) => w.id === 'sandforge.gettingStarted',
  );
  assert.ok(walkthrough, 'the gettingStarted walkthrough is gone — re-read this gate');
  assert.equal(walkthrough.steps.length, 5, 'step count changed; every step still needs a button');

  const declared = new Set((m.contributes?.commands ?? []).map((c) => c.command));
  const offenders = [];
  for (const step of walkthrough.steps) {
    for (const [locale, text] of Object.entries(resolveNls(step.description))) {
      // A link may carry its arguments, `command:<id>?<encoded JSON array>`: the
      // command it runs is what comes before them.
      const links = [...text.matchAll(/\]\(command:([\w.]+)(?:\?[^)\s]*)?\)/g)].map((mm) => mm[1]);
      if (links.length === 0) {
        offenders.push(`${locale} ${step.id}: no command: link, so VS Code renders no button`);
        continue;
      }
      for (const command of links) {
        if (!declared.has(command))
          offenders.push(`${locale} ${step.id}: unknown command ${command}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'walkthrough steps without a working button:\n  ' + offenders.join('\n  '),
  );
});

/**
 * The walkthrough went from connecting an org to Forge, Monitor and Settings:
 * no step filled the org just connected, although its description promised
 * "populate your first sandbox with realistic data", and Forge needs a second
 * org a newcomer with one Developer Edition does not have.
 */
test('the Get Started walkthrough fills the org it just connected with Seed, before Forge', () => {
  const steps =
    (manifest().contributes?.walkthroughs ?? []).find((w) => w.id === 'sandforge.gettingStarted')
      ?.steps ?? [];
  const ids = steps.map((step) => step.id);
  assert.deepEqual(ids.slice(0, 3), [
    'sandforge.connectOrg',
    'sandforge.fillOrg',
    'sandforge.checkpoint',
  ]);
  const fill = steps[1];
  // Ticked once a seed has succeeded, as the audit trail records one: opening
  // Seed ticked it with nothing written.
  assert.deepEqual(fill.completionEvents, ['onContext:sandforge.hasFilled']);
  for (const [locale, text] of Object.entries(resolveNls(fill.description))) {
    assert.match(text, /\]\(command:sandforge\.openSeed\)/, `${locale}: no Open Seed button`);
  }
});

/**
 * "Connect your first org" completed on the command that opens the
 * Organizations page: opening the page ticked it with no org connected, and
 * the next step offered to fill an org nobody had. It completes once an org
 * is registered.
 */
test('the Connect step of the walkthrough completes once an org is registered, not on opening the page', () => {
  const connect = (manifest().contributes?.walkthroughs ?? [])
    .flatMap((w) => w.steps ?? [])
    .find((step) => step.id === 'sandforge.connectOrg');
  assert.ok(connect, 'the connect-org step is gone — re-read this gate');
  assert.deepEqual(connect.completionEvents, ['onContext:sandforge.hasOrg']);
});

/**
 * The Forge step, after the step that fills the one org a newcomer has, told
 * them to paste a record "from your UAT org" into "your dev sandbox", as if
 * everyone held both. Forge copies from one org into another: the step says so,
 * and the UAT sandbox is an example of the first.
 */
const ANOTHER_ORG = {
  en: /from another org into the one you fill/,
  fr: /d'une autre org vers celle que vous remplissez/,
  de: /aus einer anderen Org in die Org, die Sie füllen/,
  es: /desde otra org hacia la que rellena/,
  ja: /別の組織から投入先の組織へ/,
  'pt-br': /de outra org para a que você preenche/,
};

test('the Forge step of the walkthrough copies from another org into the one you fill, in six languages', () => {
  const offenders = [];
  for (const locale of WALKTHROUGH_LOCALES) {
    const file = `forge-clone${locale === 'en' ? '' : `.nls.${locale}`}.md`;
    const body = read(...EXT, 'walkthrough', file);
    if (!ANOTHER_ORG[locale].test(body)) offenders.push(`${file}: no second org named`);
    if (
      /votre org UAT|Ihrer UAT-Org|tu org de UAT|sua org de UAT|UAT 組織の|your UAT org/.test(body)
    ) {
      offenders.push(`${file}: a UAT org is assumed`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

/** A walkthrough body, by step file and walkthrough locale. */
const walkthroughBody = (step, locale) =>
  read(...EXT, 'walkthrough', `${step}${locale === 'en' ? '' : `.nls.${locale}`}.md`);

/** The panel's catalogue for a walkthrough locale, whose files spell Brazilian Portuguese pt-BR. */
const panelCatalogue = (locale) =>
  readJson(
    'packages',
    'webview',
    'src',
    'i18n',
    'locales',
    `${locale === 'pt-br' ? 'pt-BR' : locale}.json`,
  );

/** A label of the panel's catalogue, by its dotted key. */
const panelLabel = (locale, key) => {
  const value = key.split('.').reduce((node, part) => node?.[part], panelCatalogue(locale));
  assert.equal(typeof value, 'string', `${locale}: ${key} is gone — re-point this gate`);
  return value;
};

/** The walkthrough step's description in the six manifest bundles. */
const stepDescriptions = (id) => {
  const step = (manifest().contributes?.walkthroughs ?? [])
    .flatMap((w) => w.steps ?? [])
    .find((s) => s.id === id);
  assert.ok(step, `${id} is gone — re-read this gate`);
  return resolveNls(step.description);
};

/**
 * The Forge step never said to pick the Target Org, which Discover Graph waits
 * for, and set Depth, Records per object and Anonymize PII after discovery,
 * though they sit above its button and decide what it reads; it ended on
 * Review & Execute (now Continue to Review) and never named Execute Forge, the
 * button that writes.
 */
test('the Forge step follows the page: target, record and depth, discovery, then the Review buttons, in six languages', () => {
  const offenders = [];
  for (const locale of WALKTHROUGH_LOCALES) {
    const body = walkthroughBody('forge-clone', locale);
    const items = body.split('\n').filter((line) => /^\d+\.\s/.test(line));
    const at = (key) => {
      const label = `**${panelLabel(locale, key)}**`;
      return items.findIndex((item) => item.includes(label));
    };
    const source = at('forge.sourceOrg');
    const target = at('forge.targetOrg');
    const record = at('forge.recordIdPlaceholder');
    const depth = at('forge.depth');
    const review = at('forgeRun.reviewAndExecute');
    const writes = at('forgeRun.executeForge');
    if ([source, target, record, depth, review, writes].includes(-1)) {
      offenders.push(`${locale}: a label of the page is missing from the steps`);
      continue;
    }
    if (!(target < record && record <= depth && depth < review && review < writes)) {
      offenders.push(`${locale}: the steps are not in the page's order`);
    }
    for (const key of [
      'forgeRun.simulation.action',
      'forgeRun.rehearsal.action',
      'forge.history.remove',
    ]) {
      if (!items[writes].includes(`**${panelLabel(locale, key)}**`)) {
        offenders.push(`${locale}: ${key} is not named beside Execute Forge`);
      }
    }
    if (!body.includes(`**${panelLabel(locale, 'forge.depthFull')}**`)) {
      offenders.push(`${locale}: the deepest Depth is not named as the page names it`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

/** The production and Staging sentence every first-run surface shares, in English. */
const PRODUCTION_SENTENCE =
  "Forge, Frozen Dataset loads, Checkpoints and Compare's deploy refuse a production org; deletes " +
  'are refused there too; every other write there asks first, and no setting turns that off. A ' +
  'sandbox holding real data (full copy, UAT): open its Edit dialog on Organizations and tick ' +
  'Staging, and Production Guard then asks before every delete, deployment and write over 10,000 ' +
  'records.';

/**
 * The connect step said only Forge refuses a production org, and did not say
 * what Staging is for: a full copy or a UAT sandbox, which holds real data.
 */
test('the connect step tells production and Staging in one sentence, in six languages', () => {
  const offenders = [];
  for (const step of ['connect-org']) {
    const en = walkthroughBody(step, 'en').replace(/\*\*/g, '');
    if (!en.includes(PRODUCTION_SENTENCE)) offenders.push(`${step}.md: not the shared sentence`);
    for (const locale of WALKTHROUGH_LOCALES) {
      const body = walkthroughBody(step, locale);
      for (const name of [
        'Forge',
        panelLabel(locale, 'nav.frozen'),
        // English says Compare alone, the first word of its label.
        locale === 'en' ? 'Compare' : panelLabel(locale, 'nav.compare'),
        'Production Guard',
        panelLabel(locale, 'nav.checkpoint'),
        `**${panelLabel(locale, 'common.edit')}**`,
        `**${panelLabel(locale, 'org.staging')}**`,
      ]) {
        if (!body.toLowerCase().includes(name.toLowerCase())) {
          offenders.push(`${step} ${locale}: ${name} is not named`);
        }
      }
      if (!/10[,. ]000/.test(body)) offenders.push(`${step} ${locale}: no 10,000-record threshold`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

/**
 * The two ways to connect had five names: OAuth (Web) and Import from SF CLI on
 * Organizations, sign in or log in with your browser elsewhere. The first-run
 * surfaces say "Import from Salesforce CLI" and "Log in with your browser".
 */
test('the connect step names the two ways to connect as the panel does, never OAuth (Web) or SF CLI', () => {
  const offenders = [];
  const descriptions = stepDescriptions('sandforge.connectOrg');
  for (const locale of WALKTHROUGH_LOCALES) {
    for (const [where, text] of [
      ['connect-org body', walkthroughBody('connect-org', locale)],
      ['connectOrg description', descriptions[locale]],
    ]) {
      if (/OAuth|\bSF CLI\b/.test(text)) offenders.push(`${locale} ${where}: an old name`);
    }
  }
  const en = walkthroughBody('connect-org', 'en');
  for (const label of ['**Import from Salesforce CLI**', '**Log in with your browser**']) {
    if (!en.includes(label)) offenders.push(`connect-org.md: ${label} is not named`);
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

/**
 * No walkthrough step mentioned a checkpoint, the one way back from any run.
 * The step after the fill keeps one, named as the panel names it.
 */
test('the checkpoint step names a checkpoint as the way back before a risky run, in six languages', () => {
  const offenders = [];
  for (const locale of WALKTHROUGH_LOCALES) {
    const body = walkthroughBody('checkpoint', locale);
    for (const key of ['nav.checkpoint', 'checkpoint.take.open', 'checkpoint.list.rewind']) {
      if (!body.includes(`**${panelLabel(locale, key)}**`)) {
        offenders.push(`${locale}: ${key} is not named as the panel names it`);
      }
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('the connect step names only the badges an org card shows, in six languages', () => {
  const badges = Object.values(
    readJson('packages', 'webview', 'src', 'i18n', 'locales', 'en.json').common.orgType,
  );
  assert.ok(badges.includes('DEVELOPER'), 'the badge labels are not read — re-point this gate');
  const offenders = [];
  for (const locale of WALKTHROUGH_LOCALES) {
    const file = `connect-org${locale === 'en' ? '' : `.nls.${locale}`}.md`;
    const body = read(...EXT, 'walkthrough', file);
    // The badges are named in capitals, in the parenthesis after the badge's word.
    // UAT is a sandbox's use, in the production sentence, not a badge, and VS is VS Code.
    const named = [...body.matchAll(/\b[A-Z]{2,}(?: PRO)?\b/g)]
      .map((m) => m[0])
      .filter((word) => !['PATH', 'CLI', 'OAuth', 'SF', 'UAT', 'VS'].includes(word));
    const unknown = named.filter((word) => !badges.includes(word));
    if (unknown.length > 0) offenders.push(`${file}: ${[...new Set(unknown)].join(', ')}`);
    if (!named.includes('DEVELOPER'))
      offenders.push(`${file}: a Developer Edition's badge is not named`);
  }
  assert.deepEqual(offenders, [], `badges no org card shows:\n  ${offenders.join('\n  ')}`);
});

// ── onboarding that fails on the machine it is read on ────────────────────

/**
 * The first step of the walkthrough offered "OAuth (Web)" as the path for a
 * reader with no CLI. It is not one: the browser login is `sf org login web`,
 * so a reader without the CLI followed the step, clicked the alternative, and
 * got "Salesforce CLI (sf) not found on PATH" — on the one screen written to
 * get them started.
 */
test('anchor: the browser login refuses without the CLI, like the import does', () => {
  const handler = read(...EXT, 'src', 'bridge', 'handlers', 'OrgHandler.ts');
  // Every way in that runs the CLI refuses through one check, which says it is missing.
  assert.match(handler, /failConnect\(\s*msg,\s*SF_CLI_MISSING_MESSAGE/);
  const refusing = [
    'Importing orgs from the CLI needs it.',
    'OAuth web login runs through it.',
  ].filter((why) => handler.includes(`requireCli(msg, '${why}')`));
  assert.equal(
    refusing.length,
    2,
    'only one path refuses for want of the CLI now — if OAuth no longer needs it, the ' +
      'prerequisite below applies to the import alone and has to be rewritten',
  );
  assert.match(
    read('packages', 'shared', 'src', 'constants', 'defaults.ts'),
    /SF_CLI_MISSING_MESSAGE = 'Salesforce CLI \(sf\) not found on PATH\.'/,
    'the refusal both paths share no longer says the CLI is missing — re-read this anchor',
  );
});

test('the first walkthrough step states the Salesforce CLI prerequisite, in six languages', () => {
  const missing = [];
  const bodies = ['', '.nls.de', '.nls.es', '.nls.fr', '.nls.ja', '.nls.pt-br'].map((suffix) => [
    `walkthrough/connect-org${suffix}.md`,
    read(...EXT, 'walkthrough', `connect-org${suffix}.md`),
  ]);
  const step = (manifest().contributes?.walkthroughs ?? [])
    .flatMap((w) => w.steps ?? [])
    .find((s) => s.id === 'sandforge.connectOrg');
  assert.ok(step, 'the connect-org step is gone — re-read this gate');
  const descriptions = Object.entries(resolveNls(step.description)).map(([locale, text]) => [
    `walkthrough.step.connectOrg.description (${locale})`,
    text,
  ]);

  for (const [label, text] of [...bodies, ...descriptions]) {
    // The CLI names itself `sf`; PATH is where the reader has to have put it.
    if (!/\bsf\b/.test(text) || !/PATH/.test(text)) {
      missing.push(`${label}: does not say the sf CLI has to be on PATH`);
    }
  }
  for (const [label, text] of bodies) {
    if (!text.includes('https://developer.salesforce.com/tools/salesforcecli')) {
      missing.push(`${label}: no link to install the CLI`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    'both connection paths run the CLI, and these surfaces let a reader start without it:\n  ' +
      missing.join('\n  '),
  );
});

// ── a sourceMappingURL to a file the VSIX does not contain ────────────────

test('the bundle does not point at a source map the VSIX excludes', () => {
  const excludesMaps = /^\*\*\/\*\.map$/m.test(read(...EXT, '.vscodeignore'));
  assert.ok(
    excludesMaps,
    '.vscodeignore no longer excludes **/*.map — ship the maps and this constraint disappears',
  );
  const build = manifest().scripts.build;
  assert.doesNotMatch(
    build,
    /--sourcemap(?=\s|$)/,
    'a bare --sourcemap appends `//# sourceMappingURL=extension.js.map` to the bundle, and the ' +
      'map is not packaged: every load of the extension hunts for a file that is not there. Use ' +
      '--sourcemap=external (map on disk, no comment) or drop the flag.',
  );
});

// ── the listing never answered "why switch" ───────────────────────────────

const READMES = ['README.md', 'packages/extension/README.md'];

/** The block between the pitch and the quick start, in either README. */
function whySwitch(relPath) {
  const text = readFileSync(join(repoRoot, relPath), 'utf8');
  const start = text.search(/^## Why switch from SFDMU or Data Loader\?$/m);
  assert.notEqual(
    start,
    -1,
    `${relPath} buys the "sfdmu" and "data loader" keywords in package.json and never answers ` +
      'why a reader should switch',
  );
  const quickStart = text.indexOf('## Your first clone in 2 minutes');
  assert.ok(
    start < quickStart,
    `${relPath}: the answer must come before the quick start, where the scanner still is`,
  );
  return text.slice(start, quickStart);
}

test('both READMEs answer "why switch", with the same four claims', () => {
  const blocks = READMES.map((p) => [p, whySwitch(p)]);
  for (const [relPath, block] of blocks) {
    assert.match(block, /no config file/i, `${relPath}: the config-file claim is missing`);
    assert.match(block, /BFS|breadth-first/i, `${relPath}: say how discovery replaces the config`);
    assert.match(block, /remap/i, `${relPath}: ID remapping is the second half of that claim`);
    assert.match(block, /Production Guard/, `${relPath}: the default-on guardrail is missing`);
    assert.match(block, /export\.json/, `${relPath}: say the existing SFDMU config still works`);
  }
  assert.equal(
    blocks[0][1].trim(),
    blocks[1][1].trim(),
    'the Marketplace README and the GitHub README must make the same promise word for word',
  );
});

test('the CSV claim says optional, never absent', () => {
  // Seed advertises CSV import further down the same page; "no CSV" would
  // contradict the module table two screens below.
  for (const relPath of READMES) {
    const block = whySwitch(relPath);
    assert.match(
      block,
      /mandatory CSV round-trip|CSV round-trip.*optional/i,
      `${relPath}: qualify the CSV claim — the round-trip is optional, the import is not absent`,
    );
    assert.match(
      block,
      /CSV import is still there/i,
      `${relPath}: the same page advertises CSV import below (Seed); do not deny it here`,
    );
  }
});

test('the SFDMU FAQ answer keeps the search term and answers the question', () => {
  for (const relPath of READMES) {
    const faq = read(...relPath.split('/'))
      .split('\n')
      .find((line) => /SFDMU replacement/.test(line));
    assert.ok(
      faq,
      `${relPath}: the "SFDMU replacement" phrasing is what the searcher scans for — keep it`,
    );
    assert.match(
      faq,
      /\byes\b/i,
      `${relPath}: the answer described the Migration module instead of answering; take a position`,
    );
    assert.match(
      faq,
      /SFDMU keeps the edge|SFDMU (?:still )?(?:wins|is better)/i,
      `${relPath}: an answer that claims everything answers nothing — name what SFDMU still does better`,
    );
  }
});

// ── Restore shipped, the docs did not notice ──────────────────────────────

test('anchor: DataOps Restore is wired end to end', () => {
  const handler = read(...EXT, 'src', 'bridge', 'handlers', 'DataOpsHandler.ts');
  assert.match(handler, /fieldsToRestore\(crudFlsGuard/, 'a restore no longer splits its fields');
  const fields = read(...EXT, 'src', 'modules', 'dataops', 'restoreFields.ts');
  assert.match(
    fields,
    /partitionWritableFields\(/,
    'the field-by-field CRUD/FLS split is gone — restore may be refusing every object again, and ' +
      'the docs below would have to go back to "coming soon"',
  );
  const page = read('packages', 'webview', 'src', 'pages', 'DataOps', 'DataOpsPage.tsx');
  // `[^(]*` rather than `[^>]*`: the type argument is itself generic
  // (`Record<string, unknown>`), so stopping at the first `>` matches nothing.
  assert.match(
    page,
    /useBridgeMutation<[^(]*\(\s*'dataops:rollback'/,
    'the Restore tab sends nothing',
  );
  assert.match(page, /useBridgeQuery<[^(]*\(\s*'backup:list'/, 'the backup list is not loaded');
});

test('no surface still calls DataOps Restore unbuilt', () => {
  const surfaces = {
    'docs/modules/dataops.md': read('docs', 'modules', 'dataops.md'),
    ...Object.fromEntries(READMES.map((p) => [p, read(...p.split('/'))])),
  };
  // A line may legitimately name Restore next to a coming-soon caveat about
  // Compliance or Quality. What is banned is Restore *inside* the caveat, so
  // the check reads the parenthetical, not the whole line.
  const offenders = [];
  for (const [label, text] of Object.entries(surfaces)) {
    for (const line of text.split('\n')) {
      for (const [, inside] of line.matchAll(/\(([^)]*)\)/g)) {
        if (/\brestore/i.test(inside) && /coming soon|not (?:yet )?wired/i.test(inside)) {
          offenders.push(`${label}: (${inside.trim().slice(0, 120)})`);
        }
      }
      if (/only Backup and Anonymize are wired/i.test(line)) {
        offenders.push(`${label}: ${line.trim().slice(0, 140)}`);
      }
    }
  }
  // The Restore section of the module page is where the claim was loudest.
  const dataops = surfaces['docs/modules/dataops.md'];
  const restoreSection = dataops.slice(
    dataops.indexOf('### Restore'),
    dataops.indexOf('### Masking'),
  );
  assert.ok(restoreSection.length > 0, 'the Restore section is gone from docs/modules/dataops.md');
  if (/coming soon/i.test(restoreSection)) {
    offenders.push(
      'docs/modules/dataops.md: the ### Restore section still carries a coming-soon banner',
    );
  }
  assert.deepEqual(
    offenders,
    [],
    'Restore has worked since v1.18.0; these lines still sell it as unbuilt:\n  ' +
      offenders.join('\n  '),
  );
});

// ── DataOps: what the duplicate rules wrote, what goes along with a delete ─

/**
 * The module page said only a masking read what the duplicate rules wrote,
 * that every masking of an object with an active rule waited and read, and
 * said nothing of what goes along with an erasure but that it is counted.
 * A restore and an erasure in place now read it as a masking does, only once
 * the org saved a record a rule covers; what goes along with a delete runs
 * none of its delete automation (a task under its contact, contacts under
 * their account, on a scratch org), which the review and `sandforge-cleanup`
 * say, counted or not.
 */
test('anchor: a masking, a restore and an erasure in place watch the duplicate rules, and a cleanup says what goes along', () => {
  const handler = read(...EXT, 'src', 'bridge', 'handlers', 'DataOpsHandler.ts');
  assert.equal(
    (handler.match(/this\.duplicatesWatchOf\(/g) ?? []).length,
    2,
    'the masking and the restore no longer both watch what the duplicate rules write',
  );
  // A delete that writes over the texts of other records is watched for those.
  const erasure = read(...EXT, 'src', 'bridge', 'handlers', 'DataOpsComplianceHandler.ts');
  assert.match(
    erasure,
    /writtenOver = written\.filter\(\(w\) => mode === 'anonymize' \|\| w\.writesOver === true\)/,
    'an erasure in place no longer watches what the duplicate rules write',
  );
  assert.match(
    erasure,
    /writtenOver\.length > 0\s*\?\s*watchDuplicates\(/,
    'an erasure in place no longer watches what the duplicate rules write',
  );
  assert.match(
    read(...EXT, 'src', 'modules', 'dataops', 'maskingDuplicates.ts'),
    /if \(written\.size === 0\) return undefined;/,
    'a run that saved no covered record reads its duplicate rules again',
  );
  assert.match(
    read(...EXT, 'cli', 'sandforge-cleanup.ts'),
    /if \(found\.size > 0\) say\(alongLine\(args\.target\)\);/,
    'sandforge-cleanup no longer says what the target deletes along with the records',
  );
  assert.match(
    read('packages', 'webview', 'src', 'pages', 'DataOps', 'RemovalPlanView.tsx'),
    /t\('dataops\.removal\.alongAutomation'\)/,
    'the review of a delete no longer says that what goes along runs no delete automation',
  );
});

test('docs/modules/dataops.md says what the duplicate rules wrote for every run that writes over records, and what goes along with a delete', () => {
  const flat = read('docs', 'modules', 'dataops.md').replace(/\s+/g, ' ');
  for (const claim of [
    'Says, with its result, what the active duplicate rules of the objects it put back wrote',
    "the result says what the org's active duplicate rules wrote during it for the records it overwrote",
    'sends none of these requests and waits for nothing',
    'then how many requests that took, the clock included, and how long it waited (`requests`, `waitedMs`)',
    'What is deleted along runs none of its delete automation, and the review says so',
    'The same holds for what their review could not count.',
    'says that what the target deletes along with them is deleted too, uncounted, running none of its delete automation',
  ]) {
    assert.ok(flat.includes(claim), `docs/modules/dataops.md no longer says: ${claim}`);
  }
  for (const gone of [
    'a masking then says what they wrote during it',
    'a run that masked a record of such an object waits 5 seconds',
  ]) {
    assert.ok(!flat.includes(gone), `docs/modules/dataops.md still says: ${gone}`);
  }
});

// ── a Compare row that described a different module ───────────────────────

/**
 * Both READMEs sold Compare as a "permission matrix" and "drift detection".
 * The Permissions tab reads permission set and profile names, with no object
 * or field permission behind them, and the Drift tab reads five fields of the
 * Organization record when it is opened. The module page says so; the two
 * Compare rows of each README have to say the same.
 */
const COMPARE_OVERCLAIM = /permission matrix|drift detection/i;

test('anchor: Compare reads permission names and five Organization fields, nothing more', () => {
  const handler = read(...EXT, 'src', 'bridge', 'handlers', 'CompareHandler.ts');
  // Positive control: this is the file that runs the Organization query.
  assert.match(handler, /FROM Organization/, 'CompareHandler moved — re-point this anchor');
  assert.doesNotMatch(
    handler,
    /ObjectPermissions|FieldPermissions/,
    'Compare reads object or field permissions now — the READMEs may describe a matrix again',
  );
  const drift = /private async handleDrift\([\s\S]*?(?=\n {2}(?:private|public) |\n\}\n)/.exec(
    handler,
  );
  assert.ok(drift, 'handleDrift is gone — re-point this anchor');
  assert.deepEqual(
    drift[0].match(/\bFROM \w+/g),
    ['FROM Organization'],
    'the Drift tab reads more than the Organization record now — re-read the Compare rows',
  );
  assert.doesNotMatch(
    drift[0],
    /\.metadata\.|\.tooling\./,
    'the Drift tab reads metadata now — re-read the Compare rows',
  );
});

test('the Compare rows of both READMEs describe what Compare reads', () => {
  const offenders = [];
  // Named as the launcher names it since the modules are listed under its groups.
  const compare = catalogue().nav.compare;
  for (const relPath of READMES) {
    const rows = read(...relPath.split('/'))
      .split('\n')
      .filter((line) => line.startsWith(`| **${compare}**`) || line.startsWith(`| [${compare}]`));
    // Positive control: the feature table row. The module index row left the
    // README with 1.83.0; the feature row links the module guide itself.
    assert.equal(rows.length, 1, `${relPath}: expected one Compare row, found ${rows.length}`);
    for (const row of rows) {
      const hit = COMPARE_OVERCLAIM.exec(row);
      if (hit) offenders.push(`${relPath}: "${hit[0]}"`);
      if (!/five Organization settings/.test(row)) {
        offenders.push(
          `${relPath}: a Compare row does not say the drift is five Organization settings`,
        );
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'Compare shows which permission sets and profiles exist on each side and five Organization ' +
      'settings, and these rows promise more:\n  ' +
      offenders.join('\n  '),
  );
});

// ── a production org, and the first steps a buyer is told to take ─────────

/**
 * The body of one method of a class, from its signature to the next member or
 * the end of the class: enough for an anchor to say what the method does
 * before it returns, without parsing the file.
 */
function methodBody(source, name) {
  const body = new RegExp(
    `\\n {2}(?:private |public )?(?:async )?${name}\\([\\s\\S]*?(?=\\n {2}(?:private|public|async|/\\*\\*) |\\n\\}\\n)`,
  ).exec(source);
  return body?.[0];
}

test('anchor: Forge refuses a production target before it runs or rehearses', () => {
  const handler = read(...EXT, 'src', 'bridge', 'handlers', 'ForgeHandler.ts');
  for (const name of ['handleExecute', 'handleRehearseRequest']) {
    const body = methodBody(handler, name);
    assert.ok(body, `${name} is gone from ForgeHandler — re-point this anchor`);
    assert.match(
      body,
      /if \(orgTier === 'production'\) \{[\s\S]{0,400}?'PRODUCTION_TARGET'/,
      `${name} no longer refuses a production target outright — the READMEs and the guide say ` +
        'Forge does, and may have to say it asks again',
    );
  }
});

/**
 * Where a buyer is told what Production Guard does: both READMEs, the guide
 * they link first, and the FAQ's "Does SandForge modify production data?".
 * "Double confirmation" was sold there since the first release; a Forge run
 * now refuses a production target, and every other module's write to one is
 * one modal, which no setting turns off. The FAQ answer was rewritten by hand
 * once already, outside any gate, so it is held to the same claim.
 */
const PRODUCTION_SURFACES = () => [
  ['README.md', read('README.md')],
  ['packages/extension/README.md', read(...EXT, 'README.md')],
  ['docs/getting-started.md', read('docs', 'getting-started.md')],
  ['docs/faq.md', read('docs', 'faq.md')],
];

test('the READMEs, the guide and the FAQ say Forge refuses a production org, and promise no double confirmation', () => {
  const offenders = [];
  for (const [label, text] of PRODUCTION_SURFACES()) {
    if (/double confirmation/i.test(text)) {
      offenders.push(`${label}: promises a double confirmation before a production write`);
    }
    if (!/Forge refuses (?:a |to write to a )Production org/i.test(text)) {
      offenders.push(`${label}: does not say that Forge refuses a production org`);
    }
  }
  for (const relPath of READMES) {
    if (!/Forge refuses a production org as a target/i.test(whySwitch(relPath))) {
      offenders.push(`${relPath}: the "why switch" guardrail does not say what Forge does`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'Forge refuses a production target; the other modules ask once, before a write:\n  ' +
      offenders.join('\n  '),
  );
});

test('anchor: Checkpoints refuses a production org even to take or preview, a Frozen load refuses one, and the other writers ask before every write', () => {
  const checkpoint = [...EXT, 'src', 'modules', 'checkpoint'];
  const guard = read(...checkpoint, 'checkpointGuard.ts');
  assert.match(guard, /So nothing lifts this refusal/, 'the checkpoint guard can be lifted now');
  assert.match(guard, /'PRODUCTION',/, 'the checkpoint guard no longer refuses a production org');
  for (const file of ['takeCheckpoint.ts', 'previewCheckpoint.ts']) {
    assert.match(
      read(...checkpoint, file),
      /await guardCheckpoint\(/,
      `${file} no longer asks the guard: a take or a preview, which only read, reach production`,
    );
  }
  assert.match(
    read(...EXT, 'src', 'modules', 'frozendataset', 'LoadGuards.ts'),
    /if \(input\.orgTier !== 'development' && input\.orgTier !== 'scratch'\) \{\s*throw new LoadGuardError\(\s*'non-sandbox',/,
    'a Frozen load no longer refuses a production org — the READMEs say it does',
  );
  const productionGuard = read(...EXT, 'src', 'core', 'precheck', 'ProductionGuard.ts');
  const production = productionGuard.slice(productionGuard.indexOf('private checkProduction('));
  assert.match(
    production.slice(0, production.indexOf('private checkStaging(')),
    /if \(isDestructive && !isOverridden\) \{\s*\/\/[^\n]*\n[\s\S]*?allowed: false,[\s\S]*?allowed: true,\s*requiresConfirmation: true,/,
    'Production Guard no longer blocks a delete and asks before every other write on production',
  );
});

test('both READMEs say which modules refuse a production org, Checkpoints even to read, and which ask before writing to one', () => {
  const offenders = [];
  for (const relPath of READMES) {
    const text = read(...relPath.split('/'));
    const guardrail = whySwitch(relPath);
    for (const words of [
      'Forge refuses a production org as a target, and so do a Frozen Dataset load and ' +
        'Checkpoints, which does not even take a checkpoint of one',
      'Seed, Sync, Autopilot and DataOps ask you before every write to one',
    ]) {
      if (!guardrail.includes(words)) offenders.push(`${relPath}: the guardrail lacks "${words}"`);
    }
    if (/the other modules ask you to confirm any write/.test(guardrail)) {
      offenders.push(`${relPath}: the guardrail has every module but Forge write after a question`);
    }
    const answer = text
      .split('\n')
      .find((line) => line.includes('**Can I point it at production?**'));
    if (!answer) {
      offenders.push(`${relPath}: the production question is gone from the FAQ`);
      continue;
    }
    if (/\?\*\* Reads, yes\./.test(answer)) {
      offenders.push(
        `${relPath}: "Reads, yes" — Checkpoints refuses a production org even to read it`,
      );
    }
    for (const words of [
      'except with Checkpoints: it refuses a production org outright, even to take a checkpoint or preview a rewind',
      'Forge and a Frozen Dataset load never write to one',
      'The writes of Seed, Sync, Autopilot and DataOps go through the Production Guard',
    ]) {
      if (!answer.includes(words)) offenders.push(`${relPath}: the answer lacks "${words}"`);
    }
  }
  const faq = read('docs', 'faq.md');
  if (!faq.includes('for a run and for a rehearsal alike, and so does a Frozen Dataset load.')) {
    offenders.push(
      'docs/faq.md: the production answer leaves the Frozen load among those that ask',
    );
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('anchor: Forge refuses, as a production org, an org of a kind the registry does not know', () => {
  const kinds = read('packages', 'shared', 'src', 'utils', 'org-kind.ts');
  assert.match(
    kinds,
    /function tierOfType\(orgType: string\): GuardTier \{\s*return Object\.prototype\.hasOwnProperty\.call\(GUARD_TIERS, orgType\)\s*\? GUARD_TIERS\[orgType\]\s*: 'production';/,
    'an org of a type the registry does not list is no longer a production org',
  );
  assert.match(
    read(...EXT, 'src', 'bridge', 'handlers', 'ForgeHandler.ts'),
    /const orgTier = guardTierOf\(targetOrg\);[\s\S]{0,600}?if \(orgTier === 'production'\) \{/,
    'Forge no longer refuses the tier the registry gives an org it does not know',
  );
  for (const relPath of READMES) {
    const step = firstSteps(relPath)
      .split('\n')
      .find((line) => line.startsWith('1. '));
    assert.ok(
      step?.includes(
        'it refuses a production org, and any org whose kind SandForge does not know.',
      ),
      `${relPath}: step 1 does not say which orgs Forge refuses in words that cannot be read backwards`,
    );
  }
});

test('the FAQ says a sandbox marked Staging is a staging org, which Production Guard asks about before every delete', () => {
  // Anchor: the mark is read of a sandbox alone, the staging tier asks before
  // a delete, a deployment and a write past 10,000 records, the dialog offers
  // the mark, and Frozen's entry guard refuses any tier but a development one.
  const kinds = read('packages', 'shared', 'src', 'utils', 'org-kind.ts');
  assert.match(
    kinds,
    /return org\?\.staging === true && orgType === 'Sandbox'\s*\? 'staging'/,
    'the Staging mark no longer makes a sandbox a staging org',
  );
  const guard = read(...EXT, 'src', 'core', 'precheck', 'ProductionGuard.ts');
  assert.match(
    guard,
    /private checkStaging\(request: OperationRequest\): SafetyCheckResult \{[\s\S]*?const requiresConfirmation =\s*isDestructive \|\|\s*isDeploy \|\|\s*countForThreshold\(request\.recordCount\) > STAGING_CONFIRMATION_THRESHOLD;/,
    'the staging tier no longer asks before a delete, a deployment and a large write',
  );
  assert.match(guard, /const STAGING_CONFIRMATION_THRESHOLD = 10_000;/);
  assert.match(
    read('packages', 'webview', 'src', 'pages', 'OrgManager', 'OrgEditDialog.tsx'),
    /data-testid="edit-staging-input"/,
    'the edit dialog no longer offers the Staging mark',
  );
  assert.match(
    read(...EXT, 'src', 'modules', 'frozendataset', 'LoadGuards.ts'),
    /if \(input\.orgTier !== 'development' && input\.orgTier !== 'scratch'\) \{/,
    "Frozen's entry guard no longer refuses a staging org",
  );

  const faq = read('docs', 'faq.md');
  assert.ok(
    faq.includes(
      'A sandbox you mark **Staging** in its **Edit** dialog on the Organizations page — a full ' +
        'copy or a UAT sandbox holding real data, which nothing Salesforce says tells apart — is a ' +
        'staging org: Production Guard asks before every delete there, every metadata deployment ' +
        'and every write of more than 10,000 records, its badge says STAGING, and a Frozen Dataset ' +
        'load refuses it, as it refuses any org but a development one.',
    ),
    'docs/faq.md: the Production Guard answer does not say what a sandbox marked Staging is',
  );
  assert.ok(!faq.includes('it knows two kinds of org'), 'docs/faq.md: it knows three kinds now');
});

/** The steps of "First steps, safely", in the order both READMEs give them. */
const FIRST_STEPS = [
  /Developer sandbox or a scratch org/,
  /Simulate first/,
  /Automation and Gaps rows/,
  /Emails and phone numbers are neutralized by default/,
  /Rehearse when the target has validation rules or triggers/,
  /Delete a run from Results/,
];

/** A README's "First steps, safely", its image links reduced to their file names. */
function firstSteps(relPath) {
  const text = read(...relPath.split('/'));
  const start = text.indexOf('## First steps, safely');
  assert.notEqual(start, -1, `${relPath} has no "## First steps, safely" section`);
  const quickStart = text.indexOf('## Your first clone in 2 minutes');
  const modules = text.indexOf('## Modules');
  assert.ok(
    quickStart < start && start < modules,
    `${relPath}: the first steps go after the quick start and before the module table`,
  );
  const section = text.slice(start, text.indexOf('\n## ', start + 1));
  return section.replace(/\]\([^)]*\/([^/)]+\.png)\)/g, ']($1)');
}

test('both READMEs give the same first steps, in the same order', () => {
  const [root, marketplace] = READMES.map(firstSteps);
  assert.equal(
    root.trim(),
    marketplace.trim(),
    'the Marketplace README and the GitHub README must give the same first steps word for word',
  );
  const items = root.split('\n').filter((line) => /^\d+\. /.test(line));
  assert.equal(items.length, FIRST_STEPS.length, 'one numbered item per step');
  FIRST_STEPS.forEach((step, i) => {
    assert.match(items[i], step, `step ${i + 1} is out of place or gone`);
  });
});

test('anchor: what the first steps say of Forge is what its code does', () => {
  const steps = firstSteps('README.md');

  // Emails and phone numbers: kept as they are only when asked, neutralized otherwise.
  // A form come back to opens on what was asked; a new one opens on false.
  const form = read('packages', 'webview', 'src', 'pages', 'Forge', 'useForgeForm.ts');
  assert.match(
    form,
    /const \[keepContactPoints, setKeepContactPoints\] = useState\(opened\?\.keepContactPoints \?\? false\)/,
    'the form keeps emails and phone numbers as they are by default now — step 4 is false',
  );
  // The executor hands its own configuration to what draws them.
  assert.match(
    read(...EXT, 'src', 'modules', 'forge', 'ForgeExecutor.ts'),
    /\{ anonymizer, contactPoints \} = madeUpWith\(this\.deps, config, store\)/,
    'a run draws its contact points another way — re-read step 4',
  );
  assert.match(
    read(...EXT, 'src', 'modules', 'forge', 'ForgeAnonymizer.ts'),
    /const contactPoints = new ContactPointNeutralizer\([^;]*;[^;]*\bcontactPoints: keepContactPoints \? null : contactPoints,/,
    'a run no longer neutralizes contact points unless told to keep them — step 4 is false',
  );
  // The fictional range runs out: past its last number a phone field goes in
  // empty, which "every phone number as a fictional one" alone did not say.
  const neutralizer = read(
    ...EXT,
    'src',
    'modules',
    'forge',
    'stages',
    'ContactPointNeutralizer.ts',
  );
  const range = /const FICTIONAL_NUMBERS = ([\d_]+);/.exec(neutralizer);
  assert.ok(range, 'FICTIONAL_NUMBERS is gone — re-read step 4');
  const numbers = Number(range[1].replaceAll('_', '')).toLocaleString('en-US');
  assert.match(
    steps,
    new RegExp(`past ${numbers} distinct numbers in one run, a phone field is left empty`),
    `past ${numbers} numbers a run leaves a phone field empty — step 4 says every one is fictional`,
  );

  // The rehearsal's sample: every row up to the figure the step gives.
  const sample = read(...EXT, 'src', 'modules', 'forge', 'rehearsal', 'rehearsalSample.ts');
  const everyRow = /export const EVERY_ROW_UP_TO = (\d+);/.exec(sample);
  assert.ok(everyRow, 'EVERY_ROW_UP_TO is gone — re-read step 5');
  assert.match(
    steps,
    new RegExp(`every row when the run creates ${everyRow[1]} or fewer`),
    `a rehearsal sends every row up to ${everyRow[1]} — step 5 says another figure`,
  );

  // What a rollback does not take back, as the rehearsal's confirmation names it.
  const composition = read(...EXT, 'src', 'composition', 'backgroundComposition.ts');
  assert.match(
    composition,
    /Not rolled back: platform events published immediately, and callouts already made\./,
    "the rehearsal's confirmation no longer names what a rollback leaves — step 5 says it does",
  );
  assert.match(
    steps,
    /platform events published immediately and callouts already made/,
    'step 5 no longer names what a rollback leaves, which the confirmation does',
  );
});

// ── what the two READMEs disagreed on, settled against the code ───────────

/**
 * The GitHub README and the Marketplace README were kept by hand and drifted:
 * the first step of the quick start sent one reader to a tree view removed in
 * v1.9.0, the Migration row undersold what it imports, and the listing alone
 * said startup refreshes expired sessions while its FAQ answered "No" to
 * "Does my data leave my machine?". The Marketplace README is generated from
 * the root one now; these hold what both say to the code that makes it true.
 */
test('anchor: the first step names the controls the launcher and the Organizations page show', () => {
  const en = readJson('packages', 'webview', 'src', 'i18n', 'locales', 'en.json');
  const panel = read('packages', 'webview', 'src', 'SidePanel.tsx');
  assert.match(
    panel,
    /navigate\('orgs'\);\s*\}\}\s*data-testid="sidepanel-org-new"/,
    "the org dropdown's last entry no longer opens the Organizations page — re-read step 1",
  );
  assert.match(panel, /t\('sidePanel\.newOrg'/, 'the entry no longer shows sidePanel.newOrg');
  const page = read('packages', 'webview', 'src', 'pages', 'OrgManager', 'OrgManagerPage.tsx');
  assert.match(
    page,
    /method: 'sfdx_import',[\s\S]{0,80}?labelKey: 'auth\.sfdxImport'/,
    'the Organizations page no longer offers the SF CLI import under auth.sfdxImport',
  );
  for (const relPath of READMES) {
    const step = read(...relPath.split('/'))
      .split('\n')
      .find((line) => line.startsWith('1. **Connect your orgs**'));
    assert.ok(step, `${relPath}: the quick start no longer opens with "Connect your orgs"`);
    for (const label of [en.sidePanel.newOrg, en.auth.sfdxImport]) {
      assert.ok(
        step.includes(`**${label}**`),
        `${relPath}: step 1 does not name "${label}" as the UI shows it`,
      );
    }
  }
});

test('anchor: Migration imports an SFDMU export.json alone, run from Sync, as both READMEs say', () => {
  // It also took a "CSV or JSON file": it read the column names, dropped the
  // rows and named the object after the file. Seed's CSV Upload loads rows.
  const handler = read(...EXT, 'src', 'bridge', 'handlers', 'MigrationHandler.ts');
  assert.match(
    handler,
    /const SFDMU_IMPORT_EXTENSIONS = new Set\(\['\.json'\]\);/,
    'the SFDMU import takes other files now — re-read the Migration rows',
  );
  assert.doesNotMatch(
    handler,
    /'migration:import'|UNIVERSAL_IMPORT_EXTENSIONS/,
    'a CSV or JSON data file is imported again — re-read the Migration rows',
  );
  for (const relPath of READMES) {
    const lines = read(...relPath.split('/')).split('\n');
    // The feature table row; the module index row left the README with 1.83.0.
    // Named SFDMU Import since 1.83.0, its page the module once called Migration.
    const rows = [lines.find((line) => line.startsWith('| **SFDMU Import**'))];
    for (const row of rows) {
      assert.ok(row, `${relPath}: the SFDMU Import row is gone`);
      assert.match(row, /SFDMU `?export\.json`?/, `${relPath}: a Migration row no longer names it`);
      assert.doesNotMatch(
        row,
        /CSV|JSON file/,
        `${relPath}: a Migration row promises a CSV or JSON data file it no longer imports`,
      );
      assert.match(row, /run from Sync/, `${relPath}: say Sync runs what Migration saves`);
    }
  }
});

test('anchor: the first SandForge view of a window refreshes expired org sessions through the sf CLI, as both READMEs say', () => {
  // The sweep runs once per window, with the first SandForge view rather than
  // at activation: the start of a SandForge session, not of every VS Code
  // window. "At startup", which the rows and the setting said, is a VS Code
  // window opening, which no longer validates anything.
  assert.match(
    read(...EXT, 'src', 'extension.ts'),
    /if \(services\.getSandforgeSetting\('orgs\.validateOnStartup', true\)\) \{\s*eventBroker\.onFirstWebview\(\(\) => \{\s*void validateOrgsOnStartup\(/,
    'the window no longer validates the registered orgs — the Organizations rows promise it',
  );
  assert.match(
    read(...EXT, 'src', 'core', 'connection', 'startupValidation.ts'),
    /getJsforceConnection\(org\.id, orgRegistry, orgManager, \{ unasked: true \}\)/,
    'the startup sweep no longer goes through the connection path that refreshes a token',
  );
  const helper = read(...EXT, 'src', 'core', 'connection', 'ConnectionHelper.ts');
  assert.match(helper, /await refreshTokenViaCli\(org\.username\)/, 'no refresh through the CLI');
  assert.match(helper, /sf org auth show-access-token/, 'the refresh no longer asks the CLI');
  for (const relPath of READMES) {
    // Organizations is no module of the launcher's groups but a page at its
    // foot: the line under the modules says it, no longer a row of theirs.
    const row = read(...relPath.split('/'))
      .split('\n')
      .find((line) => line.startsWith(`**${catalogue().nav.orgs}**, at the foot of the launcher`));
    assert.ok(row, `${relPath}: the Organizations line under the modules is gone`);
    assert.match(
      row,
      /when SandForge first opens a view in a window, expired sessions are refreshed through the sf CLI/,
      `${relPath}: the Organizations row no longer says when the sessions are refreshed`,
    );
    // The Settings table lives in docs/configuration.md since 1.83.0.
    const setting = read('docs', 'configuration.md')
      .split('\n')
      .find((line) => line.startsWith('| `sandforge.orgs.validateOnStartup`'));
    assert.ok(setting, 'docs/configuration.md: the validateOnStartup row is gone');
    assert.doesNotMatch(
      `${row}\n${setting}`,
      /at startup/i,
      `${relPath}: a window opening validates nothing; the first SandForge view does`,
    );
  }
  // The setting said "at startup" in the six languages the Settings editor shows.
  const AT_STARTUP = {
    en: /at startup/i,
    fr: /au démarrage/i,
    de: /beim Start/i,
    es: /al iniciar/i,
    ja: /起動時/,
    'pt-br': /na inicialização/i,
  };
  const described = resolveNls('%config.orgs.validateOnStartup.description%');
  assert.match(described.en, /when SandForge first opens a view in a window/);
  for (const [locale, text] of Object.entries(described)) {
    assert.ok(AT_STARTUP[locale], `${locale}: no rule written for this locale`);
    assert.doesNotMatch(text, AT_STARTUP[locale], `${locale}: the setting still says at startup`);
  }
});

test('both READMEs answer "does my data leave my machine?" with what the AI Assistant sends', () => {
  // "No" was the answer while a failed run's error message went to the model
  // as soon as AI was on; the answer has to name that and the switch.
  for (const relPath of READMES) {
    const answer = read(...relPath.split('/'))
      .split('\n')
      .find((line) => /Does my data leave my machine\?/.test(line));
    assert.ok(answer, `${relPath}: the privacy question is gone from the FAQ`);
    assert.doesNotMatch(
      answer,
      /\?\*\*\s*No\b/,
      `${relPath}: "No" — once AI is on, a failed run's error message goes to Anthropic`,
    );
    assert.match(answer, /Anthropic/, `${relPath}: the answer does not say where data goes`);
    assert.match(
      answer,
      /failed run's error message/,
      `${relPath}: the answer leaves out what is sent with nobody asking`,
    );
    assert.ok(
      answer.includes('sandforge.ai.errorResolution'),
      `${relPath}: the answer does not name the setting that stops the sending`,
    );
    // "Beyond the orgs you connect, only to Anthropic" read as: data goes to
    // Anthropic whatever the AI Assistant's switch says.
    assert.match(
      answer,
      /\?\*\* Only to the orgs you connect, until you turn the AI Assistant on \(it is off by default\)/,
      `${relPath}: the answer does not lead with the orgs, Anthropic only once the assistant is on`,
    );
  }
  assert.equal(
    manifest().contributes.configuration.properties['sandforge.ai.enabled'].default,
    false,
    'the AI Assistant is on by default now — the answer says it is off',
  );
});

// ── the listing opens on the empty org filled ─────────────────────────────

/**
 * The listing opened on Forge's clone, which needs two orgs, while the product
 * is the answer to one empty org; then came a module table whose DataOps row
 * ran to 68 words, and four paragraphs of 100 to 177 words between a reader
 * and the three things SandForge does. The page opens on the video now, which
 * starts by filling an empty org, says the three gestures in three lines, lists
 * the modules as the launcher groups them, and holds every paragraph to what is
 * read. Neither GitHub nor the Marketplace plays the video in a README: a still
 * with a play mark links the page of the site that does.
 */

/** The most words a paragraph or a list item of a README may hold, tables left out. */
const LONGEST_README_PARAGRAPH = 80;

/** The most words a module's row may give it, its guide link included. */
const LONGEST_MODULE_ROW = 20;

/**
 * The words a reader reads: link targets left out, and the tokens with no
 * letter or digit, a dash or an arrow. `docs/getting-started.test.ts`
 * counts the guide's the same way.
 */
const wordsOf = (text) =>
  text
    .replace(/\]\([^)]*\)/g, ']')
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));

/**
 * The paragraphs and the list items of a page, each a block a reader takes
 * in one go: headings, pictures, badges, HTML, rules, tables and code blocks
 * left out. A line that is only a picture, a badge, a tag, a heading or a
 * rule goes before the page is cut into blocks, and leaves an empty line: a
 * paragraph set right under one is still read.
 */
function paragraphsOf(page) {
  const blocks = page
    .replace(/^```[\s\S]*?^```/gm, '')
    .replace(
      /^[ \t]*(?:!\[[^\]]*\]\([^)]*\)|\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)|<[^>]*>|#{1,6} .*|---)[ \t]*$/gm,
      '',
    )
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block !== '' && !block.startsWith('|'));
  return blocks.flatMap((block) =>
    /^(?:[-*]|\d+\.) /.test(block)
      ? block.split(/\n(?=(?:[-*]|\d+\.) )/).map((item) => item.replace(/^(?:[-*]|\d+\.) /, ''))
      : [block],
  );
}

/** A `## ` or `### ` section of a page, its heading included, up to the next of its level or above. */
function sectionOf(markdown, heading) {
  const start = markdown.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `no section ${heading}: re-point this gate`);
  const level = heading.split(' ')[0].length;
  const rest = markdown.slice(start + heading.length + 2);
  const next = rest.search(new RegExp(`^#{1,${level}} `, 'm'));
  return `${heading}\n${next === -1 ? rest : rest.slice(0, next)}`;
}

/** The pictures of a page past its badges, in its order: what it shows, not its build status. */
function picturesOf(page) {
  const from = Math.max(page.indexOf('<!-- badges:end -->'), 0);
  return [...page.slice(from).matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)].map((m) => ({
    alt: m[1],
    url: m[2],
    at: from + m.index,
  }));
}

/** Every label of the English catalogue: what a screen can show. */
function screenLabels() {
  const labels = new Set();
  const walk = (node) => {
    for (const value of Object.values(node)) {
      if (typeof value === 'string') labels.add(value);
      else if (value && typeof value === 'object') walk(value);
    }
  };
  walk(catalogue());
  return labels;
}

/** A dotted key of the English catalogue, which must exist. */
function labelOf(key) {
  const value = key.split('.').reduce((node, part) => node?.[part], catalogue());
  assert.equal(typeof value, 'string', `en.json has no ${key} — re-point this gate`);
  return value;
}

/**
 * The launcher's groups in their order, each with the modules it lists, as
 * the screens name them: read from `NAV_GROUPS`, whose rows keep the literal
 * shape `id: '…', labelKey: '…'` for the guides' tests to read.
 */
function launcherGroups() {
  const source = read('packages', 'webview', 'src', 'navigation', 'navGroups.tsx');
  const starts = [
    ...source.matchAll(/\bid: '(\w+)',\s*labelKey: '(sidePanel\.group\.\w+)',\s*items: \[/g),
  ];
  assert.ok(
    starts.length > 0,
    'no group of NAV_GROUPS found in navGroups.tsx — re-point this gate',
  );
  const end = source.indexOf('export const MODULE_ITEMS');
  assert.notEqual(end, -1, 'MODULE_ITEMS moved in navGroups.tsx — re-point this gate');
  return starts.map((start, i) => {
    const body = source.slice(start.index + start[0].length, starts[i + 1]?.index ?? end);
    const modules = [...body.matchAll(/\bid: '[\w-]+',\s*labelKey: '(nav\.[\w-]+)',/g)].map((m) =>
      labelOf(m[1]),
    );
    return { label: labelOf(start[2]), modules };
  });
}

/** The template Seed's gallery shows as CRM Starter, by the name its card gives it. */
function crmStarter() {
  const templates = read('packages', 'shared', 'src', 'constants', 'seed-templates.ts');
  const name = /id: 'prebuilt-crm-starter',\s*name: '([^']+)'/.exec(templates)?.[1];
  assert.ok(name, 'the CRM Starter template is gone from seed-templates.ts — re-point this gate');
  return labelOf(name);
}

/** The page of the site that plays the video, with its captions and its transcript. */
const VIDEO_PAGE = 'https://sandforge.fr/en/video/';

test('both READMEs open on the video, and show the seed and the clone in their own sections', () => {
  const generator = read('packages', 'webview', 'e2e', 'screenshots.spec.ts');
  const flow = generator.slice(generator.indexOf("test('seed-flow',"));
  // Positive control: the animation is one the screenshot generator draws,
  // through the screens its text names, and not a picture made by hand.
  assert.ok(flow.includes("path.resolve(SCREENSHOT_DIR, 'seed-flow.gif')"), 'no seed-flow test');
  assert.match(
    flow,
    /encodeGif\(\[\{ \.\.\.results, delayMs: FLOW_FIRST_MS \}, \.\.\.frames\]\)/,
    'the flow opens on another screen than the org filled: it opened on "No organizations connected"',
  );
  for (const screen of [
    'sidepanel-first-org',
    'cli-org-picker',
    'sidepanel-seed-hero',
    'quick-seed-confirm',
    'btn-quick-seed-start',
    'quick-seed-results',
    'seed-removal',
  ]) {
    assert.ok(
      flow.includes(`'${screen}'`) || flow.includes(`"${screen}"`),
      `the flow skips ${screen}`,
    );
  }
  const said = [
    labelOf('sidePanel.firstOrg.title'),
    labelOf('sidePanel.firstOrg.import'),
    labelOf('sidePanel.fillOrgAction'),
    crmStarter(),
    labelOf('seed.quickSeed.startSeeding'),
    labelOf('runRemoval.sync.title'),
  ];
  for (const relPath of READMES) {
    const text = read(...relPath.split('/'));
    const [first] = picturesOf(text);
    assert.ok(first, `${relPath} shows no picture`);
    assert.match(
      first.url,
      /(?:^|\/)assets\/demo-video\.png$/,
      `${relPath}: the first picture is ${first.url}, not the video's still`,
    );
    assert.ok(first.at < text.indexOf('\n## '), `${relPath}: the video comes after a section`);
    assert.match(first.alt, /^Video, under two minutes: /, `${relPath}: the still names no video`);
    assert.ok(
      text.startsWith(`](${VIDEO_PAGE})`, text.indexOf(first.url, first.at) + first.url.length + 1),
      `${relPath}: the still does not link ${VIDEO_PAGE}`,
    );
    const [seed] = picturesOf(sectionOf(text, '## One empty org? Fill it in a minute'));
    assert.match(
      seed?.url ?? 'no picture',
      /(?:^|\/)assets\/screenshots\/seed-flow\.gif$/,
      `${relPath}: the seed's section does not open on its animation`,
    );
    for (const label of said) {
      assert.ok(
        seed.alt.includes(label),
        `${relPath}: the Seed flow's text does not say "${label}"`,
      );
    }
    const clone = sectionOf(text, '## Your first clone in 2 minutes');
    assert.match(
      clone,
      /!\[[^\]]+\]\([^)\s]*assets\/screenshots\/forge-flow\.gif\)/,
      `${relPath}: the clone's animation is not in the section of the clone`,
    );
    // The still of Forge's first screen, which the generator draws too, stays
    // under the steps, where the listing showed it before the animation came.
    const still = clone.search(/!\[[^\]]+\]\([^)\s]*assets\/screenshots\/forge\.png\)/);
    const lastStep = [...clone.matchAll(/^\d+\. /gm)].at(-1)?.index ?? -1;
    assert.ok(
      lastStep !== -1 && still > lastStep,
      `${relPath}: forge.png is not under the steps of the clone`,
    );
  }
});

test("under the pitch, three lines say the three gestures, by the launcher's first three groups", () => {
  const groups = launcherGroups().slice(0, 3);
  const labels = screenLabels();
  // Positive control: filling an org first, copying second, protecting third.
  assert.deepEqual(
    groups.map((group) => group.label),
    [
      labelOf('sidePanel.group.fill'),
      labelOf('sidePanel.group.copy'),
      labelOf('sidePanel.group.protect'),
    ],
  );
  for (const relPath of READMES) {
    const text = read(...relPath.split('/'));
    const pitch = text.indexOf('**Forge your Salesforce sandboxes.**');
    assert.notEqual(pitch, -1, `${relPath}: the pitch is gone — re-point this gate`);
    const lines = text
      .slice(pitch, text.indexOf('\n## ', pitch))
      .split('\n')
      .filter((line) => line.startsWith('- '));
    assert.deepEqual(
      lines.map((line) => /^- \*\*([^*]+)\*\*: /.exec(line)?.[1]),
      groups.map((group) => group.label),
      `${relPath}: the lines under the pitch are not the launcher's fill, copy and protect`,
    );
    const [fill, copy, protect] = lines;
    assert.match(fill, /one empty org/, `${relPath}: filling takes one org`);
    assert.match(copy, /with two/, `${relPath}: copying takes two orgs`);
    assert.match(
      protect,
      /checkpoint/,
      `${relPath}: protecting is a checkpoint, and a rewind to it`,
    );
    // Every label they name in bold is one a screen shows.
    for (const [, bold] of lines.join('\n').matchAll(/\*\*([^*]+)\*\*/g)) {
      assert.ok(labels.has(bold), `${relPath}: **${bold}** is no label of the screens`);
    }
  }
});

test('no paragraph or list item of either README runs past 80 words, tables left out', () => {
  for (const relPath of READMES) {
    const paragraphs = paragraphsOf(read(...relPath.split('/')));
    // Positive control: the walk reads the list items one by one, and the
    // paragraphs a section holds.
    assert.ok(paragraphs.some((p) => p.startsWith('**Can I point it at production?**')));
    assert.ok(paragraphs.some((p) => p.startsWith('**In the editor**')));
    const long = paragraphs
      .map((p) => ({ words: wordsOf(p).length, opens: p.slice(0, 60) }))
      .filter(({ words }) => words > LONGEST_README_PARAGRAPH);
    assert.deepEqual(long, [], `${relPath}: a paragraph that long is not read on a listing`);
  }
});

// ── the first screen of the GitHub page ───────────────────────────────────

/** The extension's Marketplace page, where a reader installs it. */
const LISTING = 'https://marketplace.visualstudio.com/items?itemName=StephaneBerthoz.sandforge';

/**
 * How far into the GitHub README the listing may first be linked. A reader
 * convinced by the first paragraph had nothing to click: the only Marketplace
 * link of the page was Red Hat's YAML extension, and the install came after
 * fourteen modules, an FAQ and the documentation table.
 */
const LISTING_WITHIN_WORDS = 150;

/**
 * The most words the GitHub README may hold, as `wordsOf` counts them: the
 * length the README was cut to when it became a landing page (2,661 by this
 * count at the time), which features had grown back past 2,800. A sentence
 * added takes one out elsewhere, or goes to the guide its section links.
 */
const README_WORDS = 2650;

test('the GitHub page links the listing and the install command in its first 150 words', () => {
  const text = read('README.md');
  // The link by its words: the version badge above it links the listing too,
  // and nobody clicks a badge to install.
  for (const said of [
    `**[Install from the VS Code Marketplace](${LISTING})**`,
    '`code --install-extension StephaneBerthoz.sandforge`',
  ]) {
    const at = text.indexOf(said);
    assert.notEqual(at, -1, `the README does not hold ${said}`);
    const words = wordsOf(text.slice(0, at)).length;
    assert.ok(words <= LISTING_WITHIN_WORDS, `${said} comes after ${words} words`);
  }
  // The listing shows its own Install button, and so does the editor's page.
  const listing = read(...EXT, 'README.md');
  assert.ok(!listing.includes('code --install-extension'), 'the install command is on the listing');
});

/** The oldest Node.js the `sandforge` npm package runs on, as a page writes it. */
const nodeNeeded = () => {
  const floor = /export const NODE_FLOOR = '(\d+\.\d+)\.\d+';/.exec(
    read('scripts', 'npm-package.mjs'),
  );
  assert.ok(floor, 'NODE_FLOOR moved: re-point this gate');
  return `Node.js ${floor[1]} or later`;
};

test('the GitHub page offers a dry run of the first template before its first picture, as the seed script reads it', () => {
  const text = read('README.md');
  const trial =
    /\n```bash\nnpx sandforge seed --target <alias> --template ([\w-]+) --dry-run\n```\n/.exec(
      text,
    );
  assert.ok(trial, 'the README offers no dry run to try before installing');
  const [first] = picturesOf(text);
  assert.ok(trial.index < first.at, 'the line to try comes after the animation');
  assert.ok(trial.index < text.indexOf('\n## '), 'the line to try comes after a section');
  // What it says of itself, and what it needs.
  const before = text.slice(0, trial.index).trimEnd();
  const said = before.slice(before.lastIndexOf('\n\n'));
  assert.match(said, /writes nothing/, 'the line to try does not say it writes nothing');
  assert.match(said, /Salesforce CLI/, 'the line to try does not say it needs the Salesforce CLI');
  assert.ok(said.includes(nodeNeeded()), 'the line to try does not say it needs Node.js for npx');
  // The template is the one the quick start names, and every flag is one the
  // seed script's help gives.
  const templates = read('packages', 'shared', 'src', 'constants', 'seed-templates.ts');
  assert.ok(templates.includes(`id: '${trial[1]}',`), `${trial[1]} is no built-in template`);
  assert.equal(
    trial[1],
    'prebuilt-crm-starter',
    'the line tries another template than CRM Starter',
  );
  const help = /const HELP = `([\s\S]*?)`;/.exec(read(...EXT, 'cli', 'sandforge-seed.ts'))?.[1];
  for (const flag of ['--target <alias>', '--template <id>', '--dry-run ']) {
    assert.ok(help?.includes(`\n  ${flag}`), `sandforge seed --help gives no ${flag.trim()}`);
  }
  assert.match(help ?? '', /--dry-run +build and map, write nothing/);
});

test('both READMEs start the empty-org steps with installing SandForge from the listing', () => {
  for (const relPath of READMES) {
    const steps = sectionOf(read(...relPath.split('/')), '## One empty org? Fill it in a minute')
      .split('\n')
      .filter((line) => /^\d+\. /.test(line));
    assert.match(
      steps[0],
      /^0\. \*\*Install SandForge\*\*/,
      `${relPath}: step 0 is not the install`,
    );
    assert.ok(steps[0].includes(`](${LISTING})`), `${relPath}: step 0 does not link the listing`);
    assert.match(
      steps[1],
      /^1\. \*\*Connect your org\*\*/,
      `${relPath}: the connection is not next`,
    );
  }
});

test('both READMEs open their agent section on the panel that adds the server, then its line and three requests', () => {
  const { agent } = catalogue().sidePanel;
  // The section starts from what a reader has on screen, by the panel's title.
  for (const name of ['GitHub Copilot', 'VS Code']) {
    assert.ok(agent.addToVsCode.includes(name), `the panel's button no longer names ${name}`);
  }
  const requests = read('docs', 'mcp.md')
    .split('\n## ')[0]
    .match(/^- "[^"]+"$/gm);
  assert.equal(requests?.length, 3, 'docs/mcp.md opens on other requests: re-point this gate');
  for (const relPath of READMES) {
    const section = sectionOf(read(...relPath.split('/')), '## From an AI agent');
    assert.ok(section.startsWith(`## From an AI agent\n\n**${agent.title}**`), relPath);
    assert.match(section, /\]\([^)\s]*docs\/mcp\.md\)/, `${relPath}: the guide is not linked`);
    assert.ok(
      section.includes('\n```bash\nclaude mcp add sandforge -- npx -y sandforge mcp\n```\n'),
      `${relPath}: the line that adds the server is not there to copy`,
    );
    assert.deepEqual(section.match(/^- "[^"]+"$/gm), requests, `${relPath}: the three requests`);
    assert.ok(section.includes('`--write-orgs <alias>`'), `${relPath}: how to hold its writes`);
    // Both ways start the server with npx: what it needs is said of both.
    const needs = section.split(/(?<=[.:])\s/).find((said) => said.includes(nodeNeeded()));
    assert.match(needs ?? '', /Salesforce CLI/, `${relPath}: what the server needs is not said`);
    assert.doesNotMatch(
      needs,
      /Copilot|Claude Code/,
      `${relPath}: what the server needs is said of one client alone`,
    );
  }
});

test('the pages that offer the MCP server say what it refuses, and what it only asks of the agent', () => {
  // The server runs a write its confirm names, dry run or not: the model is
  // told to show one and to wait for a yes, and nothing checks that it did.
  assert.match(
    read(...EXT, 'cli', 'sandforge-mcp.ts').replace(/' \+\s+'/g, ''),
    /give it only once the person using you has agreed to that write, after a dry run/,
    'the server tells the model otherwise: re-read what the pages say it asks',
  );
  assert.ok(
    read('docs', 'mcp.md').includes("`confirm` and the acceptances are the model's to give."),
    'the guide no longer says who gives confirm',
  );
  const pages = [
    ...READMES.map((p) => [p, sectionOf(read(...p.split('/')), '## From an AI agent')]),
    ['docs/mcp.md', read('docs', 'mcp.md').split('\n## ')[0]],
  ];
  for (const [page, said] of pages) {
    assert.match(
      said,
      /refuses every write to production, and asks the agent for a dry run and your yes before any other\./,
      `${page}: what is refused and what is asked read alike`,
    );
    const skipped = /An agent can skip [^\n]*/.exec(said)?.[0] ?? '';
    assert.ok(skipped.includes('--write-orgs'), `${page}: nothing holds an agent that skips them`);
  }
  // Every other page that names the server in one line.
  const { description } = readJson('packages', 'cli', 'server.json');
  for (const [page, said] of [...pages, ['packages/cli/server.json', description]]) {
    assert.doesNotMatch(said, /a dry run first/i, `${page} promises a dry run the agent may skip`);
  }
});

test('the GitHub README holds 2,650 words at most', () => {
  const words = wordsOf(read('README.md')).length;
  // Positive control: the count reads the whole page, not one section.
  assert.ok(words > 1500, `only ${words} words read — re-point this gate`);
  assert.ok(
    words <= README_WORDS,
    `the README holds ${words} words, ${words - README_WORDS} past ${README_WORDS}: take a ` +
      'sentence out, or leave the detail to the guide the section links',
  );
});

/**
 * Oxfmt keeps a paragraph set on the line under a picture, a badge or an
 * HTML tag, with no empty line between: the walk dropped the whole block for
 * the line that opened it, and a paragraph of any length passed under a
 * screenshot.
 */
test('the paragraph walk reads a paragraph set right under a picture, a badge or a tag', () => {
  const glued = 'Glued to the line above it, with no empty line between.';
  const page = [
    'Opening.',
    '',
    '![A picture](assets/screenshots/seed.png)',
    glued,
    '',
    '[![CI](https://example.test/badge.svg)](https://example.test/ci)',
    `${glued} Under a badge.`,
    '',
    '<!-- github-only:end -->',
    `${glued} Under a tag.`,
    '',
    '![A picture](assets/screenshots/seed.png) Then words on its own line.',
    '',
    '| A | table |',
    '| - | ----- |',
  ].join('\n');
  assert.deepEqual(paragraphsOf(page), [
    'Opening.',
    glued,
    `${glued} Under a badge.`,
    `${glued} Under a tag.`,
    '![A picture](assets/screenshots/seed.png) Then words on its own line.',
  ]);
});

test("both READMEs list the modules under the launcher's five groups, in its order, a row of twenty words at most each", () => {
  const groups = launcherGroups();
  // Positive control: five groups, Seed the first module of the first.
  assert.equal(groups.length, 5, 'the launcher has another number of groups — re-read the README');
  assert.equal(groups[0].modules[0], labelOf('nav.seed'));
  const count = groups.flatMap((group) => group.modules).length;
  for (const relPath of READMES) {
    const modules = sectionOf(read(...relPath.split('/')), '## Modules');
    assert.ok(modules.includes(`SandForge ships ${count} modules`), `${relPath}: count ${count}`);
    assert.deepEqual(
      [...modules.matchAll(/^### (.+)$/gm)].map((m) => m[1]),
      groups.map((group) => group.label),
      `${relPath}: the modules are not grouped as the launcher groups them`,
    );
    const long = [];
    for (const group of groups) {
      const rows = sectionOf(modules, `### ${group.label}`)
        .split('\n')
        .filter((line) => /^\| \*\*[^*]+\*\* +\|/.test(line));
      assert.deepEqual(
        rows.map((row) => /^\| \*\*([^*]+)\*\*/.exec(row)[1]),
        group.modules,
        `${relPath}: ${group.label} lists other modules than the launcher, or in another order`,
      );
      for (const row of rows) {
        const words = wordsOf(row.split('|')[2]).length;
        if (words > LONGEST_MODULE_ROW) long.push(`${words}: ${row.slice(0, 40)}`);
      }
    }
    assert.deepEqual(long, [], `${relPath}: a module's row past ${LONGEST_MODULE_ROW} words`);
  }
});

/** tsx's command line, as `pnpm exec tsx` finds it from the repository root. */
function tsxCli() {
  const manifestOfTsx = createRequire(join(repoRoot, 'package.json')).resolve('tsx/package.json');
  const { bin } = JSON.parse(readFileSync(manifestOfTsx, 'utf8'));
  return join(
    dirname(manifestOfTsx),
    (typeof bin === 'string' ? bin : bin.tsx).replace(/^\.\//, ''),
  );
}

/**
 * The section says of `plan` and `apply` in two sentences what the help of
 * `sandforge env` says of them: plan writes nothing, apply asks for the org's
 * alias typed, and applied again writes nothing.
 */
test('the environment section says of plan and apply what the help of sandforge env says', () => {
  const help = read(...EXT, 'cli', 'sandforge-env.ts').replace(/\s+/g, ' ');
  assert.match(
    help,
    / plan say what apply would do to the org: .*?; writes nothing apply do what plan says,/,
    'the help no longer says plan writes nothing',
  );
  assert.ok(
    help.includes(
      "apply do what plan says, after asking you to type the org's alias exactly as --org gives it; applied again, it writes nothing;",
    ),
    "the help no longer says apply asks for the org's alias, and writes nothing applied again",
  );
  for (const relPath of READMES) {
    const env = sectionOf(
      read(...relPath.split('/')),
      '## Test data as code, for the command line & CI',
    );
    assert.ok(
      env.includes('`plan` says what `apply` would write, and writes nothing.'),
      `${relPath}: the section no longer says plan writes nothing`,
    );
    assert.ok(
      env.includes("`apply` asks you to type the org's alias and, applied again, writes nothing."),
      `${relPath}: the section no longer says what apply asks, and what it writes applied again`,
    );
  }
});

test('the environment section is a file of six lines the script validates, and four commands of its help', () => {
  const script = [...EXT, 'cli', 'sandforge-env.ts'];
  const help = read(...script);
  let file;
  for (const relPath of READMES) {
    const env = sectionOf(
      read(...relPath.split('/')),
      '## Test data as code, for the command line & CI',
    );
    file = /```yaml\n([\s\S]*?)```/.exec(env)?.[1];
    assert.ok(file, `${relPath}: the section shows no sandforge.yaml`);
    assert.equal(file.trimEnd().split('\n').length, 6, `${relPath}: the file is not six lines`);
    const commands = /```bash\n([\s\S]*?)```/.exec(env)?.[1].trimEnd().split('\n') ?? [];
    assert.equal(commands.length, 4, `${relPath}: four commands, not ${commands.length}`);
    for (const line of commands) {
      const command = /^npx sandforge env (\w+) --org <alias>$/.exec(line)?.[1];
      assert.ok(command, `${relPath}: ${line} is no command of the sandforge package`);
      assert.ok(
        help.includes(
          command === 'init'
            ? '\n  init      write a first sandforge.yaml, filled from a built-in Seed template,'
            : `  pnpm exec tsx packages/extension/cli/sandforge-env.ts ${command} --org DEV\n`,
        ),
        `${relPath}: ${line} is no command or example of sandforge env --help`,
      );
    }
  }
  // The file as the script reads it, offline: validate reaches no org.
  const dir = mkdtempSync(join(tmpdir(), 'readme-env-'));
  try {
    writeFileSync(join(dir, 'sandforge.yaml'), file);
    const run = spawnSync(
      process.execPath,
      [tsxCli(), join(repoRoot, ...script), 'validate', '--file', join(dir, 'sandforge.yaml')],
      { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, HOME: dir, USERPROFILE: dir } },
    );
    assert.equal(
      run.status,
      0,
      `sandforge env validate refused the README's file:\n${run.stdout}${run.stderr}`,
    );
    assert.match(run.stdout, /: valid, the environment /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
