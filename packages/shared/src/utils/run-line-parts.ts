/**
 * What the line of a run's step says after its first words: how many rows
 * were written, refused, or never sent, why an object was skipped, what the
 * target answered of the rest.
 *
 * Each part is recognized word for word, as the lines themselves are
 * (`run-operations.ts`): `runWords.test.ts`, in the extension, reads both. A
 * part nothing recognizes — an org's own message, a rare note — is given as
 * the run wrote it, with what follows it.
 */

import { LINE_NOTES } from './run-line-notes.js';
import { partsIn, wording, type LineParts, type Wording } from './wordings.js';

/** The rules of the target a field of a row may be refused by. */
const BY_ITS_RULES = [
  ['monitor.liveOps.part.refusedByRule', 'a validation rule'],
  ['monitor.liveOps.part.refusedByPicklist', 'a restricted picklist'],
  ['monitor.liveOps.part.refusedByFilter', 'a lookup filter'],
] as const;
/** What the target refuses a field for itself, by no rule of its own. */
const FOR_ITSELF = [
  ['monitor.liveOps.part.refusedForOwner', 'the owner being inactive there'],
  ['monitor.liveOps.part.refusedForEmail', 'the email address being none it takes'],
] as const;

/** Every choice of some of `items`, in their order, none of them among it. */
const choicesOf = <T>(items: readonly T[]): T[][] =>
  items.reduce<T[][]>((made, item) => [...made, ...made.map((some) => [...some, item])], [[]]);

/** What refused the fields of the same rows, one or several at once: a key for each. */
function refusers(): Wording[] {
  return choicesOf(BY_ITS_RULES).flatMap((rules) =>
    choicesOf(FOR_ITSELF).flatMap((itself) => {
      const keys = [...rules, ...itself].map(([key]) => key);
      if (keys.length === 0) return [];
      const named = rules.map(([, words]) => words);
      const last = named.pop();
      const byRules =
        named.length > 0 ? `${named.join(', ')} or ${last} of the target` : `${last} of the target`;
      const why = `the target, ${itself.map(([, words]) => words).join(' and ')},`;
      const said = [...(last ? [byRules] : []), ...(itself.length > 0 ? [why] : [])];
      return [wording(keys, `${said.join(' or ')} refused`)];
    }),
  );
}

const PARTS: readonly Wording[] = [
  ...LINE_NOTES,
  // What a write came to.
  wording('monitor.liveOps.part.succeeded', '{{number}} succeeded'),
  wording(
    'monitor.liveOps.part.toInsert',
    '{{number}} [would|record(s) would|more record(s) would] be inserted',
  ),
  wording('monitor.liveOps.part.fewerToInsert', '{{number}} fewer would be inserted'),
  wording(
    'monitor.liveOps.part.toUpsert',
    '{{number}} [would|record(s) would|more record(s) would] be upserted on {{fields}} ' +
      '(inserted, or updated where the target holds the value)',
  ),
  wording(
    'monitor.liveOps.part.updated',
    '{{number}} updated through their external id (a field empty in the source, or that only an ' +
      "insert sets, keeps the target's value)",
  ),
  wording(
    'monitor.liveOps.part.linkedToHeld',
    '{{number}} linked to records already in the target',
  ),
  wording(
    'monitor.liveOps.part.linkedToOwn',
    '{{number}} linked to records the run [created|would create] (the target ' +
      '[refused|would refuse] them as copies of those)',
  ),
  ...(
    [
      ['monitor.liveOps.part.withEmail', 'email'],
      ['monitor.liveOps.part.withAccount', 'person account'],
      ['monitor.liveOps.part.withContact', 'contact'],
      ['monitor.liveOps.part.withTask', 'task'],
      ['monitor.liveOps.part.withEvent', 'event'],
      ['monitor.liveOps.part.withOwner', 'opportunity, for its owner'],
      ['monitor.liveOps.part.withRole', 'opportunity, for its contact'],
    ] as const
  ).map(([key, record]) =>
    wording(
      key,
      '{{number}} [written|would be written|more would be written] by the platform with their ' +
        record,
    ),
  ),
  // The posts of a feed: linked to their own, sent or not in a simulation, or sent unasked.
  wording(
    'monitor.liveOps.part.withWhatTheyTellOf',
    '{{number}} [written|would be written|more would be written] by the platform with the ' +
      'record or the email they tell of',
  ),
  wording(
    'monitor.liveOps.part.feedPostsMaybe',
    'up to {{number}} of them written by the platform with the record or the email they tell ' +
      'of, where the target follows it: a run links each to the one it finds there and does not ' +
      'send it',
  ),
  wording(
    'monitor.liveOps.part.feedPostsUnread',
    'the posts Salesforce wrote in the target for the records created and the emails were not ' +
      'looked up, so {{number}} went as read and may stand beside them: {{why}}',
  ),
  wording(
    'monitor.liveOps.part.feedPostsUntied',
    '{{number}} went as read, with the comments left on them, and may stand beside the posts ' +
      'Salesforce wrote: which email, comment, activity or article each tells of could not be told',
  ),
  wording(
    'monitor.liveOps.part.outsideTheSample',
    '{{number}} of them outside the sample, with an account the run wrote',
  ),
  wording(
    'monitor.liveOps.part.givenFields',
    "{{number}} given the source's fields [it|they] lacked",
  ),
  // Of the relations of contacts to their accounts linked to those the platform makes.
  wording(
    'monitor.liveOps.part.givenRelation',
    "{{number}} of the relations linked given the source's fields [it|they] lacked",
  ),
  wording(
    'monitor.liveOps.part.wouldGiveRelation',
    "{{number}} of the relations linked would be given the source's fields [it lacks|they lack] " +
      '({{fields}})',
  ),
  wording(
    'monitor.liveOps.part.linkedWithout',
    '{{number}} linked without {{fields}}, which the target refused ({{refusal}})',
  ),
  wording(
    'monitor.liveOps.part.othersLeft',
    'the others left as [the target holds them|they are] ({{refusal}})',
  ),
  wording(
    'monitor.liveOps.part.keepsOwn',
    '{{number}} [keeps its|keep their] own value of {{fields}}, which the source holds another of',
  ),
  wording(
    'monitor.liveOps.part.inTheTeam',
    '{{number}} on the team of their opportunity in the target already',
  ),
  wording(
    'monitor.liveOps.part.platformCopies',
    "{{number}} of them [|would be ]the platform's [copy|copies] of [its|their] opportunity " +
      '[product|products], made as the quote syncs with its opportunity: taken rather than ' +
      'written twice',
  ),
  wording('monitor.liveOps.part.givenCopyFields', '{{number}} given the fields the copy lacked'),
  wording(
    'monitor.liveOps.part.writtenBefore',
    '{{number}} already in the target, written before the run stopped',
  ),
  wording(
    'monitor.liveOps.part.writtenByRetried',
    '{{number}} already in the target from the run retried',
  ),
  wording('monitor.liveOps.part.failed', '{{number}} [failed|more failed]'),
  wording(
    'monitor.liveOps.part.unnamed',
    '{{number}} already in the target without Salesforce naming the record — their children ' +
      'lose the link',
  ),
  wording('monitor.liveOps.part.notSent', '{{number}} not sent'),
  wording('monitor.liveOps.part.neverSent', '{{number}} of them never sent'),
  wording('monitor.liveOps.part.cancelledNotSent', 'cancelled with {{number}} not sent'),
  wording(
    'monitor.liveOps.part.waitingForTask',
    '{{number}} on a case waiting for [its task|their tasks]',
  ),
  wording('monitor.liveOps.part.stopped', 'stopped'),
  wording('monitor.liveOps.part.stoppedAfterTask', 'stopped after their task'),
  wording('monitor.liveOps.part.afterTask', 'after their task'),

  // Of the rows that failed, those held back before the write, and why.
  wording(
    'monitor.liveOps.part.heldParent',
    '{{number}} of them held back for want of their parent',
  ),
  wording(
    'monitor.liveOps.part.heldTypeClosed',
    '{{number}} of them held back for a record type closed to the user the run writes as',
  ),
  wording(
    'monitor.liveOps.part.heldTypeMissing',
    '{{number}} of them held back for a record type the target has none of',
  ),
  wording(
    'monitor.liveOps.part.heldPrivateContact',
    '{{number}} of them held back, their contact without an account in the target',
  ),
  wording(
    'monitor.liveOps.part.heldForNobody',
    '{{number}} of them held back, the records that need them not going in',
  ),
  wording('monitor.liveOps.part.heldFor', '{{number}} of them held back for want of {{apiNames}}'),
  wording(
    'monitor.liveOps.part.heldNamedOnly',
    '{{number}} of them held back, named only by records held back for {{apiNames}}',
  ),
  wording('monitor.liveOps.part.allHeldFor', 'held back for want of {{apiNames}}'),
  wording(
    'monitor.liveOps.part.allHeldNamedOnly',
    'held back, named only by records held back for {{apiNames}}',
  ),
  wording('monitor.liveOps.part.leftOutOfRun', 'excluded from this run'),
  wording('monitor.liveOps.part.noInsertTaken', 'which the target org takes no insert of'),
  wording('monitor.liveOps.part.notHad', 'which the target org does not have'),
  wording(
    'monitor.liveOps.part.accountNotWritten',
    "{{number}} of them not sent: a person account's contact goes in with its account, which " +
      'this run did not write',
  ),
  wording(
    'monitor.liveOps.part.contactNotFound',
    "{{number}} of them not sent: a person account's contact goes in with its account, and the " +
      'one the platform wrote was not found',
  ),

  // Why every row of an object was held back.
  wording('monitor.liveOps.part.everyNeeds', 'every record needs {{apiNames}}'),
  wording('monitor.liveOps.part.someNeed', '{{number}} of its records need {{apiNames}}'),
  wording(
    'monitor.liveOps.part.onlyNamedByHeld',
    'the only records that name its records are held back for {{apiNames}}',
  ),
  wording(
    'monitor.liveOps.part.restNamedByHeld',
    'and the only records that name the rest are held back for {{apiNames}}',
  ),
  wording(
    'monitor.liveOps.part.everyWithoutParent',
    'every record points at a parent this run did not write',
  ),
  wording(
    'monitor.liveOps.part.everyPrivateContact',
    '[every record|or] is a relation of a contact without an account in the target, which ' +
      'refuses it',
  ),
  wording(
    'monitor.liveOps.part.everyForNobody',
    '[every record|or] was read for records that do not go in',
  ),
  wording(
    'monitor.liveOps.part.everyWithTheirAccount',
    "every record is a person account's contact, which the platform writes with its account, " +
      'and the run has none of them in the target',
  ),
  wording(
    'monitor.liveOps.part.neededSkipped',
    'Objects that cannot be written without it will be skipped',
  ),
  wording(
    'monitor.liveOps.part.neededHeld',
    'the records that cannot be written without one of those not written are held back',
  ),

  // Why an object was skipped.
  wording('monitor.liveOps.part.parentFailed', 'parent failed'),
  wording('monitor.liveOps.part.excluded', 'excluded'),
  wording('monitor.liveOps.part.noParentRead', 'out of scope: no parent in cache and not the root'),
  wording('monitor.liveOps.part.noInsert', 'target org rejects inserts on this entity'),
  wording('monitor.liveOps.part.cloneHoldsNone', 'the clone holds none of its records'),
  wording('monitor.liveOps.part.notInTarget', 'not in the target org'),
  wording(
    'monitor.liveOps.part.sourceHoldsNone',
    'the source holds none of its records under what the run read',
  ),
  wording('monitor.liveOps.part.nothingNames', 'nothing the run read names its records'),
  wording(
    'monitor.liveOps.part.notPresent',
    'Not present in target org: {{refusal}}. Deploy it to the target, or give the loading user ' +
      'Read on it, then load again; or leave it out of the configuration (excludedObjects) and ' +
      'extract again',
  ),
  wording(
    'monitor.liveOps.part.notCreateable',
    'Not createable in target org: {{number}} [record|records] of the dataset not loaded. Give ' +
      'the loading user Create on it in a permission set, where the platform lets a user create ' +
      'it; otherwise leave it out of the configuration (excludedObjects) and extract again',
  ),

  // What refused the fields rows are written again without.
  ...refusers(),
  wording(
    'monitor.liveOps.part.otherForm',
    'or with another form of an address or a number that reaches no one',
  ),

  // How the rows went.
  wording(
    'monitor.liveOps.part.sentOnTheirOwn',
    "{{number}} [person account's contact|person accounts' contacts] sent on their own: the " +
      'target wrote none with their account',
  ),
  wording(
    'monitor.liveOps.part.readById',
    '{{number}} read by id for the {{apiNames}} records that cannot be written without [it|them]',
  ),
  wording(
    'monitor.liveOps.part.neededRead',
    'which the {{apiNames}} records cannot be written without: read by id, nothing read under them',
  ),
  wording(
    'monitor.liveOps.part.linkedUnderKey',
    'linked to the [record|records] the target holds under the same {{fields}}, which its ' +
      'refusal of the row names',
  ),
  wording(
    'monitor.liveOps.part.linkedUnderOwnKey',
    'linked to the [record|records] the run creates under the same {{fields}}, which its ' +
      'refusal of the row names',
  ),
  wording(
    'monitor.liveOps.part.smaller',
    "{{number}} sent {{at}} at a time after the target's automation hit a Salesforce limit",
  ),
  wording(
    'monitor.liveOps.part.lockedOnce',
    '{{number}} refused for a record lock and sent again, once',
  ),
  wording(
    'monitor.liveOps.part.lockedAgain',
    '{{number}} refused for a record lock and sent again, up to {{at}} times',
  ),
  wording('monitor.liveOps.part.written', '{{number}} written'),
  wording('monitor.liveOps.part.stillLocked', '{{number}} still refused for the lock'),
  wording('monitor.liveOps.part.refusedOtherwise', '{{number}} refused for another reason'),
  wording('monitor.liveOps.part.unchanged', '{{number}} unchanged'),
  wording('monitor.liveOps.part.fromTheBin', '{{number}} from the recycle bin'),

  // What was looked up, and the links and statuses given after the inserts.
  wording('monitor.liveOps.part.matched', '{{number}} resolved'),
  wording('monitor.liveOps.part.unmatched', '{{number}} [unmatched|unresolved]'),
  wording(
    'monitor.liveOps.part.wouldStayEmpty',
    '{{number}} [lookup|lookups] would stay empty once every record is written: see errors',
  ),
  wording(
    'monitor.liveOps.part.rulesUnread',
    'the validation rules of {{apiName}} could not be read ({{refusal}}): whether one refuses ' +
      'the update that fills in its lookups is not known',
  ),

  // What a cleanup deletes the records for.
  wording('monitor.liveOps.part.stale', 'stale-{{number}}d'),
  wording('monitor.liveOps.part.leavingEmpty', 'orphans-{{field}}'),
  wording('monitor.liveOps.part.repeating', 'duplicates-{{field}}'),

  // A Frozen load's own.
  wording('monitor.liveOps.part.inserted', '{{number}} inserted'),
  wording('monitor.liveOps.part.reused', '{{number}} reused'),
  wording('monitor.liveOps.part.standardBookLinked', 'standard price book linked'),
  wording('monitor.liveOps.part.standardBookMissing', 'standard price book not found'),
  wording('monitor.liveOps.part.linkedOf', '{{apiName}}: {{number}} linked'),
  wording(
    'monitor.liveOps.part.keyLeftEmpty',
    '{{apiName}}: {{number}} not looked up, {{apiNames}} left empty',
  ),
  wording('monitor.liveOps.part.notLookedUp', '{{apiName}} not looked up'),
  wording(
    'monitor.liveOps.part.foundByKey',
    '{{apiName}}: {{number}} found by {{apiNames}}, as the load writes [it|them]',
  ),
  wording(
    'monitor.liveOps.part.foundAndKept',
    '{{apiName}}: {{number}} found by {{apiNames}}, which the platform does not delete',
  ),
  wording('monitor.liveOps.part.duplicates', '{{number}} duplicates skipped'),
  wording('monitor.liveOps.part.alreadyGone', '{{number}} already gone'),
  wording(
    'monitor.liveOps.part.keptByCancel',
    '{{number}} not [inserted|purged|created|resolved|applied]: the load was cancelled first',
  ),
  wording(
    'monitor.liveOps.part.keptByFailure',
    '{{number}} not [inserted|purged|created|resolved|applied]: the load failed',
  ),
  wording(
    'monitor.liveOps.part.refusedFirst',
    '{{number}} refused at first, sent again once the rest had gone',
  ),
  wording('monitor.liveOps.part.went', '{{number}} went'),
  wording('monitor.liveOps.part.refusedAgain', '{{number}} refused again'),
  wording(
    'monitor.liveOps.part.leftInPlace',
    '{{number}} record(s) left in place of a load recorded before loads kept what they created: ' +
      'it may have linked them',
  ),
  wording(
    'monitor.liveOps.part.sharedKey',
    '{{apiName}}: {{number}} records share an identity key the target holds fewer records of: ' +
      '{{at}} inserted',
  ),
  wording('monitor.liveOps.part.quotesUnset', '{{number}} synced [quote|quotes] left unset'),
];

/**
 * What the end of a run's line says, part by part.
 *
 * @param text - The line from where its first words end.
 */
export function runLineParts(text: string): LineParts {
  return partsIn(text, PARTS);
}

/** The words each part of a line is recognized by, for the test that holds the lines written to them. */
export function runLinePartWordings(): string[] {
  return PARTS.map(({ said }) => said);
}

/** The keys the panel must hold words under for the parts of a line. */
export function runLinePartKeys(): string[] {
  return [...new Set(PARTS.flatMap(({ keys }) => keys))].sort();
}
