/**
 * Why a run left out the classic encrypted fields it named: `who` reads them
 * masked, lacking View Encrypted Data; or, `unread`, the org's own words, it
 * would not say whether `who` has it. Said as lacking, a read cut short sent
 * its reader to grant a permission the user already holds.
 */
export function encryptedViewWords(unread: string | undefined, who = 'the user'): string {
  return unread === undefined
    ? `${who} lacks View Encrypted Data`
    : `whether ${who} has View Encrypted Data could not be read (${unread})`;
}
