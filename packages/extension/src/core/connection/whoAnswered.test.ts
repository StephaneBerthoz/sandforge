import { describe, expect, it } from 'vitest';
import {
  closedPort,
  companyProxy,
  ORG_HOST,
  orgOverTls,
  refusalPage,
  type CompanyProxy,
} from '../../test/companyProxy.js';
import { inspectingProxy } from '../../test/inspectingProxy.js';
import { isAuthError } from '../common/isAuthError.js';
import { isNetworkError } from '../common/isNetworkError.js';
import { createAlone, type CreatesOne } from '../common/insertAlone.js';
import { proxiedConnection } from './proxiedConnection.js';
import { sayingWhoAnswered } from './whoAnswered.js';

/*
 * The connections of the panel behind a proxy that answers in the place of the
 * org, one that opens the tunnel to an org that refuses, and none that
 * answers. Those of the command lines: `cli/sfSession.proxy.test.ts`.
 */

/** What a call of the panel throws, through what `env` names. */
async function thrownThrough(
  env: NodeJS.ProcessEnv,
  instanceUrl = `https://${ORG_HOST}`,
): Promise<Error & Record<string, unknown>> {
  const conn = await proxiedConnection({ instanceUrl, accessToken: 'token', version: '66.0' }, env);
  return conn.request<unknown>('/services/data/v66.0', { retry: { maxRetries: 0 } }).then(
    () => new Error('the call was answered'),
    (err: unknown) => err,
  ) as Promise<Error & Record<string, unknown>>;
}

/** What it throws behind `proxy`, its address with a user and a password in it. */
function behind(proxy: CompanyProxy): Promise<Error & Record<string, unknown>> {
  return thrownThrough({ HTTPS_PROXY: `http://jane:s3cret@127.0.0.1:${proxy.port}` });
}

const PAGE = '<!DOCTYPE html><html><head><title>Blocked</title></head><body>Denied</body></html>';

describe('a call a proxy refuses', () => {
  it.each([
    [
      '407 Proxy Authentication Required',
      'text/html;charset=utf-8',
      'refused the call to acme--dev.sandbox.my.salesforce.test: it did not take the user and ' +
        'the password it was given (HTTP 407 Proxy Authentication Required).',
      'Check the user and the password in HTTPS_PROXY',
    ],
    [
      '403 Forbidden',
      'text/html',
      'refused the call to acme--dev.sandbox.my.salesforce.test (HTTP 403 Forbidden).',
      'Ask whoever runs that proxy to allow *.salesforce.com on port 443',
    ],
    [
      '502 Bad Gateway',
      'text/plain',
      'could not reach acme--dev.sandbox.my.salesforce.test (HTTP 502 Bad Gateway).',
      'ask whoever runs that proxy whether it reaches *.salesforce.com on port 443',
    ],
  ])(
    'says %s, the proxy, and what to do, in one sentence each',
    async (status, type, said, fix) => {
      const proxy = await companyProxy([
        refusalPage(status, status.startsWith('502') ? '' : PAGE, type),
      ]);
      try {
        const err = await behind(proxy);
        expect(err.message).toContain(
          `PROXY_REFUSED: The proxy HTTPS_PROXY names, http://127.0.0.1:${proxy.port}, ${said}`,
        );
        expect(err.message).toContain(fix);
        expect(err.message).not.toMatch(/[<>\n]|jane|s3cret|Denied/);
        // A script that prints the stack of an error prints the sentence alone.
        expect(err.stack).toBe(err.message);
        expect(err['errorCode']).toBe('PROXY_REFUSED');
        // Not a call to play again later, nor a session to renew.
        expect(isNetworkError(err)).toBe(false);
        expect(isAuthError(err)).toBe(false);
        expect(proxy.asked).toEqual([`${ORG_HOST}:443`]);
      } finally {
        proxy.close();
      }
    },
  );

  it('says how to sign in to a proxy that asks for it when its address names no user', async () => {
    const proxy = await companyProxy([refusalPage('407 Proxy Authentication Required', PAGE)]);
    try {
      const err = await thrownThrough({ https_proxy: `http://127.0.0.1:${proxy.port}` });
      expect(err.message).toContain('asks for a user and a password');
      expect(err.message).toContain('Put the user and the password it asks for in https_proxy');
    } finally {
      proxy.close();
    }
  });

  it('is told at once when the page of the proxy comes in more than one packet', async () => {
    const whole = refusalPage('407 Proxy Authentication Required', PAGE.repeat(400));
    const proxy = await companyProxy([whole.slice(0, 200), whole.slice(200)]);
    try {
      expect((await behind(proxy))['errorCode']).toBe('PROXY_REFUSED');
    } finally {
      proxy.close();
    }
  });
});

describe('a call whose certificate is refused', () => {
  const NOT_TRUSTED =
    /^CERTIFICATE_NOT_TRUSTED: The certificate presented for acme--dev\.sandbox\.my\.salesforce\.test is not recognized \(DEPTH_ZERO_SELF_SIGNED_CERT\): a company proxy or an antivirus probably opens the connection\. .*NODE_EXTRA_CA_CERTS/;

  it.each([
    ['one this machine does not know', { trusted: false }, NOT_TRUSTED],
    [
      'one past its date',
      { certificate: { until: '200102' } },
      /^CERTIFICATE_EXPIRED: .* is not valid on the date of this machine \(CERT_HAS_EXPIRED\)\. Set the date and the time/,
    ],
    [
      'one of another address',
      { certificate: { host: 'portal.example.test' } },
      /^CERTIFICATE_WRONG_NAME: .* is one of another address \(ERR_TLS_CERT_ALTNAME_INVALID\).* Open the org in a browser/,
    ],
  ])(
    'says %s in one sentence with what to do, and nothing left',
    async (_what, options, expected) => {
      const proxy = await inspectingProxy(options);
      try {
        const err = await thrownThrough({ HTTPS_PROXY: proxy.url });
        expect(err.message).toMatch(expected);
        // The words of Node, whose advice nobody can follow in VS Code, nor the address of the call.
        expect(err.message).not.toMatch(/use-system-ca|request to|services\/data/);
        expect(isNetworkError(err)).toBe(false);
        expect(isAuthError(err)).toBe(false);
        expect(await proxy.served()).toBe(0);
      } finally {
        await proxy.close();
      }
    },
  );

  it('says a proxy called with https:// that does not speak TLS, and what to write in its place', async () => {
    const proxy = await companyProxy([refusalPage('400 Bad Request', '')]);
    try {
      const err = await thrownThrough({
        HTTPS_PROXY: `https://jane:s3cret@127.0.0.1:${proxy.port}`,
      });
      expect(err.message).toMatch(
        /^PROXY_NOT_TLS: The proxy HTTPS_PROXY names, https:\/\/127\.0\.0\.1:\d+, does not speak TLS .* Write its address with http:\/\//,
      );
      expect(err.message).not.toMatch(/jane|s3cret/);
    } finally {
      proxy.close();
    }
  });
});

describe('a call the org refuses', () => {
  /** What the org is asked for behind a proxy that lets it through, and with none. */
  async function refusedByTheOrg(
    status: number,
    type: string,
    body: string,
  ): Promise<Array<Error & Record<string, unknown>>> {
    const org = await orgOverTls((_request, response) => {
      response.writeHead(status, { 'content-type': type });
      response.end(body);
    });
    const proxy = await companyProxy([], { tunnelTo: org.port });
    try {
      return [await behind(proxy), await thrownThrough({}, `https://127.0.0.1:${org.port}`)];
    } finally {
      proxy.close();
      org.close();
    }
  }

  it('says the maintenance page of Salesforce is its own, never a proxy’s', async () => {
    for (const err of await refusedByTheOrg(503, 'text/html; charset=UTF-8', PAGE)) {
      expect(err.message).toBe(
        'HTTP 503 Service Unavailable, with a web page where the API of Salesforce answers data. ' +
          'Salesforce may be down: status.salesforce.com says so. If it announces nothing, open ' +
          'the org in a browser on this machine to see whose page it is.',
      );
      expect(err['errorCode']).toBe('ERROR_HTTP_503');
    }
  });

  it('says a page for what it is under the type of data too', async () => {
    for (const type of ['application/json', 'application/xhtml+xml', 'text/plain']) {
      for (const err of await refusedByTheOrg(403, type, PAGE)) {
        expect(err.message).toMatch(/^HTTP 403 Forbidden, with a web page where the API/);
      }
    }
  });

  it('says a refusal with nothing in it', async () => {
    for (const err of await refusedByTheOrg(404, 'text/plain', '')) {
      expect(err.message).toBe(
        'HTTP 404 Not Found, with nothing in the answer. Check that the org still exists, at ' +
          'this address.',
      );
    }
  });

  it('leaves the errors of the API as they are', async () => {
    const body = JSON.stringify([{ errorCode: 'API_DISABLED_FOR_ORG', message: 'Not enabled' }]);
    for (const err of await refusedByTheOrg(403, 'application/json;charset=UTF-8', body)) {
      expect(err.message).toBe('Not enabled');
      expect(err['errorCode']).toBe('API_DISABLED_FOR_ORG');
    }
  });

  it('hides whom a filter names in the query the org quotes as it refuses it', async () => {
    const refused = (value: string): string =>
      `\nSELECT Id FROM Contact WHERE LastNme = '${value}'\n${' '.repeat(29)}^\n` +
      "ERROR at Row:1:Column:30\nNo such column 'LastNme' on entity 'Contact'.";
    const body = JSON.stringify([{ errorCode: 'INVALID_FIELD', message: refused('Quorvath') }]);
    for (const err of await refusedByTheOrg(400, 'application/json;charset=UTF-8', body)) {
      expect(err.message).toBe(refused('…'));
      expect(err['errorCode']).toBe('INVALID_FIELD');
      expect(JSON.stringify(err['data'] ?? null)).not.toContain('Quorvath');
    }
  });

  /** What the API says of a text too long, which quotes it, a page's markup among it. */
  const TOO_LONG = {
    message: 'Description: data value too large: <html><body>Hi</body></html> (max length=10)',
    errorCode: 'STRING_TOO_LONG',
    fields: ['Description'],
  };

  it('leaves the errors of the API that quote a web page someone wrote in a field', async () => {
    for (const err of await refusedByTheOrg(
      400,
      'application/json;charset=UTF-8',
      JSON.stringify([TOO_LONG]),
    )) {
      expect(err['errorCode']).toBe('STRING_TOO_LONG');
      expect(err.message).toBe(TOO_LONG.message);
      expect(err['data']).toEqual(TOO_LONG);
    }
    const fault =
      '<?xml version="1.0"?><error xmlns="http://www.force.com/2009/06/asyncapi/dataload">' +
      '<exceptionCode>InvalidBatch</exceptionCode><exceptionMessage>Refused: <![CDATA[<html>' +
      '</html>]]></exceptionMessage></error>';
    for (const err of await refusedByTheOrg(400, 'application/xml', fault)) {
      expect(err.message).not.toContain('with a web page');
    }
  });

  it('keeps what a record sent on its own is refused for, the page it quotes included', async () => {
    const org = await orgOverTls((_request, response) => {
      response.writeHead(400, { 'content-type': 'application/json;charset=UTF-8' });
      response.end(JSON.stringify([TOO_LONG]));
    });
    try {
      const conn = await proxiedConnection(
        { instanceUrl: `https://127.0.0.1:${org.port}`, accessToken: 'token', version: '66.0' },
        {},
      );
      expect(
        await createAlone(
          conn as unknown as CreatesOne,
          'Case',
          { Description: 'x' },
          { applyAssignmentRules: false },
        ),
      ).toEqual({ success: false, errors: [TOO_LONG] });
    } finally {
      org.close();
    }
  });
});

describe('a connection of a test', () => {
  it('is left as it is when it has no transport', () => {
    const conn = { query: () => Promise.resolve([]) };
    expect(sayingWhoAnswered(conn, () => undefined)).toBe(conn);
  });
});

describe('a call that finds no way out', () => {
  it('names the proxy that does not answer, and none of what is in its address', async () => {
    const port = await closedPort();
    const env = { HTTPS_PROXY: `http://jane:s3cret@127.0.0.1:${port}` };
    const err = await thrownThrough(env);
    expect(err.message).toBe(
      `The proxy HTTPS_PROXY names, http://127.0.0.1:${port}, did not answer (connect ` +
        `ECONNREFUSED 127.0.0.1:${port}). Check that address, or empty HTTPS_PROXY where this ` +
        'machine needs no proxy. Then try again.',
    );
    expect(err['code']).toBe('ECONNREFUSED');
    expect(isNetworkError(err)).toBe(true);
  });

  it.each([
    ['jane.doe:s3#cret', 'a "#" ends the address there'],
    ['jane.doe:s3/cret', 'a "/" ends the address there'],
    ['jane.doe:s3?cret', 'a "?" ends the address there'],
    ['jane.doe:12#cret', 'its first figures read as a port'],
    ['CORP\\jane.doe:cret', 'a "\\" ends the address there'],
    ['jane.doe:50%cret', 'a "%" is no code, and Node reads none of the address'],
    ['jane.doe:%E9cret', 'a "%" code is of no character of UTF-8'],
  ])('calls nothing where the proxy’s address holds %s as it is: %s', async (user) => {
    const proxy = await companyProxy([refusalPage('403 Forbidden', PAGE)]);
    try {
      const err = await thrownThrough({ HTTPS_PROXY: `http://${user}@127.0.0.1:${proxy.port}` });
      expect(err.message).toBe(
        `The proxy HTTPS_PROXY names, http://127.0.0.1:${proxy.port}, was not called: the user ` +
          'or the password in its address holds a special character written as it is, and the ' +
          'address cannot be read. Write each one as its %XX code in HTTPS_PROXY: %23 for #, %2F ' +
          'for /, %3F for ?, %5C for \\, %25 for %. Then try again.',
      );
      expect(err.message).not.toMatch(/jane|doe|cret|CORP|:12\b/i);
      expect(isNetworkError(err)).toBe(true);
      expect(isAuthError(err)).toBe(false);
      expect(proxy.asked).toEqual([]);
    } finally {
      proxy.close();
    }
  });

  it('signs in to a proxy with the special characters written as their codes', async () => {
    const proxy = await companyProxy([refusalPage('403 Forbidden', PAGE)]);
    try {
      const user = encodeURIComponent('CORP\\jane:doe') + ':' + encodeURIComponent('s#/?%@:é');
      const err = await thrownThrough({ HTTPS_PROXY: `http://${user}@127.0.0.1:${proxy.port}` });
      expect(err['errorCode']).toBe('PROXY_REFUSED');
      expect(proxy.asked).toEqual([`${ORG_HOST}:443`]);
    } finally {
      proxy.close();
    }
  });

  it('says a proxy hung up without an answer', async () => {
    const proxy = await companyProxy([]);
    try {
      const err = await behind(proxy);
      expect(err.message).toContain(`127.0.0.1:${proxy.port}, hung up without an answer.`);
      expect(isNetworkError(err)).toBe(true);
    } finally {
      proxy.close();
    }
  });

  it('names the org, never its host nor what the call asked for, where a call breaks once it is out', async () => {
    const org = await orgOverTls((request) => request.socket.destroy());
    const proxy = await companyProxy([], { tunnelTo: org.port });
    const env = { HTTPS_PROXY: `http://127.0.0.1:${proxy.port}` };
    const said = async (orgName?: string): Promise<Error & { code?: unknown }> => {
      const conn = await proxiedConnection(
        { orgName, instanceUrl: `https://${ORG_HOST}`, accessToken: 'token', version: '66.0' },
        env,
      );
      return conn
        .request("/services/data/v66.0/query?q=SELECT Id FROM Contact WHERE Name = 'Jane Doe'", {
          retry: { maxRetries: 0 },
        })
        .then(
          () => new Error('the call was answered'),
          (err: unknown) => err as Error,
        );
    };
    try {
      const broken = await said('uat');
      expect(broken.message).toBe('request to uat failed, reason: socket hang up');
      expect(broken.code).toBe('ECONNRESET');
      expect(broken.stack).not.toContain(ORG_HOST);
      expect((await said()).message).toBe('request to the org failed, reason: socket hang up');
    } finally {
      proxy.close();
      org.close();
    }
  });

  it('says the org could not be reached by the name it is given', async () => {
    const port = await closedPort();
    const conn = await proxiedConnection(
      { orgName: 'uat', instanceUrl: `https://127.0.0.1:${port}`, accessToken: 'token' },
      {},
    );
    await expect(
      conn.request('/services/data', { retry: { maxRetries: 0 } }),
    ).rejects.toMatchObject({
      message: expect.stringMatching(
        /^uat could not be reached \(connect ECONNREFUSED\)\. Check the network of this machine/,
      ) as unknown,
      code: 'ECONNREFUSED',
    });
  });

  it('says the host could not be reached, less the address of the call, where the org has no name', async () => {
    const port = await closedPort();
    const err = await thrownThrough({}, `https://127.0.0.1:${port}`);
    expect(err.message).toBe(
      `127.0.0.1:${port} could not be reached (connect ECONNREFUSED 127.0.0.1:${port}). Check ` +
        'the network of this machine, then try again. Where it goes out through a proxy, ' +
        'HTTPS_PROXY names it.',
    );
  });
});
