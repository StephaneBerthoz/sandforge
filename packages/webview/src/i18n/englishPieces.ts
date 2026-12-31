type Catalogue = typeof import('./locales/en.json');

/** A namespace of the English catalogue: one of its top-level entries. */
export type EnglishNamespace = keyof Catalogue;

/** The sections of a namespace: its entries that hold keys of their own. */
type SectionOf<N extends EnglishNamespace> = {
  [S in keyof Catalogue[N]]: Catalogue[N][S] extends string ? never : S;
}[keyof Catalogue[N]];

/** Pieces by name, `<namespace>-<what says it>`, each with sections of that namespace. */
export type PieceList = {
  readonly [N in EnglishNamespace as `${N}-${string}`]: readonly SectionOf<N>[];
};

/**
 * The pieces of the English catalogue: sections of a namespace loaded apart
 * from the rest of it, each piece in a chunk of its own (`englishCatalogue` in
 * vite.config.ts).
 *
 * A page brings its namespace before it paints, and brought with it the words
 * of every tab, run and result past its first screen: DataOps parsed 117 kB of
 * English for a screen that says 15 of them. What a part alone says is named
 * by that part, as it names a namespace (`withEnglish`), and comes with it.
 *
 * No key moves: a piece is read out of en.json where it is, and added back
 * under its namespace once loaded, so `t('dataops.verify.…')` reads the same.
 * A piece is named after its namespace, then after what says it. Each is a
 * request, so sections said together share one. A section left out of this
 * list comes with its namespace; one listed is in its piece alone, and
 * src/PanelRouter.english.test.ts reads which parts have to name it.
 */
export const ENGLISH_PIECES = {
  // The line under a refused row, and why a removal left a record: said by a
  // run's results. The rest of `common` is what every panel starts with
  // (panelCatalogue.ts), and stays there.
  'common-rowNote': ['rowNote'],
  // What every tab of DataOps says of what it does: what the org runs as it
  // writes, the backups and slices it takes, what it checks and is refused.
  'dataops-acts': [
    'automation',
    'backupStatus',
    'history',
    'notHere',
    'readRefused',
    'refused',
    'restoreConfirm',
    'restoreLeftOut',
    'slices',
    'snapshot',
    'templateEditor',
    'templateLibrary',
    'verify',
  ],
  // The scan of Cleanup, and how filled each field is.
  'dataops-cleanup': ['cleanupScan', 'qualityScan'],
  // A masking alone: its preview, its confirmation, what waits for a resume.
  'dataops-masking': [
    'anonymizeConfirm',
    'asCode',
    'frameworks',
    'maskingEnded',
    'neverChanged',
    'noResume',
    'preview',
    'ruleTypes',
    'waiting',
  ],
  // What the org and this machine hold of a person, and what is deleted of it.
  'dataops-people': ['copies', 'dsr', 'dsrLog', 'inventory', 'objectPicker', 'removal', 'tied'],
  // The errors a page words itself, in place of the host's message or in a
  // sentence of its own. What an error means and what to do next, said under
  // the org's words, stays in the namespace, which the first hint shown fetches
  // (`components/ui/hintWords.ts`): 50 kB every page parsed before it painted.
  'errors-told': [
    'certificateExpired',
    'certificateNotTrusted',
    'certificateWrongName',
    'checkpointRefused',
    'cliLoginEnded',
    'emailsNotAccepted',
    'inFlightUnread',
    'jobUnderway',
    'journalGone',
    'matchKeyEmpty',
    'noCliOrgs',
    'notRecorded',
    'orgAddressEmpty',
    'orgAnsweredPage',
    'orgAuthExpired',
    'orgNotReached',
    'orgTemporarilyUnreachable',
    'orgUnavailable',
    'proxyAddressUnreadable',
    'proxyNotReached',
    'proxyNotTls',
    'proxyRefused',
    'runNotInHistory',
    'scratchOrgExpired',
    'seedConfirmationUnavailable',
    'syncConfirmationUnavailable',
    'syncEarlierUnread',
    'syncEmailsExceeded',
    'syncStorageExceeded',
    'syncWriteDeclined',
    'targetLost',
    'tlsFailed',
    'unreadJobs',
  ],
  // A load and a replay of a checkpoint: what their preview and their report
  // say, what one that was stopped left to do, and what takes them back out of
  // their org. The page opens on Extract.
  'frozen-load': ['preview', 'reloadRefused', 'removal', 'report', 'stoppedLeft'],
  // The line of a run and the step it is at, with the notes that end it: said
  // by the panel that lists the runs, and by the pages that follow one of theirs.
  'monitor-liveOps': ['liveOps'],
  // What a run wrote, left out and had refused, listed once it has ended. What
  // is said before one, or on a page's first screen, stays in the namespace.
  'runResults-written': [
    'articles',
    'currencies',
    'heldInKeys',
    'linkedWithout',
    'owners',
    'prices',
    'recordTypeGiven',
    'sentAgainForALock',
    'smallerCalls',
    'textsCut',
    'writtenWithoutFields',
  ],
  // What a run of Sync, or a simulation of one, wrote, matched and left out.
  'sync-results': [
    'earlierCopies',
    'history',
    'matchKey',
    'matchedOnly',
    'related',
    'writeCheck',
    'written',
  ],
} as const satisfies PieceList;

/** A piece of a namespace, by its name. */
export type EnglishPiece = keyof typeof ENGLISH_PIECES;

/** What a loader names: a namespace, without its pieces, or a piece of one. */
export type EnglishName = EnglishNamespace | EnglishPiece;

const PIECES: Readonly<Record<string, readonly string[] | undefined>> = ENGLISH_PIECES;

/** The namespace `name` is of: itself, or the one a piece is taken out of. */
export function namespaceOf(name: string): string {
  return name.split('-')[0];
}

/** The sections a piece holds; undefined of a namespace. */
export function sectionsOfPiece(name: string): readonly string[] | undefined {
  return PIECES[name];
}

/** The sections of `namespace` that its pieces hold, and its own chunk does not. */
export function sectionsApart(namespace: string): string[] {
  return Object.entries(ENGLISH_PIECES).flatMap(([piece, sections]) =>
    namespaceOf(piece) === namespace ? [...sections] : [],
  );
}

/**
 * What the chunk of `name` holds: the sections of a piece, or a namespace
 * less those of its pieces. Undefined of a name the catalogue does not have.
 */
export function englishOf(
  name: string,
  catalogue: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  const strings = catalogue[namespaceOf(name)];
  if (typeof strings !== 'object' || strings === null) return undefined;
  const piece = sectionsOfPiece(name);
  if (!piece && namespaceOf(name) !== name) return undefined;
  const apart = sectionsApart(name);
  return Object.fromEntries(
    Object.entries(strings).filter(([key]) => (piece ? piece.includes(key) : !apart.includes(key))),
  );
}
