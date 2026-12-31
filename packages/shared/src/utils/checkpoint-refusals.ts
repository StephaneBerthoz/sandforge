/**
 * Why a checkpoint is not taken, previewed, rewound to, undone, exported or
 * imported, told by what the extension says of it, for the panel to say it in
 * its own language.
 *
 * The extension writes each refusal in English, for the command line too: the
 * guard before anything is read, the plan and its gates before the first
 * write. Each sentence is recognized here word for word, so one changed where
 * it is written is changed here with it: `checkpointRefusalWords.test.ts`, in
 * the extension, reads both.
 */

import { CALLS_RUNNING, CALLS_RUNNING_LISTS, FROM_THEN } from './calls-running.js';
import { MASKING_UNTOLD } from './masking-untold.js';
import { notOpenedRefusals } from './not-opened-refusals.js';
import {
  countOf,
  NUMBERS,
  wording,
  wordsIn,
  type SyncNoteWords,
  type Wording,
  type WordingLists,
} from './wordings.js';

/** The end of each refusal: what was not done, which a page says once whatever refused. */
const NOTHING: readonly Wording[] = [
  wording('checkpoint.refused.nothing.done', 'No record was read or written.'),
  wording('checkpoint.refused.nothing.written', '[No record|Nothing] was written.'),
  wording('checkpoint.refused.nothing.would', 'No record would be read or written.'),
  wording('checkpoint.refused.nothing.read', 'No record was read.'),
  wording('checkpoint.refused.nothing.imported', 'Nothing was imported.'),
];

/** The keys of {@link NOTHING}: what a page says last, and once. */
export const CHECKPOINT_NOTHING_KEYS: ReadonlySet<string> = new Set(
  NOTHING.flatMap(({ keys }) => keys),
);

/** An org that is a production one, or that nothing tells from one. */
const PRODUCTION: readonly Wording[] = (
  [
    [
      'checkpoint.refused.production.unrecorded',
      'SandForge has no record of what kind of org it is',
    ],
    ['checkpoint.refused.production.registered', 'SandForge has it registered as a production org'],
    ['checkpoint.refused.production.unsaid', 'it did not say what org it is ({{why}})'],
    [
      'checkpoint.refused.production.noEdition',
      'its Organization record says IsSandbox false, and no edition',
    ],
    [
      'checkpoint.refused.production.edition',
      'its Organization record says IsSandbox false, edition {{edition}}',
    ],
  ] as const
).map(([evidence, said]) =>
  wording(
    [evidence, 'checkpoint.refused.production.never'],
    `{{org}} is a production org, or cannot be told from one: ${said}. Checkpoints are for ` +
      'sandboxes, scratch orgs and Developer Edition orgs: SandForge never takes a checkpoint ' +
      'of, or rewinds, a production org.',
  ),
);

/** An org that did not say what it is, for a cause something lifts. */
const UNTYPED: readonly Wording[] = [
  wording(
    'checkpoint.refused.untyped.session',
    '{{org}} refused the session SandForge holds for it ({{why}}): reconnect it — Reconnect on ' +
      'the Organizations page, or "{{_}}" for a command line, {{_}} — then try again.',
  ),
  wording(
    'checkpoint.refused.untyped.noAnswer',
    '{{org}} did not answer ({{why}}): try again once it answers.',
  ),
  wording(
    'checkpoint.refused.untyped.recordRefused',
    '{{org}} would not show its Organization record ({{why}}): reading it takes the View Setup ' +
      'and Configuration permission, which the user SandForge connects as lacks: give it to ' +
      'them, or connect as a user who has it.',
  ),
  ...notOpenedRefusals(),
  wording(
    'checkpoint.refused.untyped.unreached',
    '{{org}} was not reached. {{_}} could not be reached ({{why}}). Check the network of this ' +
      'machine, then try again. Where it goes out through a proxy, HTTPS_PROXY names it.',
  ),
  wording(
    'checkpoint.refused.untyped.lost',
    '{{org}} was not reached. The connection to {{_}} was lost before the call was sent: the org ' +
      'never had it. Check the network of this machine, then try again. Where it goes out ' +
      'through a proxy, HTTPS_PROXY names it.',
  ),
  wording(
    'checkpoint.refused.untyped.lostByProxy',
    '{{org}} was not reached. The connection to {{_}} was lost before the call was sent: the org ' +
      'never had it. Try again in a moment. If it says so again, ask whoever runs the proxy ' +
      '{{_}}, why it closes connections to *.salesforce.com.',
  ),
  wording(
    'checkpoint.refused.untyped.proxySilent',
    '{{org}} was not reached. The proxy {{_}} hung up without an answer. {{_}} Then try again.',
  ),
  wording(
    'checkpoint.refused.untyped.proxyUnreadable',
    '{{org}} was not reached. The proxy {{_}} was not called: the user or the password in its ' +
      'address holds a special character written as it is, and the address cannot be read. ' +
      '{{_}} Then try again.',
  ),
  ...['Then try again.', '{{_}} on port 443.'].map((end) =>
    wording(
      'checkpoint.refused.untyped.proxy',
      `{{org}} was not reached. The proxy {{_}} ({{why}}). {{_}} ${end}`,
    ),
  ),
  wording(
    'checkpoint.refused.untyped.never',
    'SandForge takes a checkpoint of no org it cannot tell from a production one.',
  ),
];

/** A checkpoint of another org than the one there now. */
const OTHER_ORG: readonly Wording[] = [
  wording(
    'checkpoint.refused.otherOrg.changed',
    '{{org}} is another org than the one this checkpoint was taken of: its Organization Id has ' +
      "changed, as a sandbox's does when it is refreshed. This checkpoint is of the org before " +
      'it, and no longer rewinds.',
  ),
  wording(
    'checkpoint.refused.otherOrg.refreshed',
    'This sandbox was refreshed on {{date}}: {{org}} is another org now, and this checkpoint is ' +
      'of the org before it, which it no longer rewinds.',
  ),
  wording(
    'checkpoint.refused.otherOrg.expired',
    '{{org}} is a scratch org that has expired: its checkpoints no longer rewind it.',
  ),
  wording(
    'checkpoint.refused.otherOrg.import',
    '{{org}} is another org than the one this file holds a checkpoint of: it is imported for the ' +
      'org it was taken of alone, under any alias of it.',
  ),
  wording('checkpoint.refused.otherOrg.replayFile', 'Replay the file in {{org}} instead.'),
  wording(
    'checkpoint.refused.otherOrg.importRefreshed',
    "The sandbox this file's checkpoint was taken of was refreshed on {{date}}: {{org}} is " +
      'another org now, and the checkpoint can no longer be rewound to.',
  ),
  wording(
    'checkpoint.refused.otherOrg.replay',
    'A checkpoint returns the org it was taken of to a moment; replayed in another org, it sets ' +
      'its records up there again, with new Ids, without its own org.',
  ),
];

/** The two permissions a refusal says the user lacks, one of them or both. */
const LACKING = [
  ['checkpoint.refused.lacks.both', 'them'],
  ['checkpoint.refused.lacks.viewAll', 'View All Data'],
  ['checkpoint.refused.lacks.modifyAll', 'Modify All Data'],
] as const;

const ALL = 'View All Data and Modify All Data';
const EACH = 'or with View All and Modify All on each object it';

/** What the user may not see or put back. */
const PERMISSIONS: readonly Wording[] = [
  wording(
    'checkpoint.refused.needs.take',
    `A checkpoint needs a user with ${ALL}: a rewind to it must see and put back what everyone ` +
      'changed.',
  ),
  wording(
    'checkpoint.refused.needs.preview',
    `A preview needs a user with ${ALL}: a record the user cannot see would read as deleted ` +
      'since, and the rewind it shows must see and put back what everyone changed.',
  ),
  wording(
    'checkpoint.refused.needs.rewind',
    `Rewind needs a user with ${ALL}: it must see and put back what everyone changed.`,
  ),
  wording(
    'checkpoint.refused.needs.undo',
    `Undo needs a user with ${ALL}: it must see and put back what everyone changed.`,
  ),
  wording(
    'checkpoint.refused.needs.import',
    `An import needs a user with ${ALL}: SandForge never keeps on this machine records its user ` +
      'could not see in the org, and a rewind to it must see and put back what everyone changed.',
  ),
  wording(
    'checkpoint.refused.needsEach.take',
    `A checkpoint needs a user with ${ALL}, ${EACH} holds: a rewind to it must see and put back ` +
      'what everyone changed there.',
  ),
  wording(
    'checkpoint.refused.needsEach.preview',
    `A preview needs a user with ${ALL}, ${EACH} reads: a record the user cannot see would read ` +
      'as deleted since.',
  ),
  wording(
    'checkpoint.refused.needsEach.rewind',
    `Rewind needs a user with ${ALL}, ${EACH} puts back: it must see and put back what everyone ` +
      'changed there.',
  ),
  wording(
    'checkpoint.refused.needsEach.undo',
    `Undo needs a user with ${ALL}, ${EACH} reverses: it must see and put back what everyone ` +
      'changed there.',
  ),
  wording(
    'checkpoint.refused.permissions.unread',
    'SandForge could not read whether {{user}} has them ({{why}}), and takes an org that will ' +
      'not say for a user who has neither.',
  ),
  ...LACKING.flatMap(([lacks, lacking]) => [
    wording(lacks, `{{user}} doesn't have ${lacking}.`),
    wording(
      [lacks, 'checkpoint.refused.permissions.eachUnread'],
      `{{user}} doesn't have ${lacking}, and SandForge could not read which objects they have ` +
        'View All and Modify All on ({{why}}). View Setup and Configuration lets a user read ' +
        `their own permissions; with ${ALL}, nothing needs reading.`,
    ),
    wording(
      [lacks, 'checkpoint.refused.permissions.eachNone'],
      `{{user}} doesn't have ${lacking}, nor View All and Modify All on any object. Give the ` +
        `user View All and Modify All on the objects to hold, or ${ALL}.`,
    ),
  ]),
  wording(
    'checkpoint.refused.permissions.nothingToHold',
    `{{user}} doesn't have ${ALL}, nor View All and Modify All on any object this checkpoint ` +
      'would hold: without them, a checkpoint holds only the objects its user sees and puts ' +
      `back whole. Give the user View All and Modify All on the objects to hold, or ${ALL}.`,
  ),
  // The reasons object by object are on the page already, under what the take leaves out.
  wording(
    'checkpoint.refused.permissions.askedByName',
    `{{user}} doesn't have ${ALL}, and the checkpoint can't hold {{asked}}, asked for by name. ` +
      `{{_}} Leave [it|them] out, or give the user ${ALL}.`,
  ),
  wording(
    ['checkpoint.refused.permissions.customize', 'checkpoint.refused.permissions.customizeTake'],
    "{{user}} needs Customize Application to keep and rewind custom settings, and doesn't have " +
      'it: View All Custom Settings lets a user read them, never write them. Leave the custom ' +
      'settings out of the checkpoint, or give the user Customize Application.',
  ),
  wording(
    ['checkpoint.refused.permissions.customize', 'checkpoint.refused.permissions.customizeHeld'],
    "{{user}} needs Customize Application to keep and rewind custom settings, and doesn't have " +
      'it: View All Custom Settings lets a user read them, never write them. This checkpoint ' +
      'holds custom settings: give the user Customize Application.',
  ),
  wording(
    'checkpoint.refused.permissions.changedAll',
    `The preview read {{org}} with permissions its user no longer has (${ALL}). Preview the ` +
      'rewind again: it reads the org as the user can now.',
  ),
  wording(
    'checkpoint.refused.permissions.changed',
    'The preview read {{org}} with permissions its user no longer has ({{objects:notHeld}}). ' +
      'Preview the rewind again: it reads the org as the user can now.',
  ),
  wording(
    'checkpoint.refused.permissions.otherUser',
    "This rewind was made as another user than {{user}}: what it deleted is that user's " +
      'deletion in the recycle bin, which Salesforce brings back only for a user with ' +
      `${ALL}. Undo it as the user it was made as, or as a user with ${ALL}.`,
  ),
  wording(
    'checkpoint.refused.permissions.notWhole',
    'Undo reverses what the rewind did to objects {{user}} no longer holds whole ' +
      '({{objects:notHeld}}), and is not begun to be left part way. Undo it once the user has ' +
      `View All and Modify All on them again, or as a user with ${ALL}.`,
  ),
];

/** Why the user no longer holds an object whole, each after the name of the object. */
const NOT_HELD: readonly Wording[] = [
  // Before the object alone, whose words are the start of these.
  wording(
    'checkpoint.refused.notHeld.parent',
    "{{apiName}}: {{user}} [no longer has|doesn't have] View All and Modify All on every record " +
      '{{_}} hangs from{{why?}}',
  ),
  wording(
    'checkpoint.refused.notHeld.object',
    "{{apiName}}: {{user}} [no longer has|doesn't have] View All and Modify All on {{_}}",
  ),
  wording(
    'checkpoint.refused.notHeld.activities',
    `{{apiName}}: {{user}} doesn't have ${ALL}, which tasks and events need: Salesforce has no ` +
      'View All for activities',
  ),
  wording(
    'checkpoint.refused.notHeld.catalog',
    `{{apiName}}: {{user}} doesn't have ${ALL}, which products and price books need: Salesforce ` +
      'has no View All or Modify All for them',
  ),
  wording(
    'checkpoint.refused.notHeld.files',
    `{{apiName}}: {{user}} doesn't have ${ALL}, which files need: nothing else proves who sees ` +
      'every file',
  ),
  wording(
    'checkpoint.refused.notHeld.settings',
    `{{apiName}}: {{user}} doesn't have ${ALL}, which custom settings need: no permission on an ` +
      'object proves who sees and writes every row',
  ),
];

/** What an act waits for, each as the act that asks says it after. */
const THEN = [
  ['checkpoint.refused.then.take', 'take the checkpoint'],
  ['checkpoint.refused.then.rewind', 'rewind'],
  ['checkpoint.refused.then.undo', 'undo the rewind'],
] as const;

/** What holds the org's checkpoints, or writes to the org, as a refusal opens with it. */
const WRITING = [
  [
    'checkpoint.refused.writing.take',
    'A checkpoint of {{org}} is being taken',
    'a checkpoint is being taken',
  ],
  ['checkpoint.refused.writing.rewind', 'A rewind is writing to {{org}}', 'a rewind is writing'],
  ['checkpoint.refused.writing.undo', 'An undo is writing to {{org}}', 'an undo is writing'],
  [
    'checkpoint.refused.writing.empty',
    'An emptying of its objects is writing to {{org}}',
    'an emptying of its objects is writing',
  ],
  [
    'checkpoint.refused.writing.delete',
    'SandForge is deleting checkpoints of {{org}}',
    'SandForge is deleting checkpoints',
  ],
] as const;

const BY = '(process {{pid}} on {{host}})';

const RUN_WRITING: readonly Wording[] = [
  ...THEN.flatMap(([after, then]) => [
    wording(
      ['checkpoint.refused.writing.run', after],
      `A SandForge run is writing to {{org}}: ${then} once it has ended.`,
    ),
    ...WRITING.map(([writing, said]) =>
      wording([writing, after], `${said} ${BY}: ${then} once it has ended.`),
    ),
  ]),
  // The org is the page's here: the sentence names none.
  ...WRITING.flatMap(([writing, , said]) => [
    wording(
      ['checkpoint.refused.notDeleted', writing, 'checkpoint.refused.then.delete'],
      `The checkpoint was not deleted: ${said} ${BY}. Delete it once that has ended.`,
    ),
    wording(
      ['checkpoint.refused.notChanged', writing, 'checkpoint.refused.then.change'],
      `The checkpoint was not changed: ${said} ${BY}. Change it once that has ended.`,
    ),
  ]),
];

/** The calls other runs left without an answer in the org a rewind, or its undo, writes to. */
const OF_RUNS =
  '{{org}} has not answered every call of the runs of SandForge that wrote to it, and may still ' +
  'be running them: {{calls:running}}.';

/** A call of the org's last rewind it may still be running, or that ended after the org was read. */
const REMADE =
  'The last rewind of {{org}} stopped during the call that made {{count}} {{apiName}} record(s) ' +
  'again, which Salesforce may';
const CALLS_UNDERWAY: readonly Wording[] = [
  wording(
    'checkpoint.refused.underway.runsRewind',
    `${OF_RUNS} Rewound now, what they write would come after the rewind.`,
  ),
  wording(
    'checkpoint.refused.underway.runsUndo',
    `${OF_RUNS} Undone now, what they write would come after the undo.`,
  ),
  wording(
    'checkpoint.refused.underway.runLate',
    'A run of SandForge got no answer for a call that may have written after {{org}} was read. ' +
      'Rewind again: it is read again first.',
  ),
  wording(
    'common.callsRunning.jobNotNoted',
    'Bulk API job {{job}} could not be noted as ended on this machine ({{why}}).',
  ),
  wording(
    'checkpoint.refused.underway.undo',
    'The org may not be through with the rewind of {{org}}: {{calls:running}}. Undone now, the ' +
      'rewind would write over what its undo put back.',
  ),
  wording(
    'checkpoint.refused.underway.remaking',
    `${REMADE} still be running, ten minutes at most after it went: made again now, they would be ` +
      `there twice. Rewind again ${FROM_THEN}.`,
  ),
  wording(
    'checkpoint.refused.underway.remade',
    `${REMADE} have written after {{_}} was read. Rewind again: it is read again first.`,
  ),
];

/** What the org runs as the act writes, and what the rewind cannot take back. */
const GATES: readonly Wording[] = [
  wording(
    'checkpoint.refused.automation.rewind',
    '{{org}}: {{count}} flow(s), trigger(s) or rule(s) of {{apiNames}} run as the rewind brings ' +
      'records back, gives them their values back or deletes them.',
  ),
  wording(
    'checkpoint.refused.automation.rewindRecreates',
    '{{org}}: {{count}} flow(s), trigger(s) or rule(s) of {{apiNames}} run as the rewind brings ' +
      'records back, makes them again, gives them their values back or deletes them.',
  ),
  wording(
    'checkpoint.refused.automation.undo',
    '{{org}}: {{count}} flow(s), trigger(s) or rule(s) of {{apiNames}} run as the undo brings ' +
      'records back, gives them their values back or sends them back to the recycle bin.',
  ),
  wording(
    'checkpoint.refused.automation.undoDrafts',
    '{{org}}: {{count}} flow(s), trigger(s) or rule(s) of {{apiNames}} run as the undo brings ' +
      'records back, gives them their values back, sets an order back to Draft or sends them ' +
      'back to the recycle bin.',
  ),
  wording(
    'checkpoint.refused.automation.unread.rewind',
    '{{org}}: what runs as the rewind writes could not all be read, so automation may run.',
  ),
  wording(
    'checkpoint.refused.automation.unread.undo',
    '{{org}}: what runs as the undo writes could not all be read, so automation may run.',
  ),
  wording(
    'checkpoint.refused.automation.emailsUncounted.rewind',
    'The emails it sends as the rewind writes were not counted against its daily limits, as what ' +
      'sends them was not read ({{why}}).',
  ),
  wording(
    'checkpoint.refused.automation.emailsUncounted.undo',
    'The emails it sends as the undo writes were not counted against its daily limits, as what ' +
      'sends them was not read ({{why}}).',
  ),
  wording(
    'checkpoint.refused.accept.automationRewind',
    'Rewind refused; accept that it runs to rewind all the same.',
  ),
  wording(
    'checkpoint.refused.accept.automationUndo',
    'Undo refused; accept that it runs to undo the rewind all the same.',
  ),
  wording(
    'checkpoint.refused.noUndo.withParent',
    "Undo couldn't bring back {{count}} {{apiNames}} record(s) this rewind deletes: Salesforce " +
      'undeletes them only with their parent, which stays.',
  ),
  wording(
    'checkpoint.refused.noUndo.beforeParent',
    "Undo couldn't bring back {{count}} {{apiNames}} record(s) this rewind deletes: deleted " +
      'before a record they point at, which the rewind deletes next, Salesforce cannot bring ' +
      'them back after that.',
  ),
  wording(
    'checkpoint.refused.accept.noUndo',
    "Rewind refused; accept that Undo couldn't bring them back to rewind all the same.",
  ),
  wording(
    'checkpoint.refused.recreate',
    '{{count}} {{apiNames}} record(s) deleted since are no longer in the recycle bin, or ' +
      'Salesforce keeps them there for good: this rewind makes them again from the checkpoint, ' +
      'with new Ids. Anything outside Salesforce that names their old Ids — an integration, a ' +
      'link, a report filter — no longer finds them.',
  ),
  wording(
    'checkpoint.refused.accept.recreate',
    'Rewind refused; accept that they get new Ids to rewind all the same.',
  ),
  wording(
    'checkpoint.refused.unseen',
    "Deleting {{count}} {{apiName}} record(s) created since also deletes what {{user}} can't see " +
      "under them in {{apiNames}}: Rewind can't count those.",
  ),
  wording(
    'checkpoint.refused.accept.unseen',
    "Rewind refused; accept that it deletes what {{user}} can't see to rewind all the same.",
  ),
];

/** What each act that would send too many emails is said by, and what follows it. */
const EMAILS_PAST = [
  [
    ['checkpoint.refused.emails.rewind', 'checkpoint.refused.emails.then.rewind'],
    'This rewind',
    'rewind again',
  ],
  [
    ['checkpoint.refused.emails.undo', 'checkpoint.refused.emails.then.undo'],
    'This undo',
    'undo the rewind again',
  ],
] as const;

/** What each act that would send too many requests is said by, and what follows it. */
const REQUESTS_PAST = [
  [
    ['checkpoint.refused.budget.take', 'checkpoint.refused.budget.then.take'],
    'This checkpoint',
    'Take it once the org has requests to spare — the limit is counted over the last 24 hours — ' +
      'or pick fewer objects.',
  ],
  [
    ['checkpoint.refused.budget.rewind', 'checkpoint.refused.budget.then.rewind'],
    'This rewind',
    'Rewind once the org has requests to spare — the limit is counted over the last 24 hours — ' +
      'or rewind fewer of its objects at a time, which sends only theirs (the objects ticked in ' +
      'the preview, or --object on a command line).',
  ],
  [
    ['checkpoint.refused.budget.undo', 'checkpoint.refused.budget.then.undo'],
    'This undo',
    'Undo the rewind once the org has requests to spare — the limit is counted over the last 24 ' +
      'hours — while the recycle bin still holds what it brings back.',
  ],
] as const;

const MUTE_PART = 'checkpoint.refused.budget.part.mute';
const DELIVERS_PART = 'checkpoint.refused.budget.part.delivers';

/** What of an act's requests is not its own, as its refusal says it in brackets. */
const REQUEST_PARTS: ReadonlyArray<readonly [readonly string[], string]> = [
  [[], ''],
  [
    [MUTE_PART, DELIVERS_PART],
    " ({{muting}} of them to assign and take back the permission sets that mute {{_}}'s " +
      'automation, {{asking}} to read whether {{_}} delivers its emails)',
  ],
  [
    [MUTE_PART],
    " ({{muting}} of them to assign and take back the permission sets that mute {{_}}'s " +
      'automation)',
  ],
  [[DELIVERS_PART], ' ({{asking}} of them to read whether {{_}} delivers its emails)'],
];

/** The day's emails, the day's requests and the room for files the org has left. */
const LIMITS: readonly Wording[] = [
  wording(
    'checkpoint.refused.tooMany',
    'The objects this checkpoint would keep hold {{number}} records in {{org}}, past its limit ' +
      'of {{limit}}: pick fewer objects.',
  ),
  ...EMAILS_PAST.map(([[over, after], what, then]) =>
    wording(
      [over, 'checkpoint.refused.emails.past', after],
      `${what} would make {{org}} send {{sent:emails}}: past them, each record whose flow fails ` +
        "in the save is refused (CANNOT_EXECUTE_FLOW_TRIGGER), and the org's own emails stop " +
        'for the rest of the day. Turn off what sends them, or assign the user a bypass that ' +
        `keeps it quiet, then ${then}.`,
    ),
  ),
  wording(
    'checkpoint.refused.files.rewind',
    'Bringing back {{count}} file[|s] takes {{size}} MB of file storage; {{org}} has {{number}} ' +
      'MB left. Free file storage, then rewind again.',
  ),
  wording(
    'checkpoint.refused.files.undo',
    'Bringing back {{count}} file[|s] takes {{size}} MB of file storage; {{org}} has {{number}} ' +
      'MB left. Free file storage, then undo the rewind again while the recycle bin still holds ' +
      'them.',
  ),
  ...REQUESTS_PAST.flatMap(([[over, after], what, then]) =>
    REQUEST_PARTS.map(([parts, said]) =>
      wording(
        [over, ...parts, after],
        `${what} takes about {{number}} API requests${said}; {{org}} has {{back}} of its {{max}} ` +
          `left today. ${then}`,
      ),
    ),
  ),
  wording(
    'checkpoint.refused.budget.unread',
    '{{org}} did not say how many API requests it has left today: {{why}}',
  ),
];

/** The emails of one daily limit an act would send, and what is left of it. */
const EMAILS: readonly Wording[] = [
  wording(
    'checkpoint.refused.emails.singleWithAlerts',
    'about {{count}} single email[|s] (its email alerts among them, as a Developer Edition ' +
      'counts them), {{back}} of {{max}} left today',
  ),
  wording(
    'checkpoint.refused.emails.single',
    'about {{count}} single email[|s], {{back}} of {{max}} left today',
  ),
  wording(
    'checkpoint.refused.emails.workflow',
    'about {{count}} workflow email[|s], {{back}} of {{max}} left today',
  ),
];

const NOT_OURS = 'This is not a checkpoint file SandForge exported:';
const DELETE_FIRST = 'delete it first to import this file.';

/** The file a checkpoint is exported to, or imported from. */
const FILES: readonly Wording[] = [
  wording('checkpoint.refused.file.missing', `${NOT_OURS} there is no such file.`),
  wording('checkpoint.refused.file.unreadable', `${NOT_OURS} it [cannot be read|is not a file].`),
  ...['it does not start with a checkpoint file’s header', 'its header does not read'].map((said) =>
    wording('checkpoint.refused.file.foreign', `${NOT_OURS} ${said}.`),
  ),
  wording(
    'checkpoint.refused.file.newer',
    'This file was made by SandForge {{name}}, with checkpoint format {{number}} in file format ' +
      '{{of}}, which this SandForge does not read: update SandForge, then import it.',
  ),
  // What of the file does not hold is for the log: the way out is the same.
  wording(
    'checkpoint.refused.file.changed',
    'This checkpoint file {{_}}: it was changed or damaged after it was exported.',
  ),
  wording(
    'checkpoint.refused.file.changed',
    'The checkpoint’s field prints [cannot be read|do not parse].',
  ),
  wording(
    'checkpoint.refused.file.changed',
    'The field prints of {{apiName}} are not the checkpoint’s.',
  ),
  wording(
    'checkpoint.refused.file.gone',
    'This window no longer knows the file to import: click Import… and choose it again.',
  ),
  wording('checkpoint.refused.key.wrong', 'This key is not the one the file was exported with.'),
  wording(
    'checkpoint.refused.key.malformed',
    'That is not a key SandForge draws: 52 letters and digits, in groups of four as the export ' +
      'showed it.',
  ),
  wording(
    'checkpoint.refused.disk',
    'The checkpoint takes about {{size}} MB on this machine, and its disk has {{room}} MB free: ' +
      'make room, then import it.',
  ),
  wording(
    'checkpoint.refused.kept.otherOrg',
    `A checkpoint {{id}} is kept on this machine already, of another org: ${DELETE_FIRST}`,
  ),
  wording(
    'checkpoint.refused.kept.damaged',
    `A checkpoint {{id}} is kept on this machine already, damaged: ${DELETE_FIRST}`,
  ),
  wording(
    'checkpoint.refused.kept.differs',
    `A checkpoint {{id}} is kept on this machine already, and differs from this one: ${DELETE_FIRST}`,
  ),
  wording(
    'checkpoint.refused.noDialog.export',
    'This window has no dialog to ask where the file goes: export the checkpoint with npx ' +
      'sandforge checkpoint export. Nothing was written.',
  ),
  wording(
    'checkpoint.refused.noDialog.import',
    'This window has no dialog to ask which file to read: import it with npx sandforge ' +
      'checkpoint import.',
  ),
  wording(
    'checkpoint.refused.exported.there',
    '{{path}} is there already: name another file, or move that one away first.',
  ),
  wording(
    'checkpoint.refused.exported.there',
    '{{path}} appeared while the checkpoint was exported: name another file.',
  ),
  wording(
    'checkpoint.refused.exported.moved',
    '{{_}} of the checkpoint [changed|shrank] while it was exported: export it again.',
  ),
];

/** What the checkpoint itself, its folder or its preview is no longer there for. */
const KEPT: readonly Wording[] = [
  wording(
    'checkpoint.refused.notConnected',
    '{{org}} is not connected in SandForge: connect it to ' +
      "[preview the checkpoint|rewind it to the checkpoint|undo its rewind to] '{{name}}'.",
  ),
  wording(
    'checkpoint.refused.orgUnknown',
    'SandForge has no connected org of this id: connect it first.',
  ),
  wording(
    'checkpoint.refused.previewGone',
    'The preview this rewind was confirmed on is no longer kept on this machine: preview the ' +
      "rewind to '{{name}}' again, then rewind.",
  ),
  wording(
    'checkpoint.refused.planGone',
    'The preview to plan this selection from is no longer kept on this machine: preview the ' +
      "rewind to '{{name}}' again.",
  ),
  wording(
    'checkpoint.refused.taking',
    "The checkpoint '{{name}}' is being taken, or its take never ended: it can be " +
      '[previewed|rewound to|used|exported] once taken, or deleted.',
  ),
  wording(
    'checkpoint.refused.failed',
    "The take of checkpoint '{{name}}' failed: it can only be deleted.",
  ),
  wording('checkpoint.refused.notFound', 'No checkpoint {{id}} is kept on this machine.'),
  wording(
    'checkpoint.refused.damaged',
    'The file of checkpoint {{id}} cannot be read: it can only be deleted.',
  ),
  wording(
    'checkpoint.refused.notHeldObjects',
    "The checkpoint '{{name}}' holds no {{asked}}: a rewind is limited to objects it holds.",
  ),
  // The question asked of a sandbox marked Staging.
  wording(
    'checkpoint.refused.answeredNo.rewind',
    'The question asked before the rewind of {{org}}, a sandbox marked Staging, was answered no.',
  ),
  wording(
    'checkpoint.refused.answeredNo.undo',
    'The question asked before the undo of {{org}}, a sandbox marked Staging, was answered no.',
  ),
  // Of a step of a pipeline.
  wording(
    'checkpoint.refused.step.rewindUnread',
    'The Rewind step "{{step}}" does not read: {{why}}.',
  ),
  wording(
    'checkpoint.refused.step.checkpointUnread',
    'The Checkpoint step "{{step}}" does not read: {{why}}. Nothing was read.',
  ),
  wording(
    'checkpoint.refused.step.otherOrg',
    'The checkpoint \'{{name}}\' is not of {{org}}, the org the Rewind step "{{step}}" names.',
  ),
  wording(
    'checkpoint.refused.store.file',
    'The checkpoints cannot be kept in {{path}}: it is a file, not a folder.',
  ),
  wording(
    'checkpoint.refused.store.otherOwner',
    'The checkpoints cannot be kept in {{path}}: another user of this machine owns it, and could ' +
      'read and replace the checkpoints in it.',
  ),
  wording(
    'checkpoint.refused.store.notMade',
    'The checkpoints cannot be kept in {{path}}: it could not be made{{why?}}.',
  ),
  wording(
    'checkpoint.refused.undoClosed.notLast',
    "This rewind can no longer be undone: the rewind {{_}} is not the last rewind to '{{name}}'.",
  ),
  wording(
    'checkpoint.refused.undoClosed.undone',
    'This rewind can no longer be undone: it was undone on {{date}}, and what anyone changed ' +
      'since the rewind stays as it is.',
  ),
  wording(
    'checkpoint.refused.undoClosed.over',
    'This rewind can no longer be undone: its 15 days ended on {{date}}, and what it deleted may ' +
      'have left the recycle bin.',
  ),
  wording(
    'checkpoint.refused.undoClosed.only',
    'This rewind can no longer be undone: Undo is offered for the last rewind of an org only, ' +
      'while its journal is kept on this machine.',
  ),
];

// What opens with words of its own before what opens with a name.
const REFUSALS: readonly Wording[] = [
  ...NOTHING,
  // What stopped it part way, before a masking left stopped was told of what it puts back.
  ...MASKING_UNTOLD,
  ...KEPT,
  ...FILES,
  ...RUN_WRITING,
  ...CALLS_UNDERWAY,
  ...LIMITS,
  ...GATES,
  ...OTHER_ORG,
  ...PRODUCTION,
  ...UNTYPED,
  ...PERMISSIONS,
];

const LISTS: WordingLists = {
  notHeld: NOT_HELD,
  emails: EMAILS,
  running: CALLS_RUNNING,
  ...CALLS_RUNNING_LISTS,
};

/** What a sentence holds under one name: a text, a number, or sentences of its own. */
export type CheckpointRefusalValue = string | number | readonly CheckpointRefusalWords[];

/** One sentence of a refusal: the key of its words, and what they hold, its counts as numbers. */
export interface CheckpointRefusalWords {
  key: string;
  params: Record<string, CheckpointRefusalValue>;
}

/** What holds a number of megabytes, with its decimals. */
const SIZES: ReadonlySet<string> = new Set(['size', 'room']);

function withNumbers({ key, params }: SyncNoteWords): CheckpointRefusalWords {
  return {
    key,
    params: Object.fromEntries(
      Object.entries(params).map(([name, value]) => {
        if (typeof value === 'object') return [name, value.map(withNumbers)];
        return [name, NUMBERS.has(name) || SIZES.has(name) ? countOf(String(value)) : value];
      }),
    ),
  };
}

/**
 * Why a checkpoint is not taken, previewed, rewound to, undone, exported or
 * imported, for a panel to say it in its own language.
 *
 * @param text - One refusal as the extension wrote it.
 * @returns Its sentences in order, or nothing when a part of it is not known.
 */
export function checkpointRefusalWords(text: string): CheckpointRefusalWords[] | undefined {
  return wordsIn(text, REFUSALS, LISTS)?.map(withNumbers);
}

/**
 * The keys the panel must hold words under: what a refusal of a checkpoint may
 * be said by, the calls it waits for aside (`callsRunningKeys`).
 */
export function checkpointRefusalKeys(): string[] {
  return [...new Set([...REFUSALS, ...NOT_HELD, ...EMAILS].flatMap(({ keys }) => keys))].sort();
}
