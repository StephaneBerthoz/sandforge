/**
 * What the CLI answers of an org whose login it can no longer renew: the
 * error's name, as `sf org display` puts it in `connectedStatus`; Salesforce's
 * refusal of the refresh token, as a token read words it; and a user whose
 * login was removed since.
 */
const LOGIN_ENDED =
  /\bRefreshTokenAuthError\b|\binvalid_grant\b|expired access\/refresh token|\bNamedOrgNotFoundError\b|no longer holds this user/i;

/**
 * Whether an org was left out of an import because its login ended, which
 * logging in again mends. A network that failed, a CLI out of time, an org
 * under maintenance or a scratch org past its date are not: no login brings
 * those back.
 *
 * @param reason - Why the import left the org out, in the CLI's words.
 */
export function cliLoginEnded(reason: string): boolean {
  return LOGIN_ENDED.test(reason);
}
