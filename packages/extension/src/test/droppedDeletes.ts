/**
 * An org of the memory whose deletes go over a connection of the product that
 * drops, and which reads it as Salesforce answers it: what a removal meets
 * when the network breaks its delete, and someone works in the org meanwhile.
 */
import { sendingAgain } from '../core/connection/sentAgain.js';
import type { Answer, Request } from '../core/connection/seenInTheOrg.js';
import { MemoryRemovalOrg } from './memoryRemovalOrg.js';

const API = 'https://org.example.com/services/data/v66.0/';

/** The objects it names by the first characters of their ids. */
const PREFIXES = { Account: '001', Contact: '003' } as const;

const answered = (body: unknown): Answer => ({
  statusCode: 200,
  headers: { date: new Date().toUTCString() },
  body: JSON.stringify(body),
});

/** How a delete is dropped: nothing of it done, or done and its answer lost. */
export type DroppedDelete = 'before' | 'after';

/** The memory org, its deletes dropped as told. */
export class DroppedDeletesOrg extends MemoryRemovalOrg {
  /** How the next deletes are dropped, one each. */
  drops: DroppedDelete[] = [];
  /** What someone does in the org as one is, once. */
  meanwhile?: () => void;
  /** The ids of each delete that reached the connection, lost ones included. */
  readonly sent: string[][] = [];

  private readonly calls = sendingAgain((request) => this.carry(request));

  private async carry({ method, url }: Request): Promise<Answer> {
    if (method === 'DELETE') return this.delete(new URL(url).searchParams.get('ids') ?? '');
    if (url === API) {
      return answered({ identity: `${API}id/00D000000000001AAA/${await this.userId()}` });
    }
    if (url === `${API}sobjects`) {
      const sobjects = Object.entries(PREFIXES).map(([name, keyPrefix]) => ({
        name,
        keyPrefix,
        queryable: true,
      }));
      return answered({ sobjects });
    }
    const { pathname, searchParams } = new URL(url);
    const soql = searchParams.get('q') ?? '';
    const read = await (pathname.endsWith('/queryAll') ? this.queryAll(soql) : this.query(soql));
    return answered(read);
  }

  private async delete(list: string): Promise<Answer> {
    const ids = list.split(',');
    this.sent.push(ids);
    const drop = this.drops.shift();
    const answer = drop === 'before' ? undefined : await super.destroy('', ids);
    if (drop === undefined) return answered(answer);
    this.meanwhile?.();
    this.meanwhile = undefined;
    throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  }

  override async destroy(_objectApiName: string, ids: string[]): Promise<unknown> {
    const url = `${API}composite/sobjects?ids=${ids.join(',')}`;
    const { body } = await this.calls.again({ method: 'DELETE', url, headers: {} }, {});
    return JSON.parse(body);
  }
}
