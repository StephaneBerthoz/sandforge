import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LIMIT_TEXTS } from '../core/common/governorLimit';
import { RULE_TEXTS, SESSION_TEXTS } from '../modules/realtime/sessionTexts';

/**
 * Manifest-level l10n guard, mirroring what `scripts/check-i18n-parity.ts`
 * does for the webview locales and `package.nls.*`: the extension host's
 * `vscode.l10n.t` bundles are a third translation surface, and nothing else
 * checks them.
 *
 * Three properties, all drift-detecting rather than taste-based:
 *   1. every `vscode.l10n.t('…')` source literal, and every text a Real-Time
 *      session says through its `Say`, has an entry in the English bundle (a
 *      missing entry ships an untranslated string in all 5 locales);
 *   2. the 5 locale bundles have exactly the English key set — no missing, no
 *      orphans left behind by a reworded source string;
 *   3. a translation keeps the `{0}` and `{name}` placeholders of its source, so an
 *      interpolated org alias cannot silently vanish from a French dialog.
 *
 * What a failed operation's notification says to do is not here: it is the
 * error catalogue's, read from the webview's locales (`catalogueText.ts`).
 */

const L10N_DIR = join(__dirname, '..', '..', 'l10n');
const SRC_DIR = join(__dirname, '..');
const REFERENCE = 'bundle.l10n.json';
const LOCALES = ['fr', 'de', 'es', 'ja', 'pt-br'] as const;

/** Matches `vscode.l10n.t('…')` — group 1 is the raw (still escaped) literal. */
const L10N_CALL_RE = /vscode\.l10n\.t\(\s*'((?:[^'\\]|\\.)*)'/g;

/** Matches every `{0}` and `{name}` placeholder. */
const PLACEHOLDER_RE = /\{\w+\}/g;

function loadBundle(file: string): Record<string, string> {
  return JSON.parse(readFileSync(join(L10N_DIR, file), 'utf8')) as Record<string, string>;
}

/** The `command.*` titles of one `package.nls` bundle, by key. */
function loadCommandTitles(file: string): Record<string, string> {
  const nls = JSON.parse(readFileSync(join(L10N_DIR, '..', file), 'utf8')) as Record<
    string,
    string
  >;
  return Object.fromEntries(Object.entries(nls).filter(([key]) => key.startsWith('command.')));
}

/** Turn a TS single-quoted literal back into the runtime string it denotes. */
function unescapeLiteral(raw: string): string {
  return raw.replace(/\\(n|t|r|'|\\)/g, (_m, char: string) =>
    char === 'n' ? '\n' : char === 't' ? '\t' : char === 'r' ? '\r' : char,
  );
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (full.endsWith('.ts') && !full.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

/** Every string passed to `vscode.l10n.t` in the production sources, a session's texts among them. */
function readSourceStrings(): Set<string> {
  const strings = new Set<string>([
    ...Object.values(SESSION_TEXTS),
    ...Object.values(LIMIT_TEXTS),
    ...Object.values(RULE_TEXTS),
  ]);
  for (const file of walk(SRC_DIR)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(L10N_CALL_RE)) strings.add(unescapeLiteral(m[1]));
  }
  return strings;
}

describe('extension host l10n bundles', () => {
  const reference = loadBundle(REFERENCE);

  it('extracts a non-trivial number of l10n call sites (regex sanity guard)', () => {
    // 8 dialogs + 2 action labels + the 4 background-notification variants at
    // introduction. An empty extraction must fail loudly, not pass vacuously.
    const written = Object.keys(SESSION_TEXTS).length + Object.keys(LIMIT_TEXTS).length;
    expect(readSourceStrings().size).toBeGreaterThanOrEqual(written + 10);
  });

  it('has an English entry for every vscode.l10n.t call site', () => {
    const missing = [...readSourceStrings()].filter((s) => !(s in reference));
    expect(missing).toEqual([]);
  });

  it('keeps the reference bundle free of entries no source string uses', () => {
    // What a failed operation's notification says to do is the error
    // catalogue's, read from the webview's locales: none of it is here.
    const used = readSourceStrings();
    const orphans = Object.keys(reference).filter((key) => !used.has(key));
    expect(orphans).toEqual([]);
  });

  it.each(LOCALES)('bundle.l10n.%s.json is at key parity with English', (locale) => {
    const bundle = loadBundle(`bundle.l10n.${locale}.json`);
    const referenceKeys = Object.keys(reference).sort();
    expect(Object.keys(bundle).sort()).toEqual(referenceKeys);
  });

  // A sentence that sends the user to a command names it by its title. The
  // Command Palette shows that title from `package.nls.<locale>.json`, so a
  // translation keeping the English one leads to an empty search.
  it.each(LOCALES)('bundle.l10n.%s.json names a command as that palette shows it', (locale) => {
    const bundle = loadBundle(`bundle.l10n.${locale}.json`);
    const englishTitles = loadCommandTitles('package.nls.json');
    const localeTitles = loadCommandTitles(`package.nls.${locale}.json`);
    const named: string[] = [];
    const offenders: string[] = [];
    for (const key of Object.keys(reference)) {
      for (const [titleKey, englishTitle] of Object.entries(englishTitles)) {
        if (!key.includes(englishTitle)) continue;
        named.push(titleKey);
        if (!bundle[key]?.includes(localeTitles[titleKey])) {
          offenders.push(`${titleKey} in: ${bundle[key]}`);
        }
      }
    }
    expect(named.length).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });

  // `sandforge-cleanup` exists only on the PATH of a global install of the
  // `sandforge` npm package; copied as `npx sandforge-cleanup`, it asks the
  // registry for a package of that name. A message names the command as the
  // package runs it, and a translation keeps that line as the source gives it.
  it('names a command line as the sandforge package runs it, in every bundle', () => {
    const tools = readdirSync(join(__dirname, '..', '..', 'cli'))
      .map((file) => /^sandforge-([a-z]+)\.ts$/.exec(file)?.[1])
      .filter((tool): tool is string => tool !== undefined);
    // Positive control: the scripts of the folder are read, the cleanup among them.
    expect(tools).toContain('cleanup');
    const scriptName = new RegExp(`sandforge-(?:${tools.join('|')})(?![a-z.-])`);
    const commandLine = new RegExp(`npx sandforge (?:${tools.join('|')})(?: [a-z-]+)*`, 'g');
    const bundles = ['', ...LOCALES.map((locale) => `.${locale}`)].map((suffix) =>
      loadBundle(`bundle.l10n${suffix}.json`),
    );
    const named: string[] = [];
    const offenders: string[] = [];
    for (const key of Object.keys(reference)) {
      const lines = key.match(commandLine) ?? [];
      named.push(...lines);
      for (const bundle of bundles) {
        const value = bundle[key] ?? '';
        if (scriptName.test(value)) offenders.push(`a script's name in: ${value}`);
        for (const line of lines) {
          if (!value.includes(line)) offenders.push(`${line} not kept in: ${value}`);
        }
      }
    }
    expect(named).toContain('npx sandforge cleanup');
    expect(offenders).toEqual([]);
  });

  it.each(LOCALES)('bundle.l10n.%s.json preserves every placeholder', (locale) => {
    const bundle = loadBundle(`bundle.l10n.${locale}.json`);
    const dropped: string[] = [];
    for (const [key, value] of Object.entries(bundle)) {
      const expected = (key.match(PLACEHOLDER_RE) ?? []).sort();
      const actual = (value.match(PLACEHOLDER_RE) ?? []).sort();
      if (expected.join(',') !== actual.join(',')) {
        dropped.push(`${key} -> ${value}`);
      }
    }
    expect(dropped).toEqual([]);
  });
});
