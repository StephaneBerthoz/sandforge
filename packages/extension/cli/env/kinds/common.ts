/**
 * What every kind of resource shares: the refusals of the file, said where
 * the file wrote what they refuse; the canonical text a fingerprint is of;
 * the values a script's line may take; the reading of a script's `--json`
 * answer with zod; and the shapes of the removal brick's answers, which
 * every script that takes a run back gives alike.
 *
 * A kind of resource is one module beside this one (`seed.ts`, `forge.ts`,
 * `frozen.ts`):
 * what its resource converts into and is checked by, what it writes for its
 * fingerprint, the lines of its script, and the readers of what that script
 * answers. The environment's plan, apply and destroy reach a kind through
 * `envKinds.ts` alone.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { EnvDocumentPath, EnvEmailLimit } from '@sandforge/shared';
import type { RunnableScript } from '../../scriptRunner.js';
import { valueShown } from '../../filterFlags.js';
import { nameOf } from '../../invocation.js';

// ─── The file ────────────────────────────────────────────────────────────────

/** What the file is refused for, and where. */
export interface EnvFileRefusal {
  /** Where in the file: its keys and list positions from the top. */
  path: EnvDocumentPath;
  /** The resource it is of, when it is one's. */
  resource?: string;
  message: string;
}

/** A place in the file as a line names it: `resources.accounts.objects[0].count`. */
export function pathText(path: EnvDocumentPath): string {
  if (path.length === 0) return 'the file';
  return path
    .map((part, i) =>
      typeof part === 'number'
        ? `[${part}]`
        : /^[A-Za-z_][A-Za-z0-9_-]*$/.test(part)
          ? `${i === 0 ? '' : '.'}${part}`
          : `[${JSON.stringify(part)}]`,
    )
    .join('');
}

/** A refusal at `path`, of the resource the path is in when it is in one. */
export function refusalAt(path: EnvDocumentPath, message: string): EnvFileRefusal {
  const resource = path[0] === 'resources' && typeof path[1] === 'string' ? path[1] : undefined;
  return { path, ...(resource !== undefined ? { resource } : {}), message };
}

/**
 * JSON with every object's keys in one order, and no key whose value is
 * undefined: two documents that say the same thing in another order, or
 * with a key left out rather than empty, give the same text. Lists keep
 * their order, which is the order objects are written and values drawn in.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortedKeys(value));
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => [key, sortedKeys(object[key])]),
  );
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// ─── The lines ───────────────────────────────────────────────────────────────

/** The characters of an answer an error quotes, the first of it. */
export const ANSWER_EXCERPT_CHARS = 200;

/**
 * A value of a line: never one a script would take for a flag, the rule the
 * MCP server keeps for every value it puts on a line.
 */
export function valueOf(flag: string, value: string): string {
  if (value === '' || value.startsWith('-')) {
    throw new Error(
      `${flag} cannot be "${valueShown(flag, value)}": a value that starts with "-" reads as a flag.`,
    );
  }
  return value;
}

/**
 * What a destroy asks of a removal's sweep: `--sweep`, which takes what the
 * run's user created tied to the run's records. What came late, or is tied
 * to nothing of the run, a destroy keeps.
 */
export interface EnvSweepAsk {
  sweep?: boolean;
}

/**
 * The switch a removal, or the preview of one, is given for its sweep: none
 * without it. Previewed with it, the removal reads what the sweep would take,
 * and what fires as its records go.
 */
export function sweepSwitches(ask: EnvSweepAsk): string[] {
  return ask.sweep === true ? ['--sweep'] : [];
}

// ─── The answers ─────────────────────────────────────────────────────────────

/** A Salesforce id, as every id an answer names is: a run's records, an org, a user. */
export const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/);

export const countSchema = z.number().int().nonnegative();

/** Records of other objects a removal says beside its counts, and of which. */
const besideSchema = z.object({ count: countSchema, objects: z.array(z.string()) }).optional();

/** One object of a removal, as the removal brick answers it: `ForgeUndoObjectResult`. */
export const removalObjectSchema = z.object({
  objectApiName: z.string().min(1),
  planned: countSchema,
  deleted: countSchema,
  alreadyGone: countSchema,
  keptChanged: countSchema,
  /** Of those, the ones only dated anew: absent when none, and from a script that does not tell them. */
  keptRedated: countSchema.optional(),
  /** Of those too, the ones someone else changed while the run was still writing. */
  keptChangedDuring: countSchema.optional(),
  /** Those it took though someone else was the last to change them: absent as the counts above. */
  redatedByAutomation: z.object({ count: countSchema, users: z.array(idSchema) }).optional(),
  /** What went from under the ones kept as changed: absent when none did, or when it was not told. */
  takenUnderKept: besideSchema,
  keptDependents: countSchema,
  refused: countSchema,
  notVisible: countSchema.optional(),
  /** Set with `notVisible` when the recycle bin could not be read: absent otherwise. */
  binUnread: z.literal(true).optional(),
  /** Those found nowhere, settled as gone at the reader's word: absent when none. */
  acceptedGone: countSchema.optional(),
  notReached: countSchema.optional(),
  /** What went with them that the run did not write, and what of its other parts did: absent when none. */
  tookAlong: besideSchema,
  cameAlong: besideSchema,
  tookOfOtherParts: besideSchema,
  takenUnderOtherParts: besideSchema,
  /** Of those planned, the ones the platform made of the run's records: absent when none. */
  platformCopies: countSchema.optional(),
  /** The files attached to them that stay in the org: absent when none. */
  filesLeft: z.object({ count: countSchema }).optional(),
  /** The objects that went with them without being looked at; absent from a script that does not tell them. */
  unchecked: z.array(z.string()).optional(),
  heldBy: z.array(z.string()),
  /** Of `keptDependents`, those kept as what hangs from them could not be read: absent when none. */
  heldUnread: countSchema.optional(),
  /** Of `keptDependents` too, those kept with a record of the run the org refused: absent when none. */
  heldByRefused: countSchema.optional(),
  reasons: z.array(z.string()),
});

/** One object of a removal preview: `RemovalPreviewObject`. */
export const previewObjectSchema = z.object({
  objectApiName: z.string().min(1),
  planned: countSchema,
  toDelete: countSchema,
  alreadyGone: countSchema,
  changedSince: countSchema,
  keptChanged: countSchema,
  /** Kept for records that stay under them; absent where the script does not read what hangs from them. */
  keptDependents: countSchema.optional(),
  changedBy: z.record(idSchema, countSchema),
  undeletable: countSchema,
  notVisible: countSchema,
  unread: countSchema,
  reasons: z.array(z.string()),
});

/** What a removal preview says, whichever script gave it: the brick's reading before its first write. */
export const removalPreviewSchema = z.object({
  planned: countSchema,
  objects: z.array(previewObjectSchema),
  undeletable: z
    .array(z.object({ objectApiName: z.string().min(1), records: countSchema }))
    .optional(),
  userNames: z.record(idSchema, z.string()),
});

/** The removal preview of a run, as a plan reads it, whichever kind's script answered. */
export interface EnvPreviewRead {
  preview: z.infer<typeof removalPreviewSchema>;
  /** What a removal run now would be refused for, each in its own words. */
  refusals: string[];
}

/** One object of a removal's answer, whichever kind's script answered. */
export type EnvRemovalObject = z.infer<typeof removalObjectSchema>;

const estimatedSchema = z.object({ estimate: countSchema }).loose();

/**
 * The API requests a dry run's gate counted of a run, from what its answer
 * says of them (`apiRequests`); nothing when it gave no estimate, as of a run
 * refused before its gate, whose requests the plan then says it does not count.
 */
export function estimatedRequestsOf(told: unknown): Pick<EnvDryRunCount, 'apiRequests'> {
  const read = estimatedSchema.safeParse(told);
  return read.success ? { apiRequests: read.data.estimate } : {};
}

/** What a dry run counted, read the same way for every kind. */
export interface EnvDryRunCount {
  /** Per object, the records a run would write. */
  objects: Array<{ object: string; wouldCreate: number; atMost?: true }>;
  /** In all: what a run of the resource is held to. */
  total: number;
  /** What a run that writes whole creates: fewer is a partial run. */
  created: number;
  /** The API requests its writes would take; absent when the script gives no estimate. */
  apiRequests?: number;
  storageBytes: number;
  emails: Array<{ limit: EnvEmailLimit; emails: number }>;
  /**
   * The emails Salesforce sends to people as the run writes — the link of
   * each address a users resource asks back —, which no daily limit counts
   * and only the line accepts. Absent for a kind that sends none.
   */
  emailsToPeople?: number;
  /** What the script says a real run would be refused for now. */
  refusal?: string;
  /** The codes of what `refusal` says, each once, where the script gave them. */
  refusalCodes?: string[];
  /** What the script says a run would leave out, or write otherwise, without refusing it. */
  notes?: string[];
  /** The same, of a resource created alone: a replace deletes its own records first. */
  createNotes?: string[];
}

/**
 * The codes of the refusals a script named, among those `said` holds: each of
 * `messages` that `said` says, under the code the script gave it, in their
 * order and each once. None when the script gave no code for each message:
 * a code given to the wrong refusal is worse than none.
 */
export function codesSaidIn(
  said: string,
  messages: readonly string[] | undefined,
  codes: readonly string[] | undefined,
): string[] {
  if (messages === undefined || codes?.length !== messages.length) return [];
  const named = messages.flatMap((message, at) => {
    const code = codes[at];
    return code !== undefined && code !== '' && message !== '' && said.includes(message)
      ? [code]
      : [];
  });
  return [...new Set(named)];
}

/** What a run wrote, per object, read the same way for every kind. */
export interface EnvRunCount {
  objects: Array<{ object: string; created: number; refused: number; errors: string[] }>;
  /** The records it created, in all. */
  created: number;
  /** What the script refused the run for before it wrote, in its own words. */
  refusal?: string;
}

/**
 * The last line a script said on stderr that says why it stopped, read as
 * every script reads its own (`reasonLine.ts`).
 */
export { reasonLineOf } from '../../reasonLine.js';

/** An answer a step's script printed that does not read as the one asked for. */
export class StepAnswerError extends Error {
  constructor(
    /** The script that answered. */
    readonly script: RunnableScript,
    /** What its answer was read as. */
    readonly expected: string,
    /** Why it does not read as that. */
    readonly reason: string,
    /** The first {@link ANSWER_EXCERPT_CHARS} characters of what it printed. */
    readonly excerpt: string,
  ) {
    super(
      `${nameOf(script)} did not answer ${expected} (${reason}): ` +
        (excerpt === '' ? 'it printed nothing on stdout' : `it printed ${JSON.stringify(excerpt)}`),
    );
    this.name = 'StepAnswerError';
  }
}

/** `stdout` read with `schema`, or a {@link StepAnswerError} that names the script and quotes it. */
export function readAnswer<T>(
  script: RunnableScript,
  expected: string,
  schema: z.ZodType<T>,
  stdout: string,
): T {
  const excerpt = stdout.trim().slice(0, ANSWER_EXCERPT_CHARS);
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw new StepAnswerError(script, expected, 'not JSON', excerpt);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join('.') || 'the answer';
    throw new StepAnswerError(
      script,
      expected,
      `${where}: ${issue?.message ?? 'refused'}`,
      excerpt,
    );
  }
  return parsed.data;
}
