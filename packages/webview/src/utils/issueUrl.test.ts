import { describe, expect, it } from 'vitest';
import {
  DISCUSSIONS_URL,
  ISSUE_FORM_FIELDS,
  MARKETPLACE_REVIEW_URL,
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
const HOSTILE = [RECORD_ID, ORG_ID, EMAIL, ALIAS, ACCOUNT, 'Northwind', 'jane', 'acme'];

const hostileFacts: RunReportFacts = {
  module: 'Seed',
  outcome: 'failed',
  orgType: ALIAS,
  code: `${EMAIL} ${RECORD_ID}`,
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

  it('names the field ids the bug form declares, and no other', () => {
    expect([...ISSUE_FORM_FIELDS].sort()).toEqual(
      [
        'actual',
        'module',
        'orgtype',
        'os',
        'sfcli',
        'template',
        'title',
        'version',
        'vscode',
      ].sort(),
    );
  });

  it('lets no record Id, e-mail, alias or account name of a hostile run into the URL', () => {
    const url = issueUrlOf(hostileFacts, hostileHost, `1.89.0 ${EMAIL}`);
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

  it('takes the code the extension sent when it reads as a status code, and not a code read in free text', () => {
    const sent = queryOf(
      issueUrlOf({ module: 'Forge', outcome: 'refused', code: 'FORGE_TARGET_IS_PRODUCTION' }, {}),
    );
    expect(sent.title).toBe('[Bug]: Forge run refused (FORGE_TARGET_IS_PRODUCTION)');
    expect(sent.actual).toContain('Error code: FORGE_TARGET_IS_PRODUCTION');
    // An alias written in capitals reads as a code; read in the org's words, it is not one.
    const read = queryOf(
      issueUrlOf({ module: 'Seed', outcome: 'failed', codesRead: ['ACME_UAT_FULL'] }, {}),
    );
    expect(read.title).toBe('[Bug]: Seed run failed');
    expect(
      readableOf(
        issueUrlOf({ module: 'Seed', outcome: 'failed', codesRead: ['ACME_UAT_FULL'] }, {}),
      ),
    ).not.toContain('ACME');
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
