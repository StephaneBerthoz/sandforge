import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { runInNewContext } from 'node:vm';

import { afterEach, describe, expect, it } from 'vitest';

import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { recordErrorText } from '../src/core/common/existingRecordMatch.js';
import { describeError } from '../src/core/removal/deleteRecords.js';
import { answerRead } from './mcpAnswerDigest.js';
import { keepAnswer } from './mcpRuns.js';
import { HANDSHAKE_VERSIONS, INSTRUCTIONS, serve, type CommandRunner } from './sandforge-mcp.js';
import { refusalLines } from './seedRunLines.js';
import {
  EMAIL_LEFT_OUT,
  MESSAGE_LEFT_OUT,
  PHONE_LEFT_OUT,
  VALUE_LEFT_OUT,
  withoutRecordValues,
} from './withoutRecordValues.js';

/*
 * What the MCP server leaves out of an answer before the agent's model reads
 * it: the values an org's words quote, the text its admins or its code wrote,
 * and the email addresses and phone numbers left anywhere. Each word Quokka below
 * stands for a value of a record; none may reach an answer.
 */

const NONE: ReadonlySet<string> = new Set();
const without = (text: string, kept: ReadonlySet<string> = NONE) =>
  withoutRecordValues(text, kept).text;

describe('withoutRecordValues: the values a message of the org quotes', () => {
  it('leaves out the value the platform quotes, keeping its code, its field and the length it may have', () => {
    const reasons = [
      'STRING_TOO_LONG: Account Name: data value too large: Quokka_1 (max length=80) [Name]',
      'INVALID_EMAIL_ADDRESS: Email: invalid email address: Quokka_2 [Email]',
      'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: Industry: bad value for restricted picklist field: Quokka_3 [Industry]',
      'INVALID_TYPE_ON_FIELD_IN_RECORD: Amount: value not of required type: Quokka_4 [Amount]',
      'MALFORMED_ID: Account ID: id value of incorrect type: Quokka_5 [AccountId]',
      'INVALID_FIELD: invalid date: Quokka_6 [CloseDate]',
    ].join('; ');

    const read = withoutRecordValues(reasons, NONE);

    expect(read.text).not.toMatch(/Quokka/);
    expect(read.left).toBe(6);
    expect(read.text).toBe(
      [
        `STRING_TOO_LONG: Account Name: data value too large: ${VALUE_LEFT_OUT} (max length=80) [Name]`,
        `INVALID_EMAIL_ADDRESS: Email: invalid email address: ${VALUE_LEFT_OUT} [Email]`,
        `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: Industry: bad value for restricted picklist field: ${VALUE_LEFT_OUT} [Industry]`,
        `INVALID_TYPE_ON_FIELD_IN_RECORD: Amount: value not of required type: ${VALUE_LEFT_OUT} [Amount]`,
        `MALFORMED_ID: Account ID: id value of incorrect type: ${VALUE_LEFT_OUT} [AccountId]`,
        `INVALID_FIELD: invalid date: ${VALUE_LEFT_OUT} [CloseDate]`,
      ].join('; '),
    );
  });

  it("leaves out the words an org's admins or its code wrote, the trigger's name and event kept", () => {
    const text =
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone of Quokka_7 must be written as the rule says [Phone]; ' +
      'INVALID_EMAIL_ADDRESS: Email: invalid email address [Email]\n' +
      '  CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: AccountTrigger: execution of BeforeInsert caused by: Quokka_8';

    expect(without(text)).toBe(
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT} [Phone]; ` +
        'INVALID_EMAIL_ADDRESS: Email: invalid email address [Email]\n' +
        `  CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: AccountTrigger: execution of BeforeInsert ${MESSAGE_LEFT_OUT}`,
    );
  });

  it('leaves out what a trigger was caused by on the lines the REST API gives it, its own line kept', () => {
    const reason =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: AccountTrigger: execution of AfterInsert\n\n' +
      'caused by: System.DmlException: Quokka Smith is blocked\n\n' +
      'Trigger.AccountTrigger: line 5, column 1';
    const out =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: AccountTrigger: execution of AfterInsert\n\n' +
      `${MESSAGE_LEFT_OUT}\n\nTrigger.AccountTrigger: line 5, column 1`;

    expect(withoutRecordValues(reason, NONE)).toEqual({ text: out, left: 1 });
    expect(withoutRecordValues(out, NONE)).toEqual({ text: out, left: 0 });
    expect(without(JSON.stringify([reason]))).toBe(JSON.stringify([out]));
  });

  describe('a message its org wrote on several lines', () => {
    const message = 'This customer is blocked.\r\nCall first:\n\nMrs Quokka Smith, 3rd floor';

    it('is left out to its last line in a string of JSON, its fields and the next reason kept', () => {
      const reasons = [
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${message}`,
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${message} [Phone, Email]`,
        `FIELD_CUSTOM_VALIDATION_EXCEPTION:${message}:Phone Email --`,
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${message} [Phone]; INVALID_EMAIL_ADDRESS: Email: ` +
          'invalid email address: Quokka 1\nQuokka 2 [Email]; REQUIRED_FIELD_MISSING: Name (and 2 more)',
        `Insert failed. First exception on row 0; first error: FIELD_CUSTOM_VALIDATION_EXCEPTION, ${message}: [Name]`,
      ];
      const out = [
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT}`,
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT} [Phone, Email]`,
        `FIELD_CUSTOM_VALIDATION_EXCEPTION:${MESSAGE_LEFT_OUT}:Phone Email --`,
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT} [Phone]; INVALID_EMAIL_ADDRESS: Email: ` +
          `invalid email address: ${VALUE_LEFT_OUT} [Email]; REQUIRED_FIELD_MISSING: Name (and 2 more)`,
        `Insert failed. First exception on row 0; first error: FIELD_CUSTOM_VALIDATION_EXCEPTION, ${MESSAGE_LEFT_OUT}: [Name]`,
      ];

      expect(JSON.parse(without(JSON.stringify({ reasons, refused: 5 })))).toEqual({
        reasons: out,
        refused: 5,
      });
      // Read again, there is nothing more to leave out.
      expect(withoutRecordValues(JSON.stringify(out), NONE)).toEqual({
        text: JSON.stringify(out),
        left: 0,
      });
    });

    it('is left out with the line of JSON it holds, in a string that starts by other lines', () => {
      const said =
        'Contact: 1 refused\n{"created":2}\n  FIELD_CUSTOM_VALIDATION_EXCEPTION: Refused:\n' +
        '{"customer":"Quokka Smith"}\nQuokka';

      expect(JSON.parse(without(JSON.stringify({ said })))).toEqual({
        said:
          'Contact: 1 refused\n{"created":2}\n' +
          `  FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT}`,
      });
    });

    it('is on one line of what a run says, so left out of it whole: over REST, by a job, of a delete', () => {
      const refusal = {
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        message,
        fields: ['Phone'],
      };
      const thrown = Object.assign(new Error(message), {
        name: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        errorCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      });
      const said = [
        ...refusalLines([recordErrorText([refusal, refusal])]),
        describeError(refusal),
        extractErrorMessage(thrown),
      ].join('\n');

      expect(said).toContain('Mrs Quokka Smith');
      expect(without(said).split('\n')).toEqual([
        '1 × FIELD_CUSTOM_VALIDATION_EXCEPTION (Phone)',
        `  FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT} [Phone]; ` +
          `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT} [Phone]`,
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT}`,
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT}`,
      ]);
    });
  });

  it('leaves out what follows a word in brackets, which is of the message, not a field it names', () => {
    const reasons = [
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Client [Smith] is blocked, call Quokka_1',
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Client [Smith], see Quokka_2 [Phone]',
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Client [Smith]; NOTE: Quokka_3 [Phone]',
      'INVALID_EMAIL_ADDRESS: Email: invalid email address: Quokka_4 [Smith] Quokka_5 [Email]',
    ];
    const out = [
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT}`,
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT} [Phone]`,
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT} [Phone]`,
      `INVALID_EMAIL_ADDRESS: Email: invalid email address: ${VALUE_LEFT_OUT} [Email]`,
    ];

    expect(without(reasons.join('\n'))).toBe(out.join('\n'));
    expect(JSON.parse(without(JSON.stringify(reasons)))).toEqual(out);
  });

  it('leaves out what a trigger refused a delete for, and keeps the line of its code it threw at', () => {
    const lines =
      'DELETE_FAILED: AccountGuard: execution of BeforeDelete\n\ncaused by: System.DmlException: ' +
      'Quokka Smith\nstill owes [Name]\n\nClass.Guard.check: line 12, column 1\n' +
      'Trigger.AccountGuard: line 5, column 1';
    const [code, message] = ['DELETE_FAILED', lines.slice('DELETE_FAILED: '.length)];

    expect(JSON.parse(without(JSON.stringify([lines])))).toEqual([
      `DELETE_FAILED: AccountGuard: execution of BeforeDelete\n\n${MESSAGE_LEFT_OUT} [Name]\n\n` +
        'Class.Guard.check: line 12, column 1\nTrigger.AccountGuard: line 5, column 1',
    ]);
    expect(without(describeError({ statusCode: code, message }))).toBe(
      `DELETE_FAILED: AccountGuard: execution of BeforeDelete ${MESSAGE_LEFT_OUT} [Name] ` +
        'Class.Guard.check: line 12, column 1 Trigger.AccountGuard: line 5, column 1',
    );
  });

  it("leaves out the same words in a Bulk API job's form and an Apex DmlException's, the fields kept", () => {
    const text = [
      'FIELD_CUSTOM_VALIDATION_EXCEPTION:Customer Quokka_E is blocked:Name --',
      'FIELD_CUSTOM_VALIDATION_EXCEPTION:Customer Quokka_F is blocked:--',
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:AccountTrigger: execution of BeforeInsert caused by: ' +
        'System.Exception: Quokka_G:--',
      'INVALID_EMAIL_ADDRESS:Email: invalid email address: Quokka_H:Email --',
      'Insert failed. First exception on row 0; first error: FIELD_CUSTOM_VALIDATION_EXCEPTION, ' +
        'Customer Quokka_I is blocked: [Name]',
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: AccountTrigger: execution of AfterInsert caused by: ' +
        'System.DmlException: Insert failed. First exception on row 0; first error: ' +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION, Quokka_J is blocked: [Name]',
      '  qa@example.com: refused profile Standard: FIELD_CUSTOM_VALIDATION_EXCEPTION Quokka_K may not',
    ].join('\n');

    const read = withoutRecordValues(text, new Set(['qa@example.com']));

    expect(read.text).not.toMatch(/Quokka/);
    expect(read.text).toBe(
      [
        `FIELD_CUSTOM_VALIDATION_EXCEPTION:${MESSAGE_LEFT_OUT}:Name --`,
        `FIELD_CUSTOM_VALIDATION_EXCEPTION:${MESSAGE_LEFT_OUT}:--`,
        `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:AccountTrigger: execution of BeforeInsert ${MESSAGE_LEFT_OUT}:--`,
        `INVALID_EMAIL_ADDRESS:Email: invalid email address: ${VALUE_LEFT_OUT}:Email --`,
        'Insert failed. First exception on row 0; first error: FIELD_CUSTOM_VALIDATION_EXCEPTION, ' +
          `${MESSAGE_LEFT_OUT}: [Name]`,
        `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: AccountTrigger: execution of AfterInsert ${MESSAGE_LEFT_OUT}: [Name]`,
        `  qa@example.com: refused profile Standard: FIELD_CUSTOM_VALIDATION_EXCEPTION ${MESSAGE_LEFT_OUT}`,
      ].join('\n'),
    );
    // One for each message: the trigger's cause is left out whole, the error it wraps with it.
    expect(read.left).toBe(7);
  });

  it("keeps a group's head line, its code and its fields, as a seed's summary prints it", () => {
    const lines = refusalLines([
      'FIELD_CUSTOM_VALIDATION_EXCEPTION:Customer Quokka_L is blocked:Name --',
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:AccountTrigger: execution of BeforeInsert caused by: ' +
        'System.Exception: Quokka_M:--',
    ]);

    expect(without(lines.join('\n')).split('\n')).toEqual([
      '1 × FIELD_CUSTOM_VALIDATION_EXCEPTION (Name)',
      `  FIELD_CUSTOM_VALIDATION_EXCEPTION:${MESSAGE_LEFT_OUT}:Name --`,
      '1 × CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
      `  CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:AccountTrigger: execution of BeforeInsert ${MESSAGE_LEFT_OUT}:--`,
    ]);
  });

  it('leaves out every email address and phone number but an address the call gave', () => {
    const text =
      'Owner jane.qa@acme.com (Jane Tester), mobile +33 6 12 34 56 78, office (415) 555-0134; ' +
      'org ci+dev@example.com';

    expect(without(text, new Set(['ci+dev@example.com']))).toBe(
      `Owner ${EMAIL_LEFT_OUT} (Jane Tester), mobile ${PHONE_LEFT_OUT}, office ${PHONE_LEFT_OUT}; ` +
        'org ci+dev@example.com',
    );
  });

  it('leaves out a phone number typed in other digits than 0 to 9, but one the call gave', () => {
    const text = 'Refused: هاتف ٠٥٠ ١٢٣ ٤٥٦٧ or 0612345678; ٣ contacts, 2026-12-22';

    expect(without(text)).toBe(
      `Refused: هاتف ${PHONE_LEFT_OUT} or ${PHONE_LEFT_OUT}; ٣ contacts, 2026-12-22`,
    );
    expect(without(text, new Set(['0501234567']))).toBe(
      `Refused: هاتف ٠٥٠ ١٢٣ ٤٥٦٧ or ${PHONE_LEFT_OUT}; ٣ contacts, 2026-12-22`,
    );
  });

  it('keeps record Ids, dates, times, counts, sizes, aliases and journals as they are', () => {
    const text = [
      'refused 3 of 1,234 record(s) of Account (001000000000001, 001000000000001AAA, 003Dn00000AbCdE)',
      'started 2026-12-22T23:27:00.000Z, took 0.25 s, 16 000 bytes, 1024 MB, version 1.91.0',
      'journal em-20261222-232700-abcd, handle mr-20261222-232700-abcd, org DEV_SB.2',
    ].join('\n');

    expect(withoutRecordValues(text, NONE)).toEqual({ text, left: 0 });
  });

  it('leaves out a value that holds quotes whole, in a text and in JSON, the JSON still read', () => {
    const reasons = [
      'INVALID_EMAIL_ADDRESS: Email: invalid email address: Quokka_S "Quokka_T" Quokka_U [Email]',
      'STRING_TOO_LONG: Name: data value too large: "Quokka_V", Quokka_W (max length=80) [Name]',
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Say "Quokka_X" twice [Name]',
    ];
    const out = [
      `INVALID_EMAIL_ADDRESS: Email: invalid email address: ${VALUE_LEFT_OUT} [Email]`,
      `STRING_TOO_LONG: Name: data value too large: ${VALUE_LEFT_OUT} (max length=80) [Name]`,
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT} [Name]`,
    ];

    expect(without(reasons.join('\n'))).toBe(out.join('\n'));
    for (const indent of [undefined, 2]) {
      const json = JSON.stringify({ reasons, refused: 3 }, null, indent);
      expect(JSON.parse(without(json))).toEqual({ reasons: out, refused: 3 });
      // As a line of a JSON answer holds it, its quotes escaped once more.
      const nested = JSON.stringify({ text: json, more: 1 });
      expect(without(nested)).not.toMatch(/Quokka/);
      expect(JSON.parse(without(nested))).toHaveProperty('more', 1);
    }
  });

  it('leaves out whole a value that holds JSON, as a field that keeps a payload does', () => {
    const payload = '{"event":"order","lines":[1, 2],"customer":"Quokka Smith","iban":"Quokka-42"}';
    const reasons = [
      `STRING_TOO_LONG: Notes: data value too large: ${payload} (max length=60) [Notes__c]`,
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Payload {"customer":"Quokka Smith"} is refused [Payload__c]',
      `INVALID_TYPE_ON_FIELD_IN_RECORD: Total: value not of required type: ${payload} [Total__c]`,
      `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: OrderTrigger: execution of BeforeInsert caused by: ${payload}`,
    ];
    const out = [
      `STRING_TOO_LONG: Notes: data value too large: ${VALUE_LEFT_OUT} (max length=60) [Notes__c]`,
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${MESSAGE_LEFT_OUT} [Payload__c]`,
      `INVALID_TYPE_ON_FIELD_IN_RECORD: Total: value not of required type: ${VALUE_LEFT_OUT} [Total__c]`,
      `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: OrderTrigger: execution of BeforeInsert ${MESSAGE_LEFT_OUT}`,
    ];

    // In a text, as a string of its own, and in JSON: whole, or on a line between others.
    expect(without(reasons.join('\n'))).toBe(out.join('\n'));
    expect(reasons.map((reason) => without(reason))).toEqual(out);
    expect(JSON.parse(without(JSON.stringify({ reasons }, null, 2)))).toEqual({ reasons: out });
    const [before, json, after] = without(
      `Order: 4 refused\n${JSON.stringify({ reasons, refused: 4 })}\n  ${reasons[1]}`,
    ).split('\n');
    expect(before).toBe('Order: 4 refused');
    expect(JSON.parse(json ?? '')).toEqual({ reasons: out, refused: 4 });
    expect(after).toBe(`  ${out[1]}`);
  });

  it('leaves out every line of a value too long, a line of JSON among them, and nothing after it', () => {
    const value = 'Quokka 1\n{"customer":"Quokka Smith"}\r\n\nQuokka 2';
    const text = [
      `  STRING_TOO_LONG: Notes: data value too large: ${value} (max length=60) [Notes__c]`,
      'Contact: 3 created',
      `  STRING_TOO_LONG: Name: data value too large: ${value} (max length=80) [Name]`,
      'journal em-20261222-232700-abcd',
    ].join('\n');

    expect(withoutRecordValues(text, NONE)).toEqual({
      text: [
        `  STRING_TOO_LONG: Notes: data value too large: ${VALUE_LEFT_OUT} (max length=60) [Notes__c]`,
        'Contact: 3 created',
        `  STRING_TOO_LONG: Name: data value too large: ${VALUE_LEFT_OUT} (max length=80) [Name]`,
        'journal em-20261222-232700-abcd',
      ].join('\n'),
      left: 2,
    });
    const json = JSON.stringify({ text });
    expect(without(json)).toBe(JSON.stringify({ text: without(text) }));
  });

  it('leaves out a value too long whose end was cut, up to the cut or to the end of the text', () => {
    const cut = 'STRING_TOO_LONG: Notes: data value too large: Quokka 1\n"Quokka 2": "Quokka';
    const out = `STRING_TOO_LONG: Notes: data value too large: ${VALUE_LEFT_OUT}`;

    expect(withoutRecordValues(cut, NONE)).toEqual({ text: out, left: 1 });
    // As an answer cut to fit marks a line too long, and lines left out.
    for (const mark of [
      ' […48210 characters left out]\nContact: 3 created',
      '\n[… 12 lines left out: answer_read with path "lines", offset 40 and limit 12 gives them]\nend',
    ]) {
      expect(without(`${cut}${mark}`)).toBe(`${out}${mark}`);
    }
    // The next reason is read as its own.
    expect(without(`${cut}; INVALID_FIELD: invalid date: Quokka_Z [CloseDate]`)).toBe(
      `${out}; INVALID_FIELD: invalid date: ${VALUE_LEFT_OUT} [CloseDate]`,
    );
    const next = 'STRING_TOO_LONG: Name: data value too large: Quokka 3 (max length=80) [Name]';
    expect(without(`${cut}; ${next}`)).toBe(
      `${out}; STRING_TOO_LONG: Name: data value too large: ${VALUE_LEFT_OUT} (max length=80) [Name]`,
    );
    expect(without(without(`${cut}; ${next}`))).toBe(without(`${cut}; ${next}`));
  });

  it('reads a value of backslashes or of escaped quotes at once, its end on another line', () => {
    // Read by the server's one thread, a value that takes minutes answers no other call: a
    // reading past two seconds is stopped, and fails here.
    const read = (value: string): string =>
      runInNewContext('read()', { read: () => without(value) }, { timeout: 2_000 }) as string;

    for (const value of [
      '\\'.repeat(701),
      'Quokka_Y said \\"yes\\" '.repeat(500),
      '\\\\\\"'.repeat(500),
    ]) {
      const reason = `STRING_TOO_LONG: Name: data value too large: ${value}`;
      expect(read(`${reason} (max length=80) [Name]`)).toBe(
        `STRING_TOO_LONG: Name: data value too large: ${VALUE_LEFT_OUT} (max length=80) [Name]`,
      );
      expect(read(`${reason}\nplease call me back`)).toBe(
        `STRING_TOO_LONG: Name: data value too large: ${VALUE_LEFT_OUT}`,
      );
      expect(read(`INVALID_FIELD: invalid date: ${value}\n(max length=80)`)).toBe(
        `INVALID_FIELD: invalid date: ${VALUE_LEFT_OUT}\n(max length=80)`,
      );
    }
  });

  it('takes no number of a record, no decimal, no count and no date with its hour for a phone number', () => {
    const text = [
      'Case 00001027, Contract 00000100, Case 01234567, Order 0000012345',
      "SELECT Id FROM Case WHERE CaseNumber IN ('00001027','00001028')",
      'share 0.33333333, written 0/12345678, Account 0 1200 0 3400',
      'closed 01/12/2026 10:30, 31.12.2026 09 h',
    ].join('\n');

    expect(withoutRecordValues(text, NONE)).toEqual({ text, left: 0 });
    expect(without('0612345678, 0033612345678, 02.12345678, 0 800 123 456, 08-12 34 56 78')).toBe(
      Array.from({ length: 5 }, () => PHONE_LEFT_OUT).join(', '),
    );
  });

  it('reads a text it left values out of as it is: nothing more to leave out', () => {
    const once = without('Email: invalid email address: Quokka_9 [Email], jane@acme.com');
    expect(withoutRecordValues(once, NONE)).toEqual({ text: once, left: 0 });
  });
});

describe('sandforge-mcp: no value of a record in an answer', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A seed whose dry run met each message the org quotes a value in, on its lines and in its JSON. */
  const refusingSeed: CommandRunner = () =>
    Promise.resolve({
      code: 3,
      stderr:
        'Contact: 2 refused\n' +
        '  INVALID_EMAIL_ADDRESS: Email: invalid email address: Quokka_A@acme.com [Email]\n' +
        '  FIELD_CUSTOM_VALIDATION_EXCEPTION: Call Quokka_B on +33 6 12 34 56 78 first [Phone]\n',
      stdout: JSON.stringify({
        tool: 'sandforge-seed',
        target: 'ci+dev@example.com',
        objects: [
          {
            objectApiName: 'Contact',
            refused: 2,
            reasons: [
              'STRING_TOO_LONG: Last Name: data value too large: Quokka_C (max length=80) [LastName]',
            ],
            errors: [
              {
                statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                message: 'Quokka_D is not allowed',
                fields: ['Phone'],
              },
            ],
          },
        ],
      }),
    });

  /** The server, called `requests` in order after the handshake: what each answered. */
  async function answered(
    runCommand: CommandRunner,
    requests: (
      previous: Array<Record<string, unknown>>,
    ) => Array<Record<string, unknown> | undefined>,
    holdMs = 10_000,
  ) {
    const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-values-'));
    dirs.push(journalDir);
    const input = new PassThrough();
    const results: Array<Record<string, unknown>> = [];
    const waiting = new Map<number, () => void>();
    const serving = serve({
      input,
      send: (line) => {
        const message = JSON.parse(line) as { id?: number; result?: Record<string, unknown> };
        results.push(message.result ?? {});
        if (typeof message.id === 'number') waiting.get(message.id)?.();
      },
      runCommand,
      log: () => undefined,
      journalDir,
      holdMs,
    });
    let id = 0;
    const send = async (method: string, params: unknown) => {
      id += 1;
      const done = new Promise<void>((resolve) => waiting.set(id, resolve));
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      await done;
      return results[results.length - 1] ?? {};
    };
    await send('initialize', {
      protocolVersion: HANDSHAKE_VERSIONS[0],
      capabilities: {},
      clientInfo: { name: 't' },
    });
    const out: Array<Record<string, unknown>> = [];
    for (const params of requests(out)) {
      if (params) out.push(await send('tools/call', params));
    }
    // A second round, for what the first answers named.
    for (const params of requests(out).slice(out.length)) {
      if (params) out.push(await send('tools/call', params));
    }
    input.end();
    await serving.done;
    return out;
  }

  it('answers the seed with none of the values its org quoted, keeps them for the person, and says where', async () => {
    const [seed] = await answered(refusingSeed, () => [
      {
        name: 'seed_run',
        arguments: { org: 'ci+dev@example.com', template: 'prebuilt-crm-starter', dryRun: true },
      },
    ]);
    const said = JSON.stringify(seed);

    expect(said).not.toMatch(/Quokka|acme\.com|12 34 56 78/);
    // The org the call named by its username stays: the agent gave it.
    expect(said).toContain('ci+dev@example.com');
    const structured = seed?.structuredContent as {
      valuesLeftOut?: { count: number; file?: string };
      answer?: { objects?: Array<{ errors?: Array<{ message: string }> }> };
    };
    // The email's value and the rule's text of the lines, the value too long and the rule's message of the JSON.
    expect(structured.valuesLeftOut?.count).toBe(4);
    expect(structured.answer?.objects?.[0]?.errors?.[0]?.message).toBe(MESSAGE_LEFT_OUT);
    const text = (seed?.content as Array<{ text: string }>)[0]?.text ?? '';
    expect(text).toContain(`invalid email address: ${VALUE_LEFT_OUT} [Email]`);
    const file = structured.valuesLeftOut?.file ?? '';
    // A count and a file, never a promise that nothing personal is left: a name, an org's
    // word no pattern reads, can still be.
    expect(text.split('\n').at(-1)).toBe(
      '4 value(s) left out of this answer; the answer as the scripts gave it is kept on this ' +
        `machine for the person: ${file}.`,
    );
    expect(said).not.toMatch(/no record's value|read from the org left out/);
    // The person reads them on this machine, whole.
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('Quokka_A@acme.com');
  });

  it("answers a seed the Bulk API wrote with none of the words its org's admins wrote, its groups' fields kept", async () => {
    const bulkErrors = [
      'FIELD_CUSTOM_VALIDATION_EXCEPTION:Customer Quokka_N Smith is blocked:Name --',
      'FIELD_CUSTOM_VALIDATION_EXCEPTION:Customer Quokka_O is blocked:--',
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:AccountTrigger: execution of BeforeInsert caused by: ' +
        'System.Exception: Quokka_P:--',
    ];
    const [seed] = await answered(
      () =>
        Promise.resolve({
          code: 3,
          // The summary a seed prints of its refusals, and the reasons its JSON gives.
          stderr: `Account: 3 refused\n${refusalLines(bulkErrors)
            .map((line) => `      ${line}`)
            .join('\n')}\n`,
          stdout: JSON.stringify({
            tool: 'sandforge-seed',
            objects: [{ objectApiName: 'Account', refused: 3, reasons: bulkErrors }],
          }),
        }),
      () => [
        {
          name: 'seed_run',
          arguments: { org: 'DEV', template: 'prebuilt-crm-starter', dryRun: true },
        },
      ],
    );

    const said = JSON.stringify(seed);
    expect(said).not.toMatch(/Quokka/);
    const text = (seed?.content as Array<{ text: string }>)[0]?.text ?? '';
    expect(text).toContain('1 × FIELD_CUSTOM_VALIDATION_EXCEPTION (Name)\n');
    expect(text).toContain(`FIELD_CUSTOM_VALIDATION_EXCEPTION:${MESSAGE_LEFT_OUT}:Name --`);
    expect(text).toContain(`AccountTrigger: execution of BeforeInsert ${MESSAGE_LEFT_OUT}:--`);
    // Three on the lines, three in the JSON.
    expect(
      (seed?.structuredContent as { valuesLeftOut?: { count: number } }).valuesLeftOut?.count,
    ).toBe(6);
  });

  it('keeps the users a sandforge.yaml names, the sandbox suffix after them, one refused among them', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-mcp-yaml-'));
    dirs.push(folder);
    const file = join(folder, 'sandforge.yaml');
    writeFileSync(
      file,
      [
        'version: 1',
        'resources:',
        '  testers:',
        '    kind: users',
        '    users:',
        '      - username: jane.qa@acme.com',
        '      - username: Paul.QA@acme.com',
        '',
      ].join('\n'),
    );
    const applied: CommandRunner = () =>
      Promise.resolve({
        code: 3,
        stderr:
          '  testers run 1: exit 3, partial  User 1 set up, 1 refused\n' +
          "      jane.qa@acme.com.uat: address awaiting its owner's confirmation\n" +
          '      paul.qa@acme.com.dev-sb: refused profile QA Tester: ' +
          'FIELD_CUSTOM_VALIDATION_EXCEPTION Quokka_Q may not\n' +
          '  owner boss@acme.com\n',
        stdout: JSON.stringify({
          tool: 'sandforge-env',
          users: [
            { username: 'jane.qa@acme.com.uat', done: ['email'] },
            {
              username: 'paul.qa@acme.com.dev-sb',
              refused: [{ code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Quokka_R may not' }],
            },
          ],
        }),
      });

    const [apply] = await answered(applied, () => [
      { name: 'env_apply', arguments: { file, org: 'SB', confirm: 'SB' } },
    ]);

    const said = JSON.stringify(apply);
    expect(said).not.toMatch(/Quokka|boss@/);
    const text = (apply?.content as Array<{ text: string }>)[0]?.text ?? '';
    // Which user was refused, on the lines and in the JSON.
    expect(text).toContain('jane.qa@acme.com.uat: address awaiting');
    expect(text).toContain(
      `paul.qa@acme.com.dev-sb: refused profile QA Tester: FIELD_CUSTOM_VALIDATION_EXCEPTION ${MESSAGE_LEFT_OUT}`,
    );
    expect(text).toContain(`owner ${EMAIL_LEFT_OUT}`);
    const users = (
      apply?.structuredContent as { answer?: { users?: Array<{ username: string }> } }
    ).answer?.users?.map((user) => user.username);
    expect(users).toEqual(['jane.qa@acme.com.uat', 'paul.qa@acme.com.dev-sb']);
  });

  describe('the rest of an answer that keeps the users of a sandforge.yaml', () => {
    /** A file that names one user, and the environment's run of `lines` lines on it and on another. */
    const environment = (lines: number, afterMs = 0) => {
      const folder = mkdtempSync(join(tmpdir(), 'sandforge-mcp-yaml-'));
      dirs.push(folder);
      const file = join(folder, 'sandforge.yaml');
      writeFileSync(
        file,
        'version: 1\nresources:\n  testers:\n    kind: users\n    users:\n' +
          '      - username: jane.qa@acme.com\n',
      );
      const run: CommandRunner = () =>
        new Promise((done) =>
          setTimeout(
            () =>
              done({
                code: 0,
                stderr: Array.from(
                  { length: lines },
                  (_, i) => `  ${i}: jane.qa@acme.com.uat set up, by boss@acme.com\n`,
                ).join(''),
                stdout: '{"tool":"sandforge-env"}',
              }),
            afterMs,
          ),
        );
      const call = { name: 'env_apply', arguments: { file, org: 'SB', confirm: 'SB' } };
      return { run, call };
    };

    it('names them in answer_read of an answer cut, the others still left out', async () => {
      const { run, call } = environment(2_000);
      const [, rest] = await answered(run, (previous) => {
        const cut = previous[0]?.structuredContent as { cut?: { answer: string } } | undefined;
        return [
          call,
          cut?.cut !== undefined
            ? {
                name: 'answer_read',
                arguments: { answer: cut.cut.answer, path: 'lines', offset: 1_500, limit: 5 },
              }
            : undefined,
        ];
      });

      const said = JSON.stringify(rest);
      expect(said).toContain(`jane.qa@acme.com.uat set up, by ${EMAIL_LEFT_OUT}`);
      expect(said).not.toContain('boss@');
    });

    it('names them in run_status of a run handed back, once it has ended', async () => {
      const { run, call } = environment(2, 50);
      const [handed, ended] = await answered(
        run,
        (previous) => {
          const back = previous[0]?.structuredContent as { running?: { run: string } } | undefined;
          return [
            call,
            back?.running !== undefined
              ? { name: 'run_status', arguments: { run: back.running.run, waitSeconds: 5 } }
              : undefined,
          ];
        },
        0,
      );

      expect(handed?.structuredContent).toHaveProperty('running');
      const said = JSON.stringify(ended);
      expect(said).toContain(`jane.qa@acme.com.uat set up, by ${EMAIL_LEFT_OUT}`);
      expect(said).not.toContain('boss@');
    });
  });

  it("tells the model the file kept for the person is theirs to read, not the model's", () => {
    expect(INSTRUCTIONS).toContain(
      'the file an answer says it kept for the person is theirs to read, never yours',
    );
  });

  it('keeps a phone number the call gave, however the answer writes it, and no other', async () => {
    const [cloned] = await answered(
      () =>
        Promise.resolve({
          code: 0,
          stdout: '{"tool":"sandforge-clone"}',
          stderr: "roots: Phone = '+33 6 12 34 56 78' (0033612345678 no, 0698765432 no)\n",
        }),
      () => [
        {
          name: 'clone_records',
          arguments: {
            source: 'UAT',
            target: 'DEV',
            object: 'Contact',
            where: "Phone = '+33612345678'",
            limit: 5,
            dryRun: true,
          },
        },
      ],
    );

    const text = (cloned?.content as Array<{ text: string }>)[0]?.text ?? '';
    expect(text).toContain(
      `roots: Phone = '+33 6 12 34 56 78' (${PHONE_LEFT_OUT} no, ${PHONE_LEFT_OUT} no)`,
    );
  });

  it('gives none of them through answer_read of the answer it kept whole', async () => {
    const out = await answered(refusingSeed, (previous) => {
      const file = (previous[0]?.structuredContent as { valuesLeftOut?: { file?: string } })
        ?.valuesLeftOut?.file;
      const kept = /(mr-[^/\\]+)\.answer\.json$/.exec(file ?? '')?.[1];
      return [
        {
          name: 'seed_run',
          arguments: { org: 'DEV', template: 'prebuilt-crm-starter', dryRun: true },
        },
        kept !== undefined
          ? { name: 'answer_read', arguments: { answer: kept, path: '' } }
          : undefined,
      ];
    });

    expect(out).toHaveLength(2);
    const read = JSON.stringify(out[1]);
    expect(read).not.toMatch(/Quokka|acme\.com|12 34 56 78/);
    expect(read).toContain(VALUE_LEFT_OUT);
  });

  it('gives none of them through a slice of a kept answer that starts past the code they follow', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-slices-'));
    dirs.push(dir);
    const answer = 'mr-20261227-101010-abcd';
    const long = `${'Quokka '.repeat(400)}(max length=80) [Name]`;
    await keepAnswer(dir, {
      answer,
      tool: 'seed_run',
      keptAt: '2026-12-27T10:10:10.000Z',
      text: [
        'Contact: 2 refused',
        `  STRING_TOO_LONG: Notes: data value too large: Quokka 1\nQuokka 2 (max length=60) [Notes__c]`,
        `  STRING_TOO_LONG: Name: data value too large: ${long}`,
        'journal em-20261222-232700-abcd',
      ].join('\n'),
      structuredContent: {
        errors: [
          { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: `Quokka ${long}` },
          { code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Quokka Smith' },
        ],
      },
      isError: false,
    });
    const slice = async (path: string, offset = 0) =>
      (await answerRead(dir, { answer, path, offset })).structuredContent.slice;

    expect(await slice('/errors/1/message')).toBe(MESSAGE_LEFT_OUT);
    expect(await slice('/errors/0/message', 500)).toBe('');
    expect(await slice('lines/3', 1_000)).toBe('');
    // A line keeps the number the answer cut named it by.
    const lines = await slice('lines');
    expect(JSON.stringify(lines)).not.toContain('Quokka');
    expect(await slice('lines', 4)).toEqual(['journal em-20261222-232700-abcd']);
  });

  it('leaves out a message too long for the answer, cut to its first characters', async () => {
    const [seed] = await answered(
      () =>
        Promise.resolve({
          code: 3,
          stderr: '',
          stdout: JSON.stringify({
            tool: 'sandforge-seed',
            errors: Array.from({ length: 60 }, () => ({
              statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
              message: 'Quokka '.repeat(300),
            })),
          }),
        }),
      () => [
        {
          name: 'seed_run',
          arguments: { org: 'DEV', template: 'prebuilt-crm-starter', dryRun: true },
        },
      ],
    );

    expect(seed?.structuredContent).toHaveProperty('cut');
    expect(JSON.stringify(seed)).not.toContain('Quokka');
  });

  it('answers as before what quotes no value', async () => {
    const [seed] = await answered(
      () =>
        Promise.resolve({
          code: 0,
          stdout: '{"tool":"sandforge-seed","created":3}',
          stderr: 'created 3 record(s)\n',
        }),
      () => [
        {
          name: 'seed_run',
          arguments: { org: 'DEV', template: 'prebuilt-crm-starter', dryRun: true },
        },
      ],
    );

    expect(seed?.structuredContent).not.toHaveProperty('valuesLeftOut');
    expect(JSON.stringify(seed)).not.toContain('left out of this answer');
  });
});
