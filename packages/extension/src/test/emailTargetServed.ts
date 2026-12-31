/**
 * An {@link EmailTarget} at the end of a connection of the product: what a
 * writer creates goes through all a real call does (`proxiedConnection.ts`).
 *
 * Lives under `src/test/`: a helper, not a suite.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connection } from 'jsforce';
import { recordWriteHeaders } from '@sandforge/shared';
import { toSaveOutcomes, type SaveOutcome } from '../core/common/existingRecordMatch.js';
import { proxiedConnection } from '../core/connection/proxiedConnection.js';
import { orgOverTls } from './companyProxy.js';
import type { EmailTarget, Inserted } from './emailTarget.js';

type Row = Record<string, unknown>;

/** A call that creates records, as it came. */
export interface CreationSeen {
  readonly objectApiName: string;
  readonly rows: number;
  readonly allOrNone: boolean;
}

/** What {@link served} gives. */
export interface Served {
  readonly conn: Connection;
  /** The calls that created records, in order. */
  readonly calls: CreationSeen[];
  /** Create records as a writer does: a call of them all, whose rows the org may refuse one by one. */
  readonly insert: (objectApiName: string, rows: Row[]) => Promise<SaveOutcome[]>;
  readonly close: () => void;
}

/** A row of an answer, as the REST API writes it. */
const inRest = ({ id, success, errors, errorDetails }: Inserted): Row => ({
  ...(success ? { id } : {}),
  success,
  errors: errorDetails ?? errors.map((message) => ({ statusCode: 'UNKNOWN', message, fields: [] })),
});

/** `target` over TLS, and a connection of the product to it. */
export async function served(target: EmailTarget): Promise<Served> {
  const calls: CreationSeen[] = [];
  const created = (body: Row): Row[] => {
    const allOrNone = body['allOrNone'] === true;
    const records = body['records'] as Row[];
    const { type } = records[0]['attributes'] as { type: string };
    const rows = records.map(({ attributes: _, ...row }) => row);
    calls.push({ objectApiName: type, rows: rows.length, allOrNone });
    return (allOrNone ? target.insertTogether(type, rows) : target.insert(type, rows)).map(inRest);
  };
  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let text = '';
    for await (const chunk of request) text += String(chunk);
    const soql = new URL(request.url ?? '', 'https://org').searchParams.get('q');
    const records = soql === null ? undefined : target.query(soql);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify(
        records
          ? { totalSize: records.length, done: true, records }
          : created(JSON.parse(text) as Row),
      ),
    );
  };
  const org = await orgOverTls((request, response) => void answer(request, response));
  const conn = await proxiedConnection(
    { instanceUrl: `https://127.0.0.1:${org.port}`, accessToken: 'token', version: '66.0' },
    {},
  );
  return {
    conn,
    calls,
    insert: async (objectApiName, rows) =>
      toSaveOutcomes(
        await conn.sobject(objectApiName).create(rows, { headers: recordWriteHeaders() }),
        objectApiName,
      ),
    close: () => org.close(),
  };
}
