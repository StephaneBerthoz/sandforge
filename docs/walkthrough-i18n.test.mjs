/**
 * The Get Started walkthrough spoke English only.
 *
 * The manifest strings around the four steps were translated six ways
 * (`package.nls.*.json`, pinned by `marketplace-claims.test.mjs`), but the
 * markdown *bodies* the steps render — `walkthrough/*.md` — existed in English
 * and nowhere else. A German or Japanese user opened the onboarding page and
 * read an English paragraph under a German title.
 *
 * VS Code localizes those bodies by filename, with no manifest entry to add.
 * `GettingStartedDetailsRenderer.readContentsOfPath`
 * (src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStartedDetailsRenderer.ts)
 * builds two candidates before falling back to the base file:
 *
 *     const localizedPath = path.with({ path: path.path.replace(/\.md$/, `.nls.${language}.md`) });
 *     const generalizedLocale = language?.replace(/-.*$/, '');
 *     const generalizedLocalizedPath = path.with({ path: path.path.replace(/\.md$/, `.nls.${generalizedLocale}.md`) });
 *
 * and reads the first one that exists *with a non-zero size* (the size check is
 * deliberate — microsoft/vscode#131809, file system providers that fake `stat`).
 * `language` is `vs/base/common/platform.ts`'s display language: the same
 * lowercase token the extension already ships as `package.nls.pt-br.json` and
 * `l10n/bundle.l10n.pt-br.json`, which is why the locale list here is read off
 * those manifest files rather than hardcoded.
 *
 * Its steps ticked on the command that opens a page: Forge, Monitor and
 * Settings were done once their page was opened, nothing cloned and nothing
 * learnt, and "Tune your settings" closed the walkthrough on nothing a newcomer
 * needs. Each step now completes on a fact the extension says through a
 * context key (`setContext`): an org registered, a seed that succeeded, a
 * checkpoint kept, a run started outside the editor, a Forge clone that
 * succeeded; and Forge, which copies from one org into another, shows once two
 * orgs are registered. The first two tests below pin it.
 *
 * And this gate asserts, for every step the manifest declares and every locale
 * the extension claims:
 *
 *   - the `<name>.nls.<locale>.md` sibling exists and is not empty;
 *   - it carries exactly the base file's `command:` links, all declared in
 *     `contributes.commands` — those links are the step's buttons, and a
 *     translation that drops or mistypes one ships a step with no way out;
 *   - it is not a copy of the English body (a copied file passes every
 *     structural check and still shows English);
 *   - it has as many list items as the base, so no numbered step is lost in
 *     translation;
 *   - it names each button in bold by the label the button wears in that
 *     language;
 *   - French is accented.
 *
 *   node --test docs/walkthrough-i18n.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const docsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(docsDir, '..');
const extensionDir = join(repoRoot, 'packages', 'extension');

const manifest = () => JSON.parse(readFileSync(join(extensionDir, 'package.json'), 'utf8'));

/** The markdown body of every step of the Get Started walkthrough, manifest order. */
function walkthroughMarkdownPaths() {
  const m = manifest();
  const walkthroughs = m.contributes?.walkthroughs ?? [];
  assert.ok(walkthroughs.length > 0, 'no walkthrough left in the manifest — re-read this gate');
  return walkthroughs.flatMap((w) =>
    (w.steps ?? [])
      .filter((step) => typeof step.media?.markdown === 'string')
      .map((step) => ({ id: step.id, relative: step.media.markdown })),
  );
}

/**
 * Locales the extension claims, read off `package.nls.<locale>.json`. VS Code
 * resolves both those files and the walkthrough bodies with the same `language`
 * token, so one list cannot drift from the other.
 */
function claimedLocales() {
  return readdirSync(extensionDir)
    .map((f) => /^package\.nls\.([\w-]+)\.json$/.exec(f)?.[1])
    .filter((locale) => typeof locale === 'string')
    .sort();
}

/** VS Code's own path rule: `foo.md` → `foo.nls.<locale>.md`, same directory. */
const localizedPath = (relativePath, locale) => relativePath.replace(/\.md$/, `.nls.${locale}.md`);

const read = (relativePath) => readFileSync(join(extensionDir, relativePath), 'utf8');

const commandLinks = (text) =>
  [...text.matchAll(/\]\(command:([\w.]+)(?:\?[^)\s]*)?\)/g)].map((m) => m[1]);

const listItems = (text) =>
  text.split('\n').filter((line) => /^\s*(?:[-*]|\d+\.)\s+\S/.test(line)).length;

/** The steps of the Get Started walkthrough, manifest order. */
function getStartedSteps() {
  const walkthrough = (manifest().contributes?.walkthroughs ?? []).find(
    (w) => w.id === 'sandforge.gettingStarted',
  );
  assert.ok(walkthrough, 'the gettingStarted walkthrough is gone — re-read this gate');
  return walkthrough.steps ?? [];
}

test('every Get Started step completes on a fact, never on opening a page', () => {
  // A step with no completion event is ticked by VS Code as soon as one of its
  // buttons is clicked: an `onCommand:` of the button, by another name.
  const offenders = [];
  const steps = getStartedSteps();
  assert.ok(steps.length >= 4, 'fewer than four steps read — re-read this gate');
  for (const step of steps) {
    const events = step.completionEvents ?? [];
    if (events.length === 0) offenders.push(`${step.id}: ticked as soon as its button is clicked`);
    for (const event of events) {
      if (!/^onContext:sandforge\.\w+$/.test(event)) {
        offenders.push(`${step.id}: completes on ${event}, not on a key the extension sets`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'these steps tick without anything done:\n  ' + offenders.join('\n  '),
  );
});

test('Get Started connects, fills, keeps a checkpoint and runs from a terminal, and offers Forge with two orgs', () => {
  const steps = getStartedSteps().map((step) => ({
    id: step.id,
    completionEvents: step.completionEvents,
    ...(step.when !== undefined ? { when: step.when } : {}),
  }));
  assert.deepEqual(steps, [
    { id: 'sandforge.connectOrg', completionEvents: ['onContext:sandforge.hasOrg'] },
    { id: 'sandforge.fillOrg', completionEvents: ['onContext:sandforge.hasFilled'] },
    { id: 'sandforge.checkpoint', completionEvents: ['onContext:sandforge.hasCheckpoint'] },
    {
      id: 'sandforge.commandLine',
      completionEvents: ['onContext:sandforge.hasRunOutsideEditor'],
    },
    {
      id: 'sandforge.forgeClone',
      completionEvents: ['onContext:sandforge.hasCloned'],
      when: 'sandforge.hasTwoOrgs',
    },
  ]);
});

/** The production sources of the extension, as text. */
function extensionSources(dir = join(extensionDir, 'src'), out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) extensionSources(full, out);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(readFileSync(full, 'utf8'));
    }
  }
  return out;
}

test('every key a Get Started step shows or completes on is one the extension sets', () => {
  // A `when` nothing sets hides its step for ever; a completion key nothing
  // sets leaves it outstanding for ever (`manifest-contracts.test.mjs` holds
  // the second for every walkthrough, this the first).
  const setters = extensionSources().filter((source) => source.includes("'setContext'"));
  const unset = [];
  let read = 0;
  for (const step of getStartedSteps()) {
    const said = [step.when ?? '', ...(step.completionEvents ?? [])].join(' ');
    for (const [key] of said.matchAll(/sandforge\.\w+/g)) {
      read += 1;
      if (!setters.some((source) => source.includes(`'${key}'`))) unset.push(`${step.id}: ${key}`);
    }
  }
  assert.ok(read >= 6, `only ${read} keys read — re-read this gate`);
  assert.deepEqual(unset, [], 'nothing sets these keys:\n  ' + unset.join('\n  '));
});

test('the manifest still ships localizable walkthrough bodies', () => {
  const steps = walkthroughMarkdownPaths();
  assert.ok(steps.length > 0, 'no step renders a markdown body — re-read this gate');
  for (const step of steps) {
    assert.ok(
      existsSync(join(extensionDir, step.relative)),
      `${step.id}: the manifest points at ${step.relative}, which does not exist`,
    );
  }
  assert.deepEqual(
    claimedLocales(),
    ['de', 'es', 'fr', 'ja', 'pt-br'],
    'the set of non-English locales changed; every walkthrough body needs the new one too',
  );
});

test('every walkthrough body has a body in every language the extension claims', () => {
  const missing = [];
  for (const step of walkthroughMarkdownPaths()) {
    for (const locale of claimedLocales()) {
      const candidate = localizedPath(step.relative, locale);
      const absolute = join(extensionDir, candidate);
      if (!existsSync(absolute)) {
        missing.push(`${candidate} — ${locale} readers get the English body`);
        continue;
      }
      // VS Code only accepts the localized file when `stat` reports a size.
      if (readFileSync(absolute, 'utf8').trim().length === 0) {
        missing.push(`${candidate} — empty, VS Code falls back to English`);
      }
    }
  }
  assert.deepEqual(
    missing,
    [],
    'these walkthrough translations are missing:\n  ' + missing.join('\n  '),
  );
});

test('a translated body keeps the buttons of the English one', () => {
  const declared = new Set((manifest().contributes?.commands ?? []).map((c) => c.command));
  const offenders = [];
  for (const step of walkthroughMarkdownPaths()) {
    const base = read(step.relative);
    const expected = commandLinks(base);
    assert.ok(expected.length > 0, `${step.relative}: the English body has no command: link`);
    for (const command of expected) {
      if (!declared.has(command)) offenders.push(`${step.relative}: unknown command ${command}`);
    }
    for (const locale of claimedLocales()) {
      const candidate = localizedPath(step.relative, locale);
      if (!existsSync(join(extensionDir, candidate))) continue;
      const links = commandLinks(read(candidate));
      if (links.join(',') !== expected.join(',')) {
        offenders.push(`${candidate}: buttons are [${links}], English has [${expected}]`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'these bodies lost a button:\n  ' + offenders.join('\n  '));
});

test('a translated body is translated, not copied', () => {
  const offenders = [];
  for (const step of walkthroughMarkdownPaths()) {
    const base = read(step.relative).trim();
    const baseItems = listItems(base);
    for (const locale of claimedLocales()) {
      const candidate = localizedPath(step.relative, locale);
      if (!existsSync(join(extensionDir, candidate))) continue;
      const text = read(candidate).trim();
      if (text === base) offenders.push(`${candidate}: byte-identical to the English body`);
      if (listItems(text) !== baseItems) {
        offenders.push(`${candidate}: ${listItems(text)} list items, English has ${baseItems}`);
      }
      // The English heading survives a half-done translation of the body.
      const heading = base.split('\n')[0];
      if (text.split('\n')[0] === heading) {
        offenders.push(`${candidate}: still carries the English heading "${heading}"`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'these bodies are not really translated:\n  ' + offenders.join('\n  '),
  );
});

/** The panels' texts in a language, by key. */
function panelTexts(locale) {
  const name = locale === 'pt-br' ? 'pt-BR' : locale;
  const file = join(repoRoot, 'packages/webview/src/i18n/locales', `${name}.json`);
  const texts = new Map();
  const walk = (node, prefix) => {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string') texts.set(`${prefix}${key}`, value);
      else walk(value, `${prefix}${key}.`);
    }
  };
  walk(JSON.parse(readFileSync(file, 'utf8')), '');
  return texts;
}

test('a translated body names each button by the label the button wears', () => {
  const inBold = (text) => [...text.matchAll(/\*\*(.+?)\*\*/g)].map(([, said]) => said);
  const bare = (said) => said.replace(/[\s…]+$/, '');
  const english = panelTexts('en');
  const offenders = [];
  let named = 0;
  for (const step of walkthroughMarkdownPaths()) {
    const labels = inBold(read(step.relative)).map((said) => ({
      said,
      keys: [...english].filter(([, value]) => bare(value) === bare(said)).map(([key]) => key),
    }));
    for (const locale of claimedLocales()) {
      const candidate = localizedPath(step.relative, locale);
      const texts = panelTexts(locale);
      const bold = new Set(inBold(read(candidate)).map(bare));
      for (const { said, keys } of labels) {
        if (keys.length === 0) continue; // a word in bold, no label
        named += 1;
        const worn = keys.map((key) => bare(texts.get(key) ?? ''));
        if (!worn.some((label) => bold.has(label))) {
          offenders.push(`${candidate}: **${said}** is ${[...new Set(worn)].join(' or ')}`);
        }
      }
    }
  }
  assert.ok(named >= 100, `only ${named} labels read — re-read this gate`);
  assert.deepEqual(
    offenders,
    [],
    'these bodies name a button that is on no screen:\n  ' + offenders.join('\n  '),
  );
});

test('the French walkthrough is written with its accents', () => {
  // Same watch list as scripts/check-i18n-parity.ts section 5, blocking here:
  // five files are a small enough corpus that a false positive is not a risk.
  const unaccented =
    /\b(Termines?|Crees?|Donnees|Parametres?|Selectionn|executions?|operations?|Echec|reussi|genere|requetes?|deja|apres|securite|defaut|Modeles?|Delai|Etapes?|Executer|qualite|Durees?|Apercu|regles?|Resultats?|dependances?|premieres?|systemes?|reelle?s?|developpement)\b/i;
  const offenders = [];
  for (const step of walkthroughMarkdownPaths()) {
    const candidate = localizedPath(step.relative, 'fr');
    if (!existsSync(join(extensionDir, candidate))) continue;
    const text = read(candidate);
    const hit = unaccented.exec(text);
    if (hit) offenders.push(`${candidate}: "${hit[1]}"`);
    if (!/[àâäçéèêëîïôöùûüœ]/i.test(text)) {
      offenders.push(`${candidate}: not one accented character in the whole file`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'French written without its accents:\n  ' + offenders.join('\n  '),
  );
});

/**
 * The fill step was a wall of text, on the first screen VS Code opens after
 * the install. It opens on a still of the gallery its button opens, a file
 * of the extension's own — a walkthrough reads its images from the VSIX, and
 * fetching one would be a request to a host nobody asked for —, described in
 * the body's language.
 */
test('the fill step opens on a still the extension carries, described in every language', () => {
  const offenders = [];
  for (const locale of ['en', ...claimedLocales()]) {
    const candidate =
      locale === 'en'
        ? 'walkthrough/fill-org.md'
        : localizedPath('walkthrough/fill-org.md', locale);
    const firstImage = /!\[([^\]]+)\]\(([^)\s]+)\)/.exec(read(candidate));
    if (!firstImage) {
      offenders.push(`${candidate}: no image`);
      continue;
    }
    const [, alt, src] = firstImage;
    if (/^[a-z]+:/i.test(src))
      offenders.push(`${candidate}: ${src} is not a file of the extension`);
    else {
      const file = join(extensionDir, 'walkthrough', src);
      if (!existsSync(file)) offenders.push(`${candidate}: ${src} does not exist`);
      else if (statSync(file).size > 200 * 1024)
        offenders.push(`${candidate}: ${src} is past 200 KB`);
    }
    if (alt.trim().length < 20) offenders.push(`${candidate}: its image is not described`);
  }
  const ignored = readFileSync(join(extensionDir, '.vscodeignore'), 'utf8');
  if (/^(walkthrough\/|\*\*\/\*\.png|\*\.png)/m.test(ignored)) {
    offenders.push('.vscodeignore leaves the still out of the VSIX');
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});
