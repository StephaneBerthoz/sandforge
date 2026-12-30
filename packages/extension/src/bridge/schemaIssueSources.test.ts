import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  SCHEMA_ISSUE_WORDINGS,
  SYNC_CONFLICT_STRATEGIES,
  schemaIssueWords,
} from '@sandforge/shared';
import { SOQL_WHERE_RULE } from '../core/common/soqlValidator.js';
import { payloadIssueList, syncConfigPayloadSchema } from './validatePayload.js';

/**
 * What a schema refuses is written in English, for the command line and the
 * log, and a page reads it to say it in its own language
 * (`schema-issue-words.ts`). A rule written here that no wording holds would
 * be shown in English to a reader of another language.
 */
const PACKAGES = join(__dirname, '..', '..', '..');
const SOURCES: readonly string[] = [
  'extension/src/bridge/validatePayload.ts',
  'extension/src/modules/frozendataset/configFile.ts',
  'extension/src/modules/sync/SyncDelta.ts',
  'extension/src/modules/seed/scenario/compileScenario.ts',
  'extension/src/modules/seed/scenario/scenarioOrg.ts',
  'extension/src/modules/seed/scenario/scenarioPackFiles.ts',
  'shared/src/schemas/seed-config.schema.ts',
  'shared/src/schemas/scenario.schema.ts',
  'shared/src/schemas/soqlRoot.schema.ts',
  'shared/src/schemas/unread-keys.ts',
  'shared/src/utils/pipelineFile.ts',
  'shared/src/utils/sync-match-key.ts',
];

/** The calls whose last arguments are the words of a rule. */
const RULES = new Set([
  'regex',
  'refine',
  'min',
  'max',
  'issue',
  'issueOf',
  'push',
  'ScenarioCompileError',
]);
/** The keys a rule's words are under. */
const WORDS = new Set(['message', 'error', 'refused', 'issues']);
/** The functions that write one, called from a rule. */
const WRITERS = new Set([
  'cannotCopyMessage',
  'deletionKeyOf',
  'unknownKeysMessage',
  'syncMatchKeyRefusal',
  'unreadWords',
]);
/** The files whose other messages are the notes of a run, which `syncNotes` words. */
const WRITERS_ALONE = new Set(['extension/src/modules/sync/SyncDelta.ts']);

const TYPED_ELSEWHERE = 'the page checks it as it is typed, and says it itself';
const BY_PAGE_ONLY =
  'the page builds it: broken by a panel an update left behind alone, which the refusal says';
const WRITTEN_BY_US = 'the export writes it itself: only a file edited by hand breaks it';
/** The rules a refusal shows as they are written, each with why no reader meets it. */
const NOT_WORDED: Readonly<Record<string, string>> = {
  'An object is left out twice': BY_PAGE_ONLY,
  'suggestedName must not contain a path': BY_PAGE_ONLY,
  'beside must be a whole path': BY_PAGE_ONLY,
  'Every applied object must be watched.': BY_PAGE_ONLY,
  'A filter names an object the backup reads: give it in objects': BY_PAGE_ONLY,
  'A WHERE clause filters the rows of one object: name exactly one in objects': BY_PAGE_ONLY,
  'A resume takes no snapshot: the run it resumes has written over some of its rows': BY_PAGE_ONLY,
  'A run in slices backs each slice up before it masks it: it cannot keep no snapshot':
    BY_PAGE_ONLY,
  'A bound on requests stops a run in slices between two of them: give slices too': BY_PAGE_ONLY,
  'The posts people commented on are deleted with the field history: give purgeHistory':
    BY_PAGE_ONLY,
  'Giving up a masking run masks nothing: it takes no resume, snapshot or bound': BY_PAGE_ONLY,
  'A masking is named to be given up: give abandon too': BY_PAGE_ONLY,
  'Each object may be named once per scan': BY_PAGE_ONLY,
  'Each object may be named once per request': BY_PAGE_ONLY,
  'A search needs an email address, a name or a phone number': BY_PAGE_ONLY,
  'The objects picked are named in objects mode, and only there': BY_PAGE_ONLY,
  'An emptying acts on a simulation, or takes up a run: one of them': BY_PAGE_ONLY,
  'A component name holds no control character': BY_PAGE_ONLY,
  'Each component may be named once per deployment': BY_PAGE_ONLY,
  'Not an Apex class name': TYPED_ELSEWHERE,
  'The source and the target are the same org': BY_PAGE_ONLY,
  'RunSpecifiedTests names at least one test class': BY_PAGE_ONLY,
  'Invalid semver': BY_PAGE_ONLY,
  'Expected an Object.field key': BY_PAGE_ONLY,
  'Name the objects with "picked", and none with "everything"': BY_PAGE_ONLY,
  'Send a prompt to draft from or a query to check, not both and not neither': BY_PAGE_ONLY,
  'Not a pipeline step type': BY_PAGE_ONLY,
  'Not a digest: sha256: and 64 hex digits': BY_PAGE_ONLY,
  'Not a record Id': BY_PAGE_ONLY,
  'Not a deployment id': BY_PAGE_ONLY,
  'An object is named twice': BY_PAGE_ONLY,
  'A custom setting is named twice': BY_PAGE_ONLY,
  "A custom setting's API name ends in __c": BY_PAGE_ONLY,
  'A checkpoint is named twice': BY_PAGE_ONLY,
  'An org is named twice': BY_PAGE_ONLY,
  'Fit by share, by caps, or both': BY_PAGE_ONLY,
  'Too many caps': BY_PAGE_ONLY,
  "The file's name, without its folder": BY_PAGE_ONLY,
  'savedAs must be a file name': BY_PAGE_ONLY,
  'An org\'s key is what --org <key>=<alias> names: neither a space nor "=".': WRITTEN_BY_US,
  'A note code is written in capitals: APPROVAL_NEEDS_PERSON.': WRITTEN_BY_US,
  'The version of a pipeline file this release reads is □.': WRITTEN_BY_US,
  'Not a digest: sha256: and 64 hex digits.': WRITTEN_BY_US,
  '"□" is no release of SandForge.': WRITTEN_BY_US,
  'This pipeline file does not read: □ □. Fix the file, or export the pipeline again.':
    'said of a file the command line runs: a page exports one, and reads none',
  '□ is written by □, which finds no record by a key: a deleted source record cannot be tied to a target record.':
    'a schema asks it of an upsert and an update alone',
};

/** A wording as each of the texts it stands for: its choices taken one after the other. */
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
const APART = /\{\{[^}]*\}\}|□|[.,;:()"'’—{}]+(?=[\s□]|$)|(?<=^|\s)["'(—{]+/;
const groupsOf = (text: string): string[] =>
  text
    .split(new RegExp(APART, 'g'))
    .map((group) => group.trim().toLowerCase())
    .filter((group) => /[a-z]{2,} [a-z]/.test(group));

/** Every text a rule of the file says, `+` joined and what it puts in as a hole. */
function rulesOf(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(PACKAGES, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const texts: string[] = [];
  const read = (node: ts.Expression): string | undefined => {
    if (ts.isParenthesizedExpression(node)) return read(node.expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) {
      return node.head.text + node.templateSpans.map((span) => `□${span.literal.text}`).join('');
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const [left, right] = [read(node.left), read(node.right)];
      if (left === undefined && right === undefined) return undefined;
      return `${left ?? '□'}${right ?? '□'}`;
    }
    return undefined;
  };
  const gather = (node: ts.Node): void => {
    const text = ts.isExpression(node) ? read(node) : undefined;
    if (text !== undefined) texts.push(text);
    else ts.forEachChild(node, gather);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && WRITERS.has(node.name?.text ?? '')) {
      ts.forEachChild(node, gather);
    } else if (WRITERS_ALONE.has(file)) {
      // Its writers alone.
    } else if (ts.isPropertyAssignment(node) && WORDS.has(node.name.getText(source))) {
      gather(node.initializer);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.text
        : node.expression.getText(source);
      if (RULES.has(callee)) node.arguments?.forEach(gather);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...new Set(texts)];
}

describe('what a schema refuses', () => {
  const known = SCHEMA_ISSUE_WORDINGS.flatMap(({ said }) => written(said))
    .join('\n')
    .toLowerCase();

  it.each(SOURCES)('is worded for every language of the page: %s', (file) => {
    const unknown = rulesOf(file).filter(
      (text) => !(text in NOT_WORDED) && groupsOf(text).some((group) => !known.includes(group)),
    );
    expect(unknown).toEqual([]);
  });

  it('names no rule a file no longer holds', () => {
    const written = new Set(SOURCES.flatMap(rulesOf));
    expect(Object.keys(NOT_WORDED).filter((rule) => !written.has(rule))).toEqual([]);
  });
});

describe('a Sync configuration refused as it is saved', () => {
  const object = {
    objectApiName: 'Account',
    operation: 'upsert',
    externalIdField: 'Key__c',
    fieldMappings: [],
    addOnFields: [],
    excludedFields: [],
    transformRules: [],
  };
  const config = {
    name: 'Accounts',
    sourceOrgId: 'org-a',
    targetOrgId: 'org-b',
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: SYNC_CONFLICT_STRATEGIES[0],
    objects: [object],
  };
  /** The keys each issue is worded by, or its own words when it is not known. */
  const refusedFor = (more: object, objects: object[] = [object]): string[] => {
    const read = syncConfigPayloadSchema.safeParse({ ...config, objects, ...more });
    if (read.success) return [];
    return payloadIssueList(read.error).flatMap(
      ({ message }) => schemaIssueWords(message)?.map(({ key }) => key) ?? [message],
    );
  };

  it('is accepted as it stands, so that each refusal below is of what it changes', () => {
    expect(refusedFor({})).toEqual([]);
  });

  it.each<[string, object, object[] | undefined, string[]]>([
    ['a name no object has', {}, [{ ...object, objectApiName: 'Bad Name' }], ['apiName']],
    ['an object no copy writes', {}, [{ ...object, objectApiName: 'User' }], ['syncNeverCopied']],
    [
      'an object whose content is a file',
      {},
      [{ ...object, objectApiName: 'ContentVersion' }],
      ['syncFileObject'],
    ],
    ['an upsert with no key', {}, [{ ...object, externalIdField: '' }], ['upsertNeedsKey']],
    ['a key with an External ID', {}, [{ ...object, matchKey: ['Name'] }], ['keyBoth']],
    ['a filter that does more', {}, [{ ...object, where: 'Name = null LIMIT 1' }], ['where']],
    ['a sort that does more', {}, [{ ...object, orderBy: 'Name LIMIT 1' }], ['orderBy']],
    [
      'a filter past its length',
      {},
      [{ ...object, where: `Name = '${'a'.repeat(2001)}'` }],
      ['tooLong', 'where'],
    ],
    ['conflicts reviewed by hand', { conflictStrategy: 'manual' }, undefined, ['conflictManual']],
    ['a strategy unknown', { conflictStrategy: 'latest' }, undefined, ['conflictUnknown']],
    ['a script', { preScript: 'System.debug(1);' }, undefined, ['removedScript']],
    ['a dry run', { dryRun: true }, undefined, ['dryRun']],
    ['a write into the source', { direction: 'target_to_source' }, undefined, ['towardsSource']],
    ['an object listed twice', {}, [object, object], ['listedTwice']],
    [
      'an object written and matched',
      { matched: [{ objectApiName: 'Account', matchKey: ['Name'] }] },
      undefined,
      ['listedAndMatched'],
    ],
    [
      'a match on no field',
      { matched: [{ objectApiName: 'User', matchKey: ['a.b.c'] }] },
      undefined,
      ['keyNoPath'],
    ],
    [
      'a key on a run that writes both ways',
      { direction: 'bidirectional' },
      [{ ...object, externalIdField: undefined, matchKey: ['Name'] }],
      ['keyBothWays'],
    ],
    [
      'an insert in a delta',
      { mode: 'delta' },
      [{ ...object, operation: 'insert' }],
      ['deltaInsert'],
    ],
    [
      'a delete in a delta',
      { mode: 'delta' },
      [{ ...object, operation: 'delete' }],
      ['deltaDelete'],
    ],
    ['deletions with no delta', { propagateDeletes: true }, undefined, ['deletionsNeedDelta']],
    [
      'deletions of an object matched on fields',
      { mode: 'delta', propagateDeletes: true },
      [{ ...object, externalIdField: undefined, matchKey: ['Name'] }],
      ['deletionsMatched', 'deletionsWayOutMatched'],
    ],
    [
      'deletions on a key an add-on writes',
      { mode: 'delta', propagateDeletes: true },
      [
        {
          ...object,
          addOnFields: [{ fieldApiName: 'Key__c', value: 'x', overwriteExisting: true }],
        },
      ],
      ['deletionsAddOn', 'deletionsWayOut'],
    ],
    [
      'deletions on a key no source field gives',
      { mode: 'delta', propagateDeletes: true },
      [{ ...object, excludedFields: ['Key__c'] }],
      ['deletionsNoSource', 'deletionsWayOut'],
    ],
    ['no object', {}, [], ['noItem']],
  ])('says %s in the language of the page', (_what, more, objects, keys) => {
    expect(refusedFor(more, objects)).toEqual(keys.map((key) => `schemaIssues.${key}`));
  });

  it('words the filter’s rule as the schema and the query builders say it', () => {
    expect(schemaIssueWords(SOQL_WHERE_RULE)).toEqual([{ key: 'schemaIssues.where', params: {} }]);
  });
});
