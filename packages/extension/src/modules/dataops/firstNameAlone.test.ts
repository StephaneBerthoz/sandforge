import { describe, expect, it } from 'vitest';
import { mayNameThem, namesThemAlone, saysTheWord } from './firstNameAlone.js';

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
    // One that is a word as well, beside a word that says someone.
    ['Call Dean tomorrow', 'Dean'],
    ['Dean called about the quote', 'Dean'],
    ['Call Rose back', 'Rose'],
    ['Meeting with Summer', 'Summer'],
    ['Ask Will about the renewal', 'Will'],
    ['Thanks, Will.', 'Will'],
    ['Hi Mark,', 'Mark'],
    ['Will replied on Monday', 'Will'],
    ['Regards,\nGrant', 'Grant'],
    ['Rappeler Pierre de Lyon', 'Pierre'],
    ['CALL DEAN TOMORROW', 'DEAN'],
    // Typed in haste, beside a word that says someone.
    ['rappeler marie demain', 'marie'],
    ['marie a rappelé', 'marie'],
    ['bonjour marie, merci', 'marie'],
    ['call priya back', 'priya'],
    ['rappeler jean-pierre demain', 'jean-pierre'],
    ['rappeler pierre demain', 'pierre'],
    ['jean a rappelé', 'jean'],
    ['call nancy monday', 'nancy'],
  ])('takes a first name with its capital for the person: %s, %s', (text, first) => {
    expect(named(text, first)).toBe(true);
  });

  it.each([
    // In lower case, a verb or a word of any text.
    ['call will be at 3', 'will'],
    ['call mark as done', 'mark'],
    ['rose garden, 3 pallets', 'rose'],
    ['call dean office', 'dean'],
    ['avec elle demain', 'elle'],
    ['réunion avec les équipes', 'les'],
    ['grazie per il lavoro', 'per'],
    ['con una amiga', 'una'],
    ['with love', 'love'],
    ['avec prudence', 'prudence'],
    ['con esperanza', 'esperanza'],
    ['la pierre a été dite', 'pierre'],
    ['rappeler pierre-louis demain', 'pierre'],
    // Nothing beside it says someone.
    ['dossier marie, page 2', 'marie'],
    // A word as well, beside a word that says someone and the thing it is.
    ['The Dean called', 'Dean'],
    ['Meeting with the Dean', 'Dean'],
    ['Meeting with Dean of Students', 'Dean'],
    ['La Marine a signé', 'Marine'],
    ['Thanks. Will call back', 'Will'],
    ['Hello, Summer collection is here', 'Summer'],
    ['Email Summer sale to the list', 'Summer'],
    ['Call May 5', 'May'],
    ['Checked with Case 00001234', 'Case'],
    // Words a title or a sentence of English writes with a capital, and German nouns.
    ['Dean of Students', 'Dean'],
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

/** Whether a first name, where it stands in the text, is the word it also is. */
function isTheWord(text: string, first: string): boolean {
  const start = text.indexOf(first);
  expect(start, `${first} in ${text}`).toBeGreaterThanOrEqual(0);
  return saysTheWord(text, start, start + first.length);
}

describe('saysTheWord', () => {
  it.each([
    ['The key of the rose garden', 'rose'],
    ['rose garden closed', 'rose'],
    ['the summer was long', 'summer'],
    ['Cut the rose.', 'rose'],
    ['Set at max power', 'max'],
    ['Within the usual grace period', 'grace'],
    ['this rose garden', 'rose'],
    ['The customer said she will pay', 'will'],
    ['The part will be late', 'will'],
    ['It says they may refuse', 'may'],
    ['It may not be there', 'may'],
    ['Please mark as done', 'mark'],
    ['une pierre du mur', 'pierre'],
    ['Entregar esta rosa roja', 'rosa'],
    ['Hay una luz verde', 'luz'],
    ['the dean called', 'dean'],
  ])('reads the word itself: %s', (text, first) => {
    expect(isTheWord(text, first)).toBe(true);
  });

  it.each([
    // Typed in haste, the name of someone: each would be read in the copy.
    ['Saw rose yesterday', 'rose'],
    ['Lunch with rose in Paris', 'rose'],
    ['Vu pierre hier à Lyon', 'pierre'],
    ['Falei com a rosa ontem', 'rosa'],
    ['la rose est passée', 'rose'],
    ['gave mark the keys', 'mark'],
    ['see you will', 'will'],
    ['hi will be there at 5', 'will'],
    ['hi there will here', 'will'],
    ['will never called back', 'will'],
    ['will not reachable today', 'will'],
    ['call mark as done', 'mark'],
    // "Está" says where she is, "esta" typed for it too; "um" is "about" in German.
    ['Hoy no está rosa en la oficina', 'rosa'],
    ['¿está rosa? llamar', 'rosa'],
    ['está rosa de vacaciones', 'rosa'],
    ['como está rosa hoje?', 'rosa'],
    ['esta\u0301 rosa roja de verguenza', 'rosa'],
    ['esta rosa enferma', 'rosa'],
    ['esta luz feliz', 'luz'],
    ['está victoria en casa', 'victoria'],
    ['hoy está victoria', 'victoria'],
    ['Bitte kümmern Sie sich um rosa', 'rosa'],
    ['um rosa zu erreichen, abends anrufen', 'rosa'],
    ['an max weiterleiten', 'max'],
    ['is this mark?', 'mark'],
    ['can this max call me', 'max'],
    // Someone named so, whom the writer does not know.
    ['llamó una rosa preguntando por el pedido', 'rosa'],
    ['ein max hat angerufen', 'max'],
    ['hier arbeitet kein max', 'max'],
    ['un max a appelé', 'max'],
    ['cette marine m’a encore relancé', 'marine'],
    ['some rose called', 'rose'],
    // What is theirs, or who they are, after "the".
    ['close the rose file', 'rose'],
    ['the max contract', 'max'],
    ['the rose we met', 'rose'],
    ['the max from accounting', 'max'],
    ['the max and rose accounts', 'max'],
    ['the rose called', 'rose'],
    ['the rose has a question', 'rose'],
    ['the max will come at 5', 'max'],
    ['are these rose’s keys', 'rose'],
    // What they do, or have, that a thing has as well.
    ['contact is rose sales manager', 'rose'],
    ['max schedule is full', 'max'],
    ['max weight 82 kg', 'max'],
    ['max temperature 38.5', 'max'],
    // The last name of someone else, or what someone does.
    ['saw rose white there', 'rose'],
    ['rose works late', 'rose'],
    ['vu pierre petit', 'pierre'],
    // With its capital, or no word at all.
    ['Dean of Students', 'Dean'],
    ['The Rose garden', 'Rose'],
    ['the marie file', 'marie'],
    ['the rose-marie file', 'rose'],
  ])('leaves in doubt what may name someone: %s', (text, first) => {
    expect(isTheWord(text, first)).toBe(false);
  });
});

describe('mayNameThem', () => {
  /** Whether the first name, where it stands in the text, may name its person. */
  function may(text: string, first: string): boolean {
    const start = text.toLowerCase().indexOf(first.toLowerCase());
    expect(start, `${first} in ${text}`).toBeGreaterThanOrEqual(0);
    return mayNameThem(text, start, start + first.length);
  }

  it.each([
    ['Livraison à Nancy', 'Nancy'],
    ['Rose is late', 'Rose'],
    ['Invoice for Max', 'Max'],
    ['saw rémi yesterday', 'rémi'],
    ['the marie file', 'marie'],
    ['call hope tomorrow', 'hope'],
    ['mark called about the bill', 'mark'],
  ])('takes what may be someone, where nothing beside it says so: %s', (text, first) => {
    expect(namesThemAlone(text, text.indexOf(first), text.indexOf(first) + first.length)).toBe(
      false,
    );
    expect(may(text, first)).toBe(true);
  });

  it('takes what names its person for sure', () => {
    expect(may('Rappeler Marie demain', 'Marie')).toBe(true);
  });

  it.each([
    ['Dean of Students', 'Dean'],
    ['Will call back', 'Will'],
    ['she will call back', 'will'],
    ['call mark as done', 'mark'],
    ['12 Victoria Street', 'Victoria'],
    ['Place Victor Hugo', 'Victor'],
    ['Thomas Cook trip', 'Thomas'],
    ['Saint-Pierre office', 'Pierre'],
    ['Vu Jean-Marie', 'Marie'],
    ['Due May 5', 'May'],
    ['the rose garden', 'rose'],
    ['the dean called', 'dean'],
    ['Thanks, will call back', 'will'],
    ['we hope to hear from you', 'hope'],
  ])('leaves what is no one’s, whoever reads it: %s', (text, first) => {
    expect(may(text, first)).toBe(false);
  });
});
