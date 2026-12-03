/**
 * A masking's verification in words a person reads on a terminal, and read
 * back from what a command answered: the lines `sandforge dataops verify`
 * says, and those `--verify` says once a run ended; the verification an
 * answer carries, held to its shape; and the same verification with the Ids
 * of its records left out, for whatever is read beyond this machine — an
 * apply's answer, an agent's tool.
 *
 * Its imports are light: the MCP server reads it, and loads no connection.
 */

import { z } from 'zod';
import type { MaskingVerification } from '@sandforge/shared';

/** What a verdict says on the command line. */
const VERDICT_LINES: Readonly<Record<MaskingVerification['verdict'], string>> = {
  clean: 'No value left: every record kept was read, and none holds a value it held before.',
  left:
    'Values left: records still hold a value they held before the masking, in a field or in ' +
    'their field history.',
  incomplete:
    'Incomplete: no value was found left, but records were not read, or no slice kept them.',
};

/** What a value found elsewhere was found as, in a line. */
const FOUND_AS: Readonly<Record<string, string>> = {
  email: 'email address',
  phone: 'phone number',
  name: 'full name',
};

/** The Ids a line shows, the first ones: the page shows them to open, the line to find. */
function idsWords(ids: readonly string[] | undefined, count: number): string {
  if (!ids || ids.length === 0) return '';
  const shown = ids.slice(0, 10);
  return ` — ${shown.join(', ')}${count > shown.length ? ', …' : ''}`;
}

/**
 * What a verification found, line by line: per object its counts, each
 * value left by field and each value found elsewhere with the Ids of their
 * first records, what was read, and the verdict last. Exported so it can be
 * tested.
 */
export function verificationLines(verification: MaskingVerification): string[] {
  const kept = verification.from === 'slices' ? 'set of slices' : 'snapshot';
  const lines = [
    `verify ${verification.backupId} (${kept}` +
      `${verification.template ? ` of ${verification.template.name}` : ''}` +
      `${verification.keptAt ? `, kept ${verification.keptAt}` : ''}) in ${verification.org.name}`,
  ];
  for (const object of verification.objects) {
    lines.push(
      `  ${object.objectApiName}: ${object.kept} kept, ${object.verified} verified, ` +
        `${object.gone} gone since, ${object.notRead} not read` +
        `${object.notReadCode ? ` (${object.notReadCode})` : ''}`,
    );
    for (const field of object.fields.filter((f) => f.left > 0)) {
      lines.push(
        `    ${field.fieldApiName}: ${field.left} value(s) left of ${field.compared} compared` +
          idsWords(field.leftIds, field.left),
      );
    }
    for (const found of object.elsewhere) {
      lines.push(
        `    found elsewhere: ${found.fieldApiName} (${FOUND_AS[found.as] ?? found.as}) on ` +
          `${found.records} record(s)${idsWords(found.ids, found.records)}`,
      );
    }
    if (object.fieldsUnseen && object.fieldsUnseen.length > 0) {
      lines.push(
        `    not compared, the org no longer shows them: ${object.fieldsUnseen.join(', ')}`,
      );
    }
  }
  for (const history of verification.history ?? []) {
    lines.push(
      `  field history of ${history.objectApiName}: ` +
        (history.notTracked
          ? 'none kept'
          : history.unread !== undefined
            ? `not read (${history.unread})`
            : `${history.left ?? 0} line(s) of ${history.historyObject ?? 'its history'} ` +
              'still hold a value of a masked field'),
    );
  }
  if (verification.slices) {
    lines.push(
      `  slices: ${verification.slices.read} read, ${verification.slices.restored} restored ` +
        `since, ${verification.slices.notTaken} never backed up; ` +
        `${verification.totals.notKept} record(s) no slice kept`,
    );
  }
  const { reads } = verification;
  lines.push(
    `  read: ${reads.requests} request(s) of at most ${reads.maxRequests}, ` +
      `${(reads.durationMs / 1000).toFixed(1)} s` +
      (reads.stoppedAtBound ? ' — stopped at that bound: --max-requests reads further' : ''),
  );
  const compared = verification.objects.reduce(
    (sum, o) => sum + o.fields.reduce((n, f) => n + f.compared, 0),
    0,
  );
  if (compared > 0 && verification.totals.valuesLeft === compared) {
    lines.push(
      '  Every value compared is still there: the run wrote nothing, or the backup was ' +
        'restored since.',
    );
  }
  lines.push(VERDICT_LINES[verification.verdict]);
  return lines;
}

/** A count, as a verification gives one. */
const countSchema = z.number().int().nonnegative();

/**
 * A verification as a command answers it: what its lines and its attestation
 * are made of is held to its shape, the rest kept as it came.
 */
const verificationSchema = z
  .object({
    verificationId: z.string().min(1),
    backupId: z.string().min(1),
    from: z.enum(['snapshot', 'slices']),
    org: z.object({ name: z.string() }).loose(),
    rules: z.array(z.object({}).loose()),
    objects: z.array(
      z
        .object({
          objectApiName: z.string().min(1),
          fields: z.array(z.object({}).loose()),
          elsewhere: z.array(z.object({}).loose()),
        })
        .loose(),
    ),
    totals: z.object({ verified: countSchema, valuesLeft: countSchema }).loose(),
    reads: z.object({}).loose(),
    verdict: z.enum(['clean', 'left', 'incomplete']),
    verifiedAt: z.string().min(1),
    history: z.array(z.object({}).loose()).nullable(),
  })
  .loose();

/** Whether a value a command answered is a verification of a masking. */
export function isMaskingVerification(value: unknown): value is MaskingVerification {
  return verificationSchema.safeParse(value).success;
}

/**
 * A verification with the Ids of its records left out: those a value is left
 * on, and those a value was found elsewhere on. The page and the terminal
 * list them, to open or mask them again; nothing read beyond this machine
 * names a record.
 */
export function withoutRecordIds(verification: MaskingVerification): MaskingVerification {
  return {
    ...verification,
    objects: verification.objects.map((object) => ({
      ...object,
      fields: object.fields.map(({ leftIds: _leftIds, ...field }) => field),
      elsewhere: object.elsewhere.map(({ ids: _ids, ...found }) => found),
    })),
  };
}
