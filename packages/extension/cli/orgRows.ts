/**
 * Every row a statement returns, for the reads of a command that ask no more
 * of them: all the pages of an org's answer, which `query` gives one at a time.
 */

import type { Connection } from 'jsforce';
import { queryAllPages } from '../src/modules/forge/queryAllPages.js';

/**
 * What reads every row of a statement over one org.
 *
 * @param conn - The org's connection.
 */
export function rowsReadFrom(
  conn: Pick<Connection, 'query' | 'queryMore'>,
): (soql: string) => Promise<Record<string, unknown>[]> {
  const pages = {
    query: async (soql: string) => conn.query<Record<string, unknown>>(soql),
    queryMore: async (url: string) => conn.queryMore<Record<string, unknown>>(url),
  };
  return async (soql) => (await queryAllPages(pages, soql)).records;
}
