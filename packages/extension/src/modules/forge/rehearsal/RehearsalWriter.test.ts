import { describe, it, expect, vi } from 'vitest';
import type { ForgeExecutorDeps } from '../ForgeExecutor.js';
import { canonicalRecordId } from '../../../core/common/existingRecordMatch.js';
import {
  opportunityOwnersSoql,
  opportunityTeamSoql,
  personContactsSoql,
} from '../../../core/common/platformRecords.js';
import { RehearsalWriter, placeholderId, rehearsalExecutorDeps } from './RehearsalWriter.js';

const prefixes: Record<string, string> = { Account: '001', Contact: '003' };
const writer = (): RehearsalWriter =>
  new RehearsalWriter(async (objectApiName) => prefixes[objectApiName] ?? null);

describe('the placeholder ids a rehearsal hands the executor', () => {
  it('is shaped as an 18-character id of the object, with a valid checksum', () => {
    const id = placeholderId('001', 0);
    expect(id).toHaveLength(18);
    expect(id.startsWith('001')).toBe(true);
    expect(canonicalRecordId(id)).toBe(id);
  });

  it('never repeats, whatever the number', () => {
    const ids = new Set(Array.from({ length: 5_000 }, (_, seq) => placeholderId('003', seq)));
    expect(ids.size).toBe(5_000);
  });

  it('carries a mark no real id holds where a real id always holds 0', () => {
    expect(placeholderId('001', 61).slice(3, 6)).toBe('RHZ');
  });

  it('takes a prefix of zeros when the target gives the object none', () => {
    expect(placeholderId(null, 1).startsWith('000RHZ')).toBe(true);
    expect(placeholderId('bad prefix', 1).startsWith('000RHZ')).toBe(true);
  });
});

describe('the writer a rehearsal hands the executor', () => {
  it('keeps each row in the order the run would create it, and answers it as created', async () => {
    const w = writer();
    const accounts = await w.insertRecords('target', 'Account', [{ Name: 'A' }, { Name: 'B' }]);
    const contacts = await w.insertRecords('target', 'Contact', [
      { LastName: 'C', AccountId: accounts[1].id },
    ]);
    expect(accounts.every((r) => r.success && r.errors.length === 0)).toBe(true);
    expect(w.rows.map((r) => [r.seq, r.objectApiName])).toEqual([
      [0, 'Account'],
      [1, 'Account'],
      [2, 'Contact'],
    ]);
    expect(w.rows[2].fields).toEqual({ LastName: 'C', AccountId: accounts[1].id });
    expect(contacts[0].id.startsWith('003')).toBe(true);
  });

  it('keeps a copy of each row, which the executor changing its own afterwards leaves alone', async () => {
    const w = writer();
    const record: Record<string, unknown> = { Name: 'A' };
    await w.insertRecords('target', 'Account', [record]);
    record['Name'] = 'changed';
    expect(w.rows[0].fields['Name']).toBe('A');
  });

  it('tells the row a placeholder stands for, by its 15 or 18 characters, and nothing else', async () => {
    const w = writer();
    const [{ id }] = await w.insertRecords('target', 'Account', [{ Name: 'A' }]);
    expect(w.rowOf(id)?.seq).toBe(0);
    expect(w.rowOf(id.slice(0, 15))?.seq).toBe(0);
    expect(w.rowOf('001000000000001AAA')).toBeUndefined();
    expect(w.rowOf(42)).toBeUndefined();
  });

  it('asks the key prefix of an object once', async () => {
    const keyPrefixOf = vi.fn(async () => '001');
    const w = new RehearsalWriter(keyPrefixOf);
    await w.insertRecords('target', 'Account', [{ Name: 'A' }]);
    await w.insertRecords('target', 'Account', [{ Name: 'B' }]);
    expect(keyPrefixOf).toHaveBeenCalledTimes(1);
  });

  it('keeps the updates the run makes after its inserts, each of one record, and sends none', async () => {
    const w = writer();
    const results = await w.updateRecords('target', 'Account', [{ Id: 'x', ParentId: 'y' }, {}]);
    expect(w.updates).toBe(2);
    expect(w.updated).toEqual([
      { seq: 0, objectApiName: 'Account', recordId: 'x', fields: { ParentId: 'y' } },
      { seq: 1, objectApiName: 'Account', recordId: '', fields: {} },
    ]);
    expect(results).toEqual([
      { id: 'x', success: true, errors: [] },
      { id: '', success: true, errors: [] },
    ]);
  });

  it('answers with no row a query that names a placeholder, and sends every other', async () => {
    const w = writer();
    const [{ id }] = await w.insertRecords('target', 'Account', [{ Name: 'A' }]);
    const query = vi.fn(async () => [{ Id: 'real' }]);
    const guarded = w.guardQueries(query);
    expect(await guarded('target', `SELECT Id FROM Account WHERE Id IN ('${id}')`)).toEqual([]);
    expect(query).not.toHaveBeenCalled();
    expect(
      await guarded('target', `SELECT Id FROM Account WHERE Id IN ('001RHZ000000099AAA')`),
    ).toEqual([{ Id: 'real' }]);
    expect(await guarded('source', 'SELECT Id FROM Account')).toEqual([{ Id: 'real' }]);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('asks the target of the records it holds alone, of a query that names those of the run beside them', async () => {
    const w = writer();
    const [account] = await w.insertRecords('target', 'Account', [{ Name: 'A' }]);
    const held = '001TGT000000001AAA';
    const query = vi.fn(async () => [{ Id: held }]);
    const read = w.guardQueries(query);

    const rows = await read(
      'target',
      `SELECT Id FROM Account WHERE Id IN ('${account.id}', '${held}')`,
    );

    expect(rows).toEqual([{ Id: held }]);
    expect(query).toHaveBeenCalledExactlyOnceWith(
      'target',
      `SELECT Id FROM Account WHERE Id IN ('${held}')`,
      undefined,
    );
  });

  it('answers what the platform writes with a row of the target alone, and of no other org', async () => {
    const w = writer();
    const [contact] = await w.insertRecords('target', 'Contact', [
      { LastName: 'B', AccountId: '001TGT000000001AAA' },
    ]);
    const read = w.guardQueries(async () => []);
    const soql = `SELECT Id, ContactId FROM AccountContactRelation WHERE ContactId IN ('${contact.id}')`;

    const [relation] = await read('target', soql);

    expect(relation['ContactId']).toBe(contact.id);
    expect(w.platformRecordOf(relation['Id'])).toBe('AccountContactRelation');
    expect(w.platformRecordOf(contact.id)).toBeUndefined();
    expect(await read('source', soql)).toEqual([]);
  });

  it('tells the rows of the run the platform writes a record with, through the records of its own', async () => {
    const w = writer();
    const [contact] = await w.insertRecords('target', 'Contact', [
      { LastName: 'B', AccountId: '001TGT000000001AAA' },
    ]);
    const [email] = await w.insertRecords('target', 'EmailMessage', [
      { Subject: 'Offer', ToAddress: 'b@example.com', RelatedToId: '001TGT000000001AAA' },
    ]);
    const [tie] = await w.insertRecords('target', 'EmailMessageRelation', [
      {
        EmailMessageId: email.id,
        RelationId: contact.id,
        RelationType: 'ToAddress',
        RelationAddress: 'b@example.com',
      },
    ]);
    const read = w.guardQueries(async () => []);
    const [task] = await read('target', `SELECT Id FROM Task WHERE WhoId IN ('${contact.id}')`);
    const [relation] = await read(
      'target',
      `SELECT Id FROM TaskRelation WHERE TaskId IN ('${String(task['Id'])}')`,
    );

    // The task written as the email is tied to the contact, and what it relates.
    for (const [objectApiName, record] of Object.entries({ Task: task, TaskRelation: relation })) {
      expect(w.writtenWith(String(record['Id']))).toEqual({
        objectApiName,
        rows: [w.rowOf(email.id), w.rowOf(tie.id)],
      });
    }
    expect(w.writtenWith(contact.id)).toBeUndefined();
  });

  it('tells the product, the opportunity and the quote a copied quote line is written with', async () => {
    const w = writer();
    const [deal] = await w.insertRecords('target', 'Opportunity', [{ Name: 'Deal' }]);
    const [quote] = await w.insertRecords('target', 'Quote', [{ OpportunityId: deal.id }]);
    await w.updateRecords('target', 'Opportunity', [{ Id: deal.id, SyncedQuoteId: quote.id }]);
    const [product] = await w.insertRecords('target', 'OpportunityLineItem', [
      { OpportunityId: deal.id, Quantity: 2 },
    ]);

    const [line] = await w.guardQueries(async () => [])(
      'target',
      `SELECT Id FROM QuoteLineItem WHERE QuoteId IN ('${quote.id}')`,
    );

    expect(w.writtenWith(String(line['Id']))).toEqual({
      objectApiName: 'QuoteLineItem',
      rows: [product, deal, quote].map(({ id }) => w.rowOf(id)),
    });
  });

  it('answers none of it to a caller that sets aside itself what the platform writes', async () => {
    const w = new RehearsalWriter(async () => null, undefined, { platform: false });
    const [contact] = await w.insertRecords('target', 'Contact', [
      { LastName: 'B', AccountId: '001TGT000000001AAA' },
    ]);
    expect(
      await w.guardQueries(async () => [])(
        'target',
        `SELECT Id FROM AccountContactRelation WHERE ContactId IN ('${contact.id}')`,
      ),
    ).toEqual([]);
  });

  it('answers the read of person accounts’ contacts as the target would: one the platform writes for a person, none for a business account', async () => {
    const w = writer();
    // A person account goes without its name, which the platform computes; a
    // business account, or one the target takes as such, with it.
    const [person, business] = await w.insertRecords('target', 'Account', [
      { LastName: 'Doe' },
      { Name: 'Acme' },
    ]);
    const held = '001Fk00000HeLdA';
    const query = vi.fn(async () => [{ Id: held, PersonContactId: '003Fk00000HeLdA' }]);

    const answer = await w.guardQueries(query)(
      'target',
      personContactsSoql([held, person.id, business.id]),
    );

    // The account the target holds is asked of the target, alone.
    expect(query).toHaveBeenCalledWith('target', personContactsSoql([held]), undefined);
    const contact = answer.find((row) => row['Id'] === person.id)?.['PersonContactId'];
    expect(answer).toEqual([
      { Id: held, PersonContactId: '003Fk00000HeLdA' },
      { Id: person.id, PersonContactId: contact },
      { Id: business.id, PersonContactId: null },
    ]);
    expect(String(contact).startsWith('003RHZ')).toBe(true);
    expect(w.personContactOf(contact)?.placeholderId).toBe(person.id);
    expect(w.writtenWith(String(contact))).toEqual({
      objectApiName: 'Contact',
      rows: [w.rowOf(person.id)],
    });
    expect(w.rowOf(contact)).toBeUndefined();
    // Read back later, the contact names no record of the target either.
    expect(
      await w.guardQueries(query)(
        'target',
        `SELECT Id FROM Contact WHERE Id = '${String(contact)}'`,
      ),
    ).toEqual([]);
  });

  describe('of an opportunity the run creates, under Team Selling and Splits', () => {
    const RUNNING_USER = '005Fk00000RuNnA';
    const MAPPED = '005Fk00000MaPpA';
    const HELD = '006Fk00000HeLdA';
    const REVENUE = '149Fk00000ReVeA';
    const team = () => {
      const w = new RehearsalWriter(
        async (objectApiName) =>
          ({ Opportunity: '006', OpportunityTeamMember: '00q', OpportunitySplit: '049' })[
            objectApiName
          ] ?? null,
        async () => RUNNING_USER,
      );
      const query = vi.fn<ForgeExecutorDeps['queryRecords']>(async (_org, soql) => {
        if (soql.includes('FROM OpportunitySplitType')) {
          return [
            { Id: REVENUE, DeveloperName: 'Revenue', IsTotalValidated: true },
            { Id: '149Fk00000OvErA', DeveloperName: 'Overlay', IsTotalValidated: false },
          ];
        }
        if (soql.startsWith('SELECT Id, OwnerId FROM Opportunity')) {
          return [{ Id: HELD, OwnerId: '005Fk00000OtHeR' }];
        }
        return [{ Id: '00qFk00000HeLdA', OpportunityId: HELD, UserId: '005Fk00000OtHeR' }];
      });
      return { w, query };
    };

    it('answers the read of its owner with the one it is sent with, or the user the run writes as', async () => {
      const { w, query } = team();
      const [unowned, owned] = await w.insertRecords('target', 'Opportunity', [
        { Name: 'Deal' },
        { Name: 'Mapped', OwnerId: MAPPED },
      ]);

      const answer = await w.guardQueries(query)(
        'target',
        opportunityOwnersSoql([HELD, unowned.id, owned.id]),
      );

      // The opportunity the target holds is asked of the target, alone.
      expect(query).toHaveBeenCalledWith('target', opportunityOwnersSoql([HELD]), undefined);
      expect(answer).toEqual([
        { Id: HELD, OwnerId: '005Fk00000OtHeR' },
        { Id: unowned.id, OwnerId: RUNNING_USER },
        { Id: owned.id, OwnerId: MAPPED },
      ]);
    });

    it("answers the read of its team with the owner's member and Revenue split the platform writes with it", async () => {
      const { w, query } = team();
      const [deal] = await w.insertRecords('target', 'Opportunity', [{ Name: 'Deal' }]);
      const guarded = w.guardQueries(query);

      const members = await guarded(
        'target',
        opportunityTeamSoql('OpportunityTeamMember', ['TeamMemberRole', 'Region__c'], [deal.id]),
      );
      const splits = await guarded(
        'target',
        opportunityTeamSoql('OpportunitySplit', ['SplitNote'], [deal.id]),
      );

      expect(members).toEqual([
        {
          Id: expect.stringMatching(/^00qRHZ/),
          OpportunityId: deal.id,
          UserId: RUNNING_USER,
          TeamMemberRole: 'Opportunity Owner',
          Region__c: null,
        },
      ]);
      expect(splits).toEqual([
        {
          Id: expect.stringMatching(/^049RHZ/),
          OpportunityId: deal.id,
          SplitOwnerId: RUNNING_USER,
          SplitTypeId: REVENUE,
          SplitNote: null,
        },
      ]);
      // Placeholders of their own, which stand for no row the run creates,
      // and which no query finds in the target.
      const member = String(members[0]['Id']);
      expect(member).not.toBe(String(splits[0]['Id']));
      expect(w.rowOf(member)).toBeUndefined();
      expect(w.writtenWith(member)?.rows).toEqual([w.rowOf(deal.id)]);
      expect(
        await guarded('target', `SELECT Id FROM OpportunityTeamMember WHERE Id = '${member}'`),
      ).toEqual([]);
    });

    it('asks the target of the team of an opportunity it holds', async () => {
      const { w, query } = team();

      const answer = await w.guardQueries(query)(
        'target',
        opportunityTeamSoql('OpportunityTeamMember', [], [HELD]),
      );

      expect(query).toHaveBeenCalledWith(
        'target',
        opportunityTeamSoql('OpportunityTeamMember', [], [HELD]),
      );
      expect(answer).toEqual([
        { Id: '00qFk00000HeLdA', OpportunityId: HELD, UserId: '005Fk00000OtHeR' },
      ]);
    });

    it('answers with none for an opportunity the run creates without an owner when the user it writes as is not known', async () => {
      const w = new RehearsalWriter(
        async () => '006',
        async () => {
          throw new Error('INVALID_SESSION_ID');
        },
      );
      const [deal] = await w.insertRecords('target', 'Opportunity', [{ Name: 'Deal' }]);

      const answer = await w.guardQueries(vi.fn(async () => []))(
        'target',
        opportunityOwnersSoql([deal.id]),
      );

      expect(answer).toEqual([]);
    });
  });
});

describe("the executor's deps for a rehearsal", () => {
  const reads = (): ForgeExecutorDeps => ({
    queryRecords: vi.fn(async () => []),
    insertRecords: vi.fn(async () => []),
    updateRecords: vi.fn(async () => []),
    upsertRecords: vi.fn(async () => []),
    describeFields: vi.fn(async () => []),
    insertFile: vi.fn(async () => ({ id: 'f', success: true, errors: [] })),
    readFileBody: vi.fn(async () => ''),
    remainingFileStorageMB: vi.fn(async () => 100),
    requestsSent: () => 7,
  });

  it('write through the rehearsal writer, never through the run’s writers', async () => {
    const run = reads();
    const w = writer();
    const deps = rehearsalExecutorDeps(run, w);
    await deps.insertRecords('target', 'Account', [{ Name: 'A' }]);
    await deps.updateRecords?.('target', 'Account', [{ Id: 'x' }]);
    expect(run.insertRecords).not.toHaveBeenCalled();
    expect(run.updateRecords).not.toHaveBeenCalled();
    expect(w.rows).toHaveLength(1);
    expect(w.updates).toBe(1);
  });

  it('leave out the upsert and every way of copying a file', () => {
    const deps = rehearsalExecutorDeps(reads(), writer());
    expect(deps.upsertRecords).toBeUndefined();
    expect(deps.insertFile).toBeUndefined();
    expect(deps.readFileBody).toBeUndefined();
    expect(deps.remainingFileStorageMB).toBeUndefined();
  });

  it('read as the run reads', async () => {
    const run = reads();
    const deps = rehearsalExecutorDeps(run, writer());
    await deps.describeFields('target', 'Account');
    await deps.queryRecords('source', 'SELECT Id FROM Account');
    expect(run.describeFields).toHaveBeenCalledWith('target', 'Account');
    expect(run.queryRecords).toHaveBeenCalledWith('source', 'SELECT Id FROM Account', undefined);
    expect(deps.requestsSent?.()).toBe(7);
  });
});
