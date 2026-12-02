import * as z from 'zod';

import {
  SOQL_ROOT_ORDER_BY_MAX,
  SOQL_WHERE_FRAGMENT_MAX,
  endsNoStatement,
  ordersByFieldPaths,
} from '../utils/soqlRoot.js';

/**
 * A SOQL condition, without WHERE, as Forge sends one into a statement of its
 * own: 512 characters at most, no comment marker even inside a quoted value,
 * no trailing semicolon, which would end the statement it goes into. The
 * condition itself is free: whoever runs the clone writes their own. Takes
 * what `isSoqlWhereFragment` takes.
 */
export const soqlWhereFragmentSchema = z
  .string()
  .min(1)
  .max(SOQL_WHERE_FRAGMENT_MAX)
  .refine(endsNoStatement, {
    message: 'SOQL filter must not contain comment markers (--, /*, */) or trailing semicolon',
  });

/**
 * An ORDER BY, without the keywords, as a clone from a query sends it into
 * its statement: field paths, each with ASC or DESC and NULLS FIRST or LAST,
 * separated by commas, 200 characters at most. Nothing else — no function,
 * no literal —, so nothing in it can change the statement it goes into.
 * Takes what `isSoqlOrderBy` takes.
 */
export const soqlOrderBySchema = z
  .string()
  .min(1)
  .max(SOQL_ROOT_ORDER_BY_MAX)
  .refine(ordersByFieldPaths, {
    message:
      'An ORDER BY takes field paths, each with ASC or DESC and NULLS FIRST or LAST, separated by commas',
  });
