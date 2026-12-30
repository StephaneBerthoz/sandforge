import type { CliOrgChoice } from '@sandforge/shared';

import type { StageCard, StageWords } from '../helpers/demoStage';
import type { MockOrg } from './mock-orgs';

/**
 * What the demo video is filmed on: two empty Developer Editions and what
 * their orgs would answer. Every name is made up, and every count is one the
 * product gives: CRM Starter's are the template's, the clone's are what its
 * relations put under one account, and the objects listed around that account
 * are those a Developer Edition describes, by their names and field counts.
 */

const devOrg = (alias: string): MockOrg => {
  const name = alias.toLowerCase();
  return {
    id: `org-${name}`,
    alias,
    username: `admin@${name}.example`,
    instanceUrl: `https://${name}.example.my.salesforce.com`,
    orgType: 'Developer',
    status: 'connected',
    tags: [],
  };
};

/** The org filled first, and copied from. */
export const DEV_ORG = devOrg('DevOrg');

/** The org the account is copied into, and out of which it is deleted. */
export const TEST_ORG = devOrg('TestOrg');

/** The orgs the Salesforce CLI holds: those two, and a Dev Hub it takes for production. */
export const CLI_ORGS: CliOrgChoice[] = [
  ...[DEV_ORG, TEST_ORG].map((org) => ({
    username: org.username,
    alias: org.alias,
    host: new URL(org.instanceUrl).host,
    presumed: 'developer' as const,
    registered: false,
  })),
  {
    username: 'admin@devhub.example',
    alias: 'DevHub',
    host: 'devhub.example.my.salesforce.com',
    presumed: 'production',
    registered: false,
  },
];

/** What CRM Starter writes, in the order it does: 295 records. */
export const FILL: ReadonlyArray<readonly [string, number]> = [
  ['Account', 25],
  ['Contact', 75],
  ['Product2', 10],
  ['PricebookEntry', 10],
  ['Opportunity', 50],
  ['OpportunityLineItem', 75],
  ['Case', 50],
];

/** How many records that is. */
export const FILL_TOTAL = FILL.reduce((sum, [, count]) => sum + count, 0);

/** What the fill took on two Developer orgs, start to end: 8.2 s and 8.7 s. */
export const FILL_MS = 8_400;

/** A record id of the two orgs: its object's prefix, then a counter. */
export const recordId = (prefix: string, n: number, side: 'SRC' | 'TGT' = 'SRC'): string =>
  `${prefix}${String(n).padStart(12, '0')}${side}`;

/** What one account of CRM Starter carries, and its objects' id prefixes: eight records. */
export const CLONE: ReadonlyArray<readonly [string, number, string]> = [
  ['Account', 1, '001'],
  ['Contact', 3, '003'],
  ['Case', 2, '500'],
  ['Opportunity', 2, '006'],
];

/** How many records that is. */
export const CLONE_TOTAL = CLONE.reduce((sum, [, count]) => sum + count, 0);

/** What such a clone takes on a real org, from Execute to its results: 14.6 s for five records. */
export const CLONE_MS = 14_600;

/** The account that is copied, as its preview reads it: the first fields it has a value in. */
export const ACCOUNT = {
  en: {
    Name: 'Vantor Labs',
    Type: 'Prospect',
    BillingStreet: '48 Elm St',
    BillingCity: 'Austin',
    BillingState: 'Texas',
    BillingPostalCode: '78701',
    BillingCountry: 'United States',
    Phone: '+1 512-555-0142',
  },
  fr: {
    Name: 'Valbrune SAS',
    Type: 'Prospect',
    BillingStreet: '2 rue Hoche',
    BillingCity: 'Rennes',
    BillingState: 'Bretagne',
    BillingPostalCode: '35000',
    BillingCountry: 'France',
    Phone: '+33 2 61 91 04 27',
  },
} as const;

/** The other objects a Developer Edition relates to an account, all empty here, and their fields. */
const EMPTY_AROUND: ReadonlyArray<readonly [string, number]> = [
  ['AccountCleanInfo', 114],
  ['AccountContactRole', 11],
  ['AccountPartner', 13],
  ['AIInsightValue', 18],
  ['AIRecordInsight', 21],
  ['ApprovalSubmission', 18],
  ['ApprovalWorkItem', 21],
  ['Asset', 50],
  ['AssociatedLocation', 15],
  ['AuthorizationFormConsent', 19],
  ['CampaignMember', 36],
  ['CollaborationGroupRecord', 9],
  ['CommSubscriptionConsent', 24],
  ['ContactPointAddress', 35],
  ['ContactPointEmail', 25],
  ['ContactPointPhone', 30],
  ['ContactRequest', 19],
  ['ContentDistribution', 28],
  ['Contract', 41],
  ['CreditMemo', 43],
  ['EmailMessage', 41],
  ['Entitlement', 27],
  ['Event', 49],
  ['FeedComment', 22],
  ['FeedItem', 26],
  ['FinanceBalanceSnapshot', 38],
  ['FinanceTransaction', 54],
  ['FlowRecordRelation', 10],
  ['FulfillmentOrder', 64],
  ['Invoice', 43],
  ['Lead', 62],
  ['MessagingEndUser', 25],
  ['MessagingSession', 40],
  ['Note', 12],
  ['OperatingHours', 13],
  ['OpportunityPartner', 12],
  ['Order', 57],
  ['Partner', 13],
  ['Payment', 51],
  ['PaymentAuthorization', 36],
  ['PaymentMethod', 29],
  ['RecordAction', 17],
  ['Refund', 42],
  ['ResourcePreference', 13],
  ['ReturnOrder', 59],
  ['ServiceAppointment', 66],
  ['ServiceContract', 55],
  ['ServiceResource', 17],
  ['Task', 39],
  ['UserDefinedLabelAssignment', 13],
  ['VoiceCall', 55],
  ['WebCart', 61],
  ['WorkOrder', 58],
];

/** The personal fields discovery finds on each, by their names and types. */
const PERSONAL: Readonly<Record<string, readonly string[]>> = {
  Account: ['BillingStreet', 'Phone', 'Fax'],
  Case: [
    ...['SuppliedName', 'SuppliedEmail', 'SuppliedPhone', 'ContactPhone', 'ContactMobile'],
    ...['ContactEmail', 'ContactFax'],
  ],
  Contact: [
    ...['LastName', 'FirstName', 'Salutation', 'MailingStreet', 'Phone', 'Fax', 'MobilePhone'],
    ...['HomePhone', 'OtherPhone', 'AssistantPhone', 'Email', 'Birthdate', 'EmailBouncedReason'],
  ],
};

/** Each object that holds records around the account: how many in its table, and its fields. */
const HELD_AROUND: ReadonlyArray<readonly [string, number, number]> = [
  ['Account', 25, 71],
  ['Case', 50, 46],
  ['Contact', 75, 68],
  ['Opportunity', 50, 46],
];

const node = (
  objectApiName: string,
  recordCount: number,
  fieldCount: number,
): Record<string, unknown> => ({
  objectApiName,
  label: objectApiName,
  recordCount,
  fieldCount,
  status: 'idle',
  progress: 0,
  // An object without a record is left out, as discovery leaves it.
  included: recordCount > 0,
  piiFields: PERSONAL[objectApiName] ?? [],
  anonymizeFields: PERSONAL[objectApiName] ?? [],
  level: objectApiName === 'Account' ? 0 : 1,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: fieldCount - 1,
  estimatedSizeMB: recordCount / 1000,
  estimatedApiCalls: recordCount > 0 ? 1 : 0,
  batchStrategy: 'auto',
});

const nodes = [
  ...HELD_AROUND.map(([name, records, fields]) => node(name, records, fields)),
  ...EMPTY_AROUND.map(([name, fields]) => node(name, 0, fields)),
];

/** The objects left out of the clone, one after the other as a run says it skips them. */
export const SKIPPED = EMPTY_AROUND.map(([name]) => name);

/** What discovery finds around the account. */
export const GRAPH = {
  nodes,
  edges: nodes
    .map(({ objectApiName }) => objectApiName)
    .filter((name) => name !== 'Account')
    .map((name) => ({
      sourceObject: 'Account',
      targetObject: name,
      relationshipName: 'AccountId',
      type: 'lookup',
      required: false,
    })),
  totalRecords: HELD_AROUND.reduce((sum, [, records]) => sum + records, 0),
  estimatedSizeMB: 0.2,
  estimatedDurationSeconds: 2,
  truncated: false,
};

/** The plan the extension makes of the graph: the account, then what hangs from it. */
export const PLAN = {
  waves: [
    { order: 0, objectApiNames: ['Account'], estimatedApiCalls: 1, estimatedDurationSeconds: 1 },
    {
      order: 1,
      objectApiNames: ['Contact', 'Opportunity', 'Case'],
      estimatedApiCalls: 3,
      estimatedDurationSeconds: 1,
    },
  ],
  totalRecords: GRAPH.totalRecords,
  totalApiCalls: 4,
  estimatedDurationSeconds: 2,
  cycleResolutions: [],
};

/** What an empty Developer Edition runs on the objects written: nothing. */
export const automationOf = (objects: readonly string[]): Record<string, unknown> => ({
  objectsRead: objects,
  objects: objects.map((objectApiName) => ({ objectApiName, flows: [], triggers: [] })),
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
});

/** The run of the clone, as the extension answers it. */
export function cloneRun(endedAt: number, duration: number): Record<string, unknown> {
  const ids = (prefix: string, count: number, side: 'SRC' | 'TGT'): string[] =>
    Array.from({ length: count }, (_, index) => recordId(prefix, index + 1, side));
  return {
    forgeId: `forge-${endedAt}`,
    status: 'success',
    graph: GRAPH,
    duration,
    timestamp: new Date(endedAt).toISOString(),
    idRemapCount: CLONE_TOTAL,
    idRemapTable: Object.fromEntries(
      CLONE.flatMap(([, count, prefix]) => {
        const targets = ids(prefix, count, 'TGT');
        return ids(prefix, count, 'SRC').map((source, index) => [source, targets[index]]);
      }),
    ),
    idRemapExisting: [],
    createdCount: CLONE_TOTAL,
    linkedExistingCount: 0,
    existingRecords: [],
    idRemapByObject: CLONE.map(([objectApiName, created]) => ({
      objectApiName,
      created,
      linked: 0,
    })),
    idRemapCreated: CLONE.map(([objectApiName, count, prefix]) => ({
      objectApiName,
      sourceIds: ids(prefix, count, 'SRC'),
    })),
    readByObject: CLONE.map(([objectApiName, read]) => ({ objectApiName, read })),
    failedReads: [],
    errors: [],
    truncatedObjects: [],
    // Emails and phones leave the source neutralized, unless told otherwise.
    contactPoints: {
      neutralized: true,
      fields: [
        { objectApiName: 'Account', field: 'Phone', kind: 'phone', values: 1 },
        { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 3 },
        { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 3 },
      ],
      values: 7,
    },
    anonymizedAsWritten: Object.entries(PERSONAL).map(([objectApiName, fields]) => ({
      objectApiName,
      fields,
    })),
    apiCalls: 48,
    sourceOrgId: DEV_ORG.id,
    targetOrgId: TEST_ORG.id,
  };
}

/** The order a removal deletes the clone in: the account last. */
const REMOVED = [...CLONE].reverse();

/** What the removal of the clone answers: every record it created deleted, none kept. */
export function cloneRemoval(forgeId: string, endedAt: number): Record<string, unknown> {
  return {
    forgeId,
    status: 'success',
    includeChanged: false,
    objects: REMOVED.map(([objectApiName, planned]) => ({
      objectApiName,
      planned,
      deleted: planned,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      unchecked: [],
      reasons: [],
    })),
    finishedAt: new Date(endedAt).toISOString(),
  };
}

/** The sentences of the video, in the order they are said. */
export interface DemoSentences {
  opening: string;
  import: string;
  production: string;
  empty: string;
  template: string;
  filling: string;
  filled: string;
  toForge: string;
  account: string;
  personal: string;
  kept: string;
  discover: string;
  around: string;
  review: string;
  cloning: string;
  cloned: string;
  remove: string;
  confirm: string;
  removing: string;
  removed: string;
  closing: string;
}

/** Everything the video says in one language. */
export interface DemoWords extends StageWords {
  opening: StageCard;
  closing: StageCard;
  say: DemoSentences;
}

/** The words of the English video and of the French one. */
export const WORDS: Record<'en' | 'fr', DemoWords> = {
  en: {
    lang: 'en',
    steps: ['Connect', 'Fill', 'Clone', 'Delete'],
    simulated: 'Real screens, simulated orgs',
    opening: {
      title: 'Fill an empty Salesforce org, copy one account, delete it',
      lines: ['With SandForge, in VS Code'],
    },
    closing: {
      title: 'Free, on the VS Code Marketplace',
      lines: ['Search for SandForge in the Extensions view', 'sandforge.fr'],
    },
    say: {
      opening: "SandForge's real screens. The orgs and their answers are simulated.",
      import: 'Bring in the orgs your Salesforce CLI already knows.',
      production: 'Take the two empty orgs. Production is left unticked.',
      empty: 'DevOrg is empty: fill it with demo data.',
      template: 'CRM Starter: 295 linked records, from accounts to cases.',
      filling: 'Shown in full, at the pace of a real org: about eight seconds.',
      filled: '295 records created, and one button to delete them.',
      toForge: 'Now copy one of these accounts into TestOrg.',
      account: "Paste the account's Id: SandForge shows which one it is.",
      personal: "Anonymize PII replaces the people's names, emails and phones it recognizes.",
      kept: 'Account names, cities, postal codes and texts are copied as they are.',
      discover: 'It looks for what is linked to the account. The wait is cut.',
      around: 'Contacts, cases and opportunities hold records. The rest is empty.',
      review: 'Review the clone. Nothing is written until you press Execute Forge.',
      cloning: 'The account goes first, then what hangs from it. Wait cut again.',
      cloned: 'Eight records copied: contacts under made-up names, the account under its own.',
      remove: 'Changed your mind? Delete what this run created.',
      confirm: "Only those eight records are deleted. Type the org's name to confirm.",
      removing: 'The account is deleted last. Here too, the wait is cut.',
      removed: 'All eight are gone: TestOrg is empty again.',
      closing: 'SandForge is free, on the VS Code Marketplace.',
    },
  },
  fr: {
    lang: 'fr',
    steps: ['Connecter', 'Remplir', 'Cloner', 'Supprimer'],
    simulated: 'Vrais écrans, orgs simulées',
    opening: {
      title: 'Remplir une org Salesforce vide, copier un compte, le supprimer',
      lines: ['Avec SandForge, dans VS Code'],
    },
    closing: {
      title: 'Gratuit, sur le VS Code Marketplace',
      lines: ['Cherchez SandForge dans la vue Extensions', 'sandforge.fr'],
    },
    say: {
      opening: 'Les vrais écrans de SandForge. Les orgs et leurs réponses sont simulées.',
      import: 'Importez les orgs que votre Salesforce CLI connaît déjà.',
      production: 'Prenez les deux orgs vides. La production reste décochée.',
      empty: 'DevOrg est vide\u00a0: remplissez-la de données de démonstration.',
      template: 'Kit de démarrage CRM\u00a0: 295 enregistrements liés, des comptes aux requêtes.',
      filling: "Montré en entier, au rythme d'une vraie org\u00a0: environ huit secondes.",
      filled: '295 enregistrements créés, et un bouton pour les supprimer.',
      toForge: "Copiez maintenant l'un de ces comptes dans TestOrg.",
      account: "Collez l'Id du compte\u00a0: SandForge montre duquel il s'agit.",
      personal: 'Cette case remplace noms de personnes, e-mails et téléphones reconnus.',
      kept: 'Noms de comptes, villes, codes postaux et textes sont copiés tels quels.',
      discover: "Il cherche ce qui est lié au compte. L'attente est coupée.",
      around: 'Contacts, requêtes et opportunités sont remplis. Le reste est vide.',
      review: "Relisez le clone. Rien n'est écrit avant Exécuter le Forge.",
      cloning: "Le compte d'abord, puis ce qui en dépend. Attente coupée aussi.",
      cloned: 'Huit enregistrements copiés\u00a0: contacts sous un faux nom, compte sous le sien.',
      remove: "Vous changez d'avis\u00a0? Supprimez ce que cette exécution a créé.",
      confirm: "Seuls ces huit-là sont supprimés. Tapez le nom de l'org.",
      removing: "Le compte part en dernier. Là aussi, l'attente est coupée.",
      removed: 'Les huit ont disparu\u00a0: TestOrg est de nouveau vide.',
      closing: 'SandForge est gratuit, sur le VS Code Marketplace.',
    },
  },
};
