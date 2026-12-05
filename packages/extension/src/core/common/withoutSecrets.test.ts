import { describe, expect, it } from 'vitest';
import { SECRET_STAND_IN, secretSpans, withoutSecrets } from './withoutSecrets.js';

/*
 * Every secret below is made up for these tests and shaped so that no reader
 * takes it for a real one: the org part of the session id is the `xx` pod of
 * Salesforce's own documentation, and each value says it is fake.
 */
const FAKE_SESSION = '00Dxx0000000001!AQfake.session.for.tests_only';
const FAKE_SESSION_18 = '00Dxx0000000001EAA!AQfake0session0for0tests';
const FAKE_BEARER_VALUE = 'fake0bearer0value0for0tests';
const FAKE_AUTH_URL = 'force://FakeConsumerKey0::fake0refresh0token@example.my.salesforce.com';
const FAKE_API_KEY = 'sk-ant-fake0key-for_tests0only';

/** What may never be left of a fake secret, whole or in part. */
const SECRET_PARTS = [
  'AQfake',
  FAKE_BEARER_VALUE,
  'FakeConsumerKey0',
  'fake0refresh0token',
  'fake0key-for_tests0only',
];

function expectNoSecret(text: string): void {
  for (const part of SECRET_PARTS) expect(text).not.toContain(part);
}

describe('withoutSecrets', () => {
  it('replaces a session id, of a 15- or an 18-character org id, and keeps what is around it', () => {
    expect(withoutSecrets(`token ${FAKE_SESSION} then`)).toBe(`token ${SECRET_STAND_IN} then`);
    expect(withoutSecrets(`"accessToken":"${FAKE_SESSION_18}"`)).toBe(
      `"accessToken":"${SECRET_STAND_IN}"`,
    );
  });

  it('replaces a session id written as a query string writes it, its "!" escaped', () => {
    expect(withoutSecrets('sid=00Dxx0000000001%21AQfake0session&x=1')).toBe(
      `sid=${SECRET_STAND_IN}&x=1`,
    );
  });

  it('replaces the value of a Bearer or OAuth header, whatever its case, and keeps the scheme', () => {
    expect(withoutSecrets(`Authorization: Bearer ${FAKE_BEARER_VALUE}`)).toBe(
      `Authorization: Bearer ${SECRET_STAND_IN}`,
    );
    expect(withoutSecrets(`authorization: oauth ${FAKE_BEARER_VALUE}`)).toBe(
      `authorization: oauth ${SECRET_STAND_IN}`,
    );
    expect(withoutSecrets(`{"Authorization":"OAuth ${FAKE_SESSION}"}`)).toBe(
      `{"Authorization":"OAuth ${SECRET_STAND_IN}"}`,
    );
  });

  it('replaces an SFDX auth URL whole, its consumer key and refresh token with it', () => {
    expect(withoutSecrets(`echo ${FAKE_AUTH_URL} | sf org login sfdx-url`)).toBe(
      `echo force://${SECRET_STAND_IN} | sf org login sfdx-url`,
    );
    expect(withoutSecrets(`(it printed ${FAKE_AUTH_URL}).`)).toBe(
      `(it printed force://${SECRET_STAND_IN}).`,
    );
  });

  it('leaves the escapes of a JSON string that holds an SFDX auth URL as they were', () => {
    const json = JSON.stringify({ sfdxAuthUrl: FAKE_AUTH_URL, quoted: `${FAKE_AUTH_URL}"` });
    const out = withoutSecrets(json);
    expect(JSON.parse(out)).toEqual({
      sfdxAuthUrl: `force://${SECRET_STAND_IN}`,
      quoted: `force://${SECRET_STAND_IN}"`,
    });
  });

  it('replaces an Anthropic API key', () => {
    expect(withoutSecrets(`key ${FAKE_API_KEY}.`)).toBe(`key ${SECRET_STAND_IN}.`);
  });

  it('says where each secret lies, so that a text cut outside them reads filtered as the whole does', () => {
    const text = `a ${FAKE_SESSION} b Bearer ${FAKE_BEARER_VALUE} c ${FAKE_AUTH_URL} d ${FAKE_API_KEY} e`;
    const spans = secretSpans(text);

    expect(spans.map(([start, end]) => text.slice(start, end))).toEqual([
      FAKE_SESSION,
      `Bearer ${FAKE_BEARER_VALUE}`,
      FAKE_AUTH_URL,
      FAKE_API_KEY,
    ]);
    for (let cut = 0; cut <= text.length; cut += 1) {
      if (spans.some(([start, end]) => start < cut && cut < end)) continue;
      expect(withoutSecrets(text.slice(0, cut)) + withoutSecrets(text.slice(cut))).toBe(
        withoutSecrets(text),
      );
    }
  });

  it('replaces every secret of a text, on each of its lines', () => {
    const out = withoutSecrets(
      [FAKE_SESSION, `Bearer ${FAKE_BEARER_VALUE}`, FAKE_AUTH_URL, FAKE_API_KEY].join('\n'),
    );
    expectNoSecret(out);
    expect(out.split('\n')).toHaveLength(4);
  });

  it('leaves an org id, alone or ending a sentence, and a record id as they are', () => {
    for (const text of [
      'Organization 00Dxx0000000001 and 00Dxx0000000001EAA',
      'Loaded into 00Dxx0000000001EAA!',
      'Loaded into 00Dxx0000000001! Next step',
      // A word glued to the "!" is no session: a session's own part is far longer.
      'Loaded into 00Dxx0000000001EAA!done',
      'referenceid-mapping.00Dxx0000000001EAA.load-1700000000000.ndjson',
      'Contact 003xx000004TmiQAAS, Account 001xx000003DGb2AAG',
    ]) {
      expect(withoutSecrets(text)).toBe(text);
    }
  });

  it('leaves paths as they are, a Windows one with its backslashes', () => {
    for (const text of [
      '/home/someone/.sandforge-sas/referenceid-mapping.00Dxx0000000001EAA.json',
      'C:\\Users\\someone\\.sandforge\\journal\\sync-runs\\run-1.json',
      '\\\\server\\share\\Bearer tokens\\notes.txt',
    ]) {
      expect(withoutSecrets(text)).toBe(text);
    }
  });

  it('leaves words that only name a scheme or a prefix as they are', () => {
    for (const text of [
      'Sign in with the OAuth flow',
      'the OAuth username-password flow',
      'OAuth 2.0 and a Bearer token',
      'paste the force:// URL sf org display prints',
      'a key that starts with sk-ant-...',
      // A path after the scheme is the endpoint a header is sent to, not its value.
      'POST OAuth /services/oauth2/token',
      'Bearer /services/data/v62.0/sobjects',
    ]) {
      expect(withoutSecrets(text)).toBe(text);
    }
  });
});
