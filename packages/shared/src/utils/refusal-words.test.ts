import { describe, expect, it } from 'vitest';
import { REFUSAL_WORDINGS, refusalWords } from './refusal-words.js';

/** What a sentence is said by, or the sentence when it is not known. */
const keysOf = (text: string): string[] => refusalWords(text)?.map(({ key }) => key) ?? [text];

describe('refusalWords', () => {
  it('knows a refusal by its sentence, with the counts and names it holds', () => {
    expect(
      refusalWords(
        'The target holds more than 2,000 records of Account under the same few values of Site: match the object on a field each record holds a value of its own in.',
      ),
    ).toEqual([
      {
        key: 'refusals.sharedKey',
        params: { number: '2,000', object: 'Account', field: 'Site' },
      },
    ]);
  });

  it('keeps what the org answered as it came, brackets and full stops with it', () => {
    expect(
      refusalWords(
        'Contact: the files of its records could not all be looked up in the source (REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded. (15000)). Run it again, or turn the files off. Nothing was written.',
      ),
    ).toEqual([
      {
        key: 'refusals.filesUnread',
        params: {
          object: 'Contact',
          why: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded. (15000)',
        },
      },
    ]);
  });

  it('tells each test a scenario left out when none is left to write', () => {
    const [said] =
      refusalWords(
        'No test of the scenario is left to write: The case case-01 the test is about was not written by the run: the test is left out; "Refunds" is on no topic of the scenario, and no topic of the agent is chosen to decline it: the test is left out',
      ) ?? [];
    expect(said).toEqual({
      key: 'refusals.noTestLeft',
      params: {
        tests: [
          { key: 'refusals.caseNotWritten', params: { text: 'case-01' } },
          { key: 'refusals.noGuardTopic', params: { text: 'Refunds' } },
        ],
      },
    });
  });

  it('knows why a classification stands unread of an org that refused nothing', () => {
    expect(keysOf('the org listed no field there')).toEqual(['refusals.noFieldListed']);
  });

  it('says one thing for what several modules word each their own way', () => {
    expect(keysOf('Forge module is not initialized')).toEqual(['refusals.notReady']);
    expect(keysOf('Plan generator not configured')).toEqual(['refusals.notReady']);
    expect(keysOf('Unknown org: 6f1e')).toEqual(['refusals.orgGone']);
    expect(keysOf('No registered org has the id "6f1e".')).toEqual(['refusals.orgGone']);
  });

  it('knows the message of a connection that failed, its code left out', () => {
    const certificate =
      'CERTIFICATE_EXPIRED: "UAT" was not reached. The certificate presented for UAT is not valid ' +
      'on the date of this machine (CERT_HAS_EXPIRED). Set the date and the time of this machine ' +
      'right. If they are, ask whoever runs the proxy or the antivirus that opens its connections ' +
      'to renew that certificate. Then try again.';
    expect(refusalWords(certificate)).toEqual([
      { key: 'runNotes.connection.session.notReached', params: { quoted: 'UAT' } },
      { key: 'errors.certificateExpired.named', params: { org: 'UAT', why: 'CERT_HAS_EXPIRED' } },
      { key: 'errors.certificateExpired.action', params: {} },
    ]);
    expect(refusalWords('INVALID_SESSION_ID: Session expired or invalid')).toBeUndefined();
  });

  it('knows nothing of what an org answers', () => {
    expect(refusalWords('No such column "Foo__c" on entity Account')).toBeUndefined();
    expect(refusalWords('')).toBeUndefined();
  });

  it('reads each of its own sentences, whatever stands in it', () => {
    /** What each name holds; of a list, one item of it. */
    const FILLED: Readonly<Record<string, string>> = {
      emailsPast: 'about 20 single emails, 5 of 15 left today',
      heldBack: '9 Contact records, whose AccountId names an Account record left out',
      open: '3 Contact record(s) it created whose source record no pair of the configuration names',
      parts: '58 of them for the checkpoint taken first',
      rewritten: 'copied and anonymized',
      room: 'Account has 4 MB left of 1024 MB',
      takes: 'about 12.5 MB of data storage',
      unwritable:
        'Contact (3 records): Account did not describe it, so what it takes could not be told',
      way: 'in History on the Sync page, delete what it created with "Sweep first" ticked',
      notAKey: 'a multi-select picklist',
      number: '3',
      until: '2026-12-01T10:00:00.000Z',
      max: '2,000',
      over: '4',
      objects: '12',
      size: '41.2',
      user: 'Ada',
      lookup: 'Contact.AccountId',
      quoted: 'Any',
      windowFrom: '2025-07-01T00:00:00Z',
      windowTo: '2025-01-01T00:00:00Z',
      chosenBy: 'roots made to before 2025-01-01T00:00:00Z',
      rootsOutside: 'Account 150',
      deployState: 'InProgress',
      _: 'Account',
      leftOut: 'The case a the test is about was not written by the run: the test is left out',
      leaves: 'Contact (2: 1 changed since the load; 1 that could not be read)',
      deactivated: 'Contract, by Status',
      found: 'Contact (3, under Account)',
      loadCall:
        'the load of 2026-12-01T09:58:00.000Z stopped during a call of 3 Contact row(s), sent at ' +
        '2026-12-01T10:00:00.000Z',
      loadProcess:
        'process 4242, its journal referenceid-mapping.json, begun at 2026-12-01T09:58:00.000Z',
      loadWay:
        'Bulk API job 750000000000001AAA has ended, but the sas could not take what it answered: ' +
        'load again',
      jobJoined:
        'Bulk API job 750000000000001AAA ended in the org: the 3 Contact record(s) it created are ' +
        'now named with the load of 2026-12-01T09:58:00.000Z',
    };
    for (const { keys, said } of REFUSAL_WORDINGS) {
      const text = said
        .replace(
          /\{\{(\w+)(\?)?(?::(\w+))?\}\}/g,
          (_, name: string, bracketed?: string, list?: string) => {
            const held = FILLED[list ?? name] ?? 'Account';
            return bracketed ? ` (${held})` : held;
          },
        )
        .replace(/\[([^|\]]*)\|[^\]]*\]/g, '$1');
      expect({ text, keys: keysOf(text) }).toEqual({ text, keys });
    }
  });
});
