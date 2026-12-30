import { withEnglish } from '../i18n/englishNamespaces';
import { loadOnce } from './loadOnce';

/**
 * What SandForge refuses is said by the words of every module: more than a
 * page parses before it paints, so fetched by the first refusal shown.
 */
export const loadRefusalWords = loadOnce(withEnglish(() => import('./refusalWords'), ['refusals']));
