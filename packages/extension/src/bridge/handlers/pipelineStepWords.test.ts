import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { stepWordings } from '@sandforge/shared';

/**
 * What a step says is kept with its run in English, and the Automation page
 * reads it piece by piece (`stepPieces`) to say it in its own language. A
 * sentence written here that no wording holds would be shown in English to a
 * reader of another: every group of words a step may write is looked for in
 * the wordings.
 */
const SRC = join(__dirname, '..', '..');
const WRITERS: readonly string[] = [
  'bridge/handlers/pipelineSteps.ts',
  'bridge/handlers/anonymizePipeline.ts',
  'modules/automation/pipelineDryRun.ts',
  'modules/automation/StepExecutor.ts',
  'modules/automation/PipelineOrchestrator.ts',
  'modules/automation/PipelineBuilder.ts',
  'modules/automation/ConditionalRouter.ts',
  'modules/automation/ApprovalGate.ts',
  'modules/automation/PipelineHistory.ts',
  'bridge/handlers/seedPipeline.ts',
  'bridge/handlers/pipelineSyncMode.ts',
  'core/common/cronSchedule.ts',
];

/** What those files write that no page shows as a step's words, each with why. */
const WHICH_ORG = 'which org a step without one is to be given: its page says the step needs one';
const ELSEWHERE: Readonly<Record<string, string>> = {
  'the org it backs up': WHICH_ORG,
  'the org it checks': WHICH_ORG,
  'the org it compares from': WHICH_ORG,
  'the org it compares with': WHICH_ORG,
  'the org it masks': WHICH_ORG,
  'the org it rewinds': WHICH_ORG,
  'the org it seeds': WHICH_ORG,
  'the org it takes': WHICH_ORG,
  'the source org of its configuration': WHICH_ORG,
  'the target org of its configuration': WHICH_ORG,
  'its configuration is not one': 'said in the brackets of a step that does not read',
};

/** A wording as each of the texts it stands for: its choices taken one after the other, its holes left out. */
function written(said: string): string[] {
  const choice = /\[([^\]]*)\]/.exec(said);
  if (!choice) return [said];
  const [whole, forms] = choice;
  return forms
    .split('|')
    .flatMap((form) =>
      written(said.slice(0, choice.index) + form + said.slice(choice.index + whole.length)),
    );
}

/** What sets two groups of words apart: a hole (□ in a text read from a file), a sign, a quote. */
const APART = /\{\{[^}]*\}\}|□|[.,;:()"'’—]+(?=[\s□]|$)|(?<=^|\s)["'(—]+/;
const groupsOf = (text: string): string[] =>
  text
    .split(new RegExp(APART, 'g'))
    .map((group) => group.trim().toLowerCase())
    .filter((group) => /[a-z]{2,} [a-z]/.test(group));

/** Every text a file writes, `+` joined and what it puts in as a hole. */
function textsOf(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(SRC, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const texts: string[] = [];
  const read = (node: ts.Expression): string | undefined => {
    if (ts.isParenthesizedExpression(node)) return read(node.expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) {
      for (const { expression } of node.templateSpans) visit(expression);
      return node.head.text + node.templateSpans.map((span) => `□${span.literal.text}`).join('');
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const [left, right] = [read(node.left), read(node.right)];
      if (left === undefined && right === undefined) return undefined;
      return `${left ?? '□'}${right ?? '□'}`;
    }
    visit(node);
    return undefined;
  };
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node)) return;
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateExpression(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    ) {
      const text = read(node as ts.Expression);
      if (text !== undefined) texts.push(text);
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return texts;
}

describe('what a step of a pipeline writes', () => {
  const known = stepWordings().flatMap(written).join('\n').toLowerCase();

  it.each(WRITERS)('is worded for every language of the page: %s', (file) => {
    const unknown = [...new Set(textsOf(file).flatMap(groupsOf))].filter(
      (group) => !known.includes(group) && !(group in ELSEWHERE),
    );
    expect(unknown).toEqual([]);
  });
});
