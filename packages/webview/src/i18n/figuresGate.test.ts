import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * A label and its colon, a figure and its unit: put together in one place.
 *
 * Pages wrote `{t('sync.simulation.insert')}: 0` and `{seconds}s` by hand, so a
 * French page read "À insérer: 0" and "18.9s" where French writes "À insérer :
 * 0" and "18,9 s". `withColon` (i18n/typography) writes the colon and
 * `formatSeconds`, `formatFileSize`, `formatPercent` and `withUnit`
 * (utils/formatters) the units, each as the interface language does; `semicolon`
 * joins the clauses of a page. Here a page that does it by hand again fails,
 * and so does a text of the catalogues whose colon or unit is stuck to the
 * word before it.
 */

const SRC = join(__dirname, '..');
const EXTENSION = join(SRC, '..', '..', 'extension');

/** Files whose sentences are not read on a page in the interface language, and why. */
const NOT_A_PAGE: Record<string, string> = {
  'components/ui/JsonViewer.tsx': 'JSON, as JSON is written',
  'pages/Autopilot/ControlPanel/NodeRefusals.tsx':
    "an org's code and words, handed to translateError",
  'pages/Autopilot/autopilotRun.ts': "an org's error, kept with its object",
  'pages/DataOps/readRefused.ts': "an org's refusal, its code first, as the org writes it",
  'pages/Forge/ForgeResults.tsx': 'the lines of the report copied in English',
  'pages/Forge/forgeDirectRelationsReport.ts': 'the lines of the report copied in English',
  'pages/Forge/forgeResultsExport.ts': 'the lines of the report copied in English',
  'pages/Frozen/FrozenConfigFile.tsx': 'the lines the extension wrote, handed to SchemaIssueText',
  'pages/Reports/auditTrailExport.ts': 'the cells of the file exported in English',
  'pages/Reports/LineageGraph.tsx': 'a margin handed to the drawing of the graph',
  'pages/Seed/Scenario/ScenarioReview.tsx': "the schema's lines, handed to SchemaIssueText",
  'utils/issueUrl.ts': 'the English of an issue on GitHub',
};

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['test', 'testing', 'locales'].includes(entry.name)) sourceFiles(full, acc);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) acc.push(full);
  }
  return acc;
}

const A_UNIT = /^\s*[KMG]B\s*$/;
const UNIT_AFTER = /^\s?(?:%|(?:ms|min|s|h|[KMG]B)\b)/;
/** `line` is what SchemaIssueText is handed, and words. */
const IN_A_STYLE =
  /^(?:style|line|className|key|d|viewBox|points|transform|gridTemplate\w*|width|height|left|top|minWidth|maxWidth)$/;

/** Whether a node is or sits in a style, a class or a key, which no one reads. */
function unread(node: ts.Node): boolean {
  for (let at: ts.Node | undefined = node; at; at = at.parent) {
    if (ts.isJsxAttribute(at) || ts.isPropertyAssignment(at)) {
      if (IN_A_STYLE.test(at.name.getText())) return true;
    }
    if (ts.isJsxElement(at) && at.openingElement.tagName.getText() === 'style') return true;
  }
  return false;
}

/** `name:line — text` for each label or figure of a file finished by hand. */
function finishedByHand(name: string, text: string, isReport = false): string[] {
  const source = ts.createSourceFile(
    name,
    text,
    ts.ScriptTarget.Latest,
    true,
    name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const report = (node: ts.Node): void => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push(`${name}:${line + 1} — ${node.getText(source).trim().slice(0, 60)}`);
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxElement(node) || ts.isJsxFragment(node)) && !unread(node)) {
      node.children.forEach((child, index) => {
        const before = node.children[index - 1];
        if (
          ts.isJsxExpression(child) &&
          child.expression !== undefined &&
          ts.isStringLiteral(child.expression) &&
          /^\s*: ?$/.test(child.expression.text)
        ) {
          report(child);
          return;
        }
        if (ts.isJsxText(child) && A_UNIT.test(child.text)) {
          report(child);
          return;
        }
        if (!ts.isJsxText(child) || before === undefined || ts.isJsxText(before)) return;
        if (/^\s*:(?:\s|$)/.test(child.text)) report(child);
        else if (ts.isJsxExpression(before) && UNIT_AFTER.test(child.text)) report(child);
      });
    }
    if (
      !isReport &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'join' &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === '; '
    ) {
      report(node);
    }
    if (ts.isTemplateExpression(node) && !isReport && !unread(node)) {
      const by =
        /^: /.test(node.head.text) ||
        node.templateSpans.some(
          ({ literal }) =>
            /^: /.test(literal.text) || /^(?:%|ms|s|h|m|min| [KMG]B)$/.test(literal.text),
        );
      if (by) report(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('a label and its colon, a figure and its unit', () => {
  it('are caught where a page puts them together, and left where no one reads them', () => {
    const page = [
      "const a = <span>{t('a.b')}: {n}</span>;",
      'const b = <span><b>{name}</b>: {n}</span>;',
      'const c = <span>{seconds}s</span>;',
      'const d = <span>{share}%</span>;',
      'const e = `${label}: ${n}`;',
      'const f = `${share}%`;',
      'const g = <i style={{ width: `${share}%` }} key={`${id}: ${n}`} />;',
      "const h = <span>{withColon(t('a.b'))} {formatNumber(n)}</span>;",
      'const i = `${type}:${name}`;',
      "const j = open ? 'a' : 'b';",
      "const k = <span><b>{name}</b>{': '}{n}</span>;",
      'const l = names.length > 0 && `: ${names[0]}`;',
      'const m = <label><input /><span>MB</span></label>;',
      "const n = clauses.join('; ');",
      "const o = clauses.join(semicolon()) + names.join(', ');",
      'const p = <style>.bar {open} width: {share}% {close}</style>;',
      'const q = <style>{`.bar { width: ${share}%` + rest}</style>;',
    ].join('\n');
    expect(finishedByHand('probe.tsx', page).map((one) => one.split(' — ')[0])).toEqual([
      'probe.tsx:1',
      'probe.tsx:2',
      'probe.tsx:3',
      'probe.tsx:4',
      'probe.tsx:5',
      'probe.tsx:6',
      'probe.tsx:11',
      'probe.tsx:12',
      'probe.tsx:13',
      'probe.tsx:14',
    ]);
  });

  it('are written by the helpers on every page', () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((file) => {
      const name = relative(SRC, file).split(sep).join('/');
      if (name === 'components/ui/JsonViewer.tsx') return [];
      return finishedByHand(name, readFileSync(file, 'utf8'), name in NOT_A_PAGE);
    });
    expect(found).toEqual([]);
  });

  it('take each figure from the formatters of the page, which know its language', () => {
    // Those of the shared package write English unless told otherwise: the cost
    // of emptying an org read "42s", and a checkpoint "2.1 MB", in French.
    const english = sourceFiles(SRC)
      .filter((file) => !file.endsWith(join('utils', 'formatters.ts')))
      .filter((file) =>
        [
          ...readFileSync(file, 'utf8').matchAll(/import \{([^}]*)\} from '@sandforge\/shared'/g),
        ].some(([, names]) =>
          /\b(?:withUnit|format(?:Duration|DurationSec|FileSize|Number|Percent|Seconds|SizeMB))\b/.test(
            names,
          ),
        ),
      )
      .map((file) => relative(SRC, file).split(sep).join('/'));
    expect(english).toEqual([]);
  });

  it('are excused in files that exist, and that write one', () => {
    const idle = Object.keys(NOT_A_PAGE).filter((name) => {
      const file = join(SRC, name);
      return !existsSync(file) || finishedByHand(name, readFileSync(file, 'utf8')).length === 0;
    });
    expect(idle).toEqual([]);
  });
});

type Texts = [string, string][];

function flatten(node: Record<string, unknown>, prefix = ''): Texts {
  return Object.entries(node).flatMap(([key, value]): Texts => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object') {
      return flatten(value as Record<string, unknown>, path);
    }
    return typeof value === 'string' ? [[path, value]] : [];
  });
}

/** What a reader of a language sees: the panels, VS Code's messages, the manifest. */
function textsOf(panel: string, host: string): Texts {
  return [
    join(SRC, 'i18n', 'locales', `${panel}.json`),
    join(EXTENSION, 'l10n', `bundle.l10n.${host}.json`),
    join(EXTENSION, `package.nls.${host}.json`),
  ].flatMap((file) => flatten(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>));
}

/** What keeps its own colon in a French sentence: a key of a file, a code of an org, a command. */
const AS_WRITTEN =
  /Developer: Reload Window|\b[A-Z][A-Z_]{3,}:|\bresources:|\bapproved: true|Sforce-Auto-Assign:|\banonymize: false|\bschedules: false/g;

describe('the texts of a language that sets its colon or its units apart', () => {
  it('put a space before a colon and the other high marks in French', () => {
    const stuck = textsOf('fr', 'fr').filter(([, text]) =>
      /[\p{L}\p{N})»}][:;!?](?:\s|$)/u.test(text.replace(AS_WRITTEN, '')),
    );
    expect(stuck).toEqual([]);
  });

  it.each([
    ['fr', 'fr', '%|[KMG]o|min|ms|h|m|s'],
    ['de', 'de', '%|[KMG]B|min|ms|h|m|s'],
    ['es', 'es', '%|[KMG]B|min|ms|h|m|s'],
    ['pt-BR', 'pt-br', '[KMG]B|min|ms|h|m|s'],
  ])('put a space between a figure and its unit in %s', (panel, host, units) => {
    const stuck = new RegExp(`(?:\\}\\}|\\d)(?:${units})(?![\\p{L}\\p{N}])`, 'u');
    expect(textsOf(panel, host).filter(([, text]) => stuck.test(text))).toEqual([]);
  });
});
