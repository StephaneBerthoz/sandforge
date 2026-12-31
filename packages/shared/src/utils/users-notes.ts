import type { SaidReason } from './removal-reasons.js';

const ITS_USER = '{{user}}: {{thing}}: run {{run}} was stopped as it ';

/**
 * What a run of an org's users says of the calls the run it replaces never got
 * an answer of, each sentence with the key a page words it by: read by
 * `actNote`, with the notes of the other acts. They are apart from those, which
 * speak of records: what these say to take back is an access.
 */
export const USERS_NOTES: readonly SaidReason[] = [
  [
    'actNotes.users.unended',
    'run {{run}} never ended, and its file, kept by a version before 1.96.0, does not say what ' +
      'it was giving as it stopped: look in Setup at the permission sets, the groups, the ' +
      'profile and the activation of {{people}}',
  ],
  [
    'actNotes.users.unanswered',
    /^runs? (?<sentBy>\d+(?: and \d+)*) never read the answer of a call that had (?<count>\d+) change\(s\) to make: (?<made>\d+) of them read in the org, and taken as the run's$/,
  ],
  [
    'actNotes.users.addressAsked',
    'run {{run}} was stopped as it asked the address of {{people}} back: Salesforce may have ' +
      'mailed each a link, which nothing takes back',
  ],
  [
    'actNotes.users.unheld',
    'the file of run {{run}} holds nothing of {{people}}, whom such a call was to change: look ' +
      'in Setup at {{things}}',
  ],
  // Per user, what nobody can tell of one change.
  [
    'actNotes.users.stillComing',
    `${ITS_USER}wrote it; the org does not hold it, and may still be at it until {{until}}: a ` +
      'removal after that reads it again',
  ],
  [
    'actNotes.users.accessUnread',
    `${ITS_USER}gave it, and the org would not say whether the user has it ({{why}}): a removal ` +
      'reads it again',
  ],
  [
    'actNotes.users.undated',
    `${ITS_USER}gave it, and the org dates it from no time it says, not from that call: take it ` +
      'back in Setup if nobody else gave it',
  ],
  [
    'actNotes.users.datedElsewhere',
    `${ITS_USER}gave it, and the org dates it {{since}}, not from that call: take it back in ` +
      'Setup if nobody else gave it',
  ],
  ['actNotes.users.more', 'and {{count}} more'],
];
