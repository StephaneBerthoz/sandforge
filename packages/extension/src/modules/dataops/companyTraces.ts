/**
 * Whether a field gives back the company or the person whose name is
 * replaced beside it: its website, a profile on a social network, the name it
 * trades under, its ticker symbol, its D-U-N-S number. An account renamed
 * `fake_1f0c…` beside `https://www.its-own-site.com` was renamed for nothing.
 *
 * A link is a website's or a profile's by the words of its API name. One to a
 * document, a ticket, a campaign, a product, a pull request, the plan of a
 * site or a video says nothing of who the record is, and stays; so does a
 * link whose name does not say what it opens.
 *
 * Pure: a name and a type in, what the field is out.
 */

import { apiNameWords } from '../../core/precheck/PIIDetector.js';

/** What a field that gives back a company or a person is. */
export type CompanyTrace =
  /** The name a company trades under. */
  | 'company_name'
  /** The page of a company or of a person. */
  | 'website'
  /** What a register or a market knows a company by. */
  | 'company_identifier';

/** The platform's own, by their API names: the name D&B gives a company, its numbers there and on a market. */
const STANDARD: ReadonlyMap<string, CompanyTrace> = new Map([
  ['Tradestyle', 'company_name'],
  ['TickerSymbol', 'company_identifier'],
  ['DunsNumber', 'company_identifier'],
  ['CompanyDunsNumber', 'company_identifier'],
]);

/** A website, in the words of an API name, in the languages the names of people are read in. */
const WEBSITE =
  /\b(?:web ?sites?|web ?page|home ?page|site (?:web|internet)|sitio web|pagina web|sito web|web ?seite|internet ?seite)\b/;

/** A page of a website, which a text keeps for the one someone came from: "/pricing". */
const PAGE_OF_A_WEBSITE = /\b(?:web ?page|web ?site page)\b/;

/** A site, for a link alone: a text named so is a place, an account's `Site`. */
const SITE = /\bsite\b/;

/** The link of a company: `Company_URL__c`, `Account_Link__c`. */
const COMPANY_LINK =
  /\b(?:company|corporate|employer|entreprise|societe|firmen?|empresa) (?:url|link|web|lien|enlace)\b/;

/** A social network. */
const NETWORK =
  /\b(?:linked ?in|twitter|face ?book|insta(?:gram)?|xing|you ?tube|tik ?tok|viadeo|git ?hub|bluesky|mastodon|snapchat|pinterest|vimeo)\b/;

/** A profile, for a link alone: a text named so holds the id of a user's profile as well. */
const PROFILE = /\b(?:profile|profil|perfil|profilo)\b/;

/** What a link opens that is not a company's nor a person's page. */
const OF_SOMETHING_ELSE =
  /\b(?:docs?|documents?|files?|folder|attachments?|contracts?|invoices?|quotes?|orders?|tickets?|cases?|issues?|jira|campaigns?|ads?|adverts?|posts?|articles?|products?|items?|surveys?|forms?|landing|tracking|webhook|callback|api|endpoint|redirect|login|logo|reports?|dashboard|meetings?|events?|jobs?|offers?|unsubscribe|checkout|payments?|maps?|videos?|templates?|security|permission|user|embed|embedded|datasheet|brochure|wiki|intranet|share ?point|one ?drive|google drive|dropbox|confluence|notion|git ?lab|bitbucket)\b/;

/**
 * What a link opens where a word stands beside the page's: a pull request on
 * GitHub, the plan of a site, a risk profile. The same word says nothing
 * beside another: a branch has a website, a profile a photo.
 */
const WORK_BESIDE: ReadonlyArray<readonly [page: RegExp, beside: RegExp]> = [
  [
    /\bgit ?hub\b/,
    /\b(?:prs?|pull|merge|repos?|repository|repositories|commits?|branch|branches|releases?|gists?|projects?|workflows?|actions?|code|tags?)\b/,
  ],
  [/\byou ?tube\b/, /\b(?:playlists?|clips?|watch|training|tutorials?)\b/],
  [
    SITE,
    /\b(?:photos?|images?|pictures?|plans?|plannings?|inspections?|tests?|visits?|visites?|layouts?|drawings?|access|safety)\b/,
  ],
  [PROFILE, /\b(?:risk|credit|load|performance|usage|data)\b/],
];

/** A video, which a link to Vimeo opens but where it says whose channel. */
const VIDEO = /\bvimeo\b/;
const CHANNEL = /\b(?:channel|profile|profil|page|account|chaine|kanal|canal)\b/;

/** Whether a link or a text opens something of the work, by the words of its name. */
function opensWork(words: string): boolean {
  return (
    OF_SOMETHING_ELSE.test(words) ||
    (VIDEO.test(words) && !CHANNEL.test(words)) ||
    WORK_BESIDE.some(([page, beside]) => page.test(words) && beside.test(words))
  );
}

/** What may stand beside a website or a network in the name of a text that holds its address. */
const BESIDE_IT: ReadonlySet<string> = new Set(
  (
    'url link web site page profile profil perfil handle account username personal company ' +
    'corporate official text'
  ).split(' '),
);

/** Whether a text's name says a page and nothing else of it: `LinkedIn_URL__c`, never `LinkedIn_Status__c`. */
function namesItsPageAlone(words: string): boolean {
  const beside = words.replace(WEBSITE, '').replace(NETWORK, '');
  return beside.split(/\s+/).every((word) => word === '' || BESIDE_IT.has(word));
}

/**
 * What a field that gives back a company or a person is, or `undefined`.
 *
 * @param apiName - The field's API name.
 * @param type - Its Salesforce type, in lower case.
 */
export function companyTraceOf(apiName: string, type: string): CompanyTrace | undefined {
  if (type !== 'url' && type !== 'string') return undefined;
  const standard = STANDARD.get(apiName);
  if (standard !== undefined) return standard;
  const words = apiNameWords(apiName).join(' ');
  if (type === 'url') {
    const opens = [WEBSITE, SITE, COMPANY_LINK, NETWORK, PROFILE].some((page) => page.test(words));
    return opens && !opensWork(words) ? 'website' : undefined;
  }
  // A text holds the address of a page where its name says that and nothing else.
  const page = (WEBSITE.test(words) && !PAGE_OF_A_WEBSITE.test(words)) || NETWORK.test(words);
  return page && namesItsPageAlone(words) && !opensWork(words) ? 'website' : undefined;
}
