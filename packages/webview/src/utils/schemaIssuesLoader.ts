import { withEnglish } from '../i18n/englishNamespaces';
import { loadOnce } from './loadOnce';

/**
 * What a schema refuses is said by the rules of every module: more than a page
 * parses before it paints, so fetched by the first refusal shown.
 */
export const loadSchemaIssues = loadOnce(
  withEnglish(() => import('./schemaIssueWords'), ['schemaIssues']),
);
