import { beforeEach, describe, expect, it } from 'vitest';
import { logger } from './logger.js';

/** Made up for these tests: the `xx` pod of Salesforce's documentation, a value that says it is fake. */
const FAKE_SESSION = '00Dxx0000000001!AQfake.session.for.tests_only';
const FAKE_AUTH_URL = 'force://FakeConsumerKey0::fake0refresh0token@example.my.salesforce.com';

describe('the SandForge log', () => {
  let lines: string[];

  beforeEach(() => {
    lines = [];
    logger.init({ appendLine: (line) => lines.push(line) });
  });

  it('writes a line with its time, its level and what it was given', () => {
    logger.warn('Bulk job 750xx0000000001AAA ended', { object: 'Contact', failed: 2 });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^\[\d{4}-\d\d-\d\dT[\d:.]+Z\] \[WARN\] Bulk job 750xx0000000001AAA ended {"object":"Contact","failed":2}$/,
    );
  });

  it('writes no session id or auth URL, in the message or in what goes with it', () => {
    logger.error(`Refused with ${FAKE_SESSION}`, { url: FAKE_AUTH_URL, header: 'Bearer x' });
    logger.info(`Authorization: Bearer ${FAKE_SESSION}`);

    const written = lines.join('\n');
    expect(written).not.toContain('AQfake');
    expect(written).not.toContain('FakeConsumerKey0');
    expect(written).not.toContain('fake0refresh0token');
    expect(lines[0]).toContain(
      'Refused with <token> {"url":"force://<token>","header":"Bearer x"}',
    );
    expect(lines[1]).toContain('Authorization: Bearer <token>');
  });

  it('keeps the org id and the path a line names', () => {
    logger.debug(
      'Mapping of 00Dxx0000000001EAA kept in /home/someone/.sandforge-sas/referenceid-mapping.00Dxx0000000001EAA.json',
    );

    expect(lines[0]).toContain(
      'Mapping of 00Dxx0000000001EAA kept in /home/someone/.sandforge-sas/referenceid-mapping.00Dxx0000000001EAA.json',
    );
  });
});
