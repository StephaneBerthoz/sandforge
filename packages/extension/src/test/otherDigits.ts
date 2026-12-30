/**
 * The scripts a phone number is typed in besides 0 to 9, and a text with its
 * digits typed in one of them: what the tests of the texts and the fields
 * SandForge reads for a number give it.
 */
export const OTHER_DIGITS: Readonly<Record<string, string>> = {
  'Arabic-Indic': '٠١٢٣٤٥٦٧٨٩',
  Persian: '۰۱۲۳۴۵۶۷۸۹',
  Devanagari: '०१२३४५६७८९',
  'full-width': '０１２３４５６７８９',
  // Each takes two code units: what is found after one stands further in the text.
  'bold sans-serif': '𝟬𝟭𝟮𝟯𝟰𝟱𝟲𝟳𝟴𝟵',
};

/** A text with its digits 0 to 9 typed in the script whose ten digits are `digits`. */
export function typedIn(digits: string, text: string): string {
  const ten = [...digits];
  return text.replace(/[0-9]/g, (digit) => ten[Number(digit)]);
}
