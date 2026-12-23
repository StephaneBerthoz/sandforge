import { describe, it, expect, vi } from 'vitest';
import { createAlone, insertAlone, type CreatesOne } from './insertAlone.js';

const WRITES = { applyAssignmentRules: false };
const HELD = '003Fk00000AbCdEIAV';

/** A connection whose one create answers with `answer`, or throws it. */
function answering(answer: () => unknown): CreatesOne & { create: ReturnType<typeof vi.fn> } {
  const create = vi.fn(async () => answer());
  return { create, sobject: () => ({ create }) };
}

/** An error the org answered, as jsforce throws it: one error unwrapped, several kept as a list. */
function thrownBy(errors: Array<Record<string, unknown>>): Error {
  const [first] = errors;
  return errors.length === 1
    ? Object.assign(new Error(String(first['message'])), {
        errorCode: first['errorCode'],
        data: first,
      })
    : Object.assign(new Error('Multiple errors returned.'), {
        errorCode: 'MULTIPLE_API_ERRORS',
        data: errors,
      });
}

const DUPLICATE = {
  errorCode: 'DUPLICATES_DETECTED',
  message: 'Use one of these records?',
  duplicateResut: {
    matchResults: [
      {
        entityType: 'Contact',
        rule: 'Contact_Name',
        matchRecords: [
          {
            fieldDiffs: [{ name: 'LastName', difference: 'Same' }],
            record: { attributes: { type: 'Contact' }, Id: HELD },
          },
        ],
      },
    ],
  },
};

describe('insertAlone', () => {
  it('creates the record on its own, never in an array, with the headers of the run’s other writes', async () => {
    const conn = answering(() => ({ id: HELD, success: true, errors: [] }));

    const outcome = await insertAlone(conn, 'Contact', { LastName: 'Doe' }, WRITES);

    expect(outcome).toMatchObject({ id: HELD, success: true, errors: [] });
    expect(conn.create).toHaveBeenCalledWith(
      { LastName: 'Doe' },
      {
        headers: {
          'Sforce-Duplicate-Rule-Header': 'allowSave=true; includeRecordDetails=true',
          'Sforce-Auto-Assign': 'FALSE',
        },
      },
    );
  });

  it('reads the record a duplicate rule matched out of the error the call throws', async () => {
    const conn = answering(() => {
      throw thrownBy([DUPLICATE]);
    });

    const outcome = await insertAlone(conn, 'Contact', { LastName: 'Doe' }, WRITES);

    expect(outcome).toMatchObject({
      success: false,
      errors: ['DUPLICATES_DETECTED: Use one of these records?'],
      duplicateMatchIds: [HELD],
      duplicateMatch: { fields: ['LastName'], rules: ['Contact_Name'] },
    });
  });

  it('gives back every error the org says of the record', async () => {
    const conn = answering(() => {
      throw thrownBy([
        { errorCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'No.', fields: ['Phone'] },
        { errorCode: 'REQUIRED_FIELD_MISSING', message: 'Missing', fields: ['LastName'] },
      ]);
    });

    const outcome = await insertAlone(conn, 'Contact', { Phone: '1' }, WRITES);

    expect(outcome.success).toBe(false);
    expect(outcome.errorDetails?.map(({ statusCode, fields }) => [statusCode, fields])).toEqual([
      ['FIELD_CUSTOM_VALIDATION_EXCEPTION', ['Phone']],
      ['REQUIRED_FIELD_MISSING', ['LastName']],
    ]);
  });

  it('throws on what says nothing of the record: a session over, the request limit, no connection', async () => {
    const failures = [
      thrownBy([{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired or invalid' }]),
      thrownBy([{ errorCode: 'REQUEST_LIMIT_EXCEEDED', message: 'TotalRequests Limit exceeded.' }]),
      Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }),
    ];
    for (const failure of failures) {
      const conn = answering(() => {
        throw failure;
      });
      await expect(insertAlone(conn, 'Contact', {}, WRITES)).rejects.toBe(failure);
    }
  });
});

describe('createAlone', () => {
  it('answers as an entry of a call of several: what the org said of the record, thrown or not', async () => {
    const saved = { id: HELD, success: true, errors: [] };

    expect(
      await createAlone(
        answering(() => saved),
        'Contact',
        { LastName: 'Doe' },
        WRITES,
      ),
    ).toBe(saved);
    expect(
      await createAlone(
        answering(() => {
          throw thrownBy([DUPLICATE]);
        }),
        'Contact',
        { LastName: 'Doe' },
        WRITES,
      ),
    ).toEqual({ success: false, errors: [DUPLICATE] });
  });

  it('throws what the call threw when it says nothing of the record', async () => {
    const lost = new Error('socket hang up');

    await expect(
      createAlone(
        answering(() => {
          throw lost;
        }),
        'Contact',
        { LastName: 'Doe' },
        WRITES,
      ),
    ).rejects.toBe(lost);
  });
});
