/**
 * What is wrong with a request, a file or a text a page sent, as the schemas
 * that refuse it say it, for the page to say it in its own language: the
 * English went to it as written, "Invalid payload — config.objects.0.matchKey:
 * …", in every one. The command line and the log keep the English.
 *
 * A schema's rule that says anything else has its wording here: the panel
 * shows one it does not know as it came. `schemaIssueSources.test.ts` in the
 * extension reads what each schema can say against this list.
 */
import {
  wording,
  wordsIn,
  type SyncNoteWords,
  type Wording,
  type WordingLists,
} from './wordings.js';

/** What a schema expects, or was given. */
const LISTS: WordingLists = {
  types: [
    wording('schemaIssues.type.text', 'string'),
    wording('schemaIssues.type.wholeNumber', 'int'),
    wording('schemaIssues.type.number', 'number'),
    wording('schemaIssues.type.yesNo', 'boolean'),
    wording('schemaIssues.type.list', 'array'),
    wording('schemaIssues.type.group', 'object'),
    wording('schemaIssues.type.group', 'record'),
    wording('schemaIssues.type.nothing', 'undefined'),
    wording('schemaIssues.type.nothing', 'null'),
    wording('schemaIssues.type.notANumber', 'NaN'),
  ],
  kinds: [
    wording('schemaIssues.kind.sandbox', 'a sandbox'),
    wording('schemaIssues.kind.scratch', 'a scratch org'),
    wording('schemaIssues.kind.developer', 'a Developer Edition org'),
    wording('schemaIssues.kind.production', 'a production org'),
  ],
};

/** What any schema may say of a value. */
const VALUES: readonly Wording[] = [
  wording('schemaIssues.missing', 'Invalid input: expected {{expected:types}}, received undefined'),
  wording(
    'schemaIssues.wrongType',
    'Invalid input: expected {{expected:types}}, received {{received:types}}',
  ),
  wording('schemaIssues.oneOf', 'Invalid option: expected one of {{values}}'),
  wording('schemaIssues.oneOf', 'Invalid discriminator value. Expected {{values}}'),
  wording('schemaIssues.only', 'Invalid input: expected {{values}}'),
  wording('schemaIssues.empty', 'Too small: expected string to have >=1 characters'),
  wording('schemaIssues.empty', 'the username is required'),
  wording('schemaIssues.empty', 'the consumer key is required'),
  wording('schemaIssues.empty', 'the private key file is required'),
  wording('schemaIssues.tooShort', 'Too small: expected string to have >={{limit}} characters'),
  wording('schemaIssues.tooLong', 'Too big: expected string to have <={{limit}} characters'),
  wording('schemaIssues.noItem', 'Too small: expected array to have >=1 items'),
  wording('schemaIssues.tooFew', 'Too small: expected array to have >={{limit}} items'),
  wording('schemaIssues.tooMany', 'Too big: expected array to have <={{limit}} items'),
  wording('schemaIssues.tooLow', 'Too small: expected {{_}} to be >={{bound}}'),
  wording('schemaIssues.notAbove', 'Too small: expected {{_}} to be >{{bound}}'),
  wording('schemaIssues.tooHigh', 'Too big: expected {{_}} to be <={{bound}}'),
  wording('schemaIssues.unknownKeys', 'Unrecognized key[|s]: {{keys}}'),
  wording('schemaIssues.instant', 'Invalid ISO datetime'),
  wording('schemaIssues.instant', 'Not a date and time (ISO 8601).'),
  wording('schemaIssues.badKey', 'Invalid key in {{_}}'),
  wording('schemaIssues.apiName', 'Invalid Salesforce API name'),
  wording('schemaIssues.apiName', 'Invalid SObject API name'),
  wording('schemaIssues.apiName', 'Not a Salesforce API name'),
  wording('schemaIssues.apiName', 'Invalid field name'),
  wording('schemaIssues.apiName', 'Invalid source field name'),
  wording('schemaIssues.apiName', 'Invalid target field name'),
  wording('schemaIssues.apiName', 'A field API name: letters, digits and underscores'),
  wording(
    'schemaIssues.where',
    'A WHERE clause may only filter: no LIMIT, OFFSET, ORDER BY, GROUP BY, HAVING, FOR, WITH, ALL ROWS, subquery or DML keyword, no semicolon or comment, and every parenthesis and quote closed.',
  ),
  wording(
    'schemaIssues.orderBy',
    'ORDER BY clause must list only field names with optional ASC/DESC and NULLS FIRST/LAST (no LIMIT, OFFSET, FOR UPDATE or subquery).',
  ),
  wording(
    'schemaIssues.orderBy',
    'An ORDER BY takes field paths, each with ASC or DESC and NULLS FIRST or LAST, separated by commas',
  ),
  wording(
    'schemaIssues.whereComment',
    'SOQL filter must not contain comment markers (--, /*, */) or trailing semicolon',
  ),
  wording('schemaIssues.email', 'Not an email address'),
  wording('schemaIssues.personName', 'Not a name'),
  wording('schemaIssues.phone', 'Not a phone number'),
  wording('schemaIssues.alias', 'an alias is letters, digits, dots, dashes and underscores'),
  wording('schemaIssues.username', 'a username is written like an email address'),
  wording(
    'schemaIssues.consumerKey',
    'a consumer key is letters, digits, dots, dashes and underscores',
  ),
  wording('schemaIssues.keyFile', 'give the private key file as an absolute path'),
  wording('schemaIssues.keyFile', 'the private key file path holds a control character'),
  wording('schemaIssues.ruleTwice', 'A field has two rules'),
  wording('schemaIssues.unexpected', 'Invalid input'),
];

/** What a Sync configuration is refused for. */
const SYNC: readonly Wording[] = [
  wording(
    'schemaIssues.syncFileObject',
    'Sync copies files with the records they hang on, not as an object of their own: "{{object}}" keeps its content in a file body. Remove it from this configuration and turn on "Copy the files of these records" instead; the sync was not started.',
  ),
  wording(
    'schemaIssues.syncNeverCopied',
    'Sync does not copy "{{object}}": no copy writes it — users and their access, metadata, a record\'s history, feed or sharing rows, and the records the platform keeps for itself are not data a copy carries. Remove it from this configuration; the sync was not started.',
  ),
  wording(
    'schemaIssues.conflictManual',
    'Manual conflict review is not available for a sync run: no run shows its conflicts to anyone before it writes. Pick source wins, target wins, newest wins or merge — target wins keeps every value the target holds where the two orgs differ.',
  ),
  wording(
    'schemaIssues.conflictUnknown',
    'Conflict strategy "{{name}}" is not one a sync run acts on: pick source wins, target wins, newest wins or merge.',
  ),
  wording(
    'schemaIssues.upsertNeedsKey',
    'An upsert of "{{object}}" needs an External ID field: matching on Id cannot work, because the id belongs to the source org and the target has never issued it. Name an External ID field both orgs share, set the operation to insert, or match on fields.',
  ),
  wording(
    'schemaIssues.keyOperation',
    '{{object}} is matched on {{fields}}, but written by {{how}}, which finds no record by a key: set its operation to upsert or update, or clear the fields it is matched on.',
  ),
  wording(
    'schemaIssues.keyBoth',
    '{{object}} names an External ID field ({{field}}) and fields to match on ({{fields}}): keep one key or the other.',
  ),
  wording(
    'schemaIssues.keyTooMany',
    '{{object}} is matched on {{number}} fields: a key holds {{limit}} at most.',
  ),
  wording('schemaIssues.keyNoField', '{{object}}: "{{name}}" is not a field API name to match on.'),
  wording('schemaIssues.keyNoPath', 'Not a field to match on'),
  wording(
    'schemaIssues.keyTwice',
    '{{object}} is matched on {{field}} twice: name each field once.',
  ),
  wording(
    'schemaIssues.keyId',
    '{{object}} cannot be matched on Id: the id belongs to the source org, and the target has never issued it. Match on fields both orgs hold the same values in.',
  ),
  wording(
    'schemaIssues.keyBothWays',
    '{{object}} is matched on fields, which a run that writes both ways does not do: it reads the target by an External ID or by the id. Write source to target, or match on an External ID field.',
  ),
  wording(
    'schemaIssues.keyOwnValue',
    "{{object}} is matched on {{field}}, which an add-on, a constant or a formula writes: every record would hold the same key. Match on fields the source's records hold.",
  ),
  wording(
    'schemaIssues.removedScript',
    'Sync does not run Apex: remove "{{name}}" from this configuration. The sync was not started so the script cannot be skipped without you knowing.',
  ),
  wording(
    'schemaIssues.dryRun',
    'A sync configuration cannot ask for a dry run: remove "dryRun" from it. A run of it writes to the target org; to see what it would write, simulate it from the Sync page. The run was not started, so it cannot write while you believed it was only reporting.',
  ),
  wording(
    'schemaIssues.towardsSource',
    'Sync writes source to target only: direction "target_to_source" is not supported. Swap the source and target orgs to copy the other way. The sync was not started, so it cannot write into the org you meant to read from.',
  ),
  wording(
    'schemaIssues.listedTwice',
    'A configuration holds an object once, and this one lists {{object}} again: a run would write one of the entries and leave the other out. Join their filters by OR in one entry, or keep one entry in each of two configurations.',
  ),
  wording(
    'schemaIssues.listedAndMatched',
    'A configuration writes an object or only matches it, once, and this one lists {{object}} again: keep one of its entries.',
  ),
  wording(
    'schemaIssues.mode',
    'Sync runs a full or a delta sync only: mode "{{name}}" is not implemented. Set mode to "full" or "delta". The sync was not started, so it cannot replay the whole object set while you believed it was reading changes only.',
  ),
  wording(
    'schemaIssues.deltaInsert',
    'A delta sync writes {{object}} again for every record it reads twice, and insert would create a second copy. Write it by upsert on an External ID, or by update, or run the configuration in full.',
  ),
  wording(
    'schemaIssues.deltaDelete',
    'A delta sync writes {{object}} again for every record it reads twice, and delete would delete a record already gone. Write it by upsert on an External ID, or by update, or run the configuration in full.',
  ),
  wording(
    'schemaIssues.deletionsNeedDelta',
    'Deletions are carried by a delta sync only, which knows since when to look for them: set mode to "delta", or turn deletions off.',
  ),
  wording(
    'schemaIssues.deletionsMatched',
    '{{object}} is matched on fields, and deletions are not carried for an object matched on fields: a deleted source record is not read again to find its key.',
  ),
  wording(
    'schemaIssues.deletionsAddOn',
    '{{object}}: an add-on writes {{field}}, the key the upsert matches on, so it ties no deleted source record to one target record.',
  ),
  wording(
    'schemaIssues.deletionsNoSource',
    '{{object}}: no source field is carried onto {{field}}, the key the upsert matches on, so no deleted source record can be tied to a target record.',
  ),
  wording(
    'schemaIssues.deletionsWayOut',
    'Turn deletions off, or carry a source field onto the key.',
  ),
  wording(
    'schemaIssues.deletionsWayOutMatched',
    'Turn deletions off, or write it by upsert on an External ID.',
  ),
];

/** What a seed template is refused for. */
const SEED: readonly Wording[] = [
  wording(
    'schemaIssues.rowKeyTwice',
    'The key "{{quoted}}" names more than one row: each row is named once',
  ),
  wording('schemaIssues.recordId', 'A record id is 15 or 18 letters and digits'),
  wording('schemaIssues.parentTwice', 'Each parent record is given once'),
  wording(
    'schemaIssues.rangeAboveEnd',
    'A range of children per parent cannot start above its end',
  ),
  wording(
    'schemaIssues.rowCount',
    '{{object}} gives {{rows}} row(s) and asks for {{records}} record(s): an object with rows writes one record per row',
  ),
  wording(
    'schemaIssues.parentKeyUnplaced',
    '{{object}} row "{{quoted}}" names a parent row, and no relation places {{_}} by key',
  ),
  wording(
    'schemaIssues.parentKeyMissing',
    '{{object}} row "{{quoted}}" names no {{parent}} row: a relation by key places every row under the one it names',
  ),
  wording(
    'schemaIssues.parentKeyUnknown',
    '{{object}} row "{{quoted}}" is placed under {{parent}} "{{name}}", which no {{_}} row is',
  ),
  wording(
    'schemaIssues.byKeyExisting',
    'The relation on {{object}} places by key, which only the {{parent}} rows this run writes have',
  ),
  wording(
    'schemaIssues.byKeyNoParents',
    'The relation on {{object}} places by key, and {{parent}} has no rows to name',
  ),
  wording(
    'schemaIssues.byKeyNoChildren',
    'The relation on {{object}} places by key, and {{_}} has no rows to place',
  ),
  wording(
    'schemaIssues.keyInTwoEntries',
    'The key "{{quoted}}" names a row in two entries of {{parent}}, and {{object}} is placed by key under them: name each {{_}} row once',
  ),
];

/** What a scenario pack, its options or its test file is refused for. */
const SCENARIO: readonly Wording[] = [
  wording('schemaIssues.packNotJson', 'The file is not JSON'),
  wording('schemaIssues.packUnread', 'The file could not be read'),
  wording('schemaIssues.blankText', 'A text of the pack says something: it is empty or blank'),
  wording(
    'schemaIssues.placeholderUnfilled',
    '{{placeholder}} is not filled in this text, and would be written as it stands',
  ),
  wording(
    'schemaIssues.placeholderUnknown',
    '{{placeholder}} is not a placeholder of this text, which can name {{values}}',
  ),
  wording(
    'schemaIssues.packKey',
    'A key is lower-case letters and digits in words joined by single hyphens, starting with a letter',
  ),
  wording(
    'schemaIssues.factNotStated',
    'The fact "{{name}}" is not stated by the article\'s body word for word: an agent answering from the article can only cite what its body says',
  ),
  wording(
    'schemaIssues.topicTwice',
    'The topic "{{quoted}}" is named twice: each topic is named once',
  ),
  wording(
    'schemaIssues.decoyTopic',
    'The decoy resembles the topic "{{quoted}}", which the pack does not have: its topics are {{keys}}',
  ),
  wording(
    'schemaIssues.titleTwice',
    '"{{name}}" is the title of the article of "{{quoted}}" too: each article has a title of its own',
  ),
  wording(
    'schemaIssues.fewCustomers',
    "{{number}} customer(s) for {{count}} topics: each topic's utterances are said about a customer's open case on it, so a pack has a customer a topic",
  ),
  wording(
    'schemaIssues.fewCustomers',
    "{{number}} customer(s) for {{count}} topics: each topic's utterances are said about a customer's open case on it",
  ),
  wording('schemaIssues.packLanguage', 'A language as Salesforce writes one: en_US, fr, pt_BR'),
  wording('schemaIssues.sameStatus', 'An open case and a closed one are written with two statuses'),
  wording(
    'schemaIssues.bodyFieldTaken',
    'The article is written with this field already: its body goes to a field of its own, or to Summary',
  ),
  wording(
    'schemaIssues.bodyFieldRefused',
    '{{field}} is not a field of {{object}} this org lets a body be written to ({{fields}})',
  ),
  wording(
    'schemaIssues.bodyFieldRefused',
    '{{field}} is not a field of {{object}} this org lets a body be written to',
  ),
  wording(
    'schemaIssues.factUnfit',
    'the fact "{{name}}" does not fit, with the facts before it, in the {{limit}} characters of {{field}}, the field the article\'s body goes to in this org: shorten the facts, or give Knowledge a longer field for the body',
  ),
  wording('schemaIssues.matchedTwice', 'The topic "{{quoted}}" of the scenario is matched twice'),
  wording(
    'schemaIssues.actionTwice',
    'The action "{{quoted}}" is expected twice of the topic "{{name}}"',
  ),
  wording('schemaIssues.noSpace', 'An API name has no space and no control character'),
];

/** What a pipeline's file is refused for. */
const PIPELINE: readonly Wording[] = [
  wording(
    'schemaIssues.fileKeys',
    '{{keys}} [is|are] not part of a version-1 pipeline file: remove it, or run the file with the release that exported it.',
  ),
  wording(
    'schemaIssues.fileSettings',
    '{{keys}} is not a setting a pipeline file takes. It takes {{values}}.',
  ),
  wording(
    'schemaIssues.fileSettings',
    '{{keys}} are not settings a pipeline file takes. It takes {{values}}.',
  ),
  wording('schemaIssues.stepId', 'A step needs an id: the routes between steps name it.'),
  wording('schemaIssues.stepName', 'A step needs a name: --approve and every refusal name it.'),
  wording(
    'schemaIssues.organizationId',
    'Not an Organization Id: 00D and 12 or 15 letters and digits.',
  ),
  wording(
    'schemaIssues.variableEquals',
    'Variable "{{name}}" has "=" in its name, which --var <name>=<value> cannot give.',
  ),
  wording(
    'schemaIssues.secretValue',
    'Variable "{{name}}" is a secret: a pipeline file never holds its value. Remove "defaultValue", and give it as the run starts with --var-env {{_}}=<environment variable>.',
  ),
  wording(
    'schemaIssues.syncConfigGone',
    'Sync step "{{name}}" runs the configuration "{{quoted}}", which "syncConfigs" does not hold: export the pipeline again.',
  ),
  wording(
    'schemaIssues.stepOrgGone',
    'Step "{{name}}" names the org "{{quoted}}" ({{field}}), which "orgs" does not hold: export the pipeline again.',
  ),
  wording(
    'schemaIssues.configOrgGone',
    'Sync configuration "{{name}}" names the org "{{quoted}}" ({{field}}), which "orgs" does not hold: export the pipeline again.',
  ),
  wording(
    'schemaIssues.aliasUsername',
    'The alias of org "{{quoted}}" is shaped as a username, which a pipeline file never holds. Give the org an alias of its own with the Salesforce CLI, remove "alias" here, and run with --org {{_}}=<alias>.',
  ),
  wording(
    'schemaIssues.nameUsername',
    'The name of org "{{quoted}}" is shaped as a username, which a pipeline file never holds: remove it.',
  ),
  wording(
    'schemaIssues.stagingKind',
    'Org "{{quoted}}" is {{kind:kinds}}: the Staging mark is read of a sandbox alone, and a run would not ask what it asks of a Staging sandbox. Remove "staging".',
  ),
  wording(
    'schemaIssues.idElsewhere',
    '"{{quoted}}" holds the one whose id is "{{name}}": the steps name each by its own id.',
  ),
];

/** What the file of a Frozen configuration is refused for, past its schema. */
const FROZEN: readonly Wording[] = [
  wording(
    'schemaIssues.rulesFileNoFolder',
    "{{file}} is named from the workspace's root, and no folder is open: open the project's folder, or give the rules file from the root of the disk",
  ),
];

/** What a file is refused for when no run reads one of its keys (`unread-keys.ts`), the object and the field it is of first. */
const UNREAD_KEYS: readonly Wording[] = [
  wording('schemaIssues.unreadKey', '"{{quoted}}" is not a key of {{_}}, which takes {{takes}}.'),
  wording(
    'schemaIssues.unreadKeyOf',
    '{{subject}}: "{{quoted}}" is not a key of {{_}}, which takes {{takes}}.',
  ),
  wording('schemaIssues.keyInside', 'Write it inside {{inside}}.'),
  wording('schemaIssues.keyMeant', 'Write {{meant}} in its place.'),
  wording('schemaIssues.keyAsNote', 'Take it out, or start it with _ to keep it as a note.'),
  wording(
    'schemaIssues.staticRule',
    'a static rule writes its staticValue, and this one gives "{{quoted}}", which a {{rule}} rule reads: the field would stay empty. Give staticValue, or write "{{_}}" as its ruleType.',
  ),
  wording(
    'schemaIssues.staticRuleOf',
    '{{subject}}: a static rule writes its staticValue, and this one gives "{{quoted}}", which a {{rule}} rule reads: the field would stay empty. Give staticValue, or write "{{_}}" as its ruleType.',
  ),
];

/** Every wording: the rules of SandForge's own before those any value may break. */
export const SCHEMA_ISSUE_WORDINGS: readonly Wording[] = [
  ...SYNC,
  ...SEED,
  ...SCENARIO,
  ...PIPELINE,
  ...FROZEN,
  ...UNREAD_KEYS,
  ...VALUES,
];

/** An issue as a schema gives it, or as a list of a refusal holds it. */
export interface SchemaIssue {
  /** Where it is, as the path's keys joined by dots; empty when it is the whole. */
  path: string;
  message: string;
}

/** What a rule of a Sync configuration ends on: a request refused as it came started nothing. */
const NOT_STARTED = / The sync was not started\.$/;

/** What an issue says, sentence by sentence, or nothing when a part of it is not known. */
export function schemaIssueWords(message: string): SyncNoteWords[] | undefined {
  return wordsIn(message.replace(NOT_STARTED, ''), SCHEMA_ISSUE_WORDINGS, LISTS);
}

/** What stands where a schema refuses the whole of what it was given. */
const WHOLE: ReadonlySet<string> = new Set(['(root)', 'the file']);

/** An issue written on one line, "where: what", apart: where is empty when the line says none. */
export function schemaIssueOf(line: string): SchemaIssue {
  const [, path, message] = /^(\(root\)|the file|[\w$]+(?:[.[][^\s:]*)?): (.+)$/s.exec(line) ?? [];
  if (path === undefined || message === undefined) return { path: '', message: line };
  return { path: WHOLE.has(path) ? '' : path, message };
}
