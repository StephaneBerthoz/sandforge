/**
 * `sandforge clone --verify <summary> --values`: the values of what a clone
 * that anonymized created, each copy read in the target and set against its
 * source record, read again in the org the run read from
 * (`verifyCloneMasking`), said in the lines of `sandforge dataops verify`,
 * and its attestation written to the file `--out` names.
 *
 * What the run anonymized is read from its summary, before any org is
 * contacted: a run that did not anonymize, or a summary that does not name
 * the fields it anonymized, is refused, and the records can still be
 * verified without `--values`. The fields its graph selected, those it
 * anonymized as it wrote — a parent read from outside the graph, which its
 * detector chose the fields of —, the short texts the mode `everything` read
 * (`result.shortTexts`), and the fields `--map` renamed, each compared under
 * the name the run wrote it, as the panel compares it.
 *
 * The personal fields the run copied without anyone having chosen it are
 * compared with them and named apart, by the panel's own rule
 * (`fieldsNoNodeNamed`): of a run in the mode `everything` begun before
 * 1.96.0, those its summary names under `personalFieldsCopied`.
 */

import { basename } from 'node:path';

import * as z from 'zod';
import {
  keptOwnersByName,
  type ForgeRunObjectRecords,
  type MaskingVerification,
} from '@sandforge/shared';

import { randomUUID } from 'node:crypto';

import { verificationExitCode, verificationLines, writeAttestation } from './dataopsVerify.js';
import { FAILED_EXIT } from './exitCodes.js';
import type { CloneVerifyRequests } from './readBound.js';
import { saidLine } from './saidLine.js';
import { VERIFY_MAX_REQUESTS } from '../src/modules/dataops/maskingVerification.js';
import {
  anonymizedOfRun,
  verifyCloneMasking,
  type CloneOrg,
  type CloneToVerify,
} from '../src/modules/forge/forgeMaskingVerify.js';
import { fieldsNoNodeNamed, graphOfSummary } from '../src/modules/forge/fieldsNoNodeNamed.js';
import { valuesToVerify } from '../src/modules/forge/runResult.js';

/** An API name, as a summary names an object or a field. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** Per object, fields by API name, as a summary keys them. */
const fieldsByObjectSchema = z.record(
  z.string().regex(API_NAME),
  z.array(z.string().regex(API_NAME)),
);

/** Per object, fields by API name, as a run's result lists them. */
const fieldsOfObjectsSchema = z.array(
  z.object({
    objectApiName: z.string().regex(API_NAME),
    fields: z.array(z.string().regex(API_NAME)),
    notInTarget: z.array(z.string().regex(API_NAME)).optional(),
  }),
);

/** What `--values` reads of a summary, beside what a removal reads. */
const valuesSummarySchema = z.object({
  anonymize: z.boolean().optional(),
  anonymizationMode: z.enum(['standard', 'everything']).optional(),
  anonymizedFields: fieldsByObjectSchema.optional(),
  // What it recognized and copied as read, and whether someone chose that.
  personalFieldsCopied: fieldsByObjectSchema.optional(),
  leftAsChosen: z.literal(true).optional(),
  // The object as --map named it, its fields as --map checks them.
  fieldMappings: z
    .record(z.string(), z.record(z.string().regex(API_NAME), z.string().regex(API_NAME)))
    .optional(),
  // Its part of the journal, from 0: past it, the run took up another.
  part: z.number().int().nonnegative().optional().catch(undefined),
  elapsedMs: z.number().nonnegative().optional(),
  finishedAt: z.iso.datetime().optional(),
  result: z
    .object({
      contactPoints: z.object({ neutralized: z.boolean() }).optional().catch(undefined),
      // Whose the records went in as: the same owners, whom the run left named in the texts.
      owners: z.object({ choice: z.string() }).optional().catch(undefined),
      // The same, of a run that sent no record with an owner.
      namesInTexts: z
        .object({ ownersKept: z.literal(true).optional() })
        .optional()
        .catch(undefined),
      // Unread, it is unsaid: the copies it would name are counted apart.
      anonymizedAsWritten: fieldsOfObjectsSchema.optional().catch(undefined),
      // The short texts the mode everything read: compared as the run wrote them.
      shortTexts: fieldsOfObjectsSchema.optional().catch(undefined),
      // The objects of the records it created: checked as a removal reads them.
      createdByObject: z
        .array(z.object({ objectApiName: z.string().regex(API_NAME) }))
        .optional()
        .catch(undefined),
    })
    .optional(),
});

/** What a clone's summary says it anonymized, for `--values`: the clone to verify but its records. */
export type ValuesOfRun = Omit<CloneToVerify, 'records' | 'remapTable' | 'fieldsNotRecorded'> & {
  /**
   * The summary does not name what the run anonymized as it wrote its rows:
   * printed before it did, by SandForge 1.87.0. The copies of an object it
   * names no field of are counted as not read, never compared.
   */
  asWrittenUnsaid?: true;
};

/**
 * What the run a summary describes anonymized, or why `--values` cannot read
 * its values, said after the file's name: a summary that does not say
 * whether it anonymized — a journal, or one printed before the summary said
 * it —, a run that did not anonymize, one that names no field it anonymized.
 * Exported so it can be tested.
 */
export function valuesOfSummary(
  raw: unknown,
  summaryPath: string,
): { values: ValuesOfRun } | { refusal: string } {
  const without = 'Its records can still be verified without --values.';
  const read = valuesSummarySchema.safeParse(raw);
  if (!read.success && (raw as { anonymize?: unknown } | undefined)?.anonymize !== undefined) {
    const issues = read.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.map(String).join('.') || 'the summary'}: ${issue.message}`);
    return {
      refusal:
        'says what the run anonymized in a way this version cannot read: ' +
        `${issues.join('; ')}. No value was compared. ${without}`,
    };
  }
  if (!read.success || read.data.anonymize === undefined) {
    return {
      refusal:
        'does not say whether the run anonymized: --values reads it from the summary the run ' +
        `printed with --json, and a journal does not keep it. ${without}`,
    };
  }
  const summary = read.data;
  if (!summary.anonymize) {
    return {
      refusal:
        "is of a run that did not anonymize: its copies hold the source's values as they are, " +
        `and there is no masking to verify. ${without} Clone with --anonymize, or ` +
        '--anonymize-everything, for copies whose values are anonymized.',
    };
  }
  if (summary.anonymizedFields === undefined) {
    return {
      refusal:
        'does not name the fields the run anonymized (anonymizedFields), which a summary names ' +
        `from SandForge 1.87.0 on: --values cannot tell what to compare. ${without}`,
    };
  }
  const asWritten = summary.result?.anonymizedAsWritten;
  // What the panel's Verify the values compares too: the fields, and the short texts.
  const compared = valuesToVerify(
    anonymizedOfRun(summary.anonymizedFields, asWritten),
    summary.result?.shortTexts,
    asWritten,
  );
  if (!compared) {
    return {
      refusal:
        'is of a run that anonymized no field, though it was asked to: its copies hold the ' +
        "source's values as they are, and there is no masking to verify. Delete what it created " +
        `with --remove, and clone again. ${without}`,
    };
  }
  const mode = summary.anonymizationMode ?? 'standard';
  const notNamed = fieldsNoNodeNamed(
    graphOfSummary(
      {
        anonymized: summary.anonymizedFields,
        ...(summary.personalFieldsCopied ? { copied: summary.personalFieldsCopied } : {}),
        ...(asWritten !== undefined
          ? { objects: (summary.result?.createdByObject ?? []).map((o) => o.objectApiName) }
          : {}),
        ...(summary.leftAsChosen ? { leftAsChosen: true as const } : {}),
      },
      mode,
    ),
    mode,
  );
  const finished = summary.finishedAt !== undefined ? Date.parse(summary.finishedAt) : NaN;
  return {
    values: {
      runId: basename(summaryPath),
      ...compared,
      notNamed,
      mode,
      contactPointsNeutralized: summary.result?.contactPoints?.neutralized === true,
      ...(keptOwnersByName(summary.result ?? {}) ? { ownersKept: true as const } : {}),
      ...(summary.fieldMappings && Object.keys(summary.fieldMappings).length > 0
        ? { fieldMappings: summary.fieldMappings }
        : {}),
      ...(Number.isFinite(finished)
        ? { startedAt: new Date(finished - (summary.elapsedMs ?? 0)) }
        : {}),
      ...(summary.part ? { takenUp: true as const } : {}),
      ...(asWritten === undefined ? { asWrittenUnsaid: true as const } : {}),
    },
  };
}

/**
 * The objects of a run's records its summary names no field of: of a summary
 * that does not name what the run anonymized as it wrote its rows, those the
 * run may have anonymized by its detector — a parent read from outside the
 * graph —, which it cannot tell from those it anonymized nothing of.
 */
function objectsNamedNoFieldOf(
  anonymized: Readonly<Record<string, readonly string[]>>,
  records: readonly ForgeRunObjectRecords[],
): string[] {
  const named = new Set(
    Object.entries(anonymized)
      .filter(([, fields]) => fields.length > 0)
      .map(([object]) => object.toLowerCase()),
  );
  return [
    ...new Set(
      records.map((r) => r.objectApiName).filter((object) => !named.has(object.toLowerCase())),
    ),
  ];
}

/** The orgs `--values` reads, by the names its lines say them by. */
export interface ValuesOrgs {
  target: { org: CloneOrg; name: string; type?: string };
  source: { org: CloneOrg; name: string; type?: string };
}

/**
 * Verify the values of a clone's records and say it: its lines through
 * `say`, the attestation written to `out` when it names a file.
 *
 * @returns The exit code of `sandforge dataops verify` — 0 when no value was
 *   left and every copy was read, 1 otherwise — and the verification.
 */
export async function verifyValuesAndSay(
  orgs: ValuesOrgs,
  run: ValuesOfRun & {
    records: readonly ForgeRunObjectRecords[];
    remapTable: Record<string, string>;
  },
  options: {
    verificationId: string;
    maxRequests: number;
    /** What the command sends both orgs, this verification among it. */
    requests?: CloneVerifyRequests;
    out?: string;
    say: (line: string) => void;
  },
): Promise<{ code: number; verification: MaskingVerification }> {
  const { asWrittenUnsaid, ...clone } = run;
  const fieldsNotRecorded =
    asWrittenUnsaid === true ? objectsNamedNoFieldOf(clone.anonymized, clone.records) : [];
  const verification = await verifyCloneMasking(
    { source: orgs.source.org, target: orgs.target.org },
    { ...clone, ...(fieldsNotRecorded.length > 0 ? { fieldsNotRecorded } : {}) },
    {
      verificationId: options.verificationId,
      target: { name: orgs.target.name, ...(orgs.target.type ? { type: orgs.target.type } : {}) },
      source: { name: orgs.source.name, ...(orgs.source.type ? { type: orgs.source.type } : {}) },
      maxRequests: options.maxRequests,
      ...options.requests?.ofTheValues(),
    },
  );
  const inAll = options.requests?.inAll();
  for (const line of verificationLines(verification)) options.say(line);
  if (inAll !== undefined) options.say(inAll);
  if (options.out !== undefined) {
    const sha256 = writeAttestation(options.out, verification);
    options.say(`attestation: ${options.out} (SHA-256 of its JSON: ${sha256})`);
  }
  return { code: verificationExitCode(verification), verification };
}

/**
 * `--values` once the records were verified: refused, exit 1, when the org
 * the run read from cannot be read, no value compared; else the copies'
 * values verified and said ({@link verifyValuesAndSay}), and handed to
 * `audit` to be recorded as a masking verification of Forge.
 */
export async function verifyValuesOfRun(
  values: ValuesOfRun,
  run: {
    records: readonly ForgeRunObjectRecords[];
    remapTable: Record<string, string>;
    source: { unavailable: string } | ValuesOrgs['source'];
    target: ValuesOrgs['target'];
    out?: string;
    maxRequests?: number;
    requests?: CloneVerifyRequests;
    say: (line: string) => void;
    audit: (verification: MaskingVerification) => void;
  },
): Promise<{ code: number; verification?: MaskingVerification }> {
  if ('unavailable' in run.source) {
    process.stderr.write(
      `--values reads each copy's source record, and ${saidLine(run.source.unavailable)}: no value was ` +
        'compared.\n',
    );
    return { code: FAILED_EXIT };
  }
  const verified = await verifyValuesAndSay(
    { source: run.source, target: run.target },
    { ...values, records: run.records, remapTable: run.remapTable },
    {
      verificationId: `sandforge-clone-${randomUUID()}`,
      maxRequests: run.maxRequests ?? VERIFY_MAX_REQUESTS,
      ...(run.requests ? { requests: run.requests } : {}),
      ...(run.out !== undefined ? { out: run.out } : {}),
      say: run.say,
    },
  );
  run.audit(verified.verification);
  return verified;
}
