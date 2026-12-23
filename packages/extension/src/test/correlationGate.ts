import { join, relative, sep } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Correlation gate.
 *
 * The webview matches an answer to its request by `correlationId` and reads a
 * falsy one as "no correlation" (`useMessageResponse`). An error that names no
 * request, a fabricated one, or `''` is therefore claimed by the wrong request
 * or silently dropped. `HandlerTypes.ts` makes the proof a type: the only
 * origin a response or an error accepts is an `InboundRequest`, whose id is a
 * branded `RequestId`, or an `UncorrelatedOrigin` whose reason list is empty.
 *
 * tsc rejects every unbranded origin (a literal, a spread that rewrites the id,
 * `{} as BaseMessage`, a free-form reason). What tsc cannot reject is an
 * unsound escape — a cast to the brand, `any`, `never`, a suppressed
 * diagnostic — or an error posted around the typed helpers altogether. This
 * gate rejects those, reading the TypeScript AST with the type checker: a
 * comment is trivia and a string is a literal node, so neither can ever count
 * as a call, a cast or an emission.
 *
 * Every rule is proven red on a probe (see "the gate itself") before it is
 * trusted green on the real tree.
 */

// `bridge/handlerErrorChannels*.test.ts` run this gate in `test:correlation`
// (`validate`, and CI on ubuntu), not in the extension's unit test runs. It
// reads the same tree on every system, and the macOS runner went past its
// three minutes. It executes no production code, so it adds nothing to the
// coverage run, while V8 coverage slows its synchronous type-checking pass
// (about 2.5x locally) enough to starve vitest's worker RPC on a two-core
// runner: "Timeout calling onTaskUpdate" failed the ubuntu coverage step.
const EXT_ROOT = join(__dirname, '..', '..');
const SRC_ROOT = join(EXT_ROOT, 'src');

/**
 * A path as TypeScript writes it: forward slashes, on every platform.
 *
 * `ts.SourceFile.fileName` and every path TypeScript hands the compiler host
 * use `/`, Windows included, while `path.join` builds `\` there. Comparing the
 * two raw left the probe unread and `HandlerTypes.ts` unrecognised on the
 * windows-latest runner — no finding on a probe built to produce 21, and two
 * false ones on the real tree. Every path this gate compares goes through here.
 */
export const toTsPath = (p: string): string => p.replace(/\\/g, '/');
export const HANDLER_TYPES = toTsPath(join(SRC_ROOT, 'bridge', 'handlers', 'HandlerTypes.ts'));
export const PROBE = toTsPath(join(SRC_ROOT, 'bridge', 'handlers', '__correlationProbe.ts'));

/** Declarations whose `unique symbol` type is a correlation brand. */
const BRAND_DECLARATIONS = ['requestIdBrand', 'UNCORRELATED'];

/** The only places a type assertion may produce a correlation brand. */
const SANCTIONED_MINTS = [
  'bridge/MessageRouter.ts#MessageRouter.route',
  'bridge/handlers/HandlerTypes.ts#syntheticRequest',
];

/** Functions whose every call site is pinned below. */
const PINNED_FUNCTIONS = ['syntheticRequest', 'uncorrelated'];

/**
 * Every extension-initiated run that stands in for a request: `<site>:<kind>`.
 * Adding one is a reviewed edit of this list.
 */
const SYNTHETIC_CALL_SITES = [
  'bridge/ExtensionHandlers.ts#ExtensionHandlers.replayQueuedOperation:offline-replay',
  'bridge/handlers/SyncOpsHandler.ts#SyncOpsHandler.executeScheduled:sync:schedule',
  'bridge/handlers/SyncOpsHandler.ts#SyncOpsHandler.executeScheduled:sync:pipeline',
  'bridge/handlers/SyncOpsHandler.ts#SyncOpsHandler.simulateForPipeline:sync:pipeline',
  'bridge/handlers/SeedOpsHandler.ts#SeedOpsHandler.seedForPipeline:seed:pipeline',
];

/** Every call to `uncorrelated` — none: `UncorrelatedReason` is `never`. */
const UNCORRELATED_CALL_SITES: readonly string[] = [];

/** Helpers that emit a channel and stamp `correlationId` from a branded origin. */
const BASE_SINKS: Readonly<Record<string, { channel: number; origin: number }>> = {
  'bridge/handlers/HandlerTypes.ts#sendHandlerError': { channel: 2, origin: 3 },
  'bridge/handlers/HandlerTypes.ts#buildResponse': { channel: 2, origin: 1 },
};

/**
 * Error channels emitted outside the typed helpers, each for a stated reason:
 * - `bridge:error` is the envelope rejection, posted before any handler runs;
 *   it echoes the raw id when one can be read, and `useMessageResponse`
 *   matches it on `correlationId` only, never by timing.
 * - `forge:error` is an in-process EventEmitter event of ForgeOrchestrator;
 *   nothing forwards it to the webview (the handler reports the rethrown
 *   error through `sendHandlerError`).
 */
const ERROR_CHANNEL_EXCEPTIONS = [
  'bridge/MessageBroker.ts#MessageBroker.postBridgeError:bridge:error',
  'modules/forge/ForgeOrchestrator.ts#ForgeOrchestrator.execute:forge:error',
];

/**
 * Success answers built by hand rather than through `buildResponse`, as
 * `<site>:<channel>`. Five are pushes no request asked for: the AI status feed,
 * a real-time session's change of state and the settings told again when
 * `sandforge.forge.graphView` changes, through `broker.postToWebview`, and
 * the org list sent on a change and after the launcher imported an org new in
 * the CLI, through `SidebarViewProvider.postMessage`. The
 * other three answer the sidebar's raw,
 * unenveloped requests (`sidebar:requestOrgs`, `sidebar:requestSettings`,
 * `i18n:locale`), which reach `SidebarViewProvider` without a branded origin
 * to hand `buildResponse`; the locale answer copies the request id by hand,
 * the other two are matched by type. A ninth is a reviewed edit of this list:
 * an answer to a broker request belongs in `buildResponse`, which stamps the id
 * from the branded origin.
 */
const RESPONSE_BROADCAST_SITES = [
  'composition/aiComposition.ts#postAIStatus:ai:status:response',
  'bridge/handlers/RealtimeHandler.ts#RealtimeHandler.pushStatus:realtime:status:response',
  'bridge/handlers/SettingsHandler.ts#SettingsHandler.postSettings:settings:response',
  'extension.ts#activate:org:list:response',
  'providers/SidebarViewProvider.ts#SidebarViewProvider.answerLocaleRequest:i18n:locale:response',
  'providers/SidebarViewProvider.ts#SidebarViewProvider.importNewCliOrg:org:list:response',
  'providers/SidebarViewProvider.ts#SidebarViewProvider.resolveWebviewView:org:list:response',
  'providers/SidebarViewProvider.ts#SidebarViewProvider.resolveWebviewView:settings:response',
];

/**
 * The only writers of `correlationId`: the two helpers, the envelope
 * rejection, and the sidebar's raw locale answer (it bypasses the broker).
 */
const CORRELATION_WRITERS = [
  'bridge/MessageBroker.ts#MessageBroker.postBridgeError',
  'bridge/handlers/HandlerTypes.ts#buildResponse',
  'bridge/handlers/HandlerTypes.ts#sendHandlerError',
  'providers/SidebarViewProvider.ts#SidebarViewProvider.answerLocaleRequest',
];

/**
 * A diagnostic about correlation names one of these: an alias when tsc reports
 * the parameter, or the brand itself when it elaborates a property
 * (`Type 'string' is not assignable to type 'string & { readonly [requestIdBrand]: true; }'`).
 */
const TYPE_NAMES =
  /\b(RequestId|InboundRequest|ErrorOrigin|UncorrelatedOrigin|UncorrelatedReason|SyntheticRequestKind|requestIdBrand|UNCORRELATED)\b/;

const relPath = (fileName: string): string => relative(SRC_ROOT, fileName).split(sep).join('/');

/** What the bundle can ship: tests and `src/test/` fabricate requests on purpose. */
function isProductionFile(fileName: string): boolean {
  const r = relPath(fileName);
  return (
    !r.startsWith('..') &&
    !r.startsWith('test/') &&
    !r.includes('node_modules') &&
    !r.endsWith('.test.ts')
  );
}

// ── Program ────────────────────────────────────────────────────────────────

const sourceCache = new Map<string, ts.SourceFile>();
let baseProgram: ts.Program | undefined;

/** The production program, optionally with in-memory files (probes, mutations). */
function loadProgram(overrides: Readonly<Record<string, string>> = {}): ts.Program {
  const { config } = ts.readConfigFile(join(EXT_ROOT, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, EXT_ROOT);
  const options = { ...parsed.options, noEmit: true };
  const host = ts.createCompilerHost(options, true);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (f) => overrides[toTsPath(f)] ?? readFile(f);
  host.fileExists = (f) => toTsPath(f) in overrides || fileExists(f);
  host.getSourceFile = (f, language, onError, create) => {
    const text = overrides[toTsPath(f)];
    if (text !== undefined) return ts.createSourceFile(f, text, language, true);
    let sf = sourceCache.get(f);
    if (!sf) {
      sf = getSourceFile(f, language, onError, create);
      if (sf) sourceCache.set(f, sf);
    }
    return sf;
  };
  const rootNames = [...new Set([...parsed.fileNames, ...Object.keys(overrides)])];
  const program = ts.createProgram({ rootNames, options, host, oldProgram: baseProgram });
  if (Object.keys(overrides).length === 0) baseProgram = program;
  return program;
}

// ── Analysis ───────────────────────────────────────────────────────────────

export interface Analysis {
  /** Violations: `<rule> <file>:<line> <site> — <detail>`. */
  findings: string[];
  /** Sanctioned mints actually seen (guards the guard). */
  mints: string[];
  /** Pinned calls actually seen, `<site>:<kind>`. */
  syntheticCalls: string[];
  uncorrelatedCalls: string[];
  /** Error-channel literals accepted through a sink, `<site>:<channel>`. */
  sinkChannels: string[];
  /** `sendHandlerError` channel arguments (for the `:response` rule). */
  handlerErrorChannels: string[];
  exceptionsSeen: string[];
  correlationWriters: string[];
  /** Hand-built `:response` literals accepted at a listed site, `<site>:<channel>`. */
  responseBroadcasts: string[];
}

/** `<file>#<callable>`, with the class for members: `bridge/handlers/SyncOpsHandler.ts#SyncOpsHandler.executeScheduled`. */
function siteName(node: ts.Node): string {
  const file = relPath(node.getSourceFile().fileName);
  const className = (member: ts.Node): string => {
    const owner = member.parent;
    return ts.isClassLike(owner) && owner.name ? `${owner.name.text}.` : '';
  };
  let container: string | undefined;
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) return `${file}#${n.name.text}`;
    if (
      (ts.isMethodDeclaration(n) ||
        ts.isGetAccessorDeclaration(n) ||
        ts.isSetAccessorDeclaration(n)) &&
      n.name
    ) {
      return `${file}#${className(n)}${n.name.getText()}`;
    }
    if (ts.isConstructorDeclaration(n)) return `${file}#${className(n)}constructor`;
    if (
      (ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n)) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
    ) {
      return `${file}#${ts.isPropertyDeclaration(n) ? className(n) : ''}${n.name.text}`;
    }
    if (
      !container &&
      (ts.isClassLike(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) &&
      n.name
    ) {
      container = n.name.text;
    }
  }
  return `${file}#${container ?? '<module>'}`;
}

const lineOf = (node: ts.Node): number =>
  node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;

function analyze(
  program: ts.Program,
  overrides: Readonly<Record<string, string>>,
  only: ReadonlySet<string>,
): Analysis {
  const checker = program.getTypeChecker();
  const out: Analysis = {
    findings: [],
    mints: [],
    syntheticCalls: [],
    uncorrelatedCalls: [],
    sinkChannels: [],
    handlerErrorChannels: [],
    exceptionsSeen: [],
    correlationWriters: [],
    responseBroadcasts: [],
  };
  const report = (rule: string, node: ts.Node, detail: string): void => {
    out.findings.push(
      `${rule} ${relPath(node.getSourceFile().fileName)}:${lineOf(node)} ${siteName(node)} — ${detail}`,
    );
  };

  // Brands, resolved from their declarations — not from their names in text.
  const handlerTypes = program.getSourceFile(HANDLER_TYPES);
  if (!handlerTypes) throw new Error('HandlerTypes.ts is not in the program');
  const brands = new Set<string>();
  const pinned = new Map<ts.Symbol, string>();
  handlerTypes.forEachChild(function visit(n): void {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      BRAND_DECLARATIONS.includes(n.name.text)
    ) {
      const t = checker.getTypeAtLocation(n.name);
      if (t.flags & ts.TypeFlags.UniqueESSymbol)
        brands.add(String((t as ts.UniqueESSymbolType).escapedName));
    }
    if (ts.isFunctionDeclaration(n) && n.name && PINNED_FUNCTIONS.includes(n.name.text)) {
      const s = checker.getSymbolAtLocation(n.name);
      if (s) pinned.set(s, n.name.text);
    }
    n.forEachChild(visit);
  });
  if (brands.size !== BRAND_DECLARATIONS.length || pinned.size !== PINNED_FUNCTIONS.length) {
    throw new Error(
      `correlation brands not found in HandlerTypes.ts (brands ${brands.size}, pinned ${pinned.size})`,
    );
  }

  // Does a value of this type carry a brand anywhere a caller can reach it?
  const done = new Map<ts.Type, boolean>();
  const active = new Set<ts.Type>();
  const inRepo = (s: ts.Symbol): boolean =>
    (s.declarations ?? []).some((d) => {
      const f = d.getSourceFile().fileName;
      return !f.includes('/node_modules/') && !/\/lib\.[\w.]*\.d\.ts$/.test(f);
    });
  const walk = (type: ts.Type): { brand: boolean; cyclic: boolean } => {
    const cached = done.get(type);
    if (cached !== undefined) return { brand: cached, cyclic: false };
    if (active.has(type)) return { brand: false, cyclic: true };
    active.add(type);
    let cyclic = false;
    const sub = (t: ts.Type): boolean => {
      const r = walk(t);
      cyclic ||= r.cyclic;
      return r.brand;
    };
    const props = checker.getPropertiesOfType(type);
    const brand =
      (type.isUnionOrIntersection() && type.types.some(sub)) ||
      props.some((p) => brands.has(String(p.escapedName))) ||
      props.some((p) => inRepo(p) && sub(checker.getTypeOfSymbol(p))) ||
      (!!(type.flags & ts.TypeFlags.Object) &&
        !!((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) &&
        checker.getTypeArguments(type as ts.TypeReference).some(sub)) ||
      [...type.getCallSignatures(), ...type.getConstructSignatures()].some((s) =>
        sub(checker.getReturnTypeOfSignature(s)),
      );
    active.delete(type);
    if (brand || !cyclic) done.set(type, brand);
    return { brand, cyclic };
  };
  const carriesBrand = (type: ts.Type | undefined): boolean => !!type && walk(type).brand;
  const isAnyOrNever = (type: ts.Type): boolean =>
    !!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never));

  /** Callable members of `type` (declared in the repo) and which of their parameters demand a brand. */
  const demanding = new Map<ts.Type, Map<string, boolean[]>>();
  const membersDemandingBrand = (type: ts.Type): Map<string, boolean[]> => {
    let members = demanding.get(type);
    if (members) return members;
    members = new Map();
    demanding.set(type, members);
    for (const p of checker.getPropertiesOfType(type)) {
      if (!inRepo(p)) continue;
      for (const sig of checker.getTypeOfSymbol(p).getCallSignatures()) {
        const demands = sig.parameters.map((param) => carriesBrand(checker.getTypeOfSymbol(param)));
        if (demands.some(Boolean)) members.set(String(p.escapedName), demands);
      }
    }
    return members;
  };
  /** A member demanding a brand, seen through a type whose same member does not demand it. */
  const widensBrandedMember = (
    source: ts.Type,
    target: ts.Type | undefined,
  ): string | undefined => {
    if (!target) return undefined;
    // Containers are covariant: `const view: BaseMessage[] = requests` lets
    // `view.push(forged)` land in the branded array, again without a cast.
    const reference = (t: ts.Type): ts.TypeReference | undefined =>
      t.flags & ts.TypeFlags.Object && (t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
        ? (t as ts.TypeReference)
        : undefined;
    const from = reference(source);
    const to = reference(target);
    if (
      from &&
      to &&
      from.target === to.target &&
      !/^(Promise|PromiseLike|ReadonlyArray)$/.test(to.symbol?.name ?? '')
    ) {
      const toArgs = checker.getTypeArguments(to);
      const lostArg = checker
        .getTypeArguments(from)
        .findIndex(
          (arg, i) =>
            carriesBrand(arg) &&
            !!toArgs[i] &&
            !(toArgs[i].flags & ts.TypeFlags.StringLike) &&
            !carriesBrand(toArgs[i]),
        );
      if (lostArg >= 0) return `type argument ${lostArg + 1} no longer demands a brand`;
    }
    for (const [name, demands] of membersDemandingBrand(source)) {
      const member = target.getProperty(name);
      for (const sig of member ? checker.getTypeOfSymbol(member).getCallSignatures() : []) {
        const lost = demands.findIndex(
          (demanded, i) =>
            demanded &&
            i < sig.parameters.length &&
            !carriesBrand(checker.getTypeOfSymbol(sig.parameters[i])),
        );
        if (lost >= 0) return `${name}(): parameter ${lost + 1} no longer demands a brand`;
      }
    }
    return undefined;
  };

  const declarationSite = (decl: ts.Declaration): string => siteName(decl);

  /** Index of the branded origin parameter when `call` emits its `argIndex` argument as a channel. */
  const sinkOrigin = (
    call: ts.CallExpression,
    argIndex: number,
    depth: number,
  ): number | undefined => {
    const decl = checker.getResolvedSignature(call)?.getDeclaration();
    if (!decl || !(ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl)) || !decl.body)
      return undefined;
    if (!isProductionFile(decl.getSourceFile().fileName)) return undefined;
    const params = decl.parameters;
    const originIndex = params.findIndex((p) => carriesBrand(checker.getTypeAtLocation(p)));
    if (originIndex < 0) return undefined;
    const base = BASE_SINKS[declarationSite(decl)];
    if (base)
      return base.channel === argIndex && base.origin === originIndex ? originIndex : undefined;
    // A forwarder: its channel parameter may only reach a sink's channel slot,
    // paired with its own origin parameter.
    const channelParam = params[argIndex];
    const originParam = params[originIndex];
    if (
      depth >= 3 ||
      !channelParam ||
      !ts.isIdentifier(channelParam.name) ||
      !ts.isIdentifier(originParam.name)
    ) {
      return undefined;
    }
    const channelSymbol = checker.getSymbolAtLocation(channelParam.name);
    const originSymbol = checker.getSymbolAtLocation(originParam.name);
    const refs: ts.Identifier[] = [];
    decl.body.forEachChild(function find(n): void {
      if (ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === channelSymbol) refs.push(n);
      n.forEachChild(find);
    });
    if (refs.length === 0) return undefined;
    for (const ref of refs) {
      const inner = ref.parent;
      if (!ts.isCallExpression(inner)) return undefined;
      const j = inner.arguments.indexOf(ref);
      const innerOrigin = j < 0 ? undefined : sinkOrigin(inner, j, depth + 1);
      const originArg = innerOrigin === undefined ? undefined : inner.arguments[innerOrigin];
      if (
        !originArg ||
        !ts.isIdentifier(originArg) ||
        checker.getSymbolAtLocation(originArg) !== originSymbol
      ) {
        return undefined;
      }
    }
    return originIndex;
  };

  const suppressed: ts.SourceFile[] = [];

  for (const sf of program.getSourceFiles()) {
    if (!isProductionFile(sf.fileName) || !only.has(toTsPath(sf.fileName))) continue;
    const isTypesFile = toTsPath(sf.fileName) === HANDLER_TYPES;
    if (/@ts-(ignore|expect-error|nocheck)/.test(sf.text)) suppressed.push(sf);

    const visit = (n: ts.Node): void => {
      // R1 — a type assertion that produces a brand mints a correlation.
      if (
        (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) &&
        !(ts.isTypeReferenceNode(n.type) && n.type.typeName.getText() === 'const')
      ) {
        const widenedByCast = widensBrandedMember(
          checker.getTypeAtLocation(n.expression),
          checker.getTypeFromTypeNode(n.type),
        );
        if (widenedByCast) report('R6-brand-widening', n, widenedByCast);
        if (carriesBrand(checker.getTypeFromTypeNode(n.type))) {
          const site = siteName(n);
          if (SANCTIONED_MINTS.includes(site)) out.mints.push(site);
          else report('R1-cast-mint', n, n.getText());
        }
      }

      // R2 — `any` or `never` flowing into a branded slot launders a brand.
      const slots: ts.Expression[] = [];
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) slots.push(...(n.arguments ?? []));
      else if (
        (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isPropertyDeclaration(n)) &&
        n.initializer
      ) {
        slots.push(n.initializer);
      } else if (ts.isReturnStatement(n) && n.expression) slots.push(n.expression);
      else if (ts.isArrowFunction(n) && !ts.isBlock(n.body)) slots.push(n.body);
      else if (ts.isPropertyAssignment(n)) slots.push(n.initializer);
      else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken)
        slots.push(n.right);
      else if (ts.isArrayLiteralExpression(n)) slots.push(...n.elements);
      for (const e of slots) {
        const context = checker.getContextualType(e);
        if (carriesBrand(context) && isAnyOrNever(checker.getTypeAtLocation(e))) {
          report('R2-any-or-never', e, e.getText());
        }
        // R6 — method parameters are bivariant in TypeScript: a handler that
        // demands a brand, stored under a looser method signature, accepts a
        // forged request without a single cast.
        const widened = widensBrandedMember(checker.getTypeAtLocation(e), context);
        if (widened) report('R6-brand-widening', e, widened);
      }
      if (ts.isShorthandPropertyAssignment(n)) {
        const holder = checker.getContextualType(n.parent);
        const prop = holder?.getProperty(n.name.text);
        if (
          prop &&
          carriesBrand(checker.getTypeOfSymbol(prop)) &&
          isAnyOrNever(checker.getTypeAtLocation(n.name))
        ) {
          report('R2-any-or-never', n, n.getText());
        }
      }

      if (ts.isCallExpression(n)) {
        const sig = checker.getResolvedSignature(n);
        const ret = sig && checker.getReturnTypeOfSignature(sig);
        const decl = sig?.getDeclaration();
        // R5 — a brand that comes from instantiation, not from a declaration or an input.
        if (sig && carriesBrand(ret)) {
          const callee = checker.getSymbolAtLocation(n.expression);
          const isAssign =
            callee?.name === 'assign' &&
            /\bObjectConstructor\b/.test(
              checker.typeToString(
                checker.getTypeAtLocation(
                  ts.isPropertyAccessExpression(n.expression)
                    ? n.expression.expression
                    : n.expression,
                ),
              ),
            );
          const declSig =
            decl && !ts.isJSDocSignature(decl)
              ? checker.getSignatureFromDeclaration(decl)
              : undefined;
          const fromDeclaration =
            !!declSig && carriesBrand(checker.getReturnTypeOfSignature(declSig));
          const receiver =
            ts.isPropertyAccessExpression(n.expression) ||
            ts.isElementAccessExpression(n.expression)
              ? checker.getTypeAtLocation(n.expression.expression)
              : undefined;
          const fromInput =
            carriesBrand(receiver) ||
            n.arguments.some((a) => carriesBrand(checker.getTypeAtLocation(a)));
          if (isAssign)
            report(
              'R5-object-assign',
              n,
              'Object.assign types an overwritten id as the branded one',
            );
          else if (!fromDeclaration && !fromInput) report('R5-generic-mint', n, n.getText());
        }
      }

      // R3 — pinned functions: every use is a direct call at a listed site.
      if (ts.isIdentifier(n) && !isTypesFile) {
        let s = checker.getSymbolAtLocation(n);
        if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
        const fn = s && pinned.get(s);
        if (fn && !ts.isImportSpecifier(n.parent) && !ts.isExportSpecifier(n.parent)) {
          const call =
            ts.isPropertyAccessExpression(n.parent) && n.parent.name === n
              ? n.parent.parent
              : n.parent;
          const callee =
            ts.isPropertyAccessExpression(n.parent) && n.parent.name === n ? n.parent : n;
          if (ts.isCallExpression(call) && call.expression === callee) {
            if (fn === 'syntheticRequest') {
              const kind = call.arguments[0];
              const entry = `${siteName(call)}:${kind && ts.isStringLiteral(kind) ? kind.text : '<computed>'}`;
              out.syntheticCalls.push(entry);
              if (!SYNTHETIC_CALL_SITES.includes(entry)) report('R3-synthetic-site', call, entry);
            } else {
              const entry = siteName(call);
              out.uncorrelatedCalls.push(entry);
              if (!UNCORRELATED_CALL_SITES.includes(entry))
                report('R3-uncorrelated-site', call, entry);
            }
          } else {
            report('R3-pinned-reference', n, `${fn} used without being called`);
          }
        }
      }

      // R7 — a branded value declared without an implementation to police.
      if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && !n.body) {
        const abstract = ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Abstract;
        const sig = checker.getSignatureFromDeclaration(n);
        if (!abstract && sig && carriesBrand(checker.getReturnTypeOfSignature(sig)))
          report('R7-bodiless', n, n.getText());
      }
      if (
        ts.isVariableDeclaration(n) &&
        (sf.isDeclarationFile || ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Ambient)
      ) {
        if (carriesBrand(checker.getTypeAtLocation(n.name))) report('R7-bodiless', n, n.getText());
      }

      // R10 — a message id is never rewritten after construction: through an
      // unbranded alias, `alias.id = ''` rewrites the branded original.
      const idHolder = (e: ts.Expression): ts.Expression | undefined =>
        ts.isPropertyAccessExpression(e) && e.name.text === 'id'
          ? e.expression
          : ts.isElementAccessExpression(e) &&
              ts.isStringLiteral(e.argumentExpression) &&
              e.argumentExpression.text === 'id'
            ? e.expression
            : undefined;
      const rewrittenHolder =
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
          ? idHolder(n.left)
          : ts.isDeleteExpression(n)
            ? idHolder(n.expression)
            : ts.isCallExpression(n) &&
                /^(Object\.(assign|defineProperty)|Reflect\.set)$/.test(n.expression.getText())
              ? n.arguments[0]
              : undefined;
      if (rewrittenHolder) {
        const holder = checker.getTypeAtLocation(rewrittenHolder);
        if (
          holder.getProperty('id') &&
          holder.getProperty('type') &&
          holder.getProperty('timestamp')
        ) {
          report('R10-id-rewrite', n, n.getText());
        }
      }

      // R8 — writing correlationId anywhere but the listed writers.
      const writesCorrelation =
        ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) &&
          (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) &&
          n.name.text === 'correlationId') ||
        (ts.isBinaryExpression(n) &&
          n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
          ts.isPropertyAccessExpression(n.left) &&
          n.left.name.text === 'correlationId') ||
        (ts.isDeleteExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === 'correlationId') ||
        (ts.isStringLiteral(n) &&
          n.text === 'correlationId' &&
          !(
            (ts.isPropertyAssignment(n.parent) || ts.isPropertySignature(n.parent)) &&
            n.parent.name === n
          ));
      if (writesCorrelation) {
        const site = siteName(n);
        if (CORRELATION_WRITERS.includes(site)) out.correlationWriters.push(site);
        else report('R8-correlation-write', n, n.getText());
      }

      // R9 — an error channel is only ever named as the channel of a branded sink.
      const channel =
        ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)
          ? n.text
          : ts.isTemplateExpression(n)
            ? `\${…}${n.templateSpans[n.templateSpans.length - 1].literal.text}`
            : undefined;
      if (
        channel?.endsWith(':error') &&
        !(ts.isPropertySignature(n.parent) && n.parent.name === n)
      ) {
        const parent = n.parent;
        const argIndex = ts.isCallExpression(parent)
          ? parent.arguments.indexOf(n as ts.Expression)
          : -1;
        const site = siteName(n);
        if (argIndex >= 0 && sinkOrigin(parent as ts.CallExpression, argIndex, 0) !== undefined) {
          out.sinkChannels.push(`${site}:${channel}`);
        } else if (ERROR_CHANNEL_EXCEPTIONS.includes(`${site}:${channel}`)) {
          out.exceptionsSeen.push(`${site}:${channel}`);
        } else {
          report('R9-error-channel', n, `${channel} is not the channel argument of a branded sink`);
        }
      }
      // R11 — a success answer is built by `buildResponse`, which stamps the
      // correlation from the branded origin; one written by hand, as the `type`
      // of an object or assigned onto one — a literal, a template, or a value
      // whose type is a `:response` literal or a union holding one, written
      // `type: t`, `['type']: t`, `{ type }`, `.type = t` or `['type'] = t`
      // with any assignment operator (`??=` included) — is allowed only at a
      // listed site. Read wherever the object goes — `broker.postToWebview` and
      // the sidebar's own `postMessage` alike. Not read, and the list may not be
      // complete: a value the checker types as plain `string` —
      // `let t: string = 'x:response'`, `'x:response' as string`,
      // `String('x:response')`, `'x' + ':response'` — and a key computed at
      // runtime (`answer[key] = t`, `{ [key]: t }`).
      const isTypeKey = (name: ts.PropertyName): boolean =>
        ((ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === 'type') ||
        (ts.isComputedPropertyName(name) &&
          ts.isStringLiteralLike(name.expression) &&
          name.expression.text === 'type');
      const isAssignmentOperator = (kind: ts.SyntaxKind): boolean =>
        kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
      const assignsType = (target: ts.Expression): boolean =>
        (ts.isPropertyAccessExpression(target) && target.name.text === 'type') ||
        (ts.isElementAccessExpression(target) &&
          ts.isStringLiteralLike(target.argumentExpression) &&
          target.argumentExpression.text === 'type');
      const writesType = (literal: ts.Node): boolean => {
        const holder = literal.parent;
        return (
          (ts.isPropertyAssignment(holder) &&
            holder.initializer === literal &&
            isTypeKey(holder.name)) ||
          (ts.isBinaryExpression(holder) &&
            holder.right === literal &&
            isAssignmentOperator(holder.operatorToken.kind) &&
            assignsType(holder.left))
        );
      };
      const responseChannels = (type: ts.Type): string[] =>
        (type.isUnion() ? type.types : [type])
          .filter((member): member is ts.StringLiteralType => member.isStringLiteral())
          .map((member) => member.value)
          .filter((value) => value.endsWith(':response'));
      const handBuilt = (at: ts.Node, responseChannel: string): void => {
        const entry = `${siteName(at)}:${responseChannel}`;
        if (RESPONSE_BROADCAST_SITES.includes(entry)) out.responseBroadcasts.push(entry);
        else
          report(
            'R11-hand-built-response',
            at,
            `${responseChannel} is built by hand, not by buildResponse`,
          );
      };
      if (channel?.endsWith(':response') && writesType(n)) handBuilt(n, channel);
      // The same answer through a name, `const t = 'x:response'; post({ type: t })`:
      // the checker keeps the literal type on the name, so the channel is read
      // where it is used, not only where it was written.
      const typeValue =
        ts.isPropertyAssignment(n) && isTypeKey(n.name)
          ? n.initializer
          : ts.isBinaryExpression(n) &&
              isAssignmentOperator(n.operatorToken.kind) &&
              assignsType(n.left)
            ? n.right
            : undefined;
      if (
        typeValue &&
        !ts.isStringLiteral(typeValue) &&
        !ts.isNoSubstitutionTemplateLiteral(typeValue) &&
        !ts.isTemplateExpression(typeValue)
      ) {
        for (const responseChannel of responseChannels(checker.getTypeAtLocation(typeValue))) {
          handBuilt(typeValue, responseChannel);
        }
      }
      // `{ type }`: the property's own type is widened to `string` in the
      // object literal, so the channel is read off the name it takes its value
      // from.
      if (ts.isShorthandPropertyAssignment(n) && n.name.text === 'type') {
        const valueSymbol = checker.getShorthandAssignmentValueSymbol(n);
        const resolved = valueSymbol && checker.getTypeOfSymbolAtLocation(valueSymbol, n.name);
        for (const responseChannel of resolved ? responseChannels(resolved) : []) {
          handBuilt(n, responseChannel);
        }
      }

      if (ts.isCallExpression(n)) {
        const decl = checker.getResolvedSignature(n)?.getDeclaration();
        const arg = n.arguments[2];
        if (
          decl &&
          declarationSite(decl) === 'bridge/handlers/HandlerTypes.ts#sendHandlerError' &&
          arg &&
          ts.isStringLiteral(arg)
        ) {
          out.handlerErrorChannels.push(`${siteName(n)}:${arg.text}`);
        }
      }

      n.forEachChild(visit);
    };
    visit(sf);
  }

  // R4 — a suppression directive hides whatever it hides: re-check those files
  // with the directives neutralised and keep only correlation diagnostics.
  if (suppressed.length > 0) {
    const neutralised: Record<string, string> = {};
    for (const sf of suppressed) {
      let text = sf.text;
      const ranges: ts.CommentRange[] = [];
      const seen = new Set<number>();
      const collect = (node: ts.Node): void => {
        for (const r of [
          ...(ts.getLeadingCommentRanges(sf.text, node.pos) ?? []),
          ...(ts.getTrailingCommentRanges(sf.text, node.end) ?? []),
        ]) {
          if (!seen.has(r.pos)) {
            seen.add(r.pos);
            ranges.push(r);
          }
        }
        node.getChildren(sf).forEach(collect);
      };
      collect(sf);
      for (const r of ranges.sort((a, b) => b.pos - a.pos)) {
        const comment = text.slice(r.pos, r.end);
        if (/@ts-(ignore|expect-error|nocheck)/.test(comment)) {
          text =
            text.slice(0, r.pos) +
            comment.replace(/@ts-(ignore|expect-error|nocheck)/g, '@tz-$1') +
            text.slice(r.end);
        }
      }
      if (text !== sf.text) neutralised[sf.fileName] = text;
    }
    if (Object.keys(neutralised).length > 0) {
      const recheck = loadProgram({ ...overrides, ...neutralised });
      for (const fileName of Object.keys(neutralised)) {
        const sf = recheck.getSourceFile(fileName);
        for (const d of sf ? recheck.getSemanticDiagnostics(sf) : []) {
          const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
          if (d.file && d.start !== undefined && TYPE_NAMES.test(message)) {
            const line = d.file.getLineAndCharacterOfPosition(d.start).line + 1;
            out.findings.push(
              `R4-suppressed ${relPath(fileName)}:${line} — ${message.split('\n')[0]}`,
            );
          }
        }
      }
    }
  }

  return out;
}

/** Analyse the in-memory `files` added to the tree, and nothing else of it. */
export function run(files: Readonly<Record<string, string>>): Analysis {
  return analyze(loadProgram(files), files, new Set(Object.keys(files)));
}

export const unique = (xs: string[]): string[] => [...new Set(xs)].sort();

// ── The real tree, in parts ────────────────────────────────────────────────

/**
 * How many test files share the walk of the real tree. The checker answers one
 * question at a time, so the walk takes as long as the tree is large: 58 s here
 * and 198 s on the macOS runner in December 2026, past the budget one test can
 * reasonably have. Vitest runs the parts side by side.
 */
export const TREE_PARTS = 3;

/**
 * What each part must have seen at the least, so a walk that reads little
 * cannot pass. The parts are dealt by the size of their files, not by what they
 * hold: when one handler grew, the poorest part went from 67 handler errors to
 * 30 while the tree kept its 320. A floor near the poorest part fails on such a
 * move, so these are a fifth of what the parts saw at the split (133 and 67),
 * beside the hundred files each part must read.
 */
const SINK_CHANNELS_AT_LEAST = 25;
const HANDLER_ERRORS_AT_LEAST = 12;

/**
 * What a part must have seen besides the floors above: half of what the text
 * of its own files names, read without the checker — the literals that end in
 * `:error`, and the calls to `sendHandlerError`. A file that grows can give a
 * handler to another part, and this floor moves with it, where one fixed near
 * the poorest part failed a part whose walk was whole. The parts' floors add
 * up to half of the tree's, more than the 200 and 100 asked of the whole tree
 * before it was split (`handlerErrorChannels.test.ts` checks both).
 *
 * @param files - The part's production files, as `relPath` writes them.
 */
export function partFloors(
  files: readonly string[],
  program: ts.Program = loadProgram(),
): { sinkChannels: number; handlerErrors: number } {
  const held = new Set(files);
  let channels = 0;
  let calls = 0;
  for (const sf of program.getSourceFiles()) {
    if (!isProductionFile(sf.fileName) || !held.has(relPath(sf.fileName))) continue;
    channels += sf.text.match(/:error['"`]/g)?.length ?? 0;
    calls += sf.text.match(/\bsendHandlerError\(/g)?.length ?? 0;
  }
  return { sinkChannels: Math.floor(channels / 2), handlerErrors: Math.floor(calls / 2) };
}

/**
 * The production files of each part, as `relPath` writes them: the largest
 * first, each to the part that holds the least text. Every file is in exactly
 * one part whatever the tree becomes, which `handlerErrorChannels.test.ts` checks.
 */
export function treeParts(program: ts.Program = loadProgram()): string[][] {
  const files = program
    .getSourceFiles()
    .filter((sf) => isProductionFile(sf.fileName))
    .map((sf) => ({ name: relPath(sf.fileName), size: sf.text.length }))
    .sort((a, b) => b.size - a.size || (a.name < b.name ? -1 : 1));
  const parts = Array.from({ length: TREE_PARTS }, () => ({ size: 0, files: [] as string[] }));
  for (const file of files) {
    const lightest = parts.reduce((least, part) => (part.size < least.size ? part : least));
    lightest.files.push(file.name);
    lightest.size += file.size;
  }
  return parts.map((part) => part.files);
}

/** Every production file of the program, as `relPath` writes them. */
export function productionFiles(): string[] {
  return loadProgram()
    .getSourceFiles()
    .map((sf) => sf.fileName)
    .filter(isProductionFile)
    .map(relPath);
}

/** What a part's walk saw, of which files, and what it had to see at the least. */
interface Walked {
  tree: Analysis;
  files: ReadonlySet<string>;
  floors: ReturnType<typeof partFloors>;
}

/**
 * The tests of one part of the real tree. A listed site is expected from the
 * part that holds its file, so each list is still checked whole across the
 * parts, and a site that disappears still fails the part it was in.
 */
export function describeTreePart(part: number): void {
  // The first test of a part builds the program and walks its files. Any test
  // can be the first, when a filter picks one, so each has that budget: ten
  // times the walk measured on an idle machine.
  describe(`the real tree, part ${part} of ${TREE_PARTS}`, { timeout: 240_000 }, () => {
    let walked: Walked | undefined;
    const real = (): Walked => {
      if (walked) return walked;
      const program = loadProgram();
      const files = new Set(treeParts(program)[part - 1]);
      const paths = new Set([...files].map((file) => toTsPath(join(SRC_ROOT, file))));
      walked = {
        tree: analyze(program, {}, paths),
        files,
        floors: partFloors([...files], program),
      };
      return walked;
    };
    /** The entries of a list whose file this part holds. */
    const ofThisPart = (sites: readonly string[]): string[] =>
      sites.filter((site) => real().files.has(site.split('#')[0])).sort();

    it('finds no correlation bypass in production sources', () => {
      expect(real().tree.findings).toEqual([]);
    });

    it('sees the sanctioned mints, so an empty walk cannot pass', () => {
      expect(real().files.size).toBeGreaterThan(100);
      expect(unique(real().tree.mints)).toEqual(ofThisPart(SANCTIONED_MINTS));
    });

    it('pins every synthetic request and every uncorrelated error', () => {
      expect(unique(real().tree.syntheticCalls)).toEqual(ofThisPart(SYNTHETIC_CALL_SITES));
      expect(unique(real().tree.uncorrelatedCalls)).toEqual(ofThisPart(UNCORRELATED_CALL_SITES));
    });

    it('accepts error channels only through branded sinks, and every listed exception is live', () => {
      expect(real().tree.sinkChannels.length).toBeGreaterThan(SINK_CHANNELS_AT_LEAST);
      expect(real().tree.sinkChannels.length).toBeGreaterThanOrEqual(real().floors.sinkChannels);
      expect(unique(real().tree.exceptionsSeen)).toEqual(ofThisPart(ERROR_CHANNEL_EXCEPTIONS));
      expect(unique(real().tree.correlationWriters)).toEqual(ofThisPart(CORRELATION_WRITERS));
    });

    it('builds a :response by hand only at the listed broadcast sites, and every one is live', () => {
      expect(unique(real().tree.responseBroadcasts)).toEqual(ofThisPart(RESPONSE_BROADCAST_SITES));
    });

    it('never posts an error payload on a :response channel', () => {
      // `sendHandlerError` delivers `{ message, code, retryable }`. On a
      // `:response` channel the webview reads the success shape off it, gets
      // `undefined`, and renders a failed query as a healthy empty result — 15
      // call sites shipped that way across Monitor, Config and Governance.
      const channels = real().tree.handlerErrorChannels;
      expect(channels.length).toBeGreaterThan(HANDLER_ERRORS_AT_LEAST);
      expect(channels.length).toBeGreaterThanOrEqual(real().floors.handlerErrors);
      expect(channels.filter((c) => c.endsWith(':response'))).toEqual([]);
    });
  });
}
