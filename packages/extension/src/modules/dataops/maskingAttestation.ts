/**
 * The attestation of a masking's verification: what a person hands on to
 * show an org was masked — the org, the template and its rules, the run, the
 * backup its values were kept in, and the counts the verification found — in
 * JSON, and in Markdown carrying the SHA-256 of that JSON.
 *
 * It holds no value read from the org and no record Id: the Ids of the
 * records with a value left are the page's, to open or mask them again, and
 * are left out here, whatever the verification carries.
 */

import { createHash } from 'node:crypto';

import type {
  MaskingFoundAs,
  MaskingHistoryLeft,
  MaskingVerdict,
  MaskingVerification,
  MaskingVerifiedFrom,
  MaskingVerifiedReads,
  MaskingVerifiedRule,
  MaskingVerifiedSlices,
  MaskingVerifiedTotals,
  RunAnonymizationMode,
} from '@sandforge/shared';
import { AUTO_PERSONAL_TEMPLATE_ID } from '@sandforge/shared';

/** The version of the attestation's JSON, under its first key. */
export const MASKING_ATTESTATION_VERSION = 1;

/** One object of an attestation: counts and names. */
export interface AttestedObject {
  objectApiName: string;
  kept: number;
  verified: number;
  gone: number;
  notRead: number;
  notReadCode?: string;
  fieldsUnseen?: string[];
  textFields: number;
  fields: Array<{
    fieldApiName: string;
    method?: string;
    compared: number;
    left: number;
    asItsRuleWrites: number;
  }>;
  elsewhere: Array<{ fieldApiName: string; as: MaskingFoundAs; records: number }>;
}

/** An attestation, as its JSON holds it. */
export interface MaskingAttestation {
  sandforgeMaskingAttestation: typeof MASKING_ATTESTATION_VERSION;
  verificationId: string;
  verifiedAt: string;
  verdict: MaskingVerdict;
  org: { name: string; type?: string };
  template: { id?: string; name: string } | null;
  /**
   * What the masking anonymized by default: `everything` for the automatic
   * template, every personal field of its objects; `standard` for the rules
   * of a template. Null when the template was not recorded.
   */
  anonymizationMode: RunAnonymizationMode | null;
  rules: MaskingVerifiedRule[];
  run: { id?: string };
  backup: { id: string; from: MaskingVerifiedFrom; keptAt?: string };
  totals: MaskingVerifiedTotals;
  objects: AttestedObject[];
  slices?: MaskingVerifiedSlices;
  reads: MaskingVerifiedReads;
  /** What the field history still holds of the masked values, per object: null when not read. */
  history: MaskingHistoryLeft[] | null;
}

/** An attestation of a verification: its counts and names, never an Id of a record. */
export function attestationOf(verification: MaskingVerification): MaskingAttestation {
  return {
    sandforgeMaskingAttestation: MASKING_ATTESTATION_VERSION,
    verificationId: verification.verificationId,
    verifiedAt: verification.verifiedAt,
    verdict: verification.verdict,
    org: { ...verification.org },
    template: verification.template ? { ...verification.template } : null,
    anonymizationMode: verification.template
      ? verification.template.id === AUTO_PERSONAL_TEMPLATE_ID
        ? 'everything'
        : 'standard'
      : null,
    rules: verification.rules.map((rule) => ({ ...rule })),
    run: verification.runId !== undefined ? { id: verification.runId } : {},
    backup: {
      id: verification.backupId,
      from: verification.from,
      ...(verification.keptAt !== undefined ? { keptAt: verification.keptAt } : {}),
    },
    totals: { ...verification.totals },
    objects: verification.objects.map((o) => ({
      objectApiName: o.objectApiName,
      kept: o.kept,
      verified: o.verified,
      gone: o.gone,
      notRead: o.notRead,
      ...(o.notReadCode !== undefined ? { notReadCode: o.notReadCode } : {}),
      ...(o.fieldsUnseen !== undefined ? { fieldsUnseen: [...o.fieldsUnseen] } : {}),
      textFields: o.textFields,
      fields: o.fields.map((f) => ({
        fieldApiName: f.fieldApiName,
        ...(f.method !== undefined ? { method: f.method } : {}),
        compared: f.compared,
        left: f.left,
        asItsRuleWrites: f.asItsRuleWrites,
      })),
      elsewhere: o.elsewhere.map((e) => ({
        fieldApiName: e.fieldApiName,
        as: e.as,
        records: e.records,
      })),
    })),
    ...(verification.slices ? { slices: { ...verification.slices } } : {}),
    reads: { ...verification.reads },
    history: verification.history ? verification.history.map((h) => ({ ...h })) : null,
  };
}

/** An attestation's JSON, as it is written to its file, and the SHA-256 of that text. */
export function attestationJson(verification: MaskingVerification): {
  text: string;
  sha256: string;
} {
  const text = `${JSON.stringify(attestationOf(verification), null, 2)}\n`;
  return { text, sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
}

/** What a verdict says, in the attestation's words. */
const VERDICT_WORDS: Readonly<Record<MaskingVerdict, string>> = {
  clean: 'No value left: every record kept was read, and none holds a value it held before.',
  left:
    'Values left: records still hold a value they held before the masking, in a field or in ' +
    'their field history.',
  incomplete:
    'Incomplete: no value was found left, but records were not read, or no slice kept them.',
};

/** What a value found elsewhere was found as. */
const FOUND_AS_WORDS: Readonly<Record<MaskingFoundAs, string>> = {
  email: 'email address',
  phone: 'phone number (last 8 digits)',
  name: 'full name',
};

/**
 * A cell of a Markdown table: its backslashes, then its pipes escaped, on one
 * line. A backslash left as it is would escape the pipe escaped after it, and
 * a text ending in one would close the cell it sits in.
 */
export function markdownCell(text: string | number): string {
  return String(text).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ');
}

/** A Markdown table. */
function table(
  head: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): string[] {
  return [
    `| ${head.map(markdownCell).join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(markdownCell).join(' | ')} |`),
  ];
}

/**
 * An attestation in Markdown, for a person to read: what the JSON holds, and
 * the SHA-256 of that JSON, which `sha256sum` of the JSON file gives back.
 */
export function attestationMarkdown(verification: MaskingVerification): string {
  const attested = attestationOf(verification);
  const { sha256 } = attestationJson(verification);
  const { totals, reads } = attested;
  const lines: string[] = [
    '# Masking attestation',
    '',
    `- Org: ${attested.org.name}${attested.org.type ? ` (${attested.org.type})` : ''}`,
    `- Template: ${attested.template?.name ?? 'not recorded'}`,
    `- Anonymization: ${
      attested.anonymizationMode === 'everything'
        ? 'everything, every personal field of its objects'
        : attested.anonymizationMode === 'standard'
          ? "standard, the template's rules"
          : 'not recorded'
    }`,
    `- Masking run: ${attested.run.id ?? 'not recorded'}`,
    `- Values kept in: ${attested.backup.from === 'slices' ? 'set of slices' : 'snapshot'} ` +
      `${attested.backup.id}${attested.backup.keptAt ? `, taken ${attested.backup.keptAt}` : ''}`,
    `- Verified: ${attested.verifiedAt}, ${reads.requests} request(s) of at most ` +
      `${reads.maxRequests}, in ${Math.round(reads.durationMs / 1000)} s` +
      (reads.stoppedAtBound ? ', stopped at that bound' : ''),
    `- Verdict: ${VERDICT_WORDS[attested.verdict]}`,
    '',
    '## Counts',
    '',
    ...table(
      [
        'Records kept',
        'Verified',
        'Values left',
        'Found elsewhere',
        'Gone since',
        'Not read',
        'Not kept',
        'History lines left',
      ],
      [
        [
          totals.kept,
          totals.verified,
          totals.valuesLeft,
          totals.foundElsewhere,
          totals.gone,
          totals.notRead,
          totals.notKept,
          attested.history ? totals.historyLeft : 'not read',
        ],
      ],
    ),
    '',
  ];
  if (attested.slices) {
    lines.push(
      `Slices read: ${attested.slices.read}; restored since, not read: ` +
        `${attested.slices.restored}; never backed up: ${attested.slices.notTaken}.`,
      '',
    );
  }
  lines.push(
    '## Rules',
    '',
    ...table(
      ['Object', 'Field', 'Method'],
      attested.rules.map((r) => [r.objectApiName, r.fieldApiName, r.method ?? 'not recorded']),
    ),
    '',
  );
  for (const object of attested.objects) {
    lines.push(
      `## ${object.objectApiName}`,
      '',
      `Kept ${object.kept}, verified ${object.verified}, gone since ${object.gone}, not read ` +
        `${object.notRead}${object.notReadCode ? ` (${object.notReadCode})` : ''}; ` +
        `${object.textFields} text field(s) read for values found elsewhere.`,
      '',
    );
    if (object.fieldsUnseen && object.fieldsUnseen.length > 0) {
      lines.push(
        `Masked fields the org no longer shows, not compared: ${object.fieldsUnseen.join(', ')}.`,
        '',
      );
    }
    lines.push(
      ...table(
        ['Field', 'Method', 'Compared', 'Left', 'As its rule writes'],
        object.fields.map((f) => [
          f.fieldApiName,
          f.method ?? 'not recorded',
          f.compared,
          f.left,
          f.asItsRuleWrites,
        ]),
      ),
      '',
    );
    if (object.elsewhere.length > 0) {
      lines.push(
        'Found elsewhere:',
        '',
        ...table(
          ['Field', 'Found as', 'Records'],
          object.elsewhere.map((e) => [e.fieldApiName, FOUND_AS_WORDS[e.as], e.records]),
        ),
        '',
      );
    }
  }
  lines.push('## Field history', '');
  if (attested.history) {
    lines.push(
      'Lines of field history still holding a value of a masked field, for the records verified:',
      '',
      ...table(
        ['Object', 'History', 'Lines left'],
        attested.history.map((h) => [
          h.objectApiName,
          h.notTracked ? 'not tracked' : (h.historyObject ?? ''),
          h.notTracked ? 0 : h.unread !== undefined ? `not read (${h.unread})` : (h.left ?? 0),
        ]),
      ),
      '',
    );
  } else {
    lines.push('Not read: this attestation says nothing of what the field history keeps.', '');
  }
  lines.push(`SHA-256 of the JSON attestation: \`${sha256}\``, '');
  return lines.join('\n');
}
