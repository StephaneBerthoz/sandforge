import { describe, expect, it } from 'vitest';
import type { MaskingVerification, MaskingWaiting } from '@sandforge/shared';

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

  it('names the maskings of the org that stopped before their end, and says of a filter that there is one', () => {
    const waiting: MaskingWaiting[] = [
      {
        id: 'run-1',
        templateId: 'tpl-1',
        templateName: 'GDPR',
        objects: ['Contact'],
        where: "LastName = 'Example'",
        stoppedAt: '2026-01-05T09:00:00.000Z',
        left: 5,
        unanswered: { records: 2, until: '2026-01-05T09:10:00Z', inBackup: true },
        resume: { objects: ['Contact'], where: "LastName = 'Example'" },
      },
      { id: 'run-3', templateId: 'tpl-1', objects: ['Case'], left: 8, wentToEnd: true },
      { id: 'run-2', templateId: 'tpl-1', objects: ['Lead'], goesOn: true },
    ];

    const attested = attestedVerificationOf(
      JSON.stringify({ ...(JSON.parse(answer(VERIFICATION)) as object), waiting }),
    );

    expect(attested?.answer.waiting).toEqual([
      {
        id: 'run-1',
        templateName: 'GDPR',
        objects: ['Contact'],
        filtered: true,
        stoppedAt: '2026-01-05T09:00:00.000Z',
        left: 5,
        unanswered: { records: 2, until: '2026-01-05T09:10:00Z', inBackup: true },
      },
      { id: 'run-3', objects: ['Case'], left: 8, wentToEnd: true },
      { id: 'run-2', objects: ['Lead'], goesOn: true },
    ]);
    const [stopped, ended, on] = attested?.lines.slice(-3) ?? [];
    expect(ended).toContain('1 masking(s) of the org ended with something left');
    expect(ended).toContain('run-3');
    expect(stopped).toContain('1 masking(s) of the org stopped before their end');
    expect(stopped).toContain('unless another masking has gone over it since');
    expect(stopped).toContain('run-1');
    expect(stopped).not.toMatch(/run-[23]/);
    expect(on).toContain('1 masking(s) of the org go on in another process');
    expect(on).toContain('run run-2 (Lead, with a template deleted since, still going on)');
    expect(on).not.toContain('run-1');
    expect(JSON.stringify(attested)).not.toContain('Example');
  });

  it('is none where the script answered no verification: a refusal stays as it said it', () => {
    expect(attestedVerificationOf('')).toBeUndefined();
    expect(attestedVerificationOf('refused')).toBeUndefined();
    expect(attestedVerificationOf(answer(undefined))).toBeUndefined();
    expect(attestedVerificationOf(answer({ verdict: 'clean' }))).toBeUndefined();
  });
});
