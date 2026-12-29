import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { forgeGapDetailShown } from '@sandforge/shared';

/*
 * Every entry the readers of gaps give a gap's detail, read from their
 * sources, is one Review says in words (`FORGE_GAP_DETAIL_KEYS`): the tab
 * printed an entry it had no label for under its code name, and a dry run's
 * collision gap read `notLinked true` beside `linkedToTheRecordItNames true`.
 */

/** This folder, where the readers are. */
const HERE = __dirname;

/** The modules that build gaps, from this folder. */
const READERS = [
  'TargetGapReader.ts',
  'ForgeExecutor.ts',
  'privateContacts.ts',
  'uniquePersonalFields.ts',
  'personAccountGaps.ts',
  join('stages', 'SimulationGaps.ts'),
  join('stages', 'SimulatedSecondPass.ts'),
  join('rehearsal', 'rehearsalGaps.ts'),
];

/** The names an object literal gives, its conditional spreads' included. */
function namesOf(node: ts.Node, names: Set<string>): void {
  if (ts.isObjectLiteralExpression(node)) {
    for (const property of node.properties) {
      if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
        if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) {
          names.add(property.name.text);
        }
      } else if (ts.isSpreadAssignment(property)) {
        namesOf(property.expression, names);
      }
    }
    return;
  }
  if (ts.isParenthesizedExpression(node)) namesOf(node.expression, names);
  else if (ts.isConditionalExpression(node)) {
    namesOf(node.whenTrue, names);
    namesOf(node.whenFalse, names);
  } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    if (ts.isBlock(node.body)) {
      const returns = (inner: ts.Node): void => {
        if (ts.isReturnStatement(inner) && inner.expression) namesOf(inner.expression, names);
        else if (!ts.isFunctionLike(inner)) ts.forEachChild(inner, returns);
      };
      ts.forEachChild(node.body, returns);
    } else namesOf(node.body, names);
  }
}

/**
 * The entries a source gives a detail: of every object literal under a
 * `detail` property, a `detail` variable, or a function so named.
 */
function detailEntriesOf(file: string): Set<string> {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  const names = new Set<string>();
  const named = (name: ts.Node): boolean => ts.isIdentifier(name) && name.text === 'detail';
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && named(node.name)) namesOf(node.initializer, names);
    if (ts.isVariableDeclaration(node) && named(node.name) && node.initializer) {
      namesOf(node.initializer, names);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

describe("the entries of a gap's detail", () => {
  it('are each one Review says in words, whichever reader gives it', () => {
    const unsaid = READERS.flatMap((reader) =>
      [...detailEntriesOf(join(HERE, reader))]
        .filter((name) => forgeGapDetailShown(name) === undefined)
        .map((name) => `${reader}: ${name}`),
    );

    expect(unsaid).toEqual([]);
  });

  it('are read from the readers, which give the ones Review must say', () => {
    // The scan reads what it should: a reader's entries are found.
    expect([...detailEntriesOf(join(HERE, 'uniquePersonalFields.ts'))]).toEqual(
      expect.arrayContaining(['colliding', 'notLinked']),
    );
    expect([...detailEntriesOf(join(HERE, 'rehearsal', 'rehearsalGaps.ts'))]).toEqual(
      expect.arrayContaining(['statusCode', 'rowsOfTheRun', 'linkedToTheRecordItNames']),
    );
    expect([...detailEntriesOf(join(HERE, 'TargetGapReader.ts'))]).toEqual(
      expect.arrayContaining(['filterOptional', 'budgetRead', 'editOn', 'assign']),
    );
  });
});
