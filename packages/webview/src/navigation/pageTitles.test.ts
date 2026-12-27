import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';

import { Icon, ICON_NAMES, type IconName } from '../components/ui/Icon';
import type { ModuleRoute } from '../stores/useAppStore';
import en from '../i18n/locales/en.json';
import fr from '../i18n/locales/fr.json';
import de from '../i18n/locales/de.json';
import es from '../i18n/locales/es.json';
import ptBR from '../i18n/locales/pt-BR.json';
import ja from '../i18n/locales/ja.json';
import { MODULE_ITEMS } from './navGroups';

/**
 * A page says the name, the phrase and the icon the launcher gives its module.
 *
 * One clicked Seed and landed on "Seed Data", « Seed : données de test » in
 * French; Sync on "Sync Data", „Daten synchronisieren“ in German. The page's
 * heading is what a screen reader says when the panel hands it the focus, and
 * it said another name than the row just clicked. Seed drew a cylinder where
 * the launcher draws a sprout, DataOps a wrench under a shield, Automation a
 * circuit under a bolt; Sync, Frozen and Automation each had a phrase of their
 * own, Frozen's about pseudonymizing deterministically, and Compare a state
 * ("No comparison results yet") in the place of one.
 *
 * Read from the source, in the six languages the panel ships: the heading of
 * every module page (`PageHeader`'s title, or an `h1`) is the launcher's name
 * of its module (`nav.*`). The pages listed in `PHRASED` also say the
 * launcher's phrase (`moduleSummary.*`) under its icon, and their empty state,
 * shown before any org is connected, is titled with the module's name and
 * described by its phrase. Those in `ICONED` have the launcher's icon over a
 * phrase of their own, which says more: that an import from SFDMU writes to no
 * org and Sync then does, that the assistant sees none of the orgs.
 *
 * Two modules are left out on purpose: Monitor's heading is the org it
 * watches, and Back into service names the sandbox it brings back once one is
 * picked (`nav.recovery` until then).
 */

const SRC = join(__dirname, '..');

const CATALOGUES: Readonly<Record<string, unknown>> = {
  en,
  fr,
  de,
  es,
  'pt-BR': ptBR,
  ja,
};

/** The text a catalogue holds under a dotted key, or undefined. */
function textOf(catalogue: unknown, key: string): string | undefined {
  const found = key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[part]
          : undefined,
      catalogue,
    );
  return typeof found === 'string' ? found : undefined;
}

/** Each module page's files: those that draw its heading, and the one that draws its empty state. */
interface ModulePage {
  headings: readonly string[];
  emptyState?: string;
}

/** The module pages, by the route the launcher opens. */
const PAGES: Partial<Record<ModuleRoute, ModulePage>> = {
  seed: {
    headings: ['pages/Seed/SeedPage.tsx', 'pages/Seed/SeedGenerateFlow.tsx'],
    emptyState: 'pages/Seed/SeedPage.tsx',
  },
  frozen: { headings: ['pages/Frozen/FrozenPage.tsx'], emptyState: 'pages/Frozen/FrozenPage.tsx' },
  forge: { headings: ['pages/Forge/ForgePage.tsx'], emptyState: 'pages/Forge/ForgePage.tsx' },
  sync: { headings: ['pages/Sync/SyncPage.tsx'], emptyState: 'pages/Sync/SyncPage.tsx' },
  autopilot: {
    headings: [
      'pages/Autopilot/AutopilotPage.tsx',
      'pages/Autopilot/AutopilotWizard/AutopilotWizard.tsx',
    ],
    emptyState: 'pages/Autopilot/AutopilotPage.tsx',
  },
  migration: { headings: ['pages/Migration/MigrationPage.tsx'] },
  checkpoint: { headings: ['pages/Checkpoint/CheckpointPage.tsx'] },
  dataops: {
    headings: ['pages/DataOps/DataOpsPage.tsx'],
    emptyState: 'pages/DataOps/DataOpsPage.tsx',
  },
  compare: {
    headings: ['pages/Compare/ComparePage.tsx'],
    emptyState: 'pages/Compare/ComparePage.tsx',
  },
  reports: { headings: ['pages/Reports/ReportsPage.tsx'] },
  automation: {
    headings: ['pages/Automation/PipelineHeader.tsx'],
    emptyState: 'pages/Automation/AutomationPage.tsx',
  },
  ai: { headings: ['pages/AI/AIPage.tsx', 'pages/AI/AIChatPanel.tsx'] },
};

/** The modules whose heading names something else than the module, on purpose. */
const NAMED_OTHERWISE: ReadonlySet<ModuleRoute> = new Set(['monitor', 'recovery']);

/** The pages that say the launcher's phrase under its icon, and open on its name when no org is connected. */
const PHRASED: ReadonlySet<ModuleRoute> = new Set([
  'seed',
  'frozen',
  'forge',
  'sync',
  'autopilot',
  'checkpoint',
  'dataops',
  'compare',
  'reports',
  'automation',
]);

/** The pages with the launcher's icon over a phrase of their own. */
const ICONED: ReadonlySet<ModuleRoute> = new Set(['migration', 'ai']);

/**
 * Empty states titled with the module's name over a description of their own:
 * Checkpoints opens, before any org is connected, on what a checkpoint is,
 * the words Help's section opens on too (HelpPage.test.tsx).
 */
const TITLED_ONLY: Readonly<Partial<Record<ModuleRoute, string>>> = {
  checkpoint: 'pages/Checkpoint/CheckpointPage.tsx',
};

/**
 * Headings of a view a page opens on top of itself, which name that view:
 * Autopilot's compliance report, a document a finished run opens.
 */
const VIEW_HEADINGS: ReadonlySet<string> = new Set(['autopilot.report.title']);

/**
 * What an attribute or a child says: the keys of the `t('…')` calls it can
 * give — one for a call, those its returns give for a function of the file
 * (Seed's subtitle, worked out from its mode) — or `computed`.
 */
type Said = { keys: readonly string[] } | 'computed' | undefined;

function keyOf(expression: ts.Expression): string | undefined {
  if (
    ts.isCallExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === 't'
  ) {
    const first = expression.arguments[0];
    if (first && ts.isStringLiteral(first)) return first.text;
  }
  return undefined;
}

/** The keys a function of the file returns, found by its name. */
function returnedKeys(source: ts.SourceFile, name: string): string[] | undefined {
  let body: ts.Node | undefined;
  const find = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      body = node.initializer.body;
    } else if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      body = node.body;
    }
    if (body === undefined) ts.forEachChild(node, find);
  };
  find(source);
  if (body === undefined) return undefined;
  const keys: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression) {
      const key = keyOf(node.expression);
      if (key !== undefined) keys.push(key);
    }
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return keys;
}

function said(source: ts.SourceFile, expression: ts.Expression | undefined): Said {
  if (expression === undefined) return undefined;
  if (ts.isParenthesizedExpression(expression)) return said(source, expression.expression);
  const key = keyOf(expression);
  if (key !== undefined) return { keys: [key] };
  if (
    ts.isCallExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.arguments.length === 0
  ) {
    const keys = returnedKeys(source, expression.expression.text);
    if (keys !== undefined && keys.length > 0) return { keys };
  }
  return 'computed';
}

function attributeOf(
  opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  name: string,
): ts.JsxAttribute | undefined {
  return opening.attributes.properties.find(
    (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name,
  );
}

function attributeSays(
  source: ts.SourceFile,
  opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  name: string,
): Said {
  const initializer = attributeOf(opening, name)?.initializer;
  if (initializer === undefined) return undefined;
  if (ts.isStringLiteral(initializer)) return 'computed';
  return ts.isJsxExpression(initializer) ? said(source, initializer.expression) : 'computed';
}

function iconOf(opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement): string | undefined {
  const initializer = attributeOf(opening, 'icon')?.initializer;
  return initializer !== undefined && ts.isStringLiteral(initializer)
    ? initializer.text
    : undefined;
}

/** One heading, empty state or subtitle a file says, where it says it. */
interface Spot {
  file: string;
  line: number;
  title: Said;
  subtitle?: Said;
  icon?: string;
}

/** What a file draws: its page headers, its `h1`s and its empty states. */
function read(file: string): { headers: Spot[]; headings: Spot[]; emptyStates: Spot[] } {
  const text = readFileSync(join(SRC, file), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const headers: Spot[] = [];
  const headings: Spot[] = [];
  const emptyStates: Spot[] = [];
  const lineOf = (node: ts.Node): number =>
    source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText();
      if (tag === 'PageHeader') {
        headers.push({
          file,
          line: lineOf(node),
          title: attributeSays(source, node, 'title'),
          subtitle: attributeSays(source, node, 'subtitle'),
          icon: iconOf(node),
        });
      } else if (tag === 'EmptyState') {
        emptyStates.push({
          file,
          line: lineOf(node),
          title: attributeSays(source, node, 'title'),
          subtitle: attributeSays(source, node, 'description'),
        });
      }
    }
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'h1') {
      const children = node.children.filter(
        (child) => !(ts.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces),
      );
      const only = children.length === 1 ? children[0] : undefined;
      headings.push({
        file,
        line: lineOf(node),
        title: only && ts.isJsxExpression(only) ? said(source, only.expression) : 'computed',
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { headers, headings, emptyStates };
}

/** Where a spot is, and what it says against what it should. */
function describeSpot(spot: Spot, saidKeys: Said, value: string | undefined, want: string): string {
  const shown =
    saidKeys === 'computed' || saidKeys === undefined ? String(saidKeys) : saidKeys.keys.join('|');
  return `${spot.file}:${spot.line} says ${shown} (${String(value)}), the launcher ${want}`;
}

/** The texts a catalogue gives what a spot says: one per key, none when worked out. */
function textsOf(catalogue: unknown, saidKeys: Said): (string | undefined)[] {
  return saidKeys === 'computed' || saidKeys === undefined
    ? []
    : saidKeys.keys.map((key) => textOf(catalogue, key));
}

/** The SVG an element draws. */
function drawnBy(element: ReactElement): string {
  const { container } = render(element);
  const svg = container.querySelector('svg')?.innerHTML ?? '';
  cleanup();
  return svg;
}

afterEach(cleanup);

describe('the module pages say what the launcher says of their module', () => {
  it('list every module the launcher opens, but the two whose heading names an org', () => {
    const listed = [...Object.keys(PAGES), ...NAMED_OTHERWISE].sort();
    expect(listed).toEqual(MODULE_ITEMS.map((item) => item.id).sort());
    for (const id of [...PHRASED, ...ICONED]) expect(PAGES[id], id).toBeDefined();
  });

  it('find a heading in every file listed, and an empty state where one is listed', () => {
    for (const [id, page] of Object.entries(PAGES)) {
      for (const file of page.headings) {
        const { headers, headings } = read(file);
        expect(headers.length + headings.length, `${file} draws no heading`).toBeGreaterThan(0);
      }
      if (page.emptyState) {
        expect(
          read(page.emptyState).emptyStates.length,
          `${id} draws no empty state`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it.each(Object.keys(CATALOGUES))('%s: each heading is the launcher’s name', (language) => {
    const catalogue = CATALOGUES[language];
    const wrong: string[] = [];
    for (const [id, page] of Object.entries(PAGES)) {
      const name = textOf(catalogue, `nav.${id}`);
      for (const file of page.headings) {
        const { headers, headings } = read(file);
        for (const spot of [...headers, ...headings]) {
          const title = spot.title;
          const keys = title === 'computed' || title === undefined ? [] : title.keys;
          if (keys.length === 1 && VIEW_HEADINGS.has(keys[0] ?? '')) continue;
          const values = textsOf(catalogue, title);
          if (values.length !== 1 || values[0] !== name) {
            wrong.push(
              describeSpot(spot, title, values.map(String).join('|'), `nav.${id} (${name})`),
            );
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it.each(Object.keys(CATALOGUES))(
    '%s: under it, the launcher’s phrase, and on the empty state the name and the phrase',
    (language) => {
      const catalogue = CATALOGUES[language];
      const wrong: string[] = [];
      for (const id of PHRASED) {
        const page = PAGES[id];
        if (!page) continue;
        const name = textOf(catalogue, `nav.${id}`);
        const phrase = textOf(catalogue, `moduleSummary.${id}`);
        const headers = page.headings.flatMap((file) => read(file).headers);
        // A subtitle a page works out says where it is: Seed's, from the mode
        // it is in, says the phrase on its first screen and the mode on the
        // others; its wizard says its step. A key said as it is, and only one,
        // is held to the phrase.
        for (const header of headers) {
          const values = textsOf(catalogue, header.subtitle);
          if (values.length === 1 && values[0] !== phrase) {
            wrong.push(describeSpot(header, header.subtitle, values[0], `moduleSummary.${id}`));
          }
        }
        const phrased = headers.some((header) =>
          textsOf(catalogue, header.subtitle).includes(phrase),
        );
        if (!phrased) wrong.push(`${id}: no heading says moduleSummary.${id} (${phrase})`);
        if (page.emptyState) {
          const opens = read(page.emptyState).emptyStates.some((state) => {
            const title = textsOf(catalogue, state.title);
            const description = textsOf(catalogue, state.subtitle);
            return title.length === 1 && title[0] === name && description[0] === phrase;
          });
          if (!opens) {
            wrong.push(
              `${page.emptyState}: no empty state titled nav.${id} (${name}) and described by moduleSummary.${id}`,
            );
          }
        }
      }
      expect(wrong).toEqual([]);
    },
  );

  it.each(Object.keys(CATALOGUES))(
    '%s: the empty state of a page that says what its module is, titled with the launcher’s name',
    (language) => {
      // Checkpoints titled it "Connect an org to take a checkpoint of it",
      // Forge "Populate your sandbox from a real record", where the launcher
      // and the page's heading say "Checkpoints" and "Forge".
      const catalogue = CATALOGUES[language];
      const wrong: string[] = [];
      for (const [id, file] of Object.entries(TITLED_ONLY)) {
        const name = textOf(catalogue, `nav.${id}`);
        const titled = read(file).emptyStates.some((state) => {
          const title = textsOf(catalogue, state.title);
          return title.length === 1 && title[0] === name;
        });
        if (!titled) wrong.push(`${file}: no empty state titled nav.${id} (${name})`);
      }
      expect(wrong).toEqual([]);
    },
  );

  it('draws each page’s heading with the launcher’s icon', () => {
    // Migration drew a cloud and the assistant two speech bubbles, where the
    // launcher draws a file going up and a robot.
    const wrong: string[] = [];
    for (const item of MODULE_ITEMS) {
      if (!PHRASED.has(item.id) && !ICONED.has(item.id)) continue;
      const launcher = drawnBy(item.icon as ReactElement);
      expect(launcher, item.id).not.toBe('');
      for (const file of PAGES[item.id]?.headings ?? []) {
        for (const header of read(file).headers) {
          const icon = header.icon;
          if (icon === undefined || !ICON_NAMES.includes(icon as IconName)) {
            wrong.push(`${file}:${header.line} draws ${String(icon)}`);
            continue;
          }
          if (drawnBy(createElement(Icon, { name: icon as IconName })) !== launcher) {
            wrong.push(`${file}:${header.line} draws ${icon}, not the launcher's ${item.id} icon`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
