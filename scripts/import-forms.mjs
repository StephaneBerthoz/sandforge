import { posix } from 'node:path';
import ts from 'typescript';

/**
 * What a TypeScript source takes from other modules, in every form an import
 * has: named, default, `import * as`, `import(…)` awaited, destructured or
 * chained, and each `export … from`. A gate that follows a function from the
 * file that holds it reads its callers here: one that knew `import { f }`
 * alone let a file take the same function by another form.
 */

/** The TypeScript source a relative import of `file` names; undefined for a package. */
export function moduleFileOf(file, specifier) {
  if (!specifier.startsWith('.')) return undefined;
  const path = posix.normalize(posix.join(posix.dirname(file), specifier));
  return path.endsWith('.ts') ? path : `${path.replace(/\.js$/, '')}.ts`;
}

/** `node`, or what it stands in the parentheses, the `await` or the cast of. */
function whereItStands(node) {
  let at = node;
  while (
    ts.isParenthesizedExpression(at.parent) ||
    ts.isAwaitExpression(at.parent) ||
    ts.isAsExpression(at.parent) ||
    ts.isSatisfiesExpression(at.parent) ||
    ts.isNonNullExpression(at.parent)
  ) {
    at = at.parent;
  }
  return at;
}

/** Whether `id` reads the variable of its name: no key, no member, no type of that name. */
function readsVariable(id) {
  const { parent } = id;
  if (ts.isQualifiedName(parent) || ts.isTypeNode(parent)) return false;
  if (ts.isExportSpecifier(parent)) return (parent.propertyName ?? parent.name) === id;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  return parent.name !== id && parent.propertyName !== id;
}

/**
 * What `source` takes from other modules, one entry a name: `from` as the
 * import writes the module, `name` as that module exports it (`default` for
 * its default export, `*` for all of it, handed on or read in a way that does
 * not say which name), and its `line`. What it is taken as is under `local`
 * (the variable it is held in), `node` (the `held.name` that reads it) or
 * `exportedAs` (the name it is exported again under, `*` for each its own).
 * What is taken as a type alone is left out: it runs nothing.
 *
 * An `import(…)` of a name computed as it runs is not told: no source says
 * which module it reads.
 */
export function takenByImports(source) {
  const taken = [];
  const take = (from, name, node, as = {}) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    taken.push({ from, name, line, ...as });
  };

  /** A module held whole under `name`, a variable or a pattern that takes it apart. */
  const heldAs = (from, name) => {
    if (ts.isIdentifier(name)) {
      const visit = (node) => {
        if (node !== name && ts.isIdentifier(node) && node.text === name.text) {
          if (readsVariable(node)) readWhere(from, node);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    } else if (ts.isObjectBindingPattern(name)) {
      for (const element of name.elements) {
        const key = element.propertyName ?? element.name;
        const named = ts.isIdentifier(key) || ts.isStringLiteralLike(key);
        if (element.dotDotDotToken || !named) take(from, '*', element);
        else if (!ts.isIdentifier(element.name)) take(from, key.text, element);
        else take(from, key.text, element, { local: element.name.text });
      }
    } else {
      take(from, '*', name);
    }
  };

  /** What is read of a module where `node`, an expression that holds it whole, stands. */
  const readWhere = (from, node) => {
    const at = whereItStands(node);
    const { parent } = at;
    if (ts.isExpressionStatement(parent)) return;
    if (ts.isExportSpecifier(parent)) {
      take(from, '*', node, { exportedAs: parent.name.text });
    } else if (ts.isPropertyAccessExpression(parent) && parent.expression === at) {
      const then = ts.isCallExpression(node) && at === node && parent.name.text === 'then';
      if (!then) return take(from, parent.name.text, parent, { node: parent });
      const [run] = ts.isCallExpression(parent.parent) ? parent.parent.arguments : [];
      if (!run || !(ts.isArrowFunction(run) || ts.isFunctionExpression(run))) {
        take(from, '*', node);
      } else if (run.parameters.length > 0) {
        heldAs(from, run.parameters[0].name);
      }
    } else if (
      ts.isElementAccessExpression(parent) &&
      parent.expression === at &&
      ts.isStringLiteralLike(parent.argumentExpression)
    ) {
      take(from, parent.argumentExpression.text, parent, { node: parent });
    } else if (ts.isVariableDeclaration(parent) && parent.initializer === at) {
      heldAs(from, parent.name);
    } else {
      take(from, '*', node);
    }
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const from = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (!clause || clause.isTypeOnly) return;
      if (clause.name) take(from, 'default', clause.name, { local: clause.name.text });
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) heldAs(from, bindings.name);
      else if (bindings) {
        for (const element of bindings.elements) {
          if (element.isTypeOnly) continue;
          const name = (element.propertyName ?? element.name).text;
          take(from, name, element, { local: element.name.text });
        }
      }
      return;
    }
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const from = node.moduleSpecifier.text;
      const clause = node.exportClause;
      if (node.isTypeOnly) return;
      if (!clause) take(from, '*', node, { exportedAs: '*' });
      else if (ts.isNamespaceExport(clause)) {
        take(from, '*', clause, { exportedAs: clause.name.text });
      } else {
        for (const element of clause.elements) {
          if (element.isTypeOnly) continue;
          const name = (element.propertyName ?? element.name).text;
          take(from, name, element, { exportedAs: element.name.text });
        }
      }
      return;
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [from] = node.arguments;
      if (from && ts.isStringLiteralLike(from)) readWhere(from.text, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return taken;
}
