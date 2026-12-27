/**
 * The words that say, just before a number, that it is a code's -- an order, a
 * ticket, a serial number -- and no phone's: "Commande 7004512345", "Order no.
 * 212-555-0123". Read for the texts of one line and for the long ones.
 */

/** What says that a number is a number's: "n°", "no.", "Nr.", "number". */
export const NUMBER_WORD = String.raw`(?:n[°ºo]|nr|num|number|nummer|num[eé]ro|n[uú]mero)`;

/**
 * "Kundennummer", "Auftragsnr.", "Factuurnummer": a code's, but for the
 * number someone is called at — a Rufnummer, a mobile's, a private one.
 */
const NUMBER_COMPOUND =
  String.raw`(?!tel|mob|\p{L}*(?:telefo|ruf|mobil|mobiel|handy|fax|gsm|whatsapp|festnetz|vast|privat|priv[eé]|b[uü]ro|` +
  String.raw`buero|notfall|nood|[ck]onta[ck]t|thuis|werk|praxis|zentral|durchwahl|doorkies|arbeit|dienst))` +
  String.raw`\p{L}+-?(?:nummer|nr)`;

/** What may stand between the word that names a code and it: "Référence interne", "Policy number is". */
export const TO_THE_CODE =
  String.raw`(?!\p{L})[\s.:#-]*(?:(?:interne?|externe?|internal|external|reading|registration)(?!\p{L})[\s.:#-]*)?` +
  String.raw`(?:${NUMBER_WORD}(?!\p{L}))?[\s.:=#-]*(?:(?:is|est|ist)(?!\p{L}))?[\s.:=#-]*$`;

/** A word that names a code, just before it: "Order 212-555-0123", "Part no. 212-555-0123". */
const CODE_BEFORE = new RegExp(
  String.raw`(?<!\p{L})(?:order|commande|cmd|bestellung|auftrag|pedido|ordine|bestelling|r[eé]f|r[eé]f[eé]rence|` +
    String.raw`referenz|referencia|lot|batch|sku|part|p\/?n|s\/?n|po|serial|s[eé]rie|model|mod[eè]le|item|article|` +
    String.raw`product|produit|invoice|facture|rechnung|factura|fattura|quote|devis|contract|contrat|vertrag|` +
    String.raw`policy|police|case|ticket|incident|dossier|tracking|colis|\p{L}*code|c[oó]digo|codice|id|ean|upc|gtin|` +
    String.raw`isbn|sire[nt]|account|acct|claim|booking|reservation|shipment|parcel|rma|wo|meter|compteur|asset|` +
    String.raw`artikel|factuur|expediente|albar[aá]n|p[oó]lizas?|vorgang|zaak|drawing|dwg|plan|material|mat[eé]riel|` +
    String.raw`mat\.|inventory|inventaire|bin|shelf|zone|cep|processo|lott?o|range|specs?|voltage|total|montant|amount|` +
    // Whose number it is says a code; whose it is alone, a phone as well.
    String.raw`(?:customer|client|kunden?|klant|cliente|registration)(?=[\s.:#-]*${NUMBER_WORD}(?!\p{L}))|` +
    String.raw`${NUMBER_COMPOUND})${TO_THE_CODE}`,
  'iu',
);

/** How far before a number the word that names a code is looked for. */
export const CODE_REACH = 40;

/**
 * Whether the text that ends where a number starts names it a code.
 *
 * @param before - That text, its last {@link CODE_REACH} characters at least.
 */
export function namesACode(before: string): boolean {
  return CODE_BEFORE.test(before);
}
