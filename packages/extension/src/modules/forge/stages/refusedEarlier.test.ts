import { describe, expect, it } from 'vitest';
import type { ExecutionObjectError } from '../ForgeExecutor.js';
import { leftByAnEarlierPart, lostSince, refusedEarlierReports } from './refusedEarlier.js';

const refused = (objectApiName: string, ...messages: string[]): ExecutionObjectError => ({
  objectApiName,
  stage: 'insert',
  failedCount: messages.length,
  attemptedCount: 10,
  samples: messages.map((message) => ({ recordSummary: 'a record', messages: [message] })),
});

describe('lostSince', () => {
  it('counts what a read lost, and keeps of the refusals their codes alone', () => {
    const run = {
      failedCount: 4,
      errors: [refused('Account', 'DUPLICATE_VALUE: Name of someone')],
    };
    const lost = lostSince(run, 'Contact', undefined);
    expect(lost()).toEqual({});

    run.failedCount += 3;
    run.errors.push(
      refused('Contact', 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Ada is no name', 'Held back'),
      refused('Contact', 'FIELD_CUSTOM_VALIDATION_EXCEPTION: again', 'STRING_TOO_LONG: Lovelace'),
    );

    expect(lost()).toEqual({
      lost: { rows: 3, codes: ['FIELD_CUSTOM_VALIDATION_EXCEPTION', 'STRING_TOO_LONG'] },
    });
  });

  it('adds what the parts before lost to its own', () => {
    const run = { failedCount: 0, errors: [] as ExecutionObjectError[] };
    const lost = lostSince(run, 'Contact', { lost: { rows: 2, codes: ['DUPLICATE_VALUE'] } });
    expect(lost()).toEqual({ lost: { rows: 2, codes: ['DUPLICATE_VALUE'] } });

    run.failedCount = 1;
    run.errors.push(refused('Contact', 'STRING_TOO_LONG: x'));
    expect(lost()).toEqual({ lost: { rows: 3, codes: ['DUPLICATE_VALUE', 'STRING_TOO_LONG'] } });
  });
});

describe('refusedEarlierReports', () => {
  it('reports each object once, its later passes with it, and fails none', () => {
    const reports = refusedEarlierReports(
      new Map([
        ['Account', {}],
        ['OrderItem', { lost: { rows: 1, codes: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] } }],
        ['EmailMessage', { lost: { rows: 2, codes: ['STRING_TOO_LONG'] } }],
        ['EmailMessage/afterTask', { lost: { rows: 3, codes: ['STRING_TOO_LONG'] } }],
      ]),
    );

    expect(
      reports.map(({ objectApiName, failedCount, refusedEarlier }) => ({
        objectApiName,
        failedCount,
        refusedEarlier,
      })),
    ).toEqual([
      {
        objectApiName: 'OrderItem',
        failedCount: 0,
        refusedEarlier: { rows: 1, codes: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] },
      },
      {
        objectApiName: 'EmailMessage',
        failedCount: 0,
        refusedEarlier: { rows: 5, codes: ['STRING_TOO_LONG'] },
      },
    ]);
    expect(reports[0]?.samples[0]?.messages).toEqual([
      '1 OrderItem record was refused or held back by an earlier part of this run, which did not ' +
        'write it, and this one did not send it again (FIELD_CUSTOM_VALIDATION_EXCEPTION). The ' +
        'summary that part ended on says why.',
    ]);
  });

  it('reports nothing of a run that takes none up', () => {
    expect(refusedEarlierReports(undefined)).toEqual([]);
    expect(refusedEarlierReports(new Map([['Account', {}]]))).toEqual([]);
  });
});

describe('leftByAnEarlierPart', () => {
  const run = {
    resumeAfter: new Map([['Account', {}]]),
    turnOver: () => true,
    wasRead: () => true,
    inTarget: () => false,
  };

  it('tells a record an earlier part read and did not write', () => {
    expect(leftByAnEarlierPart(run)('Account', '001000000000001')).toBe(true);
  });

  it('says it of no other record', () => {
    const others = [
      { ...run, resumeAfter: undefined },
      { ...run, resumeAfter: new Map([['Contact', {}]]) },
      { ...run, turnOver: () => false },
      { ...run, wasRead: () => false },
      { ...run, inTarget: () => true },
    ];
    expect(others.map((other) => leftByAnEarlierPart(other)('Account', '001000000000001'))).toEqual(
      [false, false, false, false, false],
    );
  });
});
