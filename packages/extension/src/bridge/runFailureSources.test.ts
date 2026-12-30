import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  runFailureWords,
  runReactionReasonKeys,
  runReactionReasonWords,
  withRunFileStops,
} from '@sandforge/shared';

/**
 * Why a run failed is one line, written in English where the run ends, and
 * shown by Live Operations and by the page the run was started from. What an
 * org answered is shown as it came; what SandForge says itself has its words
 * in `run-failures.ts`, for a page to say it in its own language. Every line a
 * handler ends a run on is read here from its source, so that a new one
 * without words fails, and one reworded where it is written is reworded there.
 */
const HANDLERS = path.join(__dirname, 'handlers');
const MODULES = path.join(__dirname, '..', 'modules');

/** Each hole of a sentence, as what it may hold: a count, or a name. */
const HELD = ['3', 'Account', 'rewind', 'undo'];
const HOLE = '\u25a1';

const parsed = (file: string): ts.SourceFile =>
  ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);

/**
 * The sentences an expression may come to, a hole for what is not written in
 * it: each branch of a choice, and a constant of the file by what it is set to.
 */
function sentencesOf(node: ts.Node, consts: ReadonlyMap<string, ts.Expression>): string[] {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) {
    return sentencesOf(node.expression, consts);
  }
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    return [node.head.text + node.templateSpans.map(({ literal }) => HOLE + literal.text).join('')];
  }
  if (ts.isConditionalExpression(node)) {
    return [...sentencesOf(node.whenTrue, consts), ...sentencesOf(node.whenFalse, consts)];
  }
  if (ts.isBinaryExpression(node)) {
    const [left, right] = [sentencesOf(node.left, consts), sentencesOf(node.right, consts)];
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return (left.length > 0 ? left : [HOLE]).flatMap((start) =>
        (right.length > 0 ? right : [HOLE]).map((end) => start + end),
      );
    }
    return [...left, ...right];
  }
  const set = ts.isIdentifier(node) ? consts.get(node.text) : undefined;
  return set === undefined ? [] : sentencesOf(set, new Map());
}

/** The constants of a file, by name: the last of one name set twice is read, as each is a reason. */
function constantsOf(source: ts.SourceFile): Map<string, ts.Expression> {
  const consts = new Map<string, ts.Expression>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      consts.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return consts;
}

/** The sentences each call of `source` that `reasonOf` reads one from may give it. */
function reasonsOf(
  source: ts.SourceFile,
  reasonOf: (call: ts.CallExpression | ts.NewExpression) => ts.Expression | undefined,
): string[] {
  const consts = constantsOf(source);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const reason = reasonOf(node);
      if (reason) found.push(...sentencesOf(reason, consts));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.filter((said) => /[a-z]{2}/i.test(said.replaceAll(HOLE, '')));
}

/** `said` with its holes filled, in each way they may be. */
function* filled(said: string): Generator<string> {
  const at = said.indexOf(HOLE);
  if (at === -1) yield said;
  else {
    for (const held of HELD) yield* filled(said.slice(0, at) + held + said.slice(at + 1));
  }
}
const worded = (said: string, words: (text: string) => unknown): boolean =>
  [...filled(said)].some((text) => words(text) !== undefined);

/** What ends a run as failed in Live Operations: its reason comes first, or after the id of the run. */
function reasonOfFailure(call: ts.CallExpression | ts.NewExpression): ts.Expression | undefined {
  const { expression, arguments: given } = call;
  if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== 'fail')
    return undefined;
  const on = expression.expression.getText();
  if (/(?:^|\.)(?:liveT|t)racker$/.test(on)) return given?.[1];
  return on === 'live' ? given?.[0] : undefined;
}

const sourcesOf = (folder: string): string[] =>
  readdirSync(folder)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => path.join(folder, name));

describe('why a run failed', () => {
  const reasons = sourcesOf(HANDLERS).flatMap((file) =>
    reasonsOf(parsed(file), reasonOfFailure).map((said) => [path.basename(file), said] as const),
  );

  it('is read from the handlers that end a run', () => {
    expect(new Set(reasons.map(([file]) => file)).size).toBeGreaterThanOrEqual(8);
    expect(reasons.map(([, said]) => said)).toEqual(
      expect.arrayContaining([
        'No record could be synced.',
        `The org refused the ${HOLE} record(s)`,
        `Nothing the ${HOLE} set out to write went through: its result says why.`,
      ]),
    );
  });

  it.each(reasons)('%s: "%s" has words in every language', (_file, said) => {
    expect(
      worded(said, (text) => {
        let known = false;
        withRunFileStops(text, () => {
          known = true;
          return '';
        });
        return known ? true : runFailureWords(text);
      }),
    ).toBe(true);
  });

  it.each([
    ['SeedOpsHandler.ts', "'The seed wrote no records.'", 'The seed wrote no records.'],
    [
      'AutomationHandler.ts',
      '`Pipeline ran out of time: sandforge.pipeline.timeout stopped it after ${pipelineTimeout} ms.`',
      'Pipeline ran out of time: sandforge.pipeline.timeout stopped it after 30000 ms.',
    ],
  ])('%s: %s, built before the run ends, has words too', (file, written, said) => {
    expect(readFileSync(path.join(HANDLERS, file), 'utf8')).toContain(written);
    expect(runFailureWords(said)).toBeDefined();
  });

  it('of a Sync run stopped before its first write is the sentence its reads throw', () => {
    const thrown = ['matchedParents.ts', 'relatedRecords.ts'].flatMap((file) =>
      reasonsOf(parsed(path.join(MODULES, 'sync', file)), (call) =>
        ts.isNewExpression(call) && call.expression.getText() === 'Error'
          ? call.arguments?.[0]
          : undefined,
      ).filter((said) => said.endsWith('.')),
    );
    // One for a field an object cannot be matched on, one for each read that broke.
    expect(thrown).toHaveLength(3);
    const causes = readFileSync(path.join(MODULES, 'sync', 'targetWriteFields.ts'), 'utf8');
    for (const cause of ['a formula', 'a number with decimals', 'a text area', 'encrypted']) {
      expect(causes).toContain(`'${cause}'`);
      expect(
        runFailureWords(
          thrown[0].replace(HOLE, 'Product2').replace(HOLE, 'Family').replace(HOLE, cause),
        )?.cause,
      ).toBeDefined();
    }
    for (const said of thrown.slice(1)) expect(worded(said, runFailureWords)).toBe(true);
  });
});

describe('why the count of what the org did is not whole', () => {
  it('has words for each reason the read gives', () => {
    const file = path.join(MODULES, 'audit', 'orgReaction.ts');
    const reasons = reasonsOf(parsed(file), (call) =>
      call.expression.getText() === 'notObserved' && call.arguments?.[0].getText() === "'failed'"
        ? call.arguments[1]
        : undefined,
    );
    expect(reasons.length).toBeGreaterThanOrEqual(5);
    // `cutWords` is a constant of the file, read into the sentence it opens.
    const read = reasons.map((said) =>
      said.replace(HOLE + ' before', 'cut at its budget of 3 requests before'),
    );
    expect(read.filter((said) => !worded(said, runReactionReasonWords))).toEqual([]);
    const source = readFileSync(file, 'utf8');
    expect(source).toContain('`cut at its budget of ${most} requests`');
    expect(readFileSync(path.join(HANDLERS, 'RunReactionHandler.ts'), 'utf8')).toContain(
      '`the read stopped at its limit of ${AUTOMATION_MOST} requests`',
    );
    expect(readFileSync(path.join(HANDLERS, 'keptReactionRun.ts'), 'utf8')).toContain(
      "'the file of this machine that kept the ids of its records is gone'",
    );
    expect(runReactionReasonKeys().length).toBeGreaterThanOrEqual(7);
  });
});
