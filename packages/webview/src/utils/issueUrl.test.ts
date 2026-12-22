import { describe, expect, it } from 'vitest';
import {
  DISCUSSIONS_URL,
  ISSUE_FORM_FIELDS,
  MARKETPLACE_REVIEW_URL,
  connectionIssueUrlOf,
  isConnectionFailure,
  issueUrlOf,
  reportedObjectsOf,
  type RunReportFacts,
} from './issueUrl';

/** The query of a URL as a plain object; every key once. */
function queryOf(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams.entries());
}

/** Everything a person could read in the URL, its query decoded. */
function readableOf(url: string): string {
  return decodeURIComponent(url.replace(/\+/g, ' '));
}

/*
 * What a hostile run puts in front of the builder: an org whose error quotes a
 * record Id, an e-mail address, an org alias and an account's name, in every
 * field that could carry text. The Ids are of the documentation's `xx` pod.
 */
const RECORD_ID = '001xx000003DGb2AAG';
const ORG_ID = '00Dxx0000001gPF';
const EMAIL = 'jane.doe@example.com';
const ALIAS = 'acme-uat';
const ACCOUNT = 'Northwind Holdings';
const HOSTILE = [RECORD_ID, ORG_ID, EMAIL, ALIAS, ACCOUNT, 'Northwind', 'jane', 'acme', 'ACME'];

const hostileFacts: RunReportFacts = {
  module: 'Seed',
  outcome: 'failed',
  orgType: ALIAS,
  code: 'ACME_UAT_FULL',
  codesRead: [ALIAS, ACCOUNT, 'REQUIRED_FIELD_MISSING'],
  objects: [
    {
      objectApiName: 'Account',
      written: 3,
      failed: 2,
      codesRead: [`DUPLICATE_VALUE`, `${ACCOUNT}: ${RECORD_ID}`],
    },
    { objectApiName: 'Northwind_Policy__c', written: 0, failed: 5 },
    { objectApiName: `${EMAIL}`, written: 1, failed: 0 },
    { objectApiName: 'acme__Claim__c', written: 0, failed: 1 },
  ],
};

const hostileHost = {
  vscode: `1.106.0 ${EMAIL}`,
  os: ALIAS,
  sfcli: `@salesforce/cli/2.159.7 ${ORG_ID}`,
};

describe('issueUrlOf', () => {
  it('opens the bug form of the repository and fills only the fields of its list', () => {
    const url = issueUrlOf(
      {
        module: 'Seed',
        outcome: 'partial',
        orgType: 'Sandbox',
        objects: [{ objectApiName: 'Contact', written: 98, failed: 2 }],
      },
      {
        vscode: '1.106.0',
        os: 'Linux',
        sfcli: '@salesforce/cli/2.159.7 linux-x64 node-v24.22.3',
      },
      '1.89.0',
    );
    expect(url.startsWith('https://github.com/StephaneBerthoz/sandforge/issues/new?')).toBe(true);
    const query = queryOf(url);
    expect(Object.keys(query).every((key) => ISSUE_FORM_FIELDS.includes(key))).toBe(true);
    expect(query).toMatchObject({
      template: 'bug_report.yml',
      version: '1.89.0',
      vscode: '1.106.0',
      os: 'Linux',
      sfcli: '@salesforce/cli/2.159.7 linux-x64 node-v24.22.3',
      module: 'Seed',
      orgtype: 'Sandbox',
    });
    expect(query.title).toBe('[Bug]: Seed run partly failed');
    expect(query.actual).toContain('- Contact: written 98, failed 2');
  });

  it('fills the CLI line sf prints under WSL, whose platform is wsl', () => {
    // As `sf --version` printed it on a machine of the project, in WSL 2.
    const line = '@salesforce/cli/2.159.7 wsl-x64 node-v24.23.0';
    const query = queryOf(issueUrlOf({ module: 'Seed', outcome: 'failed' }, { sfcli: line }));
    expect(query.sfcli).toBe(line);
  });

  it('lists the form, its title and the eight fields it fills, and no other parameter', () => {
    // That each is a field of the bug form, and each list option one of its
    // options, is read from the form itself by docs/report-this-run-claims.test.mjs.
    expect([...ISSUE_FORM_FIELDS].sort()).toEqual(
      [
        'actual',
        'module',
        'orgtype',
        'os',
        'sfcli',
        'steps',
        'template',
        'title',
        'version',
        'vscode',
      ].sort(),
    );
  });

  it('lets no record Id, e-mail, alias or account name of a hostile run into the URL', () => {
    // The code sent by the host: an alias in capitals, then an e-mail and an Id.
    for (const code of [hostileFacts.code, `${EMAIL} ${RECORD_ID}`]) {
      const url = issueUrlOf({ ...hostileFacts, code }, hostileHost, `1.89.0 ${EMAIL}`);
      const readable = readableOf(url);
      for (const word of HOSTILE) expect(readable).not.toContain(word);
      for (const word of HOSTILE) expect(url).not.toContain(encodeURIComponent(word));
      const query = queryOf(url);
      expect(Object.keys(query).every((key) => ISSUE_FORM_FIELDS.includes(key))).toBe(true);
      // What is not of its shape is left for the person to fill, not cut down to fit.
      expect(query.version).toBeUndefined();
      expect(query.vscode).toBeUndefined();
      expect(query.os).toBeUndefined();
      expect(query.sfcli).toBeUndefined();
      expect(query.orgtype).toBeUndefined();
    }
  });

  it('keeps of a hostile run its counts, its standard objects and the codes the catalogue explains', () => {
    const query = queryOf(issueUrlOf(hostileFacts, hostileHost, '1.89.0'));
    expect(query.title).toBe('[Bug]: Seed run failed (REQUIRED_FIELD_MISSING)');
    expect(query.actual).toContain('- Account: written 3, failed 2 (DUPLICATE_VALUE)');
    // Any other object is counted by its place in the run, and the kind its suffix says.
    expect(query.actual).toContain('- Object 2 (custom, __c): written 0, failed 5');
    expect(query.actual).toContain('- Object 3: written 1, failed 0');
    expect(query.actual).toContain('- Object 4 (custom, __c): written 0, failed 1');
  });

  it('takes the code the extension sent when the catalogue of SandForge codes holds it', () => {
    const sent = queryOf(
      issueUrlOf({ module: 'Seed', outcome: 'refused', code: 'CHECKPOINT_REFUSED' }, {}),
    );
    expect(sent.title).toBe('[Bug]: Seed run refused (CHECKPOINT_REFUSED)');
    expect(sent.actual).toContain('Error code: CHECKPOINT_REFUSED');
  });

  it('titles the form of a run that worked and did not do what the person expected', () => {
    const sent = queryOf(issueUrlOf({ module: 'Forge', outcome: 'unexpected' }, {}));
    expect(sent.title).toBe('[Bug]: Forge run did not do what was expected');
    expect(sent.actual).toContain('Forge run did not do what was expected.');
  });

  it('leaves out an alias in capitals, sent as the code or read in the org’s words', () => {
    // A handler sends the head of the org's words as its code: an alias
    // written in capitals has the shape of a status code.
    for (const facts of [
      { module: 'Seed', outcome: 'failed', code: 'ACME_UAT_FULL' },
      { module: 'Seed', outcome: 'failed', codesRead: ['ACME_UAT_FULL'] },
    ] as const) {
      const url = issueUrlOf(facts, {});
      expect(queryOf(url).title).toBe('[Bug]: Seed run failed');
      expect(readableOf(url)).not.toContain('ACME');
    }
  });

  it('says in the form what it left out, so the person knows what to add', () => {
    const { actual } = queryOf(issueUrlOf({ module: 'Seed', outcome: 'failed' }, {}));
    expect(actual).toContain('No value, record id, org alias, username or custom object name');
  });

  it('counts the objects past the first fifteen in one line', () => {
    const objects = Array.from({ length: 18 }, (_, n) => ({
      objectApiName: `Object${String.fromCharCode(65 + n)}`,
      written: n,
      failed: 1,
    }));
    const { actual } = queryOf(issueUrlOf({ module: 'Seed', outcome: 'partial', objects }, {}));
    expect(actual).toContain('- ObjectO: written 14, failed 1');
    expect(actual).not.toContain('ObjectP');
    expect(actual).toContain('- objects not listed: 3');
  });

  it('counts a count that is not a whole number of records as none', () => {
    const { actual } = queryOf(
      issueUrlOf(
        {
          module: 'Seed',
          outcome: 'failed',
          objects: [{ objectApiName: 'Lead', written: Number.NaN, failed: -4 }],
        },
        {},
      ),
    );
    expect(actual).toContain('- Lead: written 0, failed 0');
  });

  it('takes a module only among the options of the form', () => {
    const query = queryOf(
      issueUrlOf({ module: 'Northwind' as RunReportFacts['module'], outcome: 'failed' }, {}),
    );
    expect(query.module).toBeUndefined();
    expect(query.title).toBe('[Bug]: run failed');
  });
});

describe('reportedObjectsOf', () => {
  it('reads each object of a seed run as its counts and the catalogued codes of its errors', () => {
    expect(
      reportedObjectsOf([
        {
          objectApiName: 'Contact',
          recordsCreated: 4,
          recordsFailed: 2,
          errors: [
            `REQUIRED_FIELD_MISSING: Required fields are missing: [LastName] on ${RECORD_ID}`,
            `${ALIAS.toUpperCase().replace('-', '_')}: ${EMAIL} refused`,
          ],
        },
      ]),
    ).toEqual([
      {
        objectApiName: 'Contact',
        written: 4,
        failed: 2,
        codesRead: ['REQUIRED_FIELD_MISSING'],
      },
    ]);
  });
});

describe('the review links', () => {
  it('point at the repository discussions and the extension page of the Marketplace', () => {
    expect(DISCUSSIONS_URL).toBe('https://github.com/StephaneBerthoz/sandforge/discussions');
    expect(MARKETPLACE_REVIEW_URL).toBe(
      'https://marketplace.visualstudio.com/items?itemName=StephaneBerthoz.sandforge&ssr=false#review-details',
    );
  });
});

/*
 * A connection that failed: only the closed codes, a count and yes or no. The
 * hostile facts are what the page and the host could be made to hand over.
 */
describe('connectionIssueUrlOf', () => {
  it('asks the three questions, the button filled in, and says the facts by a count and a yes or no', () => {
    const query = queryOf(
      connectionIssueUrlOf(
        { method: 'oauth_web', code: 'OAUTH_WEB_FAILED', noOutput: true, timeLimit: false },
        { vscode: '1.106.0', os: 'Windows', sfInstalls: 2, proxy: true },
        '1.91.0',
      ),
    );
    expect(Object.keys(query).every((key) => ISSUE_FORM_FIELDS.includes(key))).toBe(true);
    expect(query).toMatchObject({
      template: 'bug_report.yml',
      title: '[Bug]: connection failed (OAUTH_WEB_FAILED)',
      version: '1.91.0',
      vscode: '1.106.0',
      os: 'Windows',
      module: 'Orgs / connection',
    });
    const steps = query.steps.split('\n');
    expect(steps).toHaveLength(3);
    expect(steps[0]).toBe('1. Which button did you click? Log in with your browser');
    expect(steps[1]).toContain('terminal of this same window');
    expect(steps[1]).toContain('"sf org list"');
    expect(steps[2]).toContain('proxy');
    expect(query.actual).toContain('Folders of the PATH that hold sf: 2');
    expect(query.actual).toContain('The CLI printed nothing: yes');
    expect(query.actual).toContain('A time limit was reached: no');
    expect(query.actual).toContain('A proxy variable is set: yes');
  });

  it('names each code a connection fails with, which the catalogue does not hold', () => {
    for (const code of [
      'SFDX_IMPORT_FAILED',
      'OAUTH_WEB_FAILED',
      'OAUTH_DEVICE_FAILED',
      'JWT_LOGIN_FAILED',
      'AUTH_FAILED',
      'SF_CLI_NOT_FOUND',
      'SF_CLI_TIMED_OUT',
      'REQUEST_TIMED_OUT',
    ]) {
      expect(queryOf(connectionIssueUrlOf({ code }, {})).actual).toContain(`Error code: ${code}`);
      expect(isConnectionFailure(code)).toBe(true);
    }
    // A login URL typed wrong is refused with how to type it: nothing to report.
    expect(isConnectionFailure('INVALID_LOGIN_URL')).toBe(false);
  });

  it('lets no alias, username, path or Id into the address, whatever it is handed', () => {
    const path = 'C:\\Users\\jane\\AppData\\sf.cmd';
    const url = connectionIssueUrlOf(
      { code: 'ACME_UAT_FULL', codesRead: [ALIAS, ACCOUNT], method: path as never },
      {
        ...hostileHost,
        sfInstalls: path as unknown as number,
        proxy: 'http://jane@proxy' as unknown as boolean,
      },
      `1.91.0 ${EMAIL}`,
    );
    const readable = readableOf(url);
    for (const word of [...HOSTILE, 'Users', 'proxy:', 'http://jane']) {
      expect(readable).not.toContain(word);
    }
    expect(queryOf(url).title).toBe('[Bug]: connection failed');
    expect(queryOf(url).steps.split('\n')[0]).toBe('1. Which button did you click?');
  });

  it('leaves what was not read said as not read', () => {
    const query = queryOf(connectionIssueUrlOf({ code: 'SFDX_IMPORT_FAILED' }, {}));
    expect(query.actual).toContain('Folders of the PATH that hold sf: not read');
    expect(query.actual).toContain('A proxy variable is set: not read');
  });
});
