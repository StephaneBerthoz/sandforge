/**
 * The texts the sources hand to one argument of a function, read back from
 * its callers.
 *
 * A gate that compares what the product writes with a table of wordings needs
 * every text it may write, and a run says most of them through a list joined,
 * a helper that answers a sentence, or a callback three modules away. This
 * follows the argument back, with the compiler: a name to what it was given, a
 * parameter to what its callers pass, a property to what the objects of its
 * type hold, a call to what the function answers, a list to its items.
 *
 * Each text is given as the sources write it, one template or one sentence at
 * a time, with a hole for whatever is put in it: what goes in the hole is a
 * text of its own when the sources word it too. A choice between two words of
 * a sentence is no hole: the sentence is given once with each.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import ts from 'typescript';

/** One text the sources write, as it stands in them. */
export interface TextWritten {
  /** Its words, cut where something is put in them: `['Copied ', ' of ', '']`. */
  readonly words: readonly string[];
  /** Where it is written: a path of the program's, and a line. */
  readonly at: string;
}

/** An argument whose texts are asked for: the function that takes it, and which it is. */
interface ArgumentSink {
  /** The name of the function, or `Class.method`. */
  readonly of: string;
  readonly argument: number;
}

/** What the objects of a type hold under one of its names: `SeedObjectResult.notes`. */
interface HeldSink {
  /** The type, then the names down to the text, through what is in a list or another object. */
  readonly held: string;
}

export type TextSink = ArgumentSink | HeldSink;

/** What the parameters of a function hold in the call that asked it: the argument, and its own scope. */
interface Scope {
  /** The calls it is within, innermost last. */
  readonly within: readonly ts.Node[];
  readonly bound: ReadonlyMap<ts.Symbol, { readonly value?: ts.Expression; readonly scope: Scope }>;
}

const NOWHERE: Scope = { within: [], bound: new Map() };
/** How many calls deep a helper's own arguments are told from its other callers'. */
const DEEPEST = 4;

/** One way a text may read, and which side of each condition written in it that way takes. */
interface Form {
  readonly words: readonly string[];
  readonly chosen: ReadonlyMap<string, boolean>;
}

/** How many ways a text may read before a condition in it is followed as a text of its own. */
const MOST_FORMS = 16;

/** A form with a text said after it. */
const said = ({ words, chosen }: Form, text: string): Form => ({
  words: [...words.slice(0, -1), words[words.length - 1] + text],
  chosen,
});

/**
 * The ways a form goes on with an expression that is a text of the sources, or
 * a choice between some: `row${one ? '' : 's'}` reads "row" and "rows", and a
 * condition asked twice of one text is answered the same twice. Nothing for
 * any other expression.
 */
function formsOf(node: ts.Expression, form: Form): readonly Form[] | undefined {
  if (ts.isParenthesizedExpression(node)) return formsOf(node.expression, form);
  if (ts.isStringLiteralLike(node)) return [said(form, node.text)];
  if (!ts.isConditionalExpression(node)) return undefined;
  const asked = node.condition.getText();
  const sides = [true, false].flatMap((side) => {
    if ((form.chosen.get(asked) ?? side) !== side) return [];
    const chosen = new Map(form.chosen).set(asked, side);
    return [formsOf(side ? node.whenTrue : node.whenFalse, { words: form.words, chosen })];
  });
  const all: Form[] = [];
  for (const some of sides) {
    if (some === undefined) return undefined;
    all.push(...some);
  }
  return all;
}

/** The names that hold a name or an id: an object's, a template's, an org's, a record's. */
const HOLDS_A_NAME = /(?:[nN]ame|[lL]abel|[a-z]Id|^id)$/;

type Callable = ts.SignatureDeclaration & { body?: ts.Node };
type HeldProperty = ts.PropertyAssignment | ts.ShorthandPropertyAssignment;

/** The program's texts, followed back from the arguments asked for. */
class TextReader {
  readonly found = new Map<ts.Node, readonly TextWritten[]>();
  private readonly checker: ts.TypeChecker;
  // Every index is by name, off the text alone: the compiler is asked only of
  // what a followed text meets, where typing every file would take minutes.
  /** What is put in a name after its declaration, and what is pushed on a list. */
  private readonly assigned = new Map<string, ts.BinaryExpression[]>();
  private readonly pushed = new Map<string, ts.CallExpression[]>();
  /** What objects hold under a property, and the calls of a name. */
  private readonly held = new Map<string, HeldProperty[]>();
  private readonly calls = new Map<string, ts.CallExpression[]>();
  /** Where a name is given as a value, neither called nor declared. */
  private readonly given = new Map<string, ts.Expression[]>();
  /** What is declared of a named type: a property, a parameter, a variable. */
  private readonly typed = new Map<string, string[]>();

  private readonly read = new WeakMap<Scope, Set<ts.Node>>();
  private readonly scopes = new WeakMap<Scope, Map<ts.Node, Scope>>();
  private readonly reaching = new Map<ts.Node, ts.CallExpression[]>();
  private readonly holds = new Map<ts.Symbol, ts.Expression[]>();
  /** The expressions left to follow: a line is made too deep for the stack. */
  private readonly left: Array<{ node: ts.Expression; scope: Scope }> = [];

  constructor(
    program: ts.Program,
    private readonly files: ReadonlySet<ts.SourceFile>,
    private readonly notTheirs: ReadonlySet<string>,
  ) {
    this.checker = program.getTypeChecker();
    for (const file of files) this.index(file);
  }

  /**
   * Follow what one argument of a function is given anywhere in the files, or
   * what every object of a type holds under a name.
   */
  follow(sink: TextSink): void {
    if ('held' in sink) this.readHeld(this.propertyAt(sink.held));
    else {
      const declarations = this.declarationsOf(sink.of);
      if (declarations.length === 0) throw new Error(`Nothing in the files declares ${sink.of}`);
      for (const call of declarations.flatMap((declaration) => this.callsOf(declaration))) {
        this.reach(call.arguments[sink.argument], NOWHERE);
      }
    }
    for (let next = this.left.pop(); next; next = this.left.pop()) {
      this.readOne(next.node, next.scope);
    }
  }

  // ── What the files say of one another ──

  private index(file: ts.SourceFile): void {
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && PUTS_IN.has(node.operatorToken.kind)) {
        const name = nameOf(node.left);
        if (name) add(this.assigned, name, node);
      } else if (ts.isCallExpression(node)) {
        this.indexCall(node);
      } else if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
        if (ts.isIdentifier(node.name)) add(this.held, node.name.text, node);
      } else if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
        const declared = declaredNameOf(node);
        if (declared) add(this.typed, node.typeName.text, declared);
      }
      if (isGivenAsAValue(node)) add(this.given, nameOf(node)!, node);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  private indexCall(node: ts.CallExpression): void {
    const name = nameOf(node.expression);
    if (!name) return;
    add(this.calls, name, node);
    if (name !== 'push' && name !== 'unshift') return;
    if (!ts.isPropertyAccessExpression(node.expression)) return;
    const list = nameOf(node.expression.expression);
    if (list) add(this.pushed, list, node);
  }

  private symbolOf(node: ts.Node): ts.Symbol | undefined {
    const symbol = this.checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? this.checker.getAliasedSymbol(symbol)
      : symbol;
  }

  /** What a name is given after its declaration: assigned, added to its text, pushed on its list. */
  private putIn(symbol: ts.Symbol): ts.Expression[] {
    const assigned = (this.assigned.get(symbol.name) ?? [])
      .filter(({ left }) => this.symbolOf(left) === symbol)
      .map(({ right }) => right);
    const pushed = (this.pushed.get(symbol.name) ?? [])
      .filter(({ expression }) => {
        const list = (expression as ts.PropertyAccessExpression).expression;
        return this.symbolOf(list) === symbol;
      })
      .flatMap((call) => [...call.arguments]);
    return [...assigned, ...pushed];
  }

  /** What the objects of a property's type hold under it. */
  private heldUnder(property: ts.Symbol): ts.Expression[] {
    const known = this.holds.get(property);
    if (known) return known;
    const declarations = new Set<ts.Node>(property.declarations ?? []);
    const values = (this.held.get(property.name) ?? []).flatMap((each) => {
      const type = this.checker.getContextualType(each.parent);
      const asked = type && this.checker.getPropertyOfType(type, property.name);
      const isIts =
        declarations.has(each) || (asked?.declarations ?? []).some((d) => declarations.has(d));
      return isIts ? [ts.isPropertyAssignment(each) ? each.initializer : each.name] : [];
    });
    const initializers = [...declarations].flatMap((declaration) =>
      ts.isPropertyDeclaration(declaration) ? (declaration.initializer ?? []) : [],
    );
    const all = [...values, ...initializers, ...this.putIn(property)];
    this.holds.set(property, all);
    return all;
  }

  /** The property a path of names leads to, from a type the files declare. */
  private propertyAt(at: string): ts.Symbol {
    const [owner, ...names] = at.split('.');
    const declared = [...this.files]
      .flatMap((file) => [...file.statements])
      .find(
        (node): node is ts.InterfaceDeclaration | ts.TypeAliasDeclaration =>
          (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) &&
          node.name.text === owner,
      );
    let type = declared && this.checker.getTypeAtLocation(declared.name);
    let property: ts.Symbol | undefined;
    for (const name of names) {
      const ways = type?.isUnion() ? type.types : type ? [type] : [];
      property = ways
        .map((way) => this.checker.getPropertyOfType(way, name))
        .find((each) => each !== undefined);
      type = property && this.itemOf(this.checker.getTypeOfSymbol(property));
    }
    if (!property) throw new Error(`Nothing in the files declares ${at}`);
    return property;
  }

  /** A type without what stands for nothing, and one item of it when it is a list. */
  private itemOf(type: ts.Type): ts.Type {
    const given = this.checker.getNonNullableType(type);
    const item = this.checker.getIndexTypeOfType(given, ts.IndexKind.Number);
    return item && !(given.flags & ts.TypeFlags.StringLike) ? this.itemOf(item) : given;
  }

  private declarationsOf(name: string): ts.Node[] {
    const [owner, member] = name.split('.');
    const found: ts.Node[] = [];
    for (const file of this.files) {
      for (const node of file.statements) {
        if (member === undefined) {
          if (ts.isFunctionDeclaration(node) && node.name?.text === owner) found.push(node);
        } else if (ts.isClassDeclaration(node) && node.name?.text === owner) {
          found.push(
            ...node.members.filter(
              (each) => ts.isMethodDeclaration(each) && each.name.getText() === member,
            ),
          );
        }
      }
    }
    return found;
  }

  /** The calls that reach a function: its own, and those of what it was given for. */
  private callsOf(declaration: ts.Node): ts.CallExpression[] {
    const known = this.reaching.get(declaration);
    if (known) return known;
    const reached = new Set<ts.Node>([declaration]);
    const calls = new Set<ts.CallExpression>();
    for (const each of reached) {
      const names = this.namesOf(each);
      for (const call of names.flatMap((name) => this.calls.get(name) ?? [])) {
        if (this.checker.getResolvedSignature(call)?.declaration === each) calls.add(call);
      }
      for (const value of names.flatMap((name) => this.given.get(name) ?? [])) {
        const own = signaturesOf(this.checker.getTypeAtLocation(value));
        if (own.some((signature) => signature.declaration === each)) this.askedBy(value, reached);
      }
      if (ts.isArrowFunction(each) || ts.isFunctionExpression(each)) this.askedBy(each, reached);
    }
    const all = [...calls];
    this.reaching.set(declaration, all);
    return all;
  }

  /** The signatures a function is given for, where a type asks for one. */
  private askedBy(value: ts.Expression, reached: Set<ts.Node>): void {
    const asked = this.checker.getContextualType(value);
    for (const { declaration } of asked ? signaturesOf(asked) : []) {
      if (declaration && this.files.has(declaration.getSourceFile())) reached.add(declaration);
    }
  }

  /** The names a function may be called by: its own, that of what holds it, those typed so. */
  private namesOf(declaration: ts.Node): string[] {
    const own = (declaration as ts.NamedDeclaration).name;
    if (own) return [own.getText()];
    for (let node = declaration.parent; node; node = node.parent) {
      if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) {
        return [...new Set(this.typed.get(node.name.text) ?? [])];
      }
      if (isDeclaringAName(node)) return ts.isIdentifier(node.name) ? [node.name.text] : [];
      if (ts.isStatement(node) || ts.isCallExpression(node)) return [];
    }
    return [];
  }

  // ── What an expression says ──

  private reach(node: ts.Expression | undefined, scope: Scope): void {
    if (!node) return;
    const read = this.read.get(scope) ?? new Set();
    this.read.set(scope, read);
    if (read.has(node)) return;
    read.add(node);
    this.left.push({ node, scope });
  }

  /** Keep the words of a text, and follow what is put in them. */
  private keep(node: ts.Expression, scope: Scope): void {
    let forms: readonly Form[] = [{ words: [''], chosen: new Map() }];
    const visit = (each: ts.Expression): void => {
      if (ts.isParenthesizedExpression(each)) return visit(each.expression);
      if (ts.isTemplateExpression(each)) {
        forms = forms.map((form) => said(form, each.head.text));
        for (const { expression, literal } of each.templateSpans) {
          visit(expression);
          forms = forms.map((form) => said(form, literal.text));
        }
        return;
      }
      if (isASum(each)) {
        visit(each.left);
        return visit(each.right);
      }
      const written = forms.map((form) => formsOf(each, form));
      if (written.every((some) => some !== undefined) && written.length <= MOST_FORMS) {
        forms = written.flat();
        return;
      }
      this.reach(each, scope);
      forms = forms.map(({ words, chosen }) => ({ words: [...words, ''], chosen }));
    };
    visit(node);
    if (this.found.has(node)) return;
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    const texts = forms
      .filter(({ words }) => words.some((each) => /\p{L}/u.test(each)))
      .map(({ words }) => ({ words, at: `${file.fileName}:${line + 1}` }));
    this.found.set(node, texts);
  }

  private readOne(node: ts.Expression, scope: Scope): void {
    if (!this.holdsText(node)) return;
    const of = (each: ts.Expression | undefined): void => this.reach(each, scope);
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) this.keep(node, scope);
    else if (isASum(node)) {
      if (!this.isNumber(node)) this.keep(node, scope);
    } else if (isAWrapping(node)) of(node.expression);
    else if (ts.isConditionalExpression(node)) {
      of(node.whenTrue);
      of(node.whenFalse);
    } else if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) of(node.left);
      of(node.right);
    } else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(of);
    else if (ts.isNewExpression(node)) of(node.arguments?.[0]);
    else if (ts.isElementAccessExpression(node)) this.readElement(node, scope);
    else if (ts.isIdentifier(node)) this.readName(node, scope);
    else if (ts.isPropertyAccessExpression(node)) this.readProperty(node);
    else if (ts.isCallExpression(node)) this.readCall(node, scope);
  }

  /** One item of a list, or what a table of the sources holds under one of its names. */
  private readElement({ expression }: ts.ElementAccessExpression, scope: Scope): void {
    this.reach(expression, scope);
    const declaration = this.symbolOf(expression)?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration)) return;
    let table = declaration.initializer;
    while (table && isAWrapping(table)) table = table.expression;
    if (!table || !ts.isObjectLiteralExpression(table)) return;
    for (const each of table.properties) {
      if (ts.isPropertyAssignment(each)) this.reach(each.initializer, scope);
    }
  }

  /** Whether an expression is a text, or a list, a set or an answer to come of some. */
  private holdsText(node: ts.Expression): boolean {
    const isText = (type: ts.Type, deep: number): boolean => {
      if (type.flags & ts.TypeFlags.StringLike) return true;
      if (type.isUnion()) return type.types.some((each) => isText(each, deep));
      if (deep === 0 || !(type.flags & ts.TypeFlags.Object)) return false;
      const items = this.checker.getTypeArguments(type as ts.TypeReference);
      return items.some((each) => isText(each, deep - 1));
    };
    return isText(this.checker.getTypeAtLocation(node), 2);
  }

  private isNumber(node: ts.Expression): boolean {
    return (this.checker.getTypeAtLocation(node).flags & ts.TypeFlags.NumberLike) !== 0;
  }

  private readName(node: ts.Identifier, scope: Scope): void {
    if (HOLDS_A_NAME.test(node.text)) return;
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? this.checker.getShorthandAssignmentValueSymbol(node.parent)
      : this.symbolOf(node);
    if (!symbol) return;
    const bound = scope.bound.get(symbol);
    if (bound) return this.reach(bound.value, bound.scope);
    for (const value of this.putIn(symbol)) this.reach(value, scope);
    const declaration = symbol.valueDeclaration;
    if (!declaration) return;
    if (ts.isVariableDeclaration(declaration)) {
      this.reach(declaration.initializer ?? listLoopedOver(declaration), scope);
    } else if (ts.isParameter(declaration)) {
      this.readParameter(declaration);
    } else if (ts.isBindingElement(declaration)) {
      this.readBinding(declaration, scope);
    }
  }

  /** What the callers of its function give a parameter. */
  private readParameter(parameter: ts.ParameterDeclaration): void {
    const index = parameter.parent.parameters.indexOf(parameter);
    this.reach(parameter.initializer, NOWHERE);
    for (const call of this.callsOf(parameter.parent)) this.reach(call.arguments[index], NOWHERE);
  }

  /** What a name taken out of an object holds. */
  private readBinding(binding: ts.BindingElement, scope: Scope): void {
    this.reach(binding.initializer, scope);
    const pattern = binding.parent;
    const name = binding.propertyName ?? binding.name;
    if (!ts.isObjectBindingPattern(pattern) || !ts.isIdentifier(name)) return;
    if (this.notTheirs.has(name.text)) return;
    this.readHeld(
      this.checker.getPropertyOfType(this.checker.getTypeAtLocation(pattern), name.text),
    );
  }

  private readProperty(node: ts.PropertyAccessExpression): void {
    if (HOLDS_A_NAME.test(node.name.text) || this.notTheirs.has(node.name.text)) return;
    this.readHeld(this.symbolOf(node.name));
  }

  /** What is held under a property the files declare: another's is no word of theirs. */
  private readHeld(property: ts.Symbol | undefined): void {
    const isTheirs = property?.declarations?.some((each) => this.files.has(each.getSourceFile()));
    if (!property || !isTheirs) return;
    for (const value of this.heldUnder(property)) this.reach(value, NOWHERE);
  }

  private readCall(node: ts.CallExpression, scope: Scope): void {
    const called = node.expression;
    const [first] = node.arguments;
    if (this.notTheirs.has(nameOf(called) ?? '')) return;
    const answering = this.implementationOf(node);
    if (answering) {
      const inner = this.scopeOf(node, answering, scope);
      for (const answer of answersOf(answering)) this.reach(answer, inner);
      return;
    }
    if (!ts.isPropertyAccessExpression(called)) return this.reach(first, scope);
    // A method of the language: a list's, a text's, a set's.
    const from = called.expression;
    const mapper = first && this.functionOf(first);
    if (mapper && (called.name.text === 'map' || called.name.text === 'flatMap')) {
      const inner = this.scopeOfEach(node, mapper, from, scope);
      for (const answer of answersOf(mapper)) this.reach(answer, inner);
      return;
    }
    this.reach(from, scope);
    const said = SAID_OF_A_METHOD.get(called.name.text);
    if (said !== undefined) for (const each of node.arguments.slice(said)) this.reach(each, scope);
  }

  /** The function of the files a call answers with. */
  private implementationOf(node: ts.CallExpression): Callable | undefined {
    const declaration = this.checker.getResolvedSignature(node)?.declaration;
    if (!declaration || !this.files.has(declaration.getSourceFile())) return undefined;
    if (hasABody(declaration)) return declaration;
    const symbol = this.symbolOf((declaration as ts.NamedDeclaration).name ?? node.expression);
    return symbol?.declarations?.find(hasABody);
  }

  /** The function given to `map`: written there, or a name for one. */
  private functionOf(node: ts.Expression): Callable | undefined {
    if (hasABody(node)) return node;
    const declaration = this.symbolOf(node)?.valueDeclaration;
    if (!declaration) return undefined;
    if (hasABody(declaration)) return declaration;
    const held = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
    return held && hasABody(held) ? held : undefined;
  }

  /** What the parameters of a function hold in one call: the same scope each time it is asked. */
  private scopeOf(node: ts.CallExpression, callable: Callable, scope: Scope): Scope {
    if (callable.parameters.length === 0) return scope;
    if (scope.within.length >= DEEPEST || scope.within.includes(node)) return NOWHERE;
    return this.scopeOnce(node, scope, () => {
      const bound = new Map(scope.bound);
      callable.parameters.forEach((parameter, index) => {
        const symbol = ts.isIdentifier(parameter.name) && this.symbolOf(parameter.name);
        const value = node.arguments[index] ?? parameter.initializer;
        if (symbol) bound.set(symbol, { scope, ...(value ? { value } : {}) });
      });
      return { within: [...scope.within, node], bound };
    });
  }

  /** What the parameter of a function given to `map` holds: each item of the list. */
  private scopeOfEach(
    node: ts.CallExpression,
    mapper: Callable,
    from: ts.Expression,
    scope: Scope,
  ): Scope {
    const name = mapper.parameters[0]?.name;
    const symbol = name && ts.isIdentifier(name) ? this.symbolOf(name) : undefined;
    if (!symbol) return scope;
    return this.scopeOnce(node, scope, () => ({
      within: scope.within,
      bound: new Map(scope.bound).set(symbol, { value: from, scope }),
    }));
  }

  private scopeOnce(node: ts.Node, scope: Scope, made: () => Scope): Scope {
    const kept = this.scopes.get(scope) ?? new Map<ts.Node, Scope>();
    this.scopes.set(scope, kept);
    const inner = kept.get(node) ?? made();
    kept.set(node, inner);
    return inner;
  }
}

/** The methods of a text or a list whose arguments end in it, from which one on. */
const SAID_OF_A_METHOD: ReadonlyMap<string, number> = new Map([
  ['join', 0],
  ['concat', 0],
  ['replace', 1],
  ['replaceAll', 1],
]);

/** What puts a value in a name. */
const PUTS_IN: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
]);

const isASum = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;

const isAWrapping = (
  node: ts.Node,
): node is ts.ParenthesizedExpression | ts.AsExpression | ts.SpreadElement =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isAwaitExpression(node) ||
  ts.isSpreadElement(node);

const hasABody = (node: ts.Node): node is Callable =>
  ts.isFunctionLike(node) && (node as Callable).body !== undefined;

/** The expressions a function answers with, those it hands out one by one included. */
function answersOf({ body }: Callable): ts.Expression[] {
  if (!body) return [];
  if (!ts.isBlock(body)) return [body as ts.Expression];
  const answers: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if ((ts.isReturnStatement(node) || ts.isYieldExpression(node)) && node.expression) {
      answers.push(node.expression);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return answers;
}

/** The last name of `a`, `a.b` or `this.a.b`. */
function nameOf(node: ts.Node): string | undefined {
  if (ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node)) {
    return nameOf(node.expression);
  }
  if (ts.isIdentifier(node)) return node.text;
  return ts.isPropertyAccessExpression(node) ? node.name.text : undefined;
}

const isDeclaringAName = (
  node: ts.Node,
): node is
  | ts.PropertySignature
  | ts.PropertyDeclaration
  | ts.ParameterDeclaration
  | ts.VariableDeclaration
  | ts.PropertyAssignment
  | ts.MethodSignature =>
  ts.isPropertySignature(node) ||
  ts.isPropertyDeclaration(node) ||
  ts.isParameter(node) ||
  ts.isVariableDeclaration(node) ||
  ts.isPropertyAssignment(node) ||
  ts.isMethodSignature(node);

/** The name declared of a type a node writes, however it wraps it. */
function declaredNameOf(type: ts.TypeNode): string | undefined {
  for (let node: ts.Node = type.parent; node; node = node.parent) {
    if (isDeclaringAName(node)) return ts.isIdentifier(node.name) ? node.name.text : undefined;
    if (!ts.isTypeNode(node)) return undefined;
  }
  return undefined;
}

/** Whether a name stands for its value: given, returned or assigned, not called or read through. */
function isGivenAsAValue(node: ts.Node): node is ts.Expression {
  if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return false;
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return false;
  if (ts.isCallExpression(parent)) return parent.expression !== node;
  return (
    ((ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) &&
      parent.initializer === node) ||
    (ts.isBinaryExpression(parent) && parent.right === node) ||
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isConditionalExpression(parent) ||
    ts.isReturnStatement(parent) ||
    ts.isParenthesizedExpression(parent)
  );
}

/** The list a `for … of` declares its name from. */
function listLoopedOver(declaration: ts.VariableDeclaration): ts.Expression | undefined {
  const loop = declaration.parent.parent;
  return ts.isForOfStatement(loop) ? loop.expression : undefined;
}

function add<K, V>(into: Map<K, V[]>, key: K, value: V): void {
  const known = into.get(key);
  if (known) known.push(value);
  else into.set(key, [value]);
}

/** The signatures of a type, and of each type of a union: a callback given or left out is one. */
function signaturesOf(type: ts.Type): readonly ts.Signature[] {
  return (type.isUnion() ? type.types : [type]).flatMap((each) => each.getCallSignatures());
}

/**
 * The texts the files of a program hand to each of the arguments asked for.
 *
 * @param program - The program, its shared types read from their sources.
 * @param isRead - The files whose calls and texts are followed.
 * @param notTheirs - The functions and the properties whose texts are left
 *   out: an org's own words, or those another table words.
 */
export function textsWritten(
  program: ts.Program,
  sinks: readonly TextSink[],
  isRead: (fileName: string) => boolean,
  notTheirs: ReadonlySet<string> = new Set(),
): TextWritten[] {
  const files = new Set(program.getSourceFiles().filter((file) => isRead(file.fileName)));
  const reader = new TextReader(program, files, notTheirs);
  for (const sink of sinks) reader.follow(sink);
  return [...reader.found.values()].flat().sort((a, b) => (a.at < b.at ? -1 : 1));
}
