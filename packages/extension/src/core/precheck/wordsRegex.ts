/**
 * One of the phrases given, standing as words of their own in a lowercased
 * label or in the words of an API name. A letter on either side, accented
 * ones included, makes it part of another word: `Unisex__c` and Essex hold no
 * sex, and a word boundary would not see past an accented letter.
 */
export function wordsRegex(...phrases: string[]): RegExp {
  return new RegExp(`(?<![a-z\u00e0-\u00ff])(?:${phrases.join('|')})(?![a-z\u00e0-\u00ff])`);
}
