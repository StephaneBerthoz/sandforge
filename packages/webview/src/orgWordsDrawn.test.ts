import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * No page draws what an org said as it came.
 *
 * Salesforce quotes the statement it refuses, with a caret under a word of it:
 * SQL in the middle of a page, which nobody who reads it wrote. What is given
 * to a sentence loses it as i18next writes the sentence (`i18n/countFormat.ts`),
 * what goes through `useRefusalText`, `RefusedText` or `ErrorBanner` there, and
 * the error of a request as it is received (`handlerErrorWords`). Left are the
 * texts a component draws itself.
 *
 * Read from the syntax tree of every component: an error, a reason or a
 * message drawn as text, in a `title` or in an `aria-label`, is named here
 * unless it is what a function of the page returned, the error of a request,
 * or listed below with where its words are made.
 */

const SRC = __dirname;

/** The names under which a text an org may have written goes. */
const MAY_BE_THE_ORGS =
  /(error|reason|message|why|unread|refused|refusal|said|detail|details|problem|failure|cause)$/i;

/** What is drawn under such a name, and is no answer of an org: by file, what it is. */
const OF_THE_PAGE: Readonly<Record<string, readonly string[]>> = {
  // What a list says when it is empty.
  'components/ui/DataTable.tsx': ['emptyMessage'],
  'components/ui/VirtualList.tsx': ['emptyMessage'],
  // Why the page itself broke.
  'components/ui/ErrorBoundary.tsx': ['error?.message'],
  // A fold of the page, and what a tile leads to.
  'components/ui/RunOutcome.tsx': ['detail'],
  'SidePanel.tsx': ['detail'],
  // What whoever wrote the pipeline asks of its approver.
  'pages/Automation/PipelineExecutionView.tsx': ['step.awaitingApproval.message'],
  // The message an administrator gave a validation rule.
  'pages/Autopilot/AutopilotWizard/ValidationRulesReview.tsx': ['rule.message'],
  'pages/Frozen/FrozenLoadTab.tsx': ['rule.message'],
  'pages/Seed/SeedContactPointRulesNotice.tsx': ['rule.message'],
  // The same, and counts of records.
  'pages/Sync/SyncSimulationResults.tsx': ['rule.message', 'totals.refused', 'o.refused'],
  // Of a class deployed: the statement quoted is of the class, for who wrote it.
  'pages/Compare/DeploymentReportView.tsx': ['c.problem', 'f.message'],
};

function componentFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) componentFiles(full, acc);
    else if (entry.name.endsWith('.tsx') && !/\.test\./.test(entry.name)) acc.push(full);
  }
  return acc;
}

/** `node` out of its brackets and its assertions. */
function bare(node: ts.Expression): ts.Expression {
  let inner = node;
  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isNonNullExpression(inner) ||
    ts.isAsExpression(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}

/** What an expression may come to: each branch of a choice, each part of a text. */
function values(node: ts.Expression): ts.Expression[] {
  const of = bare(node);
  if (ts.isConditionalExpression(of)) return [...values(of.whenTrue), ...values(of.whenFalse)];
  if (ts.isTemplateExpression(of)) return of.templateSpans.flatMap((s) => values(s.expression));
  if (!ts.isBinaryExpression(of)) return [of];
  switch (of.operatorToken.kind) {
    case ts.SyntaxKind.AmpersandAmpersandToken:
      return values(of.right);
    case ts.SyntaxKind.BarBarToken:
    case ts.SyntaxKind.QuestionQuestionToken:
    case ts.SyntaxKind.PlusToken:
      return [...values(of.left), ...values(of.right)];
    default:
      return [];
  }
}

const isHookCall = (node: ts.Expression): boolean =>
  ts.isCallExpression(node) && /^use[A-Z]/.test(node.expression.getText().replace(/^.*\./, ''));

/** What a name holds: a value, or what goes under `property` of one. */
interface Given {
  readonly value: ts.Expression;
  readonly property?: string;
}

/**
 * What a file gives each name it declares, a state by what its setter is
 * called with. A parameter, and what is taken out of one, has nothing here.
 */
function givenIn(file: ts.SourceFile): ReadonlyMap<string, readonly Given[]> {
  const given = new Map<string, Given[]>();
  const give = (name: ts.Node | undefined, value: ts.Expression, property?: string): void => {
    if (!name || !ts.isIdentifier(name)) return;
    given.set(name.text, [
      ...(given.get(name.text) ?? []),
      { value, ...(property && { property }) },
    ]);
  };
  /** The state a setter sets. */
  const states = new Map<string, ts.Node>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const { name, initializer } = node;
      if (ts.isObjectBindingPattern(name)) {
        for (const e of name.elements)
          give(e.name, initializer, (e.propertyName ?? e.name).getText());
      } else if (ts.isArrayBindingPattern(name)) {
        const [state, setter] = name.elements.map((e) => (ts.isBindingElement(e) ? e.name : e));
        if (state && setter) states.set(setter.getText(), state);
        if (ts.isCallExpression(initializer)) {
          for (const first of initializer.arguments) give(state, first);
        }
      } else give(name, initializer);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      give(node.left, node.right);
    }
    if (ts.isCallExpression(node)) {
      const state = states.get(node.expression.getText());
      if (state && node.arguments.length > 0) give(state, node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return given;
}

/** The texts a file draws that may be an org's, as they came. */
export function drawnAsTheyCame(name: string, text: string): string[] {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const given = givenIn(file);
  // The error a hook of a request holds went through `handlerErrorWords`.
  const isARequest = (value: ts.Expression): boolean =>
    isHookCall(value) ||
    (ts.isIdentifier(value) &&
      given.get(value.text)?.every((g) => !g.property && isHookCall(bare(g.value))) === true);
  const asItCame = (value: ts.Expression, seen: ReadonlySet<string> = new Set()): boolean => {
    const of = bare(value);
    if (ts.isPropertyAccessExpression(of)) {
      if (!MAY_BE_THE_ORGS.test(of.name.text)) return false;
      const root = bare(of.expression);
      return !(of.name.text === 'error' && isARequest(root));
    }
    if (!ts.isIdentifier(of) || !MAY_BE_THE_ORGS.test(of.text) || seen.has(of.text)) return false;
    const among = new Set([...seen, of.text]);
    return (
      given.get(of.text)?.some(({ value, property }) => {
        if (property === undefined) return values(value).some((v) => asItCame(v, among));
        const from = bare(value);
        // Taken out of the words a function of the page made.
        if (ts.isCallExpression(from) && !isHookCall(from)) return false;
        return !(property === 'error' && isARequest(from));
      }) ?? true
    );
  };
  const drawn: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxExpression(node) && node.expression) {
      const attribute = ts.isJsxAttribute(node.parent) ? node.parent.name.getText() : undefined;
      if (attribute === undefined || attribute === 'title' || attribute === 'aria-label') {
        for (const value of values(node.expression)) {
          if (asItCame(value)) drawn.push(bare(value).getText());
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return drawn;
}

describe('what a component draws', () => {
  it('is no answer of an org as it came', () => {
    const found = componentFiles(SRC).flatMap((full) => {
      const file = relative(SRC, full).split('\\').join('/');
      return drawnAsTheyCame(full, readFileSync(full, 'utf8'))
        .filter((drawn) => !OF_THE_PAGE[file]?.includes(drawn))
        .map((drawn) => `${file}: ${drawn}`);
    });
    expect(found).toEqual([]);
  });

  it('is named when it is one, whichever way it comes to the page', () => {
    const drawn = (body: string): string[] => drawnAsTheyCame('Drawn.tsx', body);

    expect(drawn('const A = ({ reason }) => <p>{reason}</p>;')).toEqual(['reason']);
    expect(drawn('const A = ({ row }) => <p title={row.error ?? ""}>x</p>;')).toEqual([
      'row.error',
    ]);
    expect(
      drawn('const A = () => { const why = said(t) ?? row.reason; return <p>{why}</p>; };'),
    ).toEqual(['why']);
    expect(
      drawn('const A = () => { let said; said = row.message; return <p>{`${said}.`}</p>; };'),
    ).toEqual(['said']);
    expect(
      drawn(
        'const A = () => { const [why, setWhy] = useState(null); setWhy(row.why); return <p>{why}</p>; };',
      ),
    ).toEqual(['why']);
    expect(drawn('const A = () => { const { why } = useRead(); return <p>{why}</p>; };')).toEqual([
      'why',
    ]);

    expect(drawn('const A = ({ row }) => <p>{withoutItsStatement(row.reason)}</p>;')).toEqual([]);
    expect(drawn('const A = () => { const why = t("a"); return <p>{why}</p>; };')).toEqual([]);
    expect(
      drawn('const A = () => { const read = useRead(); return <p>{read.error}</p>; };'),
    ).toEqual([]);
    expect(
      drawn('const A = () => { const { error } = useRead(); return <p>{error}</p>; };'),
    ).toEqual([]);
    expect(drawn('const A = ({ reason }) => <Banner message={reason} />;')).toEqual([]);
  });
});
