/**
 * What the MCP server's clones say and do of personal data: what each
 * replaces and what it copies as it is, by its mode (`anonymizationWords`),
 * the parameter that has the rest replaced too, and the question the person
 * using the agent answers before a clone writes.
 *
 * A production source is anonymized unless `--no-anonymize` is given, at
 * every depth, and no tool gives it: a person who means to copy a
 * production's personal data as it holds it does it on a terminal, or in a
 * `sandforge.yaml` the repository's reviewers read.
 *
 * Its own module, so that the server's file gains the calls alone.
 */

import {
  ANONYMIZATION_ENV,
  ANONYMIZE_EVERYTHING_FLAG,
  personalFieldsFirst,
  type RunAnonymizationMode,
} from '@sandforge/shared';
import { z } from 'zod';
import { choicesLeftLine } from '../src/modules/dataops/personalCheckboxes.js';
import { peopleByTheirFieldsLine } from '../src/modules/dataops/personObjects.js';
import {
  anonymizationSettingRefusal,
  lineRunMode,
  type Environment,
  type SettingWords,
} from './anonymizationSetting.js';
import { anonymizationWords, briefWords, fieldPathsOf } from './anonymizationWords.js';
import { commandOf } from './invocation.js';
import type { ClonePlanReceipt } from './mcpClonePlans.js';
import { lessThanItsDryRun } from './mcpReplayDryRuns.js';

/** The parameter that has everything anonymized, as a call gives it. */
export const EVERYTHING_PARAMETER = 'anonymizeEverything: true';

/** What a clone of a tool replaces unless told more, and the parameter that tells it. */
const BY_DEFAULT = briefWords(EVERYTHING_PARAMETER);

/** What the server says as a whole of what its clones anonymize: each tool says what stays. */
export const CLONES_ANONYMIZE_WORDS =
  'Every clone of the whole org is anonymized, and so are those clone_record and clone_records ' +
  'make of a production source: no parameter turns it off, and none replaces all that is ' +
  'personal. A dry run and a plan say what stays: ask the person which they want before you ' +
  'confirm.';

/** What `clone_record` and `clone_records` say of a production source, in their description. */
export const ANONYMIZED_SOURCE_WORDS =
  'A source that is a production org, or will not say whether it is one, is anonymized, always. ' +
  `${BY_DEFAULT} The dry run names the fields it recognizes and would copy: ask the person using ` +
  'you which they want before you confirm. anonymize: true anonymizes any other source too; the ' +
  "answer's anonymize and anonymizationMode say what the clone did.";

/** What `clone_org_plan` says of it, in its description. */
export const ANONYMIZED_ORG_WORDS =
  `The clone is anonymized, always. ${BY_DEFAULT} The plan counts the fields it recognizes and ` +
  'would copy: ask the person which they want before clone_org.';

/** What the `anonymize` parameter of `clone_record` and `clone_records` says. */
export const ANONYMIZE_WORDS =
  'true: anonymize the source whatever it is. Left out, as on a terminal: a production source is ' +
  "anonymized, a sandbox's or a Developer Edition org's records are copied as they are. false is " +
  'refused.';

/** What the `anonymize` parameter of `clone_org_plan` says. */
export const ANONYMIZE_ORG_WORDS =
  'Always on, whether given or not: anonymizeEverything says how far. false is refused.';

/** What the `anonymizeEverything` parameter of the clones says. */
export const ANONYMIZE_EVERYTHING_WORDS =
  'true: anonymize the source whatever it is, and replace account names, addresses and, in ' +
  "texts, emails, phone numbers and the names of the run's records too; the answer says what " +
  'stays. Ask the person using you whether they want it before a clone writes, and give it again in the ' +
  'clone. false is refused: leave it out instead.';

/** What each value of `SANDFORGE_ANONYMIZATION` has the server do. */
const SERVER_WORDS: SettingWords = {
  everything:
    'clone_record, clone_records, clone_org_plan and checkpoint_replay go as with ' +
    EVERYTHING_PARAMETER,
  standard: 'each go as its call says',
  end: 'The server did not start.',
};

/**
 * Why the server does not start on the value of `SANDFORGE_ANONYMIZATION`
 * it was given, or undefined when it reads it: the refusal of every command
 * (`anonymizationSetting.ts`), in the words of its tools.
 */
export function serverSettingRefusal(env: Environment = process.env): string | undefined {
  return anonymizationSettingRefusal(env, SERVER_WORDS);
}

/**
 * The mode a clone or a replay of a tool goes in: `everything` when its call asks for
 * it, or when the environment of this server does
 * (`SANDFORGE_ANONYMIZATION`), which no call lowers. The scripts are not
 * handed the variable, but for those that run a file (`scriptRunner.ts`): the
 * line says it.
 */
export function modeOfCall(
  args: { anonymizeEverything?: boolean | undefined },
  env: Environment = process.env,
): RunAnonymizationMode {
  return lineRunMode(args.anonymizeEverything === true, env, neverServed, SERVER_WORDS);
}

/** The server does not start on a value it does not take: no call is answered by it. */
function neverServed(line: string): never {
  throw new Error(line);
}

/** The flag a clone's line takes for the mode of its call; none for `standard`. */
export function everythingFlagOf(args: { anonymizeEverything?: boolean | undefined }): string[] {
  return modeOfCall(args) === 'everything' ? [ANONYMIZE_EVERYTHING_FLAG] : [];
}

/** The mode a plan of the whole org was made in: that of its line, which its run writes by. */
export function modeOfPlan(receipt: Pick<ClonePlanReceipt, 'args'>): RunAnonymizationMode {
  return receipt.args.includes(ANONYMIZE_EVERYTHING_FLAG) ? 'everything' : 'standard';
}

/**
 * The refusal of a plan made before this server was set to anonymize
 * everything (`SANDFORGE_ANONYMIZATION=everything`): its run would copy what
 * the setting asks to replace. Nothing for any other plan.
 *
 * @param written - Whether a run of the plan has written, which a resume takes up.
 */
export function planBelowTheServer(
  receipt: Pick<ClonePlanReceipt, 'id' | 'args' | 'target'>,
  written: boolean,
): { code: string; message: string } | undefined {
  if (modeOfCall({}) !== 'everything' || modeOfPlan(receipt) === 'everything') return undefined;
  return {
    code: 'PLAN_GONE',
    message:
      `clone_org: this server is set to anonymize everything (${ANONYMIZATION_ENV}=everything), ` +
      `and plan "${receipt.id}" was made without it. ` +
      (written
        ? `What its run wrote stays as it is: runs_left with org "${receipt.target}" gives the ` +
          'call that deletes it, then clone_org_plan again with the same parameters plans in the ' +
          'mode everything. To finish this plan as it was shown, the person starts the server ' +
          'without the variable.'
        : 'clone_org_plan again with the same parameters plans in the mode everything: show the ' +
          'person its question, then clone_org with its plan.') +
      ' Refused: nothing was read or written.',
  };
}

/** The tools that copy records, whose call says how far they are anonymized. */
const COPIES: ReadonlySet<string> = new Set([
  'clone_record',
  'clone_records',
  'clone_org',
  'checkpoint_replay',
]);

/**
 * What the refusal of a copy called without its `confirm` says of the mode
 * it would go in; nothing for another tool. A dry run in the mode
 * `everything`, then a clone without the parameter, went in `standard`
 * without a word.
 *
 * @param line - The arguments its script would run with.
 * @param server - The server asked, whose dry run of a replay the call follows.
 */
export function modeOfUnconfirmed(tool: string, line: readonly string[], server?: object): string {
  if (!COPIES.has(tool)) return '';
  if (line.includes(ANONYMIZE_EVERYTHING_FLAG)) return 'It goes in the mode everything. ';
  const less = lessThanItsDryRun(server, line)
    ? `The dry run before it asked for everything, this call does not: give ${EVERYTHING_PARAMETER} ` +
      'here too for the replay to go as the dry run said. '
    : '';
  if (tool === 'checkpoint_replay' && !line.includes('--mask')) {
    return `It does not mask: ${UNMASKED_REPLAY_WORDS}. ${less}`;
  }
  return tool === 'clone_org'
    ? 'Its plan goes in the mode standard. '
    : `It goes in the mode standard: ${EVERYTHING_PARAMETER} has it go further, given here too. ${less}`;
}

/** What a replay that does not mask writes; no tool keeps the emails and phone numbers as they are. */
export const UNMASKED_REPLAY_WORDS =
  'personal data goes as the checkpoint holds it, its emails and phone numbers made unreachable';

/** The records a terminal's clone takes as `clone_records` takes them, as its flag writes them. */
export const CLONE_RECORDS_QUERY_WORDS = '--query "SELECT Id FROM <object> WHERE … LIMIT <n>"';

/**
 * Where a person copies the personal data of a production source as it
 * holds it, in a clone of a record or of the records a query chooses, since
 * no tool does.
 *
 * @param roots - What the terminal's clone takes, as its flag writes it.
 */
export function scopedRealDataWords(roots: string): string {
  return (
    "An agent's clone of a production source is always anonymized: no tool turns that off. A " +
    'person who means to copy its personal data as it is does it on a terminal, ' +
    `${commandOf('clone')} ${roots} --source <alias> --target <alias> --no-anonymize after ` +
    'its --dry-run, or in a sandforge.yaml whose resource says accept: { realData: true }, ' +
    `applied there with ${commandOf('env')} apply: env_apply refuses it (REAL_DATA_NOT_ALLOWED).`
  );
}

/**
 * Where a person copies the personal data of a whole org as its source holds
 * it, since no tool does: an agent's clone of the whole org always
 * anonymizes, the choice being the person's alone, made on a terminal or in
 * a file the repository's reviewers read.
 */
export const REAL_DATA_WORDS =
  "An agent's clone of the whole org is always anonymized: no tool turns that off. A person who " +
  'means to copy its personal data as it is does it on a terminal, ' +
  `${commandOf('clone')} --depth all --source <alias> --target <alias> --no-anonymize after ` +
  'its --dry-run, or in a sandforge.yaml whose depth: all resource says accept: { realData: ' +
  `true }, applied there with ${commandOf('env')} apply: env_apply refuses it (REAL_DATA_NOT_ALLOWED).`;

/**
 * The refusal of the arguments of a clone that ask for a production
 * source's personal data as it holds it, or for less than the clone
 * anonymizes, in the words of the tool, before they are read; nothing for
 * any others. Its strict schema refused them as keys it does not know, with
 * no way to the copy the person may mean.
 *
 * @param tool - The tool asked.
 * @param realData - Where a person makes that copy: {@link scopedRealDataWords}, {@link REAL_DATA_WORDS}.
 * @param raw - The arguments as the call gave them.
 */
export function realDataRefusalOf(
  tool: string,
  realData: string,
  raw: Record<string, unknown>,
): string | undefined {
  if (
    raw['anonymize'] === false ||
    ['acceptRealData', 'noAnonymize', 'realData'].some((key) => key in raw)
  ) {
    return `${tool}: the anonymization of the source cannot be turned off. ${realData} Nothing was run.`;
  }
  if (raw['anonymizeEverything'] !== false) return undefined;
  return lessRefused(tool, `Left out, the clone is anonymized all the same. ${BY_DEFAULT}`);
}

/**
 * The refusal of `anonymizeEverything: false`, by any tool that takes it:
 * the person may have set the server higher, and left out, it asks nothing.
 *
 * @param leftOut - What the call does without the parameter.
 */
export function lessRefused(tool: string, leftOut: string): string {
  const without =
    modeOfCall({}) === 'everything'
      ? `This server is set to anonymize everything (${ANONYMIZATION_ENV}=everything), and no ` +
        'call asks for less: leave it out.'
      : leftOut;
  return `${tool}: anonymizeEverything takes true alone. ${without} Nothing was run.`;
}

/** What a clone's answer says of its anonymization, as `--json` writes it. */
const answerSchema = z.object({
  anonymize: z.literal(true),
  anonymizationMode: z.enum(['standard', 'everything']),
  personalFieldsCopied: z.record(z.string(), z.array(z.string())).catch({}),
  personalFieldsEmpty: z.record(z.string(), z.array(z.string())).catch({}),
  optOuts: z.record(z.string(), z.array(z.string())).catch({}),
  personObjects: z.array(z.string()).catch([]),
});

/** What of a clone was anonymized, as its answer says it. */
export interface AnonymizationSaid {
  mode: RunAnonymizationMode;
  /** Per object it writes, the fields it copies as they are: names, never a value. */
  copied: Record<string, string[]>;
  /** Of them, those no row it read held anything in: named last. Absent when there is none. */
  empty?: Record<string, string[]>;
  /** Per object it writes, the checkboxes that say what a person chose, which no mode unticks. */
  optOuts: Record<string, string[]>;
  /** The objects it writes whose `Name` it replaces as a person's, by their own fields. */
  personObjects: string[];
}

/**
 * What a clone's answer says of its anonymization, of the objects it writes
 * alone; nothing of a clone that does not anonymize, or did not say.
 *
 * @param written - The objects it writes; none read as said by none.
 */
export function anonymizationOf(
  answer: unknown,
  written: ReadonlySet<string>,
): AnonymizationSaid | undefined {
  const read = answerSchema.safeParse(answer);
  if (!read.success) return undefined;
  const { anonymizationMode, personalFieldsCopied, personalFieldsEmpty, optOuts, personObjects } =
    read.data;
  const isWritten = (object: string): boolean => written.size === 0 || written.has(object);
  const ofWritten = (fields: Record<string, string[]>): Record<string, string[]> =>
    Object.fromEntries(Object.entries(fields).filter(([object]) => isWritten(object)));
  return {
    mode: anonymizationMode,
    copied: ofWritten(personalFieldsCopied),
    ...(Object.keys(personalFieldsEmpty).length > 0
      ? { empty: ofWritten(personalFieldsEmpty) }
      : {}),
    optOuts: ofWritten(optOuts),
    personObjects: personObjects.filter(isWritten),
  };
}

/** The objects whose fields the lines name, and the fields of each: the JSON names the rest. */
const OBJECTS_NAMED = 10;
const FIELDS_NAMED = 20;

/** `names`, the first `most` of them, and how many more. */
function named(names: readonly string[], most: number): string {
  const more = names.length - most;
  return names.slice(0, most).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/**
 * The fields a clone copies as they are, a line an object, the most fields
 * first, and on each line the names, the emails and the phone numbers first:
 * those SandForge recognizes, which it says, and says of none too. An empty
 * list was read as a copy that held nothing personal.
 */
function copiedLines(
  { mode, copied, empty, optOuts, personObjects }: AnonymizationSaid,
  source: string,
): string[] {
  const objects = Object.entries(copied).sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  const choices = choicesLeftSentences(fieldPathsOf(optOuts));
  const people = peopleSentences(personObjects);
  if (objects.length === 0) {
    return [
      ...choices,
      ...people,
      `No ${choices.length > 0 ? 'other ' : ''}field SandForge recognizes is copied as it is: ` +
        'an empty personalFieldsCopied does not ' +
        'say that nothing personal is.',
    ];
  }
  const more = objects.length - OBJECTS_NAMED;
  return [
    `Fields SandForge recognizes as personal, copied as ${source} holds them` +
      (mode === 'standard' ? ' (one-line texts are copied too, and not named)' : '') +
      ':',
    ...objects
      .slice(0, OBJECTS_NAMED)
      .map(
        ([object, fields]) =>
          `  ${object}: ${named(personalFieldsFirst(fields, empty?.[object]), FIELDS_NAMED)}`,
      ),
    ...(more > 0 ? [`  and of ${more} more objects: answer.personalFieldsCopied names each.`] : []),
    ...choices,
    ...people,
  ];
}

/**
 * `choicesLeftLine` as a sentence of an answer: the checkboxes left because
 * they say what a person chose, a long list held short, which the answer's
 * `optOuts` holds whole.
 */
export function choicesLeftSentences(fields: readonly string[]): string[] {
  const more = fields.length - FIELDS_NAMED;
  const said = more > 0 ? [...fields.slice(0, FIELDS_NAMED), `and ${more} more`] : fields;
  return choicesLeftLine(said).map((line) => `${line.charAt(0).toUpperCase()}${line.slice(1)}.`);
}

/**
 * `peopleByTheirFieldsLine` as a sentence of an answer: the objects whose
 * `Name` is replaced as a person's.
 */
export function peopleSentences(objects: readonly string[]): string[] {
  return peopleByTheirFieldsLine(objects).map(
    (line) => `${line.charAt(0).toUpperCase()}${line.slice(1)}.`,
  );
}

/** Whether the person has a choice to make: a clone that copies fields the parameter would replace. */
function leavesAChoice({ mode, copied }: AnonymizationSaid): boolean {
  return mode === 'standard' && Object.keys(copied).length > 0;
}

/** That the environment of this server, and no parameter, asked for everything. */
export function askedByTheServer(
  said: Pick<AnonymizationSaid, 'mode'>,
  args: { anonymizeEverything?: boolean | undefined },
): string {
  return said.mode === 'everything' && args.anonymizeEverything !== true
    ? ` ${ANONYMIZATION_ENV}=everything, set for this server, asks for it.`
    : '';
}

/**
 * What the server adds to the answer of a clone that anonymizes: what is
 * replaced and what is not; the fields that are not, by object; and, before
 * anything is written, the question the person answers. Told "anonymized"
 * alone, a person agreed to a copy that held every company's name.
 *
 * @param how - How the person's yes is given to the tool, as the question
 *   says it; absent for a tool that is given it in its dry run, then in its clone.
 */
export function anonymizationLines(
  said: AnonymizationSaid | undefined,
  call: { source: string; anonymizeEverything?: boolean | undefined; asks: boolean },
  how?: string,
): string[] {
  if (said === undefined) return [];
  return [
    `This clone is anonymized. ${anonymizationWords(said.mode)}${askedByTheServer(said, call)}`,
    ...copiedLines(said, call.source),
    ...(call.asks && leavesAChoice(said)
      ? [
          'Ask the person using you before you confirm, and wait for the answer: should these ' +
            `fields be replaced too (${how ?? `${EVERYTHING_PARAMETER} in the dry run and in the clone`}), ` +
            'or copied as they are?',
        ]
      : []),
    // The dry run's parameter is not kept for the clone, but by a plan or by this server's setting.
    ...(call.asks &&
    how === undefined &&
    call.anonymizeEverything === true &&
    modeOfCall({}) === 'standard'
      ? [
          `Give ${EVERYTHING_PARAMETER} again in the clone: without it, it goes in the mode standard.`,
        ]
      : []),
  ];
}
