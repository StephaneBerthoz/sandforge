import { describe, expect, it } from 'vitest';
import type { MaskingVerification } from '@sandforge/shared';

import { attestationJson } from '../src/modules/dataops/maskingAttestation.js';
import { attestedVerificationOf } from './mcpDataopsVerify.js';

/*
 * What `dataops_verify` hands an agent of a verification: its attestation —
 * counts and names, never a value nor a record Id — with the SHA-256 of its
 * JSON, and the lines a person reads, the Ids of the records a value is left
 * on left out.
 */

const LEFT_ID = '003000000000001AAA';
const ELSEWHERE_ID = '003000000000002AAA';

const VERIFICATION: MaskingVerification = {
  verificationId: 'v-1',
  backupId: 'run-1-snapshot',
  from: 'snapshot',
  org: { name: 'UAT', type: 'Sandbox' },
  template: { name: 'GDPR Standard' },
  rules: [{ objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake' }],
  objects: [
    {
      objectApiName: 'Contact',
      kept: 2,
      verified: 2,
      gone: 0,
      notRead: 0,
      textFields: 3,
      fields: [
        {
          fieldApiName: 'Email',
          method: 'fake',
          compared: 2,
          left: 1,
          asItsRuleWrites: 0,
          leftIds: [LEFT_ID],
        },
      ],
      elsewhere: [{ fieldApiName: 'Description', as: 'email', records: 1, ids: [ELSEWHERE_ID] }],
    },
  ],
  totals: {
    kept: 2,
    verified: 2,
    valuesLeft: 1,
    foundElsewhere: 1,
    gone: 0,
    notRead: 0,
    notKept: 0,
    historyLeft: 0,
  },
  reads: { requests: 3, maxRequests: 1000, stoppedAtBound: false, durationMs: 1200 },
  verdict: 'left',
  verifiedAt: '2026-12-02T08:00:00.000Z',
  history: null,
};

const answer = (verification: unknown) =>
  JSON.stringify({ tool: 'sandforge-dataops', command: 'verify', verification });

describe('the verification dataops_verify answers', () => {
  it('is its attestation and the SHA-256 of its JSON, its lines naming no record', () => {
    const attested = attestedVerificationOf(answer(VERIFICATION));

    expect(attested?.answer).toEqual({
      tool: 'sandforge-dataops',
      command: 'verify',
      verdict: 'left',
      sha256: attestationJson(VERIFICATION).sha256,
      attestation: JSON.parse(attestationJson(VERIFICATION).text) as unknown,
    });
    expect(attested?.lines).toContain('    Email: 1 value(s) left of 2 compared');
    expect(attested?.lines.at(-1)).toBe(
      `attestation: SHA-256 of its JSON ${attestationJson(VERIFICATION).sha256}, ` +
        'counts and names, no value and no record Id',
    );
    const shown = JSON.stringify(attested);
    expect(shown).not.toContain(LEFT_ID);
    expect(shown).not.toContain(ELSEWHERE_ID);
  });

  it('is none where the script answered no verification: a refusal stays as it said it', () => {
    expect(attestedVerificationOf('')).toBeUndefined();
    expect(attestedVerificationOf('refused')).toBeUndefined();
    expect(attestedVerificationOf(answer(undefined))).toBeUndefined();
    expect(attestedVerificationOf(answer({ verdict: 'clean' }))).toBeUndefined();
  });
});
