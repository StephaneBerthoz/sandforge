import { describe, expect, it, vi } from 'vitest';
import type { UpdateResult } from '../ForgeExecutor.js';
import { shareAsTheSource } from './fileSharing.js';
import type { FileSharing } from './fileSharing.js';

/** Salesforce's words for a link to an account, whose permission it does not let change. */
const ACCOUNT_REFUSAL =
  'INSUFFICIENT_ACCESS_OR_READONLY: The sharing type cannot be updated because updates are not ' +
  'currently supported for the linked Entity type.';

/** A target whose link to `001NEW1` or `500NEW1` shares the file as `made`. */
function target(made: FileSharing, refused: (row: Record<string, unknown>) => string | undefined) {
  const query = vi.fn(async () => [
    { Id: '06ATGT1', ShareType: made.shareType, Visibility: made.visibility },
  ]);
  const update = vi.fn(async (rows: Record<string, unknown>[]): Promise<UpdateResult[]> =>
    rows.map((row) => {
      const why = refused(row);
      return { id: String(row['Id']), success: why === undefined, errors: why ? [why] : [] };
    }),
  );
  return { query, update };
}

describe('shareAsTheSource', () => {
  it('gives the users of a record the access to its file they have in the source', async () => {
    const org = target({ shareType: 'V', visibility: 'AllUsers' }, () => undefined);

    const said = await shareAsTheSource({
      ...org,
      documentId: '069NEW1',
      publishedOn: '500NEW1',
      source: { shareType: 'I', visibility: 'AllUsers' },
      refusedAccess: new Map(),
    });

    expect(org.update.mock.calls).toEqual([[[{ Id: '06ATGT1', ShareType: 'I' }]]]);
    expect(said).toEqual([]);
  });

  it('writes nothing where the target shares it as the source does', async () => {
    const org = target({ shareType: 'V', visibility: 'InternalUsers' }, () => undefined);

    const said = await shareAsTheSource({
      ...org,
      documentId: '069NEW1',
      publishedOn: '500NEW1',
      source: { shareType: 'V', visibility: 'InternalUsers' },
      refusedAccess: new Map(),
    });

    expect(org.update).not.toHaveBeenCalled();
    expect(said).toEqual([]);
  });

  it('still hides a file from the users of a site on an account, whose link keeps its access', async () => {
    const org = target({ shareType: 'V', visibility: 'AllUsers' }, (row) =>
      'ShareType' in row ? ACCOUNT_REFUSAL : undefined,
    );
    const refusedAccess = new Map<string, string>();
    const share = (documentId: string) =>
      shareAsTheSource({
        ...org,
        documentId,
        publishedOn: '001NEW1',
        source: { shareType: 'I', visibility: 'InternalUsers' },
        refusedAccess,
      });

    const said = [await share('069NEW1'), await share('069NEW2')];

    // The access is asked of the first file only: Salesforce refuses it of every account.
    expect(org.update.mock.calls).toEqual([
      [[{ Id: '06ATGT1', Visibility: 'InternalUsers' }]],
      [[{ Id: '06ATGT1', ShareType: 'I' }]],
      [[{ Id: '06ATGT1', Visibility: 'InternalUsers' }]],
    ]);
    const note =
      'Those who see it from the record it was published on may view it, where the source lets ' +
      `them do with it what they may do with the record: ${ACCOUNT_REFUSAL} To change it in the ` +
      'target, open the file there, then Share.';
    expect(said).toEqual([[note], [note]]);
  });

  it('asks again for the next file of a refusal that is not about the kind of record', async () => {
    const org = target({ shareType: 'V', visibility: 'AllUsers' }, () => 'UNABLE_TO_LOCK_ROW');
    const refusedAccess = new Map<string, string>();
    const share = () =>
      shareAsTheSource({
        ...org,
        documentId: '069NEW1',
        publishedOn: '500NEW1',
        source: { shareType: 'I', visibility: 'AllUsers' },
        refusedAccess,
      });

    await share();
    await share();

    expect(org.update).toHaveBeenCalledTimes(2);
  });

  it('says in words who sees a file the target would not hide, and what to do of it', async () => {
    const org = target({ shareType: 'V', visibility: 'AllUsers' }, () => 'INVALID_FIELD: no.');

    const said = await shareAsTheSource({
      ...org,
      documentId: '069NEW1',
      publishedOn: '500NEW1',
      source: { shareType: 'V', visibility: 'InternalUsers' },
      refusedAccess: new Map(),
    });

    expect(said).toEqual([
      'Seen, from the record it was published on, by everyone who can see the record, the users ' +
        'of a site included, where the source shows it to internal users only, no user of a ' +
        'site: INVALID_FIELD: no. To change it in the target, open the file there, then Share.',
    ]);
  });

  it('says it may be shared otherwise when the link cannot be read back', async () => {
    const update = vi.fn(async () => []);

    const said = await shareAsTheSource({
      query: async () => {
        throw new Error('QUERY_TIMEOUT');
      },
      update,
      documentId: '069NEW1',
      publishedOn: '500NEW1',
      source: { shareType: 'V', visibility: 'InternalUsers' },
      refusedAccess: new Map(),
    });

    expect(update).not.toHaveBeenCalled();
    expect(said).toEqual([
      'How it is shared on the record it was published on could not be read back, so it may ' +
        'differ from the source: QUERY_TIMEOUT. To change it in the target, open the file there, ' +
        'then Share.',
    ]);
  });
});
