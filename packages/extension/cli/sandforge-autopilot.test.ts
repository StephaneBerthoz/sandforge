import { describe, it, expect, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { ApiName, AutopilotEdge, ExecutionPlan } from '@sandforge/shared';
import { AutopilotExecutor } from '../src/modules/autopilot/AutopilotExecutor.js';
import { RecordIdRemapper } from '../src/modules/autopilot/RecordIdRemapper.js';
import { SmartAnonymizer } from '../src/modules/autopilot/SmartAnonymizer.js';
import {
  contactPointLines,
  everyPage,
  helpText,
  outcomeLines,
  parseArgs,
  personAccountLines,
  scopeLines,
} from './sandforge-autopilot';
import { apiRequestsLine } from './clone/apiRequests';
import { parseArgs as parseCloneArgs } from './sandforge-clone';
import { commandOf } from './invocation';

describe('sandforge-autopilot — the dry run', () => {
  const line = (...rest: string[]): string[] => [
    'node',
    'sandforge-autopilot.ts',
    '--source',
    'SRC',
    '--target',
    'DEV',
    '--object',
    'Account',
    ...rest,
  ];

  it('reads --dry-run as --plan-only, the word every other command writes nothing with', () => {
    // `autopilot --dry-run` was refused as a flag it does not read, the one
    // command of eleven that said --plan-only instead.
    expect(parseArgs(line('--dry-run')).planOnly).toBe(true);
    expect(parseArgs(line('--plan-only')).planOnly).toBe(true);
    expect(parseArgs(line()).planOnly).toBe(false);
  });

  it('refuses --dry-run given a value, as every switch, before anything is read', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    const said: string[] = [];
    const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    try {
      expect(() => parseArgs(line('--dry-run=true'))).toThrow('exit 2');
      expect(said.join('')).toContain('--dry-run takes no value');
    } finally {
      exit.mockRestore();
      err.mockRestore();
    }
  });

  it('documents --dry-run, opens its examples on it, and keeps --plan-only as its other name', () => {
    const help = helpText();
    expect(help).toMatch(/^ {2}--dry-run {14}scan, graph and plan, then stop, writing nothing/m);
    expect(help).toMatch(/^ {2}--plan-only {12}the same as --dry-run/m);
    const examples = help.slice(help.indexOf('Examples'), help.indexOf('\nUsage:'));
    expect(examples.split('\n').find((each) => each.startsWith('  '))).toMatch(/ --dry-run$/);
  });

  it('names --plan-only only to say it is the older name of --dry-run', () => {
    // The mute, the fit, the checkpoint and the production refusal said
    // --plan-only, the help's first name for it --dry-run.
    const lines = helpText()
      .split('\n')
      .filter((each) => each.includes('--plan-only'));
    expect(lines).toEqual([
      '  --plan-only            the same as --dry-run, its older name, still read',
    ]);
  });
});

describe('sandforge-autopilot — what it asks of the target', () => {
  it('reads every page of the answer, not the first alone', async () => {
    // Asked of two hundred activities at a time, the target answers with
    // every relation they hold, and an event's invitees take it past a page:
    // the relations past the first were never seen, and the run wrote them
    // again for the target to refuse. The panel reads the target to its last.
    const NEXT = '/services/data/v66.0/query/01g000000000001-2000';
    const conn = {
      query: vi.fn().mockResolvedValue({
        records: [{ Id: '0RE000000000001AAA' }],
        done: false,
        nextRecordsUrl: NEXT,
      }),
      queryMore: vi.fn().mockResolvedValue({ records: [{ Id: '0RE000000000002AAA' }], done: true }),
    };

    const rows = await everyPage(conn as unknown as Connection)(
      'SELECT Id FROM EventRelation WHERE EventId IN (...)',
    );

    expect(rows).toEqual([{ Id: '0RE000000000001AAA' }, { Id: '0RE000000000002AAA' }]);
    expect(conn.queryMore).toHaveBeenCalledWith(NEXT);
  });
});

describe('sandforge-autopilot — the run summary', () => {
  const missing = "Des champs obligatoires n'ont pas été remplis : [Entity__c]";

  it('prints each object written, linked and refused, then why, by code and fields', () => {
    const lines = outcomeLines({
      totalSuccess: 1,
      totalFailure: 2,
      totalSkipped: 0,
      totalLinked: 1,
      elapsedMs: 1,
      completedObjects: ['Quote'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Quote: {
          written: 1,
          linked: 1,
          failed: 2,
          refusals: [
            {
              statusCode: 'REQUIRED_FIELD_MISSING',
              fields: ['Entity__c'],
              count: 2,
              message: missing,
            },
          ],
        },
      },
    });

    expect(lines).toEqual([
      `  ${'Quote'.padEnd(28)} written 1  linked 1  refused 2`,
      `      REQUIRED_FIELD_MISSING [Entity__c] x2: ${missing}`,
    ]);
  });

  it('names what someone set in the records of the run while it went on', () => {
    const lines = outcomeLines({
      totalSuccess: 2,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Contact'],
      failedObjects: [],
      skippedObjects: [],
      valuesSetSince: [
        { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: ['003A'] },
      ],
    });

    expect(lines).toEqual([
      '  set to another value since the run wrote the record, and left as it is: ' +
        'Contact.ReportsToId on 1 record(s): 003A',
    ]);
  });

  it('says under a contact of a person account refused what to do about it', () => {
    const lines = outcomeLines({
      totalSuccess: 0,
      totalFailure: 1,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: [],
      failedObjects: ['Contact'],
      skippedObjects: [],
      objectOutcomes: {
        Contact: {
          written: 0,
          linked: 0,
          failed: 1,
          refusals: [
            {
              statusCode: 'INVALID_CROSS_REFERENCE_KEY',
              fields: ['AccountId'],
              count: 1,
              message: 'Cannot select a person account',
            },
          ],
        },
      },
    });

    expect(lines[1]).toBe(
      '      INVALID_CROSS_REFERENCE_KEY [AccountId] x1: Cannot select a person account',
    );
    expect(lines[2]).toContain(
      '        what to do: the account it names is a person account there',
    );
  });

  it('prints the relations of contacts linked to the ones the platform makes, what they were given, kept and refused', () => {
    const lines = outcomeLines({
      totalSuccess: 0,
      totalFailure: 0,
      totalSkipped: 0,
      totalLinked: 3,
      elapsedMs: 1,
      completedObjects: ['AccountContactRelation'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        AccountContactRelation: {
          written: 0,
          linked: 3,
          failed: 0,
          refusals: [],
          directRelations: {
            records: 3,
            given: 2,
            without: { records: 1, fields: ['IsActive'], refusal: 'stays active' },
            kept: { records: 1, fields: ['Roles'] },
          },
        },
      },
    }).join('\n');

    expect(lines).toContain('3 record(s) linked to the relation the platform makes');
    expect(lines).toContain('1 of them given without IsActive, which the target refused');
    expect(lines).toContain('1 of them keeps its own value of Roles');
  });

  it('prints the relations of events linked without their invitation', () => {
    const lines = outcomeLines({
      totalSuccess: 1,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['EventRelation'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        EventRelation: {
          written: 0,
          linked: 1,
          failed: 0,
          refusals: [],
          linkedWithout: [
            { field: 'IsInvitee', records: 1, why: 'refused', refusal: 'no invitee' },
          ],
        },
      },
    }).join('\n');

    expect(lines).toContain(
      '1 linked without IsInvitee: the target refused the update, no invitee',
    );
  });

  it('prints the records written in another currency than they were read in, and their amounts converted', () => {
    const lines = outcomeLines({
      totalSuccess: 1,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Opportunity'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Opportunity: {
          written: 1,
          linked: 0,
          failed: 0,
          refusals: [],
          currenciesReplaced: [
            {
              objectApiName: 'Opportunity',
              from: 'GBP',
              to: 'USD',
              chosenBy: 'corporate',
              rows: 1,
              fields: ['Amount'],
            },
          ],
        },
      },
    });

    expect(lines).toEqual([
      `  ${'Opportunity'.padEnd(28)} written 1  linked 0  refused 0`,
      "      1 row(s) in GBP written in USD, the target's corporate currency, GBP not being " +
        "active there: amounts converted at the source's rates (Amount)",
    ]);
  });

  it('prints the records sent again after the target could not lock a record, and how many it then took', () => {
    const lines = outcomeLines({
      totalSuccess: 148,
      totalFailure: 2,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Contact'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Contact: {
          written: 148,
          linked: 0,
          failed: 2,
          refusals: [
            {
              statusCode: 'UNABLE_TO_LOCK_ROW',
              fields: [],
              count: 2,
              message: 'unable to obtain exclusive access to this record — sent again 3 times',
            },
          ],
          sentAgainForALock: { rows: 40, written: 38, stillLocked: 2 },
        },
      },
    });

    expect(lines).toEqual([
      `  ${'Contact'.padEnd(28)} written 148  linked 0  refused 2`,
      '      UNABLE_TO_LOCK_ROW x2: unable to obtain exclusive access to this record — sent again 3 times',
      '      40 record(s) refused because the target could not lock a record their write needed ' +
        '(UNABLE_TO_LOCK_ROW), sent again up to 3 times, waiting longer each time: 38 written, ' +
        '2 still refused for the lock',
    ]);
  });

  it('prints the records written without an address the target takes for none', () => {
    const lines = outcomeLines({
      totalSuccess: 3,
      totalFailure: 0,
      totalSkipped: 0,
      totalLinked: 0,
      elapsedMs: 1,
      completedObjects: ['Contact'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Contact: {
          written: 3,
          linked: 0,
          failed: 0,
          refusals: [],
          writtenWithoutFields: {
            rows: 1,
            fields: [
              {
                field: 'Email',
                rows: 1,
                refusedBy: 'invalid-email',
                reason: 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>',
              },
            ],
          },
        },
      },
    });

    expect(lines).toEqual([
      `  ${'Contact'.padEnd(28)} written 3  linked 0  refused 0`,
      '      1 record(s) written again without the fields the target refused them on, 1 written ' +
        'without Email: the target does not take its value as an email address, ' +
        'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>.',
    ]);
  });

  it('prints the prices left out for their own in the currency written, and linked to it', () => {
    const lines = outcomeLines({
      totalSuccess: 2,
      totalFailure: 0,
      totalSkipped: 0,
      totalLinked: 2,
      elapsedMs: 1,
      completedObjects: ['PricebookEntry'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        PricebookEntry: {
          written: 2,
          linked: 2,
          failed: 0,
          refusals: [],
          pricesSettled: [{ from: 'GBP', to: 'USD', how: 'replaced', forLines: false, prices: 2 }],
          pricesAtStandard: 1,
        },
        OrderItem: { written: 3, linked: 0, failed: 0, refusals: [], listPricesLeftOut: 2 },
      },
    });

    expect(lines).toEqual([
      `  ${'PricebookEntry'.padEnd(28)} written 2  linked 2  refused 0`,
      '      2 GBP → USD: price(s) in a currency the target does not hold active replaced by the ' +
        "source's own price in the currency written, for the same product and price book",
      '      1 price(s) that use the standard price (UseStandardPrice) go in at the amount the ' +
        'target org holds it at, not the one read, as Salesforce requires.',
      `  ${'OrderItem'.padEnd(28)} written 3  linked 0  refused 0`,
      '      2 order product(s) go in without the list price read: each takes the amount of the ' +
        'price it points to in the target org, as Salesforce requires.',
    ]);
  });

  it('prints the statuses given back to records born a draft, and why the others were not', () => {
    const lines = outcomeLines({
      totalSuccess: 3,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Order'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: { Order: { written: 3, linked: 0, failed: 0, refusals: [] } },
      statuses: {
        Order: {
          applied: 2,
          refusals: [
            {
              statusCode: 'FIELD_INTEGRITY_EXCEPTION',
              fields: [],
              count: 1,
              message: 'Commande sans produit',
            },
          ],
          leftDraft: 1,
        },
      },
    });

    expect(lines.slice(1)).toEqual([
      `  ${'Order'.padEnd(28)} statuses applied 2  refused 1`,
      '      FIELD_INTEGRITY_EXCEPTION x1: Commande sans produit',
    ]);
  });

  it('names the orders given their status short of products the target refused', () => {
    const lines = outcomeLines({
      totalSuccess: 7,
      totalFailure: 5,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Order', 'OrderItem'],
      failedObjects: [],
      skippedObjects: [],
      statuses: {
        Order: {
          applied: 5,
          refusals: [],
          givenShort: { lacking: 'OrderItem', records: 3, named: [{ id: '801A', lacks: 2 }] },
        },
      },
    });

    expect(lines).toContain(
      '      3 record(s) given their status without all of the OrderItem records they have in the ' +
        'source, which did not go in: 801A lacks 2, and 2 more. Settle why first; then, in the ' +
        'target, set each back to a draft, add what it lacks and give it its status again.',
    );
  });

  it('says of an order whose products the source would not count that it is to be compared', () => {
    const lines = outcomeLines({
      totalSuccess: 3,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Order', 'OrderItem'],
      failedObjects: [],
      skippedObjects: [],
      statuses: {
        Order: {
          applied: 2,
          refusals: [],
          givenShort: { lacking: 'OrderItem', records: 0, named: [], notCounted: 2 },
        },
      },
    });

    expect(lines).toContain(
      '      2 record(s) given their status, whose OrderItem records this run read a part of and ' +
        'the source org would not count: compare them with the source.',
    );
    expect(lines.join()).not.toContain('without all of');
  });

  it('counts the records the target refused a status or a lookup, once each, whatever reasons it gave', () => {
    // Summed by reason, one order refused for two read "refused 2".
    const two = [
      { statusCode: 'FIELD_INTEGRITY_EXCEPTION', fields: ['Status'], count: 1, message: 'a' },
      { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', fields: [], count: 1, message: 'b' },
    ];
    const lines = outcomeLines({
      totalSuccess: 2,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Order', 'Account'],
      failedObjects: [],
      skippedObjects: [],
      lookups: { Account: { filled: 0, refusals: two, leftEmpty: 1 } },
      statuses: { Order: { applied: 0, refusals: two, leftDraft: 1 } },
    });

    expect(lines).toContain(`  ${'Account'.padEnd(28)} lookups filled 0  left empty 1`);
    expect(lines).toContain(`  ${'Order'.padEnd(28)} statuses applied 0  refused 1`);
  });

  it('says the records a stop left with a lookup empty or as drafts', () => {
    // Ctrl-C after a wave: the panel and the audit said them, the summary
    // named neither.
    const lines = outcomeLines({
      totalSuccess: 8,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Order'],
      failedObjects: [],
      skippedObjects: [],
      stopped: true,
      stoppedObjects: ['OrderItem'],
      objectOutcomes: {
        Order: {
          written: 8,
          linked: 0,
          failed: 0,
          refusals: [],
          lookupsLeftEmpty: 3,
          lookupsLeftByField: [
            { field: 'QuoteId', records: 3 },
            { field: 'OriginalOrderId', records: 1 },
          ],
          statusesNotGivenBack: 5,
        },
      },
    });

    expect(lines).toEqual([
      `  ${'Order'.padEnd(28)} written 8  linked 0  refused 0`,
      '      3 record(s) keep a lookup empty: the stop came before the second pass filled it',
      '        left empty: QuoteId: 3, OriginalOrderId: 1',
      '      5 record(s) stay drafts: the stop came before their status was given back',
    ]);
  });

  it("prints the lookups left to the target's default, and those filled after the wave", () => {
    const lines = outcomeLines({
      totalSuccess: 12,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Order', 'Account'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Order: {
          written: 11,
          linked: 0,
          failed: 0,
          refusals: [],
          leftToDefault: [{ field: 'OwnerId', count: 11 }],
        },
      },
      lookups: {
        Account: {
          filled: 15,
          refusals: [
            {
              statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
              fields: ['KeyContact__c'],
              count: 1,
              message: 'Le contact doit appartenir au compte',
            },
          ],
          leftEmpty: 1,
        },
      },
    });

    expect(lines).toEqual([
      `  ${'Order'.padEnd(28)} written 11  linked 0  refused 0`,
      "      left to the target's default: OwnerId x11",
      `  ${'Account'.padEnd(28)} lookups filled 15  left empty 1`,
      '      FIELD_CUSTOM_VALIDATION_EXCEPTION [KeyContact__c] x1: Le contact doit appartenir au compte',
    ]);
  });

  it('prints the records left out because the platform writes them, or what they hang from, itself', () => {
    const tracked = { field: 'Type', value: 'TrackedChange', noun: 'tracked change' };
    const lines = outcomeLines({
      totalSuccess: 3,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['FeedItem', 'FeedComment'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        FeedItem: {
          written: 2,
          linked: 0,
          failed: 0,
          refusals: [],
          leftToThePlatform: [{ objectApiName: 'FeedItem', why: { rows: tracked }, count: 3 }],
        },
        FeedComment: {
          written: 1,
          linked: 0,
          failed: 0,
          refusals: [],
          leftToThePlatform: [
            {
              objectApiName: 'FeedComment',
              why: { rows: tracked, through: 'FeedItemId' },
              count: 1,
            },
          ],
        },
      },
    });

    expect(lines).toEqual([
      `  ${'FeedItem'.padEnd(28)} written 2  linked 0  refused 0`,
      '      3 tracked changes left out: the platform writes them itself',
      `  ${'FeedComment'.padEnd(28)} written 1  linked 0  refused 0`,
      '      1 left out: FeedItemId names a tracked change, which the platform writes itself',
    ]);
  });

  it('prints the contacts of person accounts left to the platform, linked to and not sent', () => {
    const lines = outcomeLines({
      totalSuccess: 20,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Contact'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Contact: { written: 20, linked: 10, failed: 0, refusals: [], withTheirPersonAccount: 10 },
      },
    });

    expect(lines).toEqual([
      `  ${'Contact'.padEnd(28)} written 20  linked 10  refused 0`,
      '      10 contact(s) of person accounts left to the platform, which wrote each with its ' +
        'account: linked to it, not sent',
    ]);
  });

  it('prints the tasks of emails left to the platform, linked to and given their fields', () => {
    const lines = outcomeLines({
      totalSuccess: 0,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Task'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        Task: { written: 0, linked: 2, failed: 0, refusals: [], withTheirEmail: 2 },
      },
    });

    expect(lines).toEqual([
      `  ${'Task'.padEnd(28)} written 0  linked 2  refused 0`,
      '      2 task(s) of emails left to the platform, which wrote each with its email: linked to ' +
        "it, and given the source's fields",
    ]);
  });

  it('prints the posts of a feed left to the platform, and those sent without a look at its own', () => {
    const lines = outcomeLines({
      totalSuccess: 0,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['FeedItem'],
      failedObjects: [],
      skippedObjects: [],
      objectOutcomes: {
        FeedItem: {
          written: 3,
          linked: 4,
          failed: 0,
          refusals: [],
          withWhatTheyTellOf: 4,
          postsNotLookedUp: { records: 2, why: 'QUERY_TIMEOUT: too slow' },
          postsNotTied: 3,
        },
      },
    });

    expect(lines).toEqual([
      `  ${'FeedItem'.padEnd(28)} written 3  linked 4  refused 0`,
      '      4 post(s) of a feed left to the platform, which wrote each with the record or the ' +
        'email it tells of: linked to it, not sent',
      '      the posts Salesforce wrote in the target for the records created and the emails were ' +
        'not looked up, so 2 went as read and may stand beside them: QUERY_TIMEOUT: too slow',
      '      3 went as read, with the comments left on them, and may stand beside the posts ' +
        'Salesforce wrote: which email, comment, activity or article each tells of could not be told',
    ]);
  });

  it('prints a node that died before writing with the error it died with', () => {
    const lines = outcomeLines({
      totalSuccess: 0,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: [],
      failedObjects: ['Account'],
      skippedObjects: [],
      nodeErrors: { Account: 'INVALID_SESSION_ID: Session expired or invalid' },
      objectOutcomes: {},
    });

    expect(lines).toEqual([
      `  ${'Account'.padEnd(28)} FAILED: INVALID_SESSION_ID: Session expired or invalid`,
    ]);
  });

  it('prints what a stop kept an object from sending, as the audit counts it, and nothing of the kind for one written whole', () => {
    // Stopped as the contacts went in: one written, one never sent, and the
    // leads never reached. Their lines read as objects written whole.
    const lines = outcomeLines({
      totalSuccess: 2,
      totalFailure: 0,
      totalSkipped: 0,
      elapsedMs: 1,
      completedObjects: ['Account'],
      failedObjects: [],
      skippedObjects: [],
      stopped: true,
      stoppedObjects: ['Contact', 'Lead'],
      objectOutcomes: {
        Account: { written: 1, linked: 0, failed: 0, refusals: [] },
        Contact: { written: 1, linked: 0, failed: 0, refusals: [], notSent: 1 },
        Lead: { written: 0, linked: 0, failed: 0, refusals: [], notSent: 2 },
      },
    });

    expect(lines).toEqual([
      `  ${'Account'.padEnd(28)} written 1  linked 0  refused 0`,
      `  ${'Contact'.padEnd(28)} written 1  linked 0  refused 0  not sent 1`,
      `  ${'Lead'.padEnd(28)} written 0  linked 0  refused 0  not sent 2`,
    ]);
  });

  it('says the records a run held back under a parent whose write failed, with the object and why', async () => {
    // Run whole: the summary prints what the executor counted, the line of
    // the opportunity never written held back rather than refused by the
    // target for its empty lookup.
    const rows: Record<string, Record<string, unknown>[]> = {
      Opportunity: [
        { Id: 'oppA', Name: 'Deal A' },
        { Id: 'oppB', Name: 'Deal B' },
      ],
      OpportunityLineItem: [
        { Id: 'lineA', OpportunityId: 'oppA' },
        { Id: 'lineB', OpportunityId: 'oppB' },
      ],
    };
    const executor = new AutopilotExecutor({
      query: async (objectApiName, afterId) => {
        if (objectApiName === 'Opportunity' && afterId !== undefined) {
          throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
        }
        const list = rows[objectApiName] ?? [];
        const start = afterId === undefined ? 0 : list.findIndex((r) => r['Id'] === afterId) + 1;
        return list.slice(start, start + 1).map((row) => ({ ...row }));
      },
      insert: async (objectApiName, records) =>
        records.map((_, i) => ({
          id: `${objectApiName.slice(0, 3)}T${i}`,
          success: true,
          errors: [],
        })),
      anonymizer: new SmartAnonymizer(),
      remapper: new RecordIdRemapper(),
      batchSize: 1,
    });
    const plan: ExecutionPlan = {
      waves: [
        { order: 0, objects: ['Opportunity' as ApiName], dependsOn: [] },
        { order: 1, objects: ['OpportunityLineItem' as ApiName], dependsOn: [0] },
      ],
      totalRecords: 4,
      estimatedDurationSec: 1,
      estimatedApiCalls: 4,
      complianceFramework: 'none',
      anonymizationSummary: {
        totalPiiFields: 0,
        totalFieldsToAnonymize: 0,
        methodBreakdown: {
          fake: 0,
          mask: 0,
          hash: 0,
          nullify: 0,
          redact: 0,
          shuffle: 0,
          truncate: 0,
          preserve_format: 0,
          age_band: 0,
          generalize: 0,
          constant: 0,
        },
        objectsWithPii: [],
      },
      cycleResolutions: [],
    };
    const lineEdge: AutopilotEdge = {
      from: 'Opportunity' as ApiName,
      to: 'OpportunityLineItem' as ApiName,
      fieldApiName: 'OpportunityId',
      relationshipType: 'master_detail',
      required: true,
    };

    const result = await executor.execute(
      plan,
      [lineEdge],
      [],
      new Map([
        ['Opportunity', 2],
        ['OpportunityLineItem', 2],
      ]),
      undefined,
      new Map(),
      { keepContactPoints: true },
    );

    // The deal written before the read threw is counted on its line, the
    // error under it: the line said FAILED and nothing of the deal written.
    expect(outcomeLines(result)).toEqual([
      `  ${'Opportunity'.padEnd(28)} written 1  linked 0  refused 0  not sent 1`,
      '      FAILED part way: QUERY_TIMEOUT: Your query request was running for too long.',
      `  ${'OpportunityLineItem'.padEnd(28)} written 1  linked 0  refused 1`,
      '      PARENT_NOT_WRITTEN [OpportunityId] x1: the Opportunity record its OpportunityId ' +
        "names was not written: the run's write of Opportunity failed, and written without it " +
        'this record would stand without its Opportunity.',
    ]);
  });

  it('says the records a run held back for a record type the user may not use, per type, beside what it wrote', async () => {
    // Held back whole, the object's line said refused 3 of 3, its one reason
    // counting 1, and nothing written.
    const HIDDEN = '012TGT00000HidEAAA';
    const PARTNER = '012TGT00000PrtnAAA';
    const rows: Record<string, Record<string, unknown>[]> = {
      Opportunity: [
        { Id: 'oppA', Name: 'Open', RecordTypeId: null },
        { Id: 'oppB', Name: 'Hidden', RecordTypeId: HIDDEN },
        { Id: 'oppC', Name: 'Partner', RecordTypeId: PARTNER },
      ],
    };
    const closed = (recordTypeId: string, developerName: string) => ({
      recordTypeId,
      developerName,
      name: developerName,
      available: false,
      active: true,
      master: false,
      defaultRecordTypeMapping: false,
    });
    const executor = new AutopilotExecutor({
      query: async (objectApiName, afterId) =>
        afterId === undefined ? (rows[objectApiName] ?? []).map((row) => ({ ...row })) : [],
      insert: async (objectApiName, records) =>
        records.map((_, i) => ({
          id: `${objectApiName.slice(0, 3)}T${i}`,
          success: true,
          errors: [],
        })),
      describeRecordTypes: async () => [
        closed(HIDDEN, 'Hidden_Deal'),
        closed(PARTNER, 'Partner_Deal'),
      ],
      countRecordTypes: async () =>
        new Map([
          [HIDDEN, 1],
          [PARTNER, 1],
        ]),
      anonymizer: new SmartAnonymizer(),
      remapper: new RecordIdRemapper(),
      batchSize: 200,
    });
    const plan: ExecutionPlan = {
      waves: [{ order: 0, objects: ['Opportunity' as ApiName], dependsOn: [] }],
      totalRecords: 3,
      estimatedDurationSec: 1,
      estimatedApiCalls: 2,
      complianceFramework: 'none',
      anonymizationSummary: {
        totalPiiFields: 0,
        totalFieldsToAnonymize: 0,
        methodBreakdown: {
          fake: 0,
          mask: 0,
          hash: 0,
          nullify: 0,
          redact: 0,
          shuffle: 0,
          truncate: 0,
          preserve_format: 0,
          age_band: 0,
          generalize: 0,
          constant: 0,
        },
        objectsWithPii: [],
      },
      cycleResolutions: [],
    };

    const result = await executor.execute(
      plan,
      [],
      [],
      new Map([['Opportunity', 3]]),
      undefined,
      new Map(),
      { keepContactPoints: true },
    );

    expect(outcomeLines(result)).toEqual([
      `  ${'Opportunity'.padEnd(28)} written 1  linked 0  refused 2`,
      '      RECORD_TYPE_UNAVAILABLE [RecordTypeId] x1: 1 Opportunity record uses record type ' +
        'Hidden_Deal, which the running user cannot use in the target org. Give the running ' +
        'user access to record type Hidden_Deal on Opportunity.',
      '      RECORD_TYPE_UNAVAILABLE [RecordTypeId] x1: 1 Opportunity record uses record type ' +
        'Partner_Deal, which the running user cannot use in the target org. Give the running ' +
        'user access to record type Partner_Deal on Opportunity.',
      // The one on Master went in without a type, and the target, whose
      // other types are closed to the user, keeps it on Master.
      'record types the target gave the records created without one (1 object(s)):',
      '  Opportunity  1 record(s) on Master in the source: went in, its describe says, on ' +
        'Master, which the target gives a record sent without one for the user the run writes as',
    ]);
  });
});

describe('sandforge-autopilot — the plan', () => {
  /** The orgs of the run the plan is of. */
  const ORGS = { source: 'SRC', target: 'TGT' };

  it('says the currencies the target does not hold active, the one their records go in and the objects whose amounts are converted', () => {
    const lines = scopeLines(
      {
        maxDepth: 5,
        maxObjects: 50,
        selected: ['Opportunity'],
        parents: [],
        leftEmpty: [],
        standardNeeded: [],
        currencies: { notInTarget: ['GBP'], writtenIn: 'USD', objects: ['Account', 'Opportunity'] },
      },
      ORGS,
    );

    expect(lines).toContain(
      '  currencies the target does not hold active: GBP — a record in one is written in USD, ' +
        "its corporate currency, its amounts converted at the source's rates (Account, Opportunity)",
    );
  });

  /** What a cut line says of the way to more records. */
  const MORE =
    '--max-records-per-object copies more, up to 1000000; a sample of the whole org that fits ' +
    'the target: pnpm exec tsx packages/extension/cli/sandforge-clone.ts --depth all ' +
    '--source SRC --target TGT --fit share --dry-run';

  it('says a selected table larger than one read takes is copied from its first records by Id, of how many', () => {
    // Said in the log alone, the plan showed 50 000 beside a count of millions.
    const lines = scopeLines(
      {
        maxDepth: 5,
        maxObjects: 50,
        selected: ['Account', 'Case'],
        parents: [],
        leftEmpty: [],
        standardNeeded: [],
        cutShort: [
          { objectApiName: 'Account', copied: 50_000, total: 2_000_000 },
          { objectApiName: 'Case', copied: 50_000 },
        ],
      },
      ORGS,
    );

    // "A run copies no more" named no way to more: the bound is a flag now,
    // and Forge copies a sample of the whole org that fits.
    expect(lines).toContain(
      '  Account: 50000 of 2000000 record(s) copied, the first by Id -- ' + MORE,
    );
    expect(lines).toContain('  Case: 50000 record(s) copied, the first by Id -- ' + MORE);
  });

  it('lists a selected table cut to its first records by Id on its cut line alone, never among those copied whole', () => {
    // Step 4 leaves a cut table out of the tables copied whole; the command
    // line listed it there as well as on its cut line.
    const lines = scopeLines(
      {
        maxDepth: 5,
        maxObjects: 50,
        selected: ['Account', 'Contact'],
        parents: [],
        leftEmpty: [],
        standardNeeded: [],
        cutShort: [{ objectApiName: 'Account', copied: 50_000, total: 2_000_000 }],
      },
      ORGS,
    );

    expect(lines).toContain('  copied whole, as selected: Contact');
    expect(lines.filter((line) => line.includes('Account'))).toEqual([
      '  Account: 50000 of 2000000 record(s) copied, the first by Id -- ' + MORE,
    ]);

    const allCut = scopeLines(
      {
        maxDepth: 5,
        maxObjects: 50,
        selected: ['Account'],
        parents: [],
        leftEmpty: [],
        standardNeeded: [],
        cutShort: [{ objectApiName: 'Account', copied: 50_000, total: 2_000_000 }],
      },
      ORGS,
    );
    expect(allCut.some((line) => line.includes('copied whole'))).toBe(false);
  });

  it('gives the sample of the whole org as a clone line that names both orgs, which the clone takes as printed', () => {
    // Printed without --source and --target, the line run as it was ended on
    // "Missing --source <alias>; --target <alias>", exit 2.
    const lines = scopeLines(
      {
        maxDepth: 5,
        maxObjects: 50,
        selected: ['Contact'],
        parents: [],
        leftEmpty: [],
        standardNeeded: [],
        cutShort: [{ objectApiName: 'Contact', copied: 1_000, total: 3_542 }],
      },
      ORGS,
    );
    const [line] = lines.filter((each) => each.startsWith('  Contact: '));
    const command = line.slice(line.indexOf(commandOf('clone')) + commandOf('clone').length);
    const said: string[] = [];
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}: ${said.join('')}`);
    }) as never);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    try {
      const args = parseCloneArgs(
        ['node', 'sandforge-clone.ts', ...command.trim().split(/\s+/)],
        {},
      );
      expect(args).toMatchObject({ source: 'SRC', target: 'TGT', depth: 'all', dryRun: true });
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
    }
  });

  it('says which standard parents were followed by default, and through which lookups', () => {
    // Left out with standard objects off, the account of every opportunity
    // stayed empty; it is followed now, and the plan says so.
    const lines = scopeLines(
      {
        maxDepth: 5,
        maxObjects: 50,
        selected: ['Opportunity', 'Contact'],
        parents: [{ objectApiName: 'Account', records: 20 }],
        leftEmpty: [],
        standardNeeded: [],
        followedByDefault: [
          {
            objectApiName: 'Account',
            referencedBy: ['Opportunity.AccountId', 'Contact.AccountId'],
          },
        ],
      },
      ORGS,
    );

    expect(lines).toContain(
      '  Account followed by default though standard objects are off: ' +
        'Opportunity.AccountId, Contact.AccountId reference it',
    );
  });

  it('says how the write gate sized the person accounts it counted', () => {
    expect(
      personAccountLines(
        new Map([
          ['Account', 10],
          ['Contact', 10],
        ]),
      ),
    ).toEqual([
      '  sized as Salesforce counts them: 10 person account(s) at 4 KB each, ' +
        '10 contact(s) of person accounts at none of their own',
    ]);
    expect(personAccountLines(new Map())).toEqual([]);
  });

  it('says the daily API requests the run takes against what the target has left, or why it cannot', () => {
    expect(
      apiRequestsLine({ verdict: 'exceeds', estimate: 3, max: 15_000, remaining: 1 }, 'TGT'),
    ).toBe(
      '  API requests: about 3, of the 1 TGT has left of its 15000 a day: more than it has left',
    );
    expect(
      apiRequestsLine({ verdict: 'near', estimate: 3, max: 15_000, remaining: 1_000 }, 'TGT'),
    ).toBe(
      '  API requests: about 3, of the 1000 TGT has left of its 15000 a day: it would leave less than a tenth of them',
    );
    expect(
      apiRequestsLine({ verdict: 'fits', estimate: 3, max: 15_000, remaining: 14_000 }, 'TGT'),
    ).toBe('  API requests: about 3, of the 14000 TGT has left of its 15000 a day');
    // Those a duplicate rule may cost, which the run may well not send, are told apart.
    expect(
      apiRequestsLine(
        {
          verdict: 'fits',
          estimate: 63,
          max: 15_000,
          remaining: 14_000,
          parts: { run: 3, duplicates: 60 },
        },
        'TGT',
      ),
    ).toBe(
      '  API requests: about 63, of the 14000 TGT has left of its 15000 a day, counting up to 60 ' +
        'to send again, each on its own, the records a duplicate rule refuses',
    );
    expect(apiRequestsLine({ verdict: 'unread', estimate: 3, unread: 'refused' }, 'TGT')).toBe(
      '  API requests: about 3; what TGT has left today could not be read (refused)',
    );
  });
});

describe('contactPointLines', () => {
  it('says how many emails and phone numbers the run neutralized, and where, or that it kept them', () => {
    expect(
      contactPointLines({
        neutralized: true,
        fields: [
          { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 3 },
          { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 2 },
        ],
        values: 5,
      }),
    ).toEqual([
      'emails and phone numbers: 5 neutralized (Contact.Email 3, Contact.Phone 2) -- addresses ' +
        'under .invalid, numbers fictional',
    ]);
    expect(contactPointLines({ neutralized: true, fields: [], values: 0 })).toEqual([
      'emails and phone numbers: none to neutralize',
    ]);
    // Already unreachable, they went in under another form all the same.
    expect(
      contactPointLines({
        neutralized: true,
        fields: [],
        values: 0,
        alreadyUnreachable: 6,
        refusedForms: [
          {
            objectApiName: 'Contact',
            field: 'Email',
            kind: 'email',
            otherForm: 6,
            withoutField: 0,
          },
        ],
      }),
    ).toEqual([
      'emails and phone numbers: none to neutralize',
      expect.stringContaining('refused by the target under the first form'),
      '    Contact.Email  6 under .test, 0 without it',
    ]);
    expect(contactPointLines({ neutralized: false, fields: [], values: 0 })).toEqual([
      'emails and phone numbers: written as read (--keep-contact-points)',
    ]);
    // It kept them and wrote no record.
    expect(contactPointLines(undefined)).toEqual([]);
  });

  it('names those the framework replaced in a run that kept them, and says the others went as read', () => {
    expect(
      contactPointLines({
        neutralized: false,
        fields: [],
        values: 0,
        replacedByFramework: [
          { objectApiName: 'Contact', field: 'Email' },
          { objectApiName: 'Contact', field: 'Phone' },
        ],
      }),
    ).toEqual([
      'emails and phone numbers: replaced by the framework in Contact.Email, Contact.Phone; those ' +
        'of any other field written as read (--keep-contact-points)',
    ]);
  });

  it('says the records a format rule of the target refused under the first form, written under another or without the field', () => {
    const lines = contactPointLines({
      neutralized: true,
      fields: [{ objectApiName: 'Contact', field: 'Email', kind: 'email', values: 1 }],
      values: 1,
      refusedForms: [
        {
          objectApiName: 'Contact',
          field: 'Email',
          kind: 'email',
          otherForm: 1,
          withoutField: 0,
        },
      ],
    });

    expect(lines.at(-1)).toBe('    Contact.Email  1 under .test, 0 without it');
  });
});
