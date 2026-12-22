import { describe, expect, it } from 'vitest';
import { cliLoginEnded } from './cliLoginEnded';

describe('cliLoginEnded', () => {
  it.each([
    'the CLI reports RefreshTokenAuthError',
    'Error authenticating with the refresh token due to: expired access/refresh token',
    'Error authenticating with the refresh token due to: invalid_grant',
    'the Salesforce CLI no longer holds this user',
  ])('reads a login that ended in "%s"', (reason) => {
    expect(cliLoginEnded(reason)).toBe(true);
  });

  it.each([
    'a scratch org that expired on 2026-10-01',
    'a scratch org that expired',
    'the CLI reports Down (Maintenance)',
    'the CLI reports ECONNRESET',
    'the CLI reports DomainNotFoundError',
    'sf org display did not finish within 30 s.',
    'the CLI did not say it is connected',
  ])('does not in "%s", which no login mends', (reason) => {
    expect(cliLoginEnded(reason)).toBe(false);
  });
});
