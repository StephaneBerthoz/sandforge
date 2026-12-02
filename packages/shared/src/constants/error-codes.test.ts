import { describe, it, expect } from 'vitest';

import { SF_ERROR_CLASSIFICATIONS, getErrorClassification } from './error-codes.js';

describe('SF_ERROR_CLASSIFICATIONS', () => {
  it('should have at least 10 error codes defined', () => {
    expect(Object.keys(SF_ERROR_CLASSIFICATIONS).length).toBeGreaterThanOrEqual(10);
  });

  it('should have retryable errors with a delay value', () => {
    for (const [code, classification] of Object.entries(SF_ERROR_CLASSIFICATIONS)) {
      if (classification.retryable) {
        expect(
          classification.delay,
          `Retryable error ${code} should have a delay defined`,
        ).toBeDefined();
      }
    }
  });

  it('should have retryable errors with a strategy', () => {
    for (const [code, classification] of Object.entries(SF_ERROR_CLASSIFICATIONS)) {
      if (classification.retryable) {
        expect(
          classification.strategy,
          `Retryable error ${code} should have a strategy defined`,
        ).toBeDefined();
      }
    }
  });
});

describe('getErrorClassification', () => {
  it('should return default non-retryable classification for unknown error codes', () => {
    const classification = getErrorClassification('COMPLETELY_UNKNOWN_ERROR');
    expect(classification.retryable).toBe(false);
    expect(classification.category).toBe('unknown');
  });

  it('should return default classification for empty string', () => {
    const classification = getErrorClassification('');
    expect(classification.retryable).toBe(false);
    expect(classification.category).toBe('unknown');
  });

  it('should return the same result as direct map access for known codes', () => {
    for (const code of Object.keys(SF_ERROR_CLASSIFICATIONS)) {
      expect(getErrorClassification(code)).toEqual(SF_ERROR_CLASSIFICATIONS[code]);
    }
  });
});

describe('a trigger refused for the lock its own update met', () => {
  // As the org words it (REST and Bulk alike): the trigger threw, so the
  // platform wrote none of the rows it ran for. The same lock, under another code.
  const nestedLock =
    'NeutralTrigger: execution of AfterInsert caused by: System.DmlException: Update failed. ' +
    'First exception on row 0 with id 001000000000001AAA; first error: UNABLE_TO_LOCK_ROW, ' +
    'unable to obtain exclusive access to this record: []';

  it('is classified as the lock is: sent again after the same wait, as its hint says', () => {
    expect(getErrorClassification('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', nestedLock)).toEqual(
      SF_ERROR_CLASSIFICATIONS['UNABLE_TO_LOCK_ROW'],
    );
  });

  it('keeps any other refusal of a trigger, and the code read alone, not retryable', () => {
    const failing =
      'NeutralTrigger: execution of AfterInsert caused by: System.NullPointerException: ' +
      'Attempt to de-reference a null object';
    expect(getErrorClassification('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', failing)).toEqual({
      retryable: false,
      category: 'trigger',
    });
    expect(getErrorClassification('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY')).toEqual({
      retryable: false,
      category: 'trigger',
    });
    // The lock's words under another code are that code's.
    expect(getErrorClassification('FIELD_CUSTOM_VALIDATION_EXCEPTION', nestedLock)).toEqual({
      retryable: false,
      category: 'validation',
    });
  });
});
