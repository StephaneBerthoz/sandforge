/**
 * A contact typed for a service, a role, a room or a place: "Help Desk",
 * "Purchase Order", "Meeting Room", "Chef Chantier", "San Marino". Its two
 * words are words any text of the run says of the thing itself, "open a help
 * desk ticket", which were rewritten to a person's name in every record.
 *
 * Such a pair is read as that name on the records about that contact alone,
 * with a capital to each, and stays everywhere else. One whose words say
 * neither a service nor a place, "Green Field", may be someone's all the same:
 * written with its capitals in another's record, it is listed to read again.
 *
 * None is one that holds a first name people bear, "Rose Price", "Julie
 * Compta", nor two last names of Spain or Portugal, "Cruz Torres".
 *
 * Pure: folded words in, what they say out.
 */

import { isAParticle, isAWordOfWork, areWordsOfOneLanguage, readsAs } from './commonLastNames.js';
import {
  isAThingAsWell,
  isAVerbToo,
  isAWordInLowerCase,
  isFirstNameToo,
} from './commonWordNames.js';
import { isAFirstName } from './firstNamesKnown.js';
import { isAWordOfNobody } from './senderNames.js';

/** What a first and a last name say that name no one: a `thing`; or two `words`, which may be someone's all the same. */
export type SaysAThing = 'thing' | 'words';

const setOf = (...lists: readonly string[]): ReadonlySet<string> =>
  new Set(lists.join(' ').trim().split(/\s+/));

/** What a service, a role, a room, a document or a contact made for a form is called by, beside the words of a shared box. */
const OF_A_THING = setOf(
  // English.
  `
  call calls center centre centers centres head heads duty shift shifts leader leaders goods site
  sites primary secondary emergency dummy delete deleted use used direct line lines serial number
  numbers code codes gate gates watch guard night day evening weekend credit credits debit old new
  temp temporary existing current former placeholder duplicate pickup collection ship shipped sold
  billed address addresses street postal post postbox box floor ground entrance exit parking
  driver drivers officer officers assistant assistants associate specialist analyst consultant
  coordinator supervisor chief executive chairman president clerk cashier seller foreman mechanic
  electrician plumber designer planner inspector auditor instructor operator operators dispatcher
  receptionist janitor cleaner cleaning kitchen canteen staff board waste factory industrial industry
  plant stock inventory material materials spare case cases ticket tickets request requests inquiry
  inquiries enquiry enquiries question questions special private public domestic external internal
  first second third last final next previous open closed pending active inactive valid invalid
  required missing sample blank empty name
  `,
  // French.
  `
  etude etudes chef chantier chantiers responsable responsables adresse commande commandes salle
  reunion reunions numero serie ligne directe direct poste nuit jour matin soir quai porte entree
  sortie caisse comptoir guichet rayon chauffeur livreur gardien concierge agent gerant directeur
  directrice adjoint adjointe assistante charge chargee affaires conducteur travaux prestataire
  fournisseur fournisseurs principal secondaire urgence urgences ancien ancienne nouveau nouvelle
  supprimer utiliser doublon factice essai produit produits reserve depot usine entretien nettoyage
  cuisine cantine maitre oeuvre ouvrage siege social zone
  `,
  // German.
  `
  dienst leiter leiterin leitung meister schicht nacht bereitschaft notruf adresse lieferung
  lieferanschrift rechnungsanschrift anschrift bestellung bestellungen wareneingang warenausgang waren
  eingang ausgang halle pforte hausmeister geschaftsfuhrer geschaeftsfuehrer geschaftsfuhrung
  geschaeftsfuehrung besprechung besprechungsraum raum konferenzraum abteilung projekt projektleiter
  ansprechpartner alt neu nicht verwenden loschen loeschen geloscht geloescht benutzen kasse
  technischer technische kaufmannische
  `,
  // Spanish.
  `
  jefe jefa obra obras entrega sala reuniones turno noche guardia numero serie linea directa principal
  secundario emergencia emergencias antiguo nuevo eliminar borrar usar encargado encargada mostrador
  caja taller departamento pedido compra calidad centro llamadas mantenimiento limpieza porteria
  `,
  // Portuguese and Italian.
  `
  chefe armazem endereco reuniao reunioes noite guarda linha direta emergencia antigo novo excluir
  apagar encarregado responsavel balcao caixa departamento compras controle qualidade central chamadas
  seguranca manutencao limpeza escritorio portaria
  consegna indirizzo riunioni notte linea diretta principale emergenza vecchio nuovo eliminare usare
  responsabile capo cantiere direzione
  `,
);

/** Pairs any text says whose first word people bear as well, or whose words are read as no thing. */
const PAIRS_OF_A_THING = new Set(
  (
    'bill to|will call|art department|art director|general manager|general director|' +
    'general enquiries|general inquiries|general counsel|general affairs'
  ).split('|'),
);

/** Towns, states and countries of two words or more, and a town beside where it is, "Sydney, Australia". */
const PLACES_OF_TWO_WORDS = new Set(
  (
    'san marino|san francisco|san diego|san jose|san antonio|san juan|san salvador|san sebastian|' +
    'san remo|san bernardino|san mateo|santa cruz|santa monica|santa fe|santa barbara|santa clara|' +
    'santa maria|santa rosa|santo domingo|sao paulo|sao tome|saint denis|saint etienne|saint malo|' +
    'saint nazaire|saint tropez|saint quentin|saint louis|saint paul|saint germain|st louis|st paul|' +
    'st petersburg|new york|new jersey|new delhi|new orleans|new haven|new mexico|new zealand|' +
    'new hampshire|new south wales|las vegas|las palmas|los angeles|el paso|el salvador|la paz|' +
    'la rochelle|la defense|la reunion|le havre|le mans|fort worth|fort lauderdale|fort wayne|' +
    'fort collins|fort myers|port louis|port elizabeth|baton rouge|long beach|long island|' +
    'virginia beach|virginia water|west virginia|palm beach|palm springs|miami beach|myrtle beach|' +
    'daytona beach|colorado springs|cedar rapids|grand rapids|little rock|salt lake|salt lake city|' +
    'kansas city|oklahoma city|jersey city|mexico city|cape town|cape verde|hong kong|kuala lumpur|' +
    'abu dhabi|ras al khaimah|tel aviv|buenos aires|rio grande|costa rica|puerto rico|sri lanka|' +
    'monte carlo|sierra leone|burkina faso|south africa|south korea|north korea|north carolina|' +
    'south carolina|north dakota|south dakota|rhode island|nova scotia|british columbia|' +
    'united kingdom|united states|great britain|northern ireland|saudi arabia|ivory coast|' +
    'cote azur|cote ivoire|milton keynes|tunbridge wells|bad homburg|frankfurt main|' +
    'aix provence|clermont ferrand|villeneuve ascq|issy moulineaux|' +
    'sydney australia|melbourne australia|perth australia|brisbane australia|adelaide australia|' +
    'victoria australia|victoria canada|victoria station|victoria street|wellington new zealand|' +
    'florence italy|milan italy|verona italy|vienna austria|vienna virginia|paris france|paris texas|' +
    'london uk|london ontario|geneva switzerland|austin texas|' +
    'dallas texas|houston texas|jackson mississippi|jackson hole|madison wisconsin|madison avenue|' +
    'savannah georgia|atlanta georgia|charlotte north carolina|carolina beach|lincoln nebraska|' +
    'phoenix arizona|orlando florida|denver colorado|boston massachusetts|kent uk|' +
    'devon uk|valencia spain|cordoba spain|santiago chile|' +
    'santiago compostela'
  ).split('|'),
);

/** Whether a word is one a service, a role, a room, a document or a tool is called by. */
const isOfAThing = (word: string): boolean =>
  OF_A_THING.has(word) || isAWordOfWork(word) || isAWordOfNobody(word);

/** Common words that people bear for a first name too, beside those the texts are read for: "Wolf", "Modeste". */
const BORNE_TOO = setOf(`
  bear bird bishop blue chase dove eagle earl fidele flint forest fortune fox free friend gentle gold
  golden happy harbor harbour hawk hirsch holland honey hunter iron ivory jewel journey judge kind
  knight lane lieb lord love lys major master mercy merle modeste moon mouse oak ocean palm pastor
  peace pilot pride quick rain ready reader reed river rivers robin rock royal scout shade shell
  silver sky snow sparrow spring star steel stone storm story sunshine swift temple trust valiente
  victoire virtue walker ward west wild wind winter wise wolf wonder young
`);

/** Whether people bear a word for a first name, one a sentence says as well among them: "Rose", "Will", "Summer". */
const isBorne = (word: string): boolean =>
  isAFirstName(word) ||
  isFirstNameToo(word) ||
  isAThingAsWell(word) ||
  isAVerbToo(word) ||
  isAWordInLowerCase(word);

/** Whether a word is one any sentence says, or the number of a room. */
const isSaid = (word: string): boolean =>
  isOfAThing(word) || isAParticle(word) || /^\p{N}+$/u.test(word) || readsAs(word) !== 'name';

/**
 * What a first and a last name say that name no one; undefined where they are
 * read as someone's.
 *
 * @param firsts - The words of the first name, folded.
 * @param lasts - Those of the last name.
 */
export function saysAThing(
  firsts: readonly string[],
  lasts: readonly string[],
): SaysAThing | undefined {
  const words = [...firsts, ...lasts];
  const whole = words.filter((word) => word !== 'd' && word !== 'de' && word !== 'en').join(' ');
  const isAPlace = PLACES_OF_TWO_WORDS.has(whole);
  if (isAPlace || PAIRS_OF_A_THING.has(whole)) {
    // "Virginia Beach" and "Sydney Australia" may be someone's all the same.
    return isAPlace && isBorne(words[0]) ? 'words' : 'thing';
  }
  if (words.some((word) => word.length === 1 && !/\p{N}/u.test(word) && !isAParticle(word))) {
    return undefined;
  }
  if (!words.every(isSaid)) return undefined;
  // "Julie Compta", someone by their first name and what they do.
  const isSomeones = (word: string, isFirst: boolean): boolean =>
    (isBorne(word) || (isFirst && BORNE_TOO.has(word))) && !isOfAThing(word);
  if (words.some((word, at) => isSomeones(word, at < firsts.length))) return undefined;
  if (words.some(isOfAThing)) return 'thing';
  return areWordsOfOneLanguage(words) ? 'words' : undefined;
}
