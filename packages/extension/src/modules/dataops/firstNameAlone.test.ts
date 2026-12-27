import { describe, expect, it } from 'vitest';
import { namesThemAlone } from './firstNameAlone.js';

/** Whether the first name, where it stands in the text, names its person. */
function named(text: string, first: string): boolean {
  const start = text.toLowerCase().indexOf(first.toLowerCase());
  expect(start, `${first} in ${text}`).toBeGreaterThanOrEqual(0);
  return namesThemAlone(text, start, start + first.length);
}

describe('namesThemAlone', () => {
  it.each([
    ['Rappeler Marie demain', 'Marie'],
    ['Marie a rappelé', 'Marie'],
    ['RAPPELER MARIE DEMAIN', 'MARIE'],
    ['Call Marie Monday', 'Marie'],
    ['Call Back Marie About Renewal', 'Marie'],
    ["Suite à l'appel d'Élodie", 'Élodie'],
    ['suivi-Marie', 'Marie'],
    ['Marie/Paul', 'Marie'],
    ['Seen with Jean-Pierre', 'Jean-Pierre'],
    // A word of French, Spanish or Italian takes no capital of its own.
    ['Rappeler Pierre demain', 'Pierre'],
    ['Pierre a rappelé', 'Pierre'],
    ['Réunion avec Victoire et Marine', 'Marine'],
    ['Llamar a Luz mañana', 'Luz'],
    // One that is a town's or a country's too, beside a word that says someone.
    ['Rappeler Florence demain', 'Florence'],
    ['Call Charlotte Monday', 'Charlotte'],
    ['Florence a rappelé', 'Florence'],
    ['Nancy nous a écrit', 'Nancy'],
    ['Victoria called about it', 'Victoria'],
    ['Bonjour Lorraine, merci', 'Lorraine'],
    ['Cordialement,\nFlorence', 'Florence'],
    ["Suite à l'appel de Florence", 'Florence'],
    ['Mrs. Georgia Dupont', 'Georgia'],
    ['Réunion avec Jordan', 'Jordan'],
    ['APPELER NANCY', 'NANCY'],
    // A word with its capital after it, or a verb that is a street's elsewhere.
    ['Place Marie on hold', 'Marie'],
    ['Route Marie to billing', 'Marie'],
    ['Bitte Thomas Angebot schicken', 'Thomas'],
    ['Ask Thomas cook options', 'Thomas'],
  ])('takes a first name with its capital for the person: %s, %s', (text, first) => {
    expect(named(text, first)).toBe(true);
  });

  it.each([
    // In lower case, a verb or a word of any text.
    ['rappeler marie demain', 'marie'],
    // Words a title or a sentence of English writes with a capital, and German nouns.
    ['Dean of Students', 'Dean'],
    ['Call Dean tomorrow', 'Dean'],
    ['Summer Sale kickoff', 'Summer'],
    ['Grant request to approve', 'Grant'],
    ['Will call back', 'Will'],
    ['Open Case for review', 'Case'],
    ['Due in May', 'May'],
    ['Lieferung im August', 'August'],
    // Towns, countries, tools and holidays.
    ['Visit of the Paris office', 'Paris'],
    ['Livraison France entière', 'France'],
    ['Fermeture de Noël', 'Noël'],
    ['Siri integration', 'Siri'],
    ['Livraison à Nancy vendredi', 'Nancy'],
    ['Agence Lorraine, devis 12', 'Lorraine'],
    ['Ship to Victoria, BC', 'Victoria'],
    ['Hôtel à Lourdes', 'Lourdes'],
    ['Salon de Milan 2027', 'Milan'],
    ['Florence warehouse', 'Florence'],
    ['Flight to Charlotte', 'Charlotte'],
    ['Virginia sales tax', 'Virginia'],
    ['Georgia permit, page 2', 'Georgia'],
    ['Export to Chad', 'Chad'],
    ['Port of Adelaide', 'Adelaide'],
    ['Madison plant', 'Madison'],
    ['Phoenix, AZ', 'Phoenix'],
    ['Customs form for Israel', 'Israel'],
    // A brand or someone else known by both names, and what is named after them.
    ['Thomas Cook voucher', 'Thomas'],
    ['Philip Morris contract', 'Philip'],
    ['THOMAS COOK VOUCHER', 'THOMAS'],
    ['place Victor Hugo', 'Victor'],
    ['12 rue Victor, Lyon', 'Victor'],
    ['Boulevard Marie Stuart', 'Marie'],
    ['Place Henri Dunant', 'Henri'],
    ['Lycée Simone Veil', 'Simone'],
    ['Calle Alberto Aguilera 3', 'Alberto'],
    ['14 Catherine Street', 'Catherine'],
    ['Lydia Avenue, Sheffield', 'Lydia'],
    // A title no list holds.
    ['Provost of Students', 'Provost'],
    // The end or the start of a compound name.
    ['Rappeler Jean-Marie demain', 'Marie'],
    ['Rappeler Marie-Claude demain', 'Marie'],
    // A saint, a town named after one.
    ['Livraison à Saint-Pierre', 'Pierre'],
    ['Sainte Marie, le 15', 'Marie'],
    ['St. Louis office', 'Louis'],
    ['San Diego kickoff', 'Diego'],
    // The word itself, by what stands beside it.
    ['Pierre blanche, 3 palettes', 'Pierre'],
    ['Pierre de taille', 'Pierre'],
    ['La Victoire est à nous', 'Victoire'],
    ["L'Aurore, abonnement", 'Aurore'],
    ['Donación Cruz Roja', 'Cruz'],
  ])('leaves what says something else: %s, %s', (text, first) => {
    expect(named(text, first)).toBe(false);
  });
});
