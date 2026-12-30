import { describe, expect, it } from 'vitest';
import { SfNoAnswerError } from '../src/core/connection/SfNoAnswerError.js';
import { failureAnswer } from './jsonFailure.js';
import {
  SfSessionError,
  doctorSentence,
  mayBeTheNetwork,
  sessionRefusal,
  sfDisplayFailure,
  sfIsMissing,
} from './sfFailure.js';

/** What each refusal of sf but its timeout ends on: the command that reads the whole machine. */
const DOCTOR =
  '"pnpm exec tsx packages/extension/cli/sandforge.ts doctor" checks the Salesforce CLI and ' +
  'lists the orgs it holds.';

/** What a run of `sf` that failed is handed as: its streams, as sf wrote them. */
function sfFailed(stdout: string, stderr = ''): Error {
  return Object.assign(new Error('Command failed: sf org display --target-org DEV --json'), {
    status: 1,
    stdout,
    stderr,
  });
}

/** What Node throws when there is no `sf` to start. */
function noSf(): Error {
  return Object.assign(new Error('spawnSync sf ENOENT'), {
    code: 'ENOENT',
    syscall: 'spawnSync sf',
    path: 'sf',
  });
}

describe('what sf said when it could not show an org', () => {
  it('names the alias sf does not know, where the orgs it knows are listed and how to add it', () => {
    const refusal = sfDisplayFailure(
      'DEV',
      sfFailed(
        JSON.stringify({
          status: 1,
          name: 'NamedOrgNotFoundError',
          message: 'No authorization information found for DEV.',
          exitCode: 1,
        }),
      ),
    );

    expect(refusal).toBeInstanceOf(SfSessionError);
    // What a command that prints a fault's stack prints of it: its words alone.
    expect(refusal.stack).toBe(refusal.message);
    expect(refusal.message).toBe(
      'sf does not know DEV: "sf alias list" names the aliases it knows; "sf org login web --alias ' +
        'DEV" adds it, with "--instance-url https://test.salesforce.com" added for a sandbox or a ' +
        `scratch org (in a CI job, "sf org login jwt" or "sf org login sfdx-url"). ${DOCTOR} ` +
        'Nothing was read from DEV.',
    );
    expect(refusal.message).not.toMatch(/Command failed/);
  });

  it('quotes no web page sf was answered in the place of Salesforce', () => {
    const page =
      '<!DOCTYPE html>\n<html><head><title>Denied</title></head>\n<body>No</body></html>';
    for (const failed of [
      sfFailed(JSON.stringify({ status: 1, name: 'ERROR_HTTP_403', message: page })),
      sfFailed('', page),
    ]) {
      const refusal = sfDisplayFailure('DEV', failed);
      expect(refusal.reason).toMatch(/^sf could not show DEV: \[a web page\]\. /);
      expect(refusal.message).not.toMatch(/[<>\n]/);
    }
  });

  it('reads the document past a warning and colours sf printed before it, or on stderr', () => {
    const document = JSON.stringify({
      status: 1,
      name: 'NamedOrgNotFoundError',
      message: 'No authorization information found for DEV.',
    });
    const warned = sfDisplayFailure(
      'DEV',
      sfFailed(`\u001b[33mWarning: a newer version of sf is out\u001b[39m\n${document}`),
    );
    const onStderr = sfDisplayFailure('DEV', sfFailed('', document));

    expect(warned.reason).toMatch(/^sf does not know DEV:/);
    expect(onStderr.reason).toMatch(/^sf does not know DEV:/);
  });

  it('names the sign-in of a login that ended, with what a sandbox adds, for its kind is not shown', () => {
    expect(
      sfDisplayFailure(
        'DEV',
        sfFailed(
          JSON.stringify({
            status: 1,
            name: 'RefreshTokenAuthError',
            message:
              'Error authenticating with the refresh token due to: expired access/refresh token',
          }),
        ),
      ).message,
    ).toBe(
      'sf could not show DEV: Error authenticating with the refresh token due to: expired ' +
        'access/refresh token. Sign in to it again with "sf org login web --alias DEV", with ' +
        '"--instance-url https://test.salesforce.com" added for a sandbox or a scratch org (in a ' +
        'CI job, "sf org login jwt" or "sf org login sfdx-url"), then run again. Nothing was read ' +
        'from DEV.',
    );
  });

  it('sends no one to a sign-in for a network that failed, which a sign-in goes through too', () => {
    const refusal = sessionRefusal(
      'DEV',
      'sf gave no session for DEV: request failed, reason: getaddrinfo ENOTFOUND example.invalid.',
      'sandbox',
    );

    expect(refusal.code).toBe('ORG_TEMPORARILY_UNREACHABLE');
    expect(refusal.message).toBe(
      'sf gave no session for DEV: request failed, reason: getaddrinfo ENOTFOUND ' +
        'example.invalid. Run again once the network answers. Nothing was read from DEV.',
    );
  });

  it('says the certificate sf does not take, and the variable that has it taken: neither a sign-in nor an option of Node', () => {
    const said =
      'request to https://dev.example.test/ failed, reason: self-signed certificate in ' +
      'certificate chain; if the root CA is installed locally, try running Node.js with ' +
      '--use-system-ca';
    for (const refusal of [
      sessionRefusal('DEV', `sf gave no session for DEV: ${said}`, 'sandbox'),
      sfDisplayFailure('DEV', sfFailed(JSON.stringify({ name: 'FetchError', message: said }))),
    ]) {
      expect(refusal.code).toBe('CERTIFICATE_NOT_TRUSTED');
      expect(refusal.message).toContain('NODE_EXTRA_CA_CERTS');
      expect(refusal.message).not.toMatch(/sf org login|use-system-ca|https:/);
    }
    expect(mayBeTheNetwork(new Error(said))).toBe(true);
  });

  it("says any other failure in sf's own words, and Node's only when sf said nothing", () => {
    expect(
      sfDisplayFailure('DEV', sfFailed('', 'Error: the config file is damaged\nat …')).reason,
    ).toBe(`sf could not show DEV: Error: the config file is damaged. ${DOCTOR}`);
    expect(sfDisplayFailure('DEV', sfFailed('', '')).reason).toBe(
      `sf could not show DEV: Command failed: sf org display --target-org DEV --json. ${DOCTOR}`,
    );
  });

  it('says how to install sf where it is missing, rather than spawnSync sf ENOENT', () => {
    const refusal = sfDisplayFailure('DEV', noSf());

    expect(refusal.message).toBe(
      'Salesforce CLI (sf) not found on PATH. SandForge reads each org through the Salesforce ' +
        'CLI: install it with "npm install -g @salesforce/cli" ' +
        '(https://developer.salesforce.com/tools/salesforcecli), sign in to the org with ' +
        '"sf org login web --alias DEV", with "--instance-url https://test.salesforce.com" added ' +
        `for a sandbox or a scratch org, and run again. ${DOCTOR} Nothing was read from DEV.`,
    );
    expect(refusal.message).not.toMatch(/ENOENT/);
  });

  it('says an sf that gave no answer as it is, each with what to try, and nothing of the org', () => {
    const silent = sfDisplayFailure(
      'DEV',
      new SfNoAnswerError('silent', '"sf org display" ended without an error and printed nothing.'),
    );
    const slow = sfDisplayFailure(
      'DEV',
      new SfNoAnswerError('timeout', 'sf did not answer within 30 s — check the Salesforce CLI'),
    );
    const none = sfDisplayFailure('DEV', new SfNoAnswerError('missing', 'no sf'));

    expect([silent.code, slow.code, none.code]).toEqual(['SF_SILENT', 'SF_TIMEOUT', 'SF_MISSING']);
    expect(silent.message).toBe(
      `"sf org display" ended without an error and printed nothing. ${DOCTOR} Nothing was read ` +
        'from DEV.',
    );
    expect(slow.message).toBe(
      'sf did not answer within 30 s — check the Salesforce CLI. Run "sf org display ' +
        '--target-org DEV --json" in a terminal: if it takes as long there, look at the network ' +
        'or proxy it goes through and at what "sf plugins" loads; if it answers there at once, ' +
        'run again. Nothing was read from DEV.',
    );
    expect(none.message).toMatch(/^Salesforce CLI \(sf\) not found on PATH\. .*npm install -g/);
  });

  it('knows sf missing on Windows, where cmd.exe starts and knows no sf, and only there', () => {
    const cmdSaid = Object.assign(new Error('Command failed: sf org display'), {
      status: 1,
      stdout: '',
      stderr:
        "'sf' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n",
    });
    const exited9009 = Object.assign(new Error('Command failed'), { status: 9009, stderr: '' });

    expect(sfIsMissing(noSf(), 'linux')).toBe(true);
    expect(sfIsMissing(cmdSaid, 'win32')).toBe(true);
    expect(sfIsMissing(exited9009, 'win32')).toBe(true);
    expect(sfIsMissing(cmdSaid, 'linux')).toBe(false);
    expect(sfIsMissing(sfFailed('{}'), 'win32')).toBe(false);
    expect(sfDisplayFailure('DEV', cmdSaid, 'win32').reason).toMatch(
      /^Salesforce CLI \(sf\) not found/,
    );
  });

  it('names sandforge doctor in each refusal of sf that it reads further, the one past its time aside', () => {
    expect(doctorSentence()).toBe(DOCTOR);
    const said = (err: unknown): string => sfDisplayFailure('DEV', err).reason;
    expect(said(noSf())).toContain(DOCTOR);
    expect(said(new SfNoAnswerError('silent', 'sf printed nothing.'))).toContain(DOCTOR);
    expect(said(sfFailed(JSON.stringify({ name: 'NamedOrgNotFoundError' })))).toContain(DOCTOR);
    expect(said(sfFailed(JSON.stringify({ message: 'damaged file' })))).toContain(DOCTOR);
    // Its own message says what to look at, and doctor would say it took as long.
    expect(said(new SfNoAnswerError('timeout', 'sf did not answer within 30 s'))).not.toContain(
      'doctor',
    );
  });

  it('codes each with --json: sf missing, the alias unknown, or no session for it', () => {
    const unknown = sfDisplayFailure(
      'DEV',
      sfFailed(JSON.stringify({ name: 'NamedOrgNotFoundError', message: 'No authorization' })),
    );
    const refused = sfDisplayFailure(
      'DEV',
      sfFailed(JSON.stringify({ name: 'RefreshTokenAuthError', message: 'expired token' })),
    );
    const missing = sfDisplayFailure('DEV', noSf());

    expect([missing.code, unknown.code, refused.code]).toEqual([
      'SF_MISSING',
      'ORG_UNKNOWN',
      'SESSION_REFUSED',
    ]);
    // Said as the clone ends on it, its words alone; as the cleanup does, after FATAL.
    for (const [error, line] of [
      [unknown, unknown.message],
      [missing, `FATAL: ${missing.stack ?? ''}`],
      [refused, refused.message],
    ] as const) {
      expect(
        failureAnswer({ tool: 'sandforge-clone', exitCode: 1, stderr: `${line}\n` }).refused,
      ).toEqual({ code: error.code, message: error.message });
    }
  });
});
