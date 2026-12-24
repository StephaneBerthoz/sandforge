import { describe, it, expect } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { classifyAnswer, classifyAnthropicError, parseRetryAfter } from './errorClassifier.js';

class MockSDKError extends Error {
  constructor(
    public override name: string,
    public status: number,
    public error?: unknown,
    public headers?: unknown,
  ) {
    super(`${name} ${status}`);
  }
}

describe('classifyAnthropicError', () => {
  it('APIUserAbortError → cancelled, no breaker trip, no retry', () => {
    const err = new MockSDKError('APIUserAbortError', 0);
    const v = classifyAnthropicError(err);
    expect(v.kind).toBe('cancelled');
    expect(v.shouldTripBreaker).toBe(false);
    expect(v.shouldRetry).toBe(false);
    expect(v.userMessageKey).toBe('ai.error.cancelled');
  });

  it('429 (RateLimitError) → rate-limit, trips breaker, retry, default 30s', () => {
    const err = new MockSDKError('RateLimitError', 429);
    const v = classifyAnthropicError(err);
    expect(v.kind).toBe('rate-limit');
    expect(v.shouldTripBreaker).toBe(true);
    expect(v.shouldRetry).toBe(true);
    expect(v.retryAfterMs).toBe(30_000);
  });

  it('429 with Retry-After: 90 honours the header (90s → 90_000 ms)', () => {
    const err = new MockSDKError('RateLimitError', 429, undefined, { 'Retry-After': '90' });
    const v = classifyAnthropicError(err);
    expect(v.kind).toBe('rate-limit');
    expect(v.retryAfterMs).toBe(90_000);
  });

  it('status 529 → overloaded, trips breaker', () => {
    const err = new MockSDKError('InternalServerError', 529);
    const v = classifyAnthropicError(err);
    expect(v.kind).toBe('overloaded');
    expect(v.shouldTripBreaker).toBe(true);
    expect(v.shouldRetry).toBe(true);
  });

  it('status 500 + body type=overloaded_error → overloaded (dual signal)', () => {
    const err = new MockSDKError('InternalServerError', 500, {
      error: { type: 'overloaded_error' },
    });
    const v = classifyAnthropicError(err);
    expect(v.kind).toBe('overloaded');
    expect(v.shouldTripBreaker).toBe(true);
  });

  it('status 500 with no overloaded body → transient, NO breaker trip, retry allowed', () => {
    const err = new MockSDKError('InternalServerError', 500);
    const v = classifyAnthropicError(err);
    expect(v.kind).toBe('transient');
    expect(v.shouldTripBreaker).toBe(false);
    expect(v.shouldRetry).toBe(true);
  });

  it('401 (AuthenticationError) → auth, NO trip, NO retry', () => {
    const err = new MockSDKError('AuthenticationError', 401);
    const v = classifyAnthropicError(err);
    expect(v.kind).toBe('auth');
    expect(v.shouldTripBreaker).toBe(false);
    expect(v.shouldRetry).toBe(false);
  });

  it('400 (BadRequestError) → invalid-request, NO trip, NO retry', () => {
    const err = new MockSDKError('BadRequestError', 400);
    const v = classifyAnthropicError(err);
    expect(v.kind).toBe('invalid-request');
    expect(v.shouldTripBreaker).toBe(false);
    expect(v.shouldRetry).toBe(false);
  });

  it('plain Error → unknown, NO trip', () => {
    const v = classifyAnthropicError(new Error('something broke'));
    expect(v.kind).toBe('unknown');
    expect(v.shouldTripBreaker).toBe(false);
  });

  it('non-error value (string / null / undefined) → unknown verdict', () => {
    expect(classifyAnthropicError('boom').kind).toBe('unknown');
    expect(classifyAnthropicError(null).kind).toBe('unknown');
    expect(classifyAnthropicError(undefined).kind).toBe('unknown');
  });

  it('malformed Retry-After header → fallback default (60s for overloaded, 30s for rate-limit)', () => {
    const err1 = new MockSDKError('RateLimitError', 429, undefined, { 'Retry-After': 'abc' });
    expect(classifyAnthropicError(err1).retryAfterMs).toBe(30_000);

    const err2 = new MockSDKError('InternalServerError', 529, undefined, { 'Retry-After': 'xyz' });
    expect(classifyAnthropicError(err2).retryAfterMs).toBe(60_000);
  });
});

// The errors the installed SDK throws, from the bodies the API documents at
// https://platform.claude.com/docs/en/api/errors. The classifier knows them by
// name and fields, so a class renamed by a new SDK shows here.
describe('classifyAnthropicError, on the errors of the SDK itself', () => {
  /** What `messages.create` throws when `fetch` answers this, no request leaving the machine. */
  async function thrownBy(fetch: () => Promise<Response>): Promise<unknown> {
    const client = new Anthropic({ apiKey: 'not-a-key', maxRetries: 0, fetch });
    return client.messages
      .create({ model: 'm', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] })
      .then(() => 'answered')
      .catch((err: unknown) => err);
  }

  const refused = (status: number, error: object, headers: Record<string, string> = {}) =>
    thrownBy(
      async () =>
        new Response(JSON.stringify({ type: 'error', error }), {
          status,
          headers: { 'content-type': 'application/json', ...headers },
        }),
    );

  it.each([
    [401, { type: 'authentication_error', message: 'invalid x-api-key' }, 'auth'],
    [403, { type: 'permission_error', message: 'not allowed' }, 'auth'],
    [402, { type: 'billing_error', message: 'a payment problem' }, 'no-credit'],
    [
      400,
      {
        type: 'invalid_request_error',
        message: 'Your credit balance is too low to access the Anthropic API.',
      },
      'no-credit',
    ],
    [
      429,
      {
        type: 'rate_limit_error',
        message: 'monthly limit',
        details: { error_code: 'enforced_spend_limit_reached' },
      },
      'no-credit',
    ],
    [
      429,
      {
        type: 'rate_limit_error',
        message: 'contract limit',
        details: { error_code: 'contract_spend_limit_reached' },
      },
      'no-credit',
    ],
    [429, { type: 'rate_limit_error', message: 'too many requests' }, 'rate-limit'],
    [404, { type: 'not_found_error', message: 'model: claude-sonet-5' }, 'model-not-found'],
    [400, { type: 'invalid_request_error', message: 'prompt is too long' }, 'invalid-request'],
    [413, { type: 'request_too_large', message: 'too large' }, 'invalid-request'],
    [500, { type: 'api_error', message: 'internal' }, 'transient'],
    [504, { type: 'timeout_error', message: 'timed out' }, 'transient'],
    [529, { type: 'overloaded_error', message: 'Overloaded' }, 'overloaded'],
    [418, { type: 'teapot_error', message: 'short and stout' }, 'unknown'],
  ])('%i %j → %s', async (status, error, kind) => {
    expect(classifyAnthropicError(await refused(status, error))).toMatchObject({
      kind,
      rawStatus: status,
    });
  });

  it('reads the time to wait from the headers of a 429', async () => {
    const err = await refused(
      429,
      { type: 'rate_limit_error', message: 'too many requests' },
      { 'retry-after': '42' },
    );
    expect(classifyAnthropicError(err).retryAfterMs).toBe(42_000);
  });

  // Every call to an account with nothing left fails at once, so there is
  // nothing to spare the service from.
  it('an account out of credit neither trips the breaker nor is asked again', async () => {
    const err = await refused(402, { type: 'billing_error', message: 'a payment problem' });
    expect(classifyAnthropicError(err)).toMatchObject({
      shouldTripBreaker: false,
      shouldRetry: false,
    });
  });

  it('a connection that fails → network, NO trip, retry allowed', async () => {
    const err = await thrownBy(async () => {
      throw new TypeError('fetch failed');
    });
    expect(classifyAnthropicError(err)).toMatchObject({
      kind: 'network',
      shouldTripBreaker: false,
      shouldRetry: true,
    });
  });

  it('a connection given up for its time → network', () => {
    expect(classifyAnthropicError(new Anthropic.APIConnectionTimeoutError()).kind).toBe('network');
  });

  it('a request aborted → cancelled', () => {
    expect(classifyAnthropicError(new Anthropic.APIUserAbortError()).kind).toBe('cancelled');
  });
});

describe('classifyAnswer', () => {
  it('finds an answer the model declined refused, whatever text came with it', () => {
    expect(classifyAnswer('refusal', '')).toEqual({
      kind: 'refused',
      shouldTripBreaker: false,
      shouldRetry: false,
    });
    expect(classifyAnswer('refusal', 'Here are the first')?.kind).toBe('refused');
  });

  it('finds an answer cut off by the token cap or by the context window truncated', () => {
    expect(classifyAnswer('max_tokens', '{"soql": "SELECT Id FR')).toEqual({
      kind: 'truncated',
      shouldTripBreaker: false,
      shouldRetry: false,
    });
    expect(classifyAnswer('model_context_window_exceeded', '[{"Name"')?.kind).toBe('truncated');
    expect(classifyAnswer('max_tokens', '')?.kind).toBe('truncated');
  });

  it('finds an answer that ended with no text empty, and worth asking again', () => {
    expect(classifyAnswer('end_turn', '')).toEqual({
      kind: 'empty',
      shouldTripBreaker: false,
      shouldRetry: true,
    });
    expect(classifyAnswer('end_turn', ' \n\t ')?.kind).toBe('empty');
    expect(classifyAnswer(null, '')?.kind).toBe('empty');
  });

  it('finds nothing wrong with an answer that ended with text', () => {
    expect(classifyAnswer('end_turn', 'SELECT Id FROM Account')).toBeUndefined();
    expect(classifyAnswer('stop_sequence', 'ok')).toBeUndefined();
    expect(classifyAnswer(null, 'ok')).toBeUndefined();
  });
});

describe('parseRetryAfter', () => {
  it('reads numeric seconds from a record-style header object', () => {
    expect(parseRetryAfter({ 'Retry-After': '60' })).toBe(60_000);
    expect(parseRetryAfter({ 'retry-after': '15' })).toBe(15_000);
  });

  it('returns undefined for non-numeric values and missing headers', () => {
    expect(parseRetryAfter({ 'Retry-After': 'abc' })).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
    expect(parseRetryAfter({})).toBeUndefined();
  });

  it('rejects negative values', () => {
    expect(parseRetryAfter({ 'Retry-After': '-1' })).toBeUndefined();
  });

  it('reads via .get() when header is a Headers-like object', () => {
    const headers = {
      get: (k: string) => (k === 'retry-after' ? '120' : null),
    };
    expect(parseRetryAfter(headers)).toBe(120_000);
  });
});
