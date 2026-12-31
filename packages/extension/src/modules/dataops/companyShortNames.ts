/**
 * The name of a company without its legal form: "Lumiere Fictive" for an
 * account "Lumiere Fictive SAS". An opportunity, a subject or a note names a
 * company so more often than by its whole name, which was the only one looked
 * for: "Lumiere Fictive - renewal" kept the name of the account.
 *
 * What is left of a name is one a text is read for only where it says the
 * company and nothing else:
 * - the legal form is a known one, at the end of the name, with or without its
 *   dots, after a space or a comma or in brackets. Several go one after the
 *   other: "GmbH & Co. KG";
 * - a word alone has four letters or more and is no common one: "Air",
 *   "Orange", "Total", "Paris" and "Marie" are words of any text. Several
 *   words are not all words a sales or a support team writes: "New Order",
 *   "Service Client";
 * - it is written with its capitals as in the name, one at least: "acme" is
 *   no "Acme". A word alone after a title, "M. Dupont", is a person;
 * - a name of several words is found all in capitals too, with its accents or
 *   without, as a signature or a subject writes it: "LUMIERE FICTIVE". One of
 *   a word alone is not, nor one of ordinary words alone, "Le Monde", "Black
 *   Box": in a text in capitals, any word is written so.
 *
 * The whole name of a company is looked for whatever its case, but where any
 * text says it, "Total", "Express", "Le Monde": it is then read as its record
 * writes it, capitals included ({@link asATextNames}).
 *
 * A legal form written after it in a text goes with it, whichever it is:
 * "Lumiere Fictive S.A.S." leaves no "S.A.S." behind the name written there.
 *
 * Pure: a name and a text in, where it stands out.
 */

import { plainDigits } from '@sandforge/shared';

import { plainLetters } from './lettersFolded.js';

/** The letters of a legal form, each with its dot or without: "SAS", "S.A.S.", "S. A. S.". */
const lettersOf = (forms: string): string[] =>
  forms.split(' ').map((form) => [...form].join(String.raw`(?:\.\s?)?`));

/** Legal forms no other word is, read whatever their case. */
const ANY_CASE = [
  // The longest first: "SASU" is no "SAS".
  ...lettersOf(
    'selarl selas sarlu sarl sasu sas eurl eirl srls srl sprl bvba gmbh kgaa ltda llc llp plc pty pte',
  ),
  String.raw`s\.?\s?[àa]\.?\s?r\.?\s?l`,
  String.raw`sp\.?\s?z\.?\s?o\.?\s?o`,
  'incorporated',
  'inc',
  'limited',
  'ltd',
  'corporation',
  'corp',
  String.raw`(?:&|and|et|und)\s+(?:company|compagnie|cie|co)`,
  'cie',
];

/** Legal forms that are a word, an abbreviation or a name as well, read with their capitals. */
const WITH_CAPITALS = [
  String.raw`S\.?\s?A\.?\s?de\s?C\.?\s?V`,
  ...lettersOf(
    'SAU SA SEM SE SCOP SCI SCA SCS SCP SNC GIE EARL GAEC AG KG OHG UG SLU SLL SL NV BV CV VOF AB ASA AS KK LP',
  ),
  String.raw`S\.?\s?p\.?\s?A`,
  'SPA',
  'A/S',
  'ApS',
  'O[Yy]j?',
  'C[Oo]',
];

/** A legal form at the end of a name, what stands before it apart. */
const AT_THE_END = [
  new RegExp(
    String.raw`^(.*?\S)(?:\s*,\s*|\s+|(?=[(\[]))[(\[]?(?:${ANY_CASE.join('|')})\.?[)\]]?$`,
    'iu',
  ),
  new RegExp(
    String.raw`^(.*?\S)(?:\s*,\s*|\s+|(?=[(\[]))[(\[]?(?:${WITH_CAPITALS.join('|')})\.?[)\]]?$`,
    'u',
  ),
];

/** A legal form just after a name in a text, in brackets closed after it or in none. */
const justAfter = (forms: readonly string[], past: string, flags: string): RegExp => {
  const form = `(?:${forms.join('|')})`;
  const ends = String.raw`(?![\p{L}\p{N}]|[-'’&/][\p{L}\p{N}]${past})`;
  return new RegExp(String.raw`(?:(?:\s*,\s*|\s+)(${form})${ends}|\s*[(\[]${form}\.?[)\]])`, flags);
};
const JUST_AFTER = [
  justAfter(ANY_CASE, '', 'iuy'),
  // Not a word of a text in capitals: "ACME AS SOON AS POSSIBLE".
  justAfter(WITH_CAPITALS, String.raw`|\s+\p{Lu}{2}`, 'uy'),
];

/** A name its legal form is taken from, without what joined the two. */
const bare = (name: string): string =>
  name
    .replace(/[\s,;&+([-]+$/u, '')
    .replace(/[\s([](?:and|et|und)$/iu, '')
    .replace(/[\s,;&+([-]+$/u, '');

/** A title: the word after it is someone's name. */
const AFTER_A_TITLE =
  /(?<![\p{L}'’])(?:m|mr|mrs|ms|mme|mlle|monsieur|madame|mademoiselle|dr|ma[iî]tre|herrn?|frau|sr|sra|se[nñ]ora?|sig|signora?|dhr|mevr)\.?\s+$/iu;

/** Words a sales or a support team writes in any text, and those that join words. */
const WORDS_OF_A_TEXT = `
  a an and the of for to in on at by with from or as is no not new old my our your all any one two
  first second third last next main other more best great good big small early late open closed
  le la les l un une des du de d et ou en au aux par pour sur avec sans chez son sa ses mon notre
  votre nos vos ce cette nouveau nouvelle nouvel ancien premier premiere second seconde grand grande
  petit petite bon bonne autre principal principale general generale
  der die das den dem ein eine und oder von zu zum zur mit fur bei im am neu neue neuer alt alte
  erste erster letzte gross klein haupt
  el los las lo unos y o del al con sin por para nuevo nueva primer primera gran
  il i gli uno e di da per nuovo nuova primo prima os um uma dos das do na novo
  het een van voor met en nieuw nieuwe eerste
  account accounts admin administration agreement amount annual appointment approval april assistance
  asset assets august balance bank billing board bonus book box branch brand budget building bill
  business buyer call campaign cancel cancelled case cases cash center central centre certificate
  change channel check city claim client clients code commercial common company concept confirmation
  consulting contact contacts contract contracts copy cost counter country credit customer customers
  data date day deal december default delivery demo department deposit design detail details direct
  direction director discount distribution document documents domain draft due edition education
  email employee energy engineering enterprise error estimate event events exchange express external
  factory february file final finance financial follow form forward freight friday full global goods
  group groupe growth health help holding home hotel house human immediate import important industry
  info information initial insurance intern internal international internet invoice invoices issue
  item items january job july june key lead leads learning legal level license line link list loan
  local logistics maintenance management manager march market marketing material may media medical
  meeting member message mobile model monday money month monthly move name national network news note
  notice november number october offer office offices online operation operations opportunity option
  order orders original package paid parking part partner partners parts payment payments pending
  phone pilot plan planning plus point policy position post power premier premium presentation price
  pricing priority private process product production products professional profile program project
  projects promo property proposal prospect public purchase quality quarter question quick quote
  quotes rate ready receipt record recovery reference refund region regional registration regular
  release reminder renewal rent repair replacement reply report request research reservation reserve
  response result retail return returns review risk sale sales sample saturday schedule school
  security select seller september service services session set setup shipment shipping shop short
  signature simple site smart software solution solutions special standard start state status stock
  storage store strategy street student studio subject subscription summary sunday supplier supply
  support survey system systems task team tech technical technology test testing thursday ticket time
  today tomorrow total trade training transfer transit transport travel trial tuesday unit universal
  update upgrade urgent user users value vendor version video view visit voice volume wednesday web
  week weekly welcome work workshop world year yearly yes zone
  accueil achat achats acompte action actif activite adresse affaire affaires agence agent aide
  annee annulation annuel aout appel assurance atelier attente attestation avenant avis avoir banque
  bilan bonjour bureau cadre caisse carte catalogue chantier cheque choix commande commandes
  commerce compte comptes comptabilite conseil conseils contrat contrats controle courrier decembre
  demande demandes depannage depart depot devis distribution donnees dossier dossiers droit ecole
  energie entreprise entreprises entretien envoi equipe equipement essai etude etudes fabrique
  facture factures fevrier fiche fin formation formations fournisseur frais garantie gestion
  habitat hiver immobilier industrie industrielle installation janvier jeudi jour juillet juin
  licence lieu livraison logement logistique lundi magasin mai mairie maison mardi marche mars
  materiel mensuel merci mercredi mise mobilier mois montant nettoyage novembre objet octobre offre
  offres operation opportunite paiement papier partenaire pause permis personnel piece pieces poste
  prestation prestations prix prochain production produit produits projet projets proposition
  protection qualite rachat rappel reception reclamation reduction reglement relance remise
  rendez renouvellement renovation reparation reponse reprise reseau reservation restaurant retour
  reunion salle samedi sante secteur securite semaine septembre services siege signature societe
  solde solution sortie suivi tarif tarifs technique telephone terrain titre transport travaux travail
  urgence usine utilisateur vacances validation vendredi vente ventes ville visite vous
  abteilung angebot anfrage anruf anzahlung arbeit auftrag ausbildung bauer beratung bericht
  bestellung betrag betrieb bezahlung brief buro dienst dienstag donnerstag einkauf energie erinnerung
  ersatz fabrik firma frage freitag garten gesamt gesellschaft gesprach geschaft handel haus kauf
  konto kunde kunden lager lieferung mittwoch mitarbeiter montag nachricht personal preis problem
  produkt projekt rechnung reise reparatur samstag schule sonntag stadt termin umsatz unternehmen
  verkauf versand vertrag vertrieb verwaltung wartung werbung werk woche zahlung
  cliente clientes compra compras contrato cuenta empresa entrega factura gracias hola obra oferta
  pago pedido precio presupuesto producto proyecto renovacion reunion servicio servicios soporte
  tienda venta ventas acquisto assistenza azienda conto contratto cliente clienti consegna fattura
  lavoro ordine offerta pagamento prezzo prodotto progetto rinnovo riunione servizi servizio
  vendita conta contrato fatura pagamento pedido projeto proposta renovacao reuniao servico venda
  aanbieding afspraak bedrijf bestelling contract dienst factuur klant levering offerte onderhoud
  opdracht prijs verkoop verlenging vraag
`;

/** Words a line begins with, a company named by one all the same: goods, colours, what is outdoors, vehicles. */
const WORDS_OF_ANY_LINE = `
  black white blue green yellow orange pink brown gold silver grey gray purple noir noire blanc
  blanche bleu bleue vert verte jaune rouge rose schwarz weiss blau grun gelb braun rojo azul verde
  negro blanco bianco nero rosso
  apple cherry lemon olive peach plum banana coco cacao cafe coffee tea sugar salt pepper honey
  bread milk butter water wine beer pomme cerise citron fraise peche raisin miel pain beurre lait
  sucre biere vanille apfel brot wasser wein bier milch
  sun moon star earth fire wind rain snow storm cloud light spring summer autumn winter river lake
  garden field beach bridge tower stone rock sand steel iron metal glass soleil lune etoile terre
  ciel feu vent pluie neige orage lumiere printemps automne mer lac jardin champ plage pont tour
  chateau pierre roche sable acier bois verre stein stahl eisen holz glas garten
  target shell square block visa boss focus trust union source summit bright clear fresh pure safe
  fast active alive life love hope happy play game sport body beauty style fashion mode look art
  music sound radio cinema theatre library paper print press digital access control captain master
  expert foundation association club auto moto velo avion train bateau voiture camion route rail car
  cars truck boat ship plane bike wheel motor engine fuel solar electric vie monde univers plaisir
  avenir horizon relais voyage
`;

/** Words a proper noun says, a company named by one all the same: places, first names, software. */
const NAMES_OF_ANY_LINE = `
  europe europa africa afrique asia asie america amerique france francia frankreich germany
  deutschland allemagne spain espagne espana italy italie italia belgium belgique belgien suisse
  schweiz switzerland austria autriche england britain ireland irlande scotland portugal poland
  pologne canada mexico mexique brazil bresil brasil argentina china chine japan japon india inde
  australia maroc morocco tunisie algerie senegal turkey turquie greece grece
  paris lyon marseille toulouse nice nantes lille bordeaux rennes strasbourg montpellier grenoble
  tours dijon angers reims brest metz nancy rouen caen orleans limoges cannes calais london londres
  manchester birmingham liverpool bristol oxford cambridge edinburgh glasgow dublin berlin hamburg
  munich munchen koln cologne frankfurt stuttgart dresden leipzig hannover essen dortmund bonn
  madrid barcelona barcelone sevilla valencia bilbao lisboa lisbon porto rome roma milano milan
  torino napoli venezia firenze bologna genova bruxelles brussels anvers liege geneve geneva zurich
  bern basel lausanne wien vienna amsterdam rotterdam utrecht luxembourg monaco york washington
  boston chicago houston dallas denver seattle miami atlanta california texas florida toronto
  montreal quebec vancouver sydney melbourne tokyo singapore dubai casablanca tunis dakar istanbul
  prague budapest warsaw stockholm oslo copenhagen helsinki normandie bretagne provence bourgogne
  alsace lorraine savoie corse loire rhone bayern
  adam alain albert alex alexandre alice andre anna anne antoine arnaud arthur barbara benjamin
  bernard camille carlos caroline catherine cecile celine charles charlotte chloe christian
  christine christophe claire claude clara clement daniel david denis diane dominique edouard elena
  emily emma eric eva fabrice felix florian francis francois frederic gabriel george georges gerard
  gilles guillaume hans helene henri henry hugo isabelle jack jacques james jane jean jeanne
  jennifer jerome john jose joseph juan julia julie julien karin karl kate kevin laura laurent leon
  linda lisa louis louise lucas lucie luis manuel marc marcel margaret maria marie marina mario
  martin mary mathieu maurice michael michel michelle nathalie nicolas nicole nina oliver olivier
  oscar otto pascal patricia patrick paul pauline pedro peter philippe pierre raphael raymond rene
  richard robert roger romain sandra sarah sebastien simon sofia sophie stefan stephane stephanie
  steve sylvie thomas valerie veronique victor victoria vincent virginie walter william xavier yves
  excel windows word powerpoint outlook onenote onedrive sharepoint teams android linux ubuntu
  macos iphone ipad imac macbook chrome chromium firefox safari edge zoom slack skype whatsapp
  messenger gmail youtube photoshop acrobat autocad wordpress jira trello notion bluetooth wifi
  java python tableau volt volts watt watts ampere amperes
  abdel abdelkader abdellah abdou ahmed aicha ali amina amine amir anis asma aya ayoub aziz bilal
  brahim chakib djamel driss fares farid farida fatiha fatima fatma fouad habib hakim hamid hamza
  hanane hassan hicham houda hussein ibrahim idriss imane ismael jalal jamal jamila kader kamal
  karim karima khadija khaled khalid lamia latifa leila lina loubna malika mariam mehdi mohamed
  mohammed mounir mourad mustafa mustapha myriam nabil nabila nadia nadir naima nasser nora omar
  othman rachid rachida rania rashid reda rida sabrina said salah salim salima sami samir samira
  sana selma sofiane soraya souad tarek tariq walid yacine yasmina yasmine younes youssef zahra
  zineb
  alessandra alessandro alessia alessio andrea angela angelo antonella antonio beatrice bruno
  carla carlo caterina chiara cinzia claudia claudio cristina daniela daniele davide domenico
  donatella elisa enrico fabio federica federico filippo franca francesca francesco franco
  gabriele giacomo gianni gino giorgia giorgio giovanna giovanni giulia giuliano giuseppe ilaria
  lorenzo luca luciano luigi luisa marcella marcello marco mariella massimo matteo mattia maurizio
  mauro michele monica nicola paola paolo piero pietro renato riccardo roberta roberto rosa
  salvatore sara sergio silvia simona simone stefania stefano teresa tommaso umberto valentina
  valeria vincenzo vittorio
  adele adrien agathe agnes alexandra alexis aline alphonse amandine amelie anais andree angelique
  annick annie armand armelle aude audrey aurelie aurelien axel baptiste bastien benedicte benoit
  bernadette berthe bertille bertrand blandine boris brice brigitte candice capucine carine carole
  cedric chantal christelle christiane claudette claudine clemence clementine colette corentin
  corinne cyril cyrille damien danielle delphine denise didier dorothee edith eliane elisabeth
  elise elodie eloise emeline emile emilie emmanuel emmanuelle ernest estelle etienne eugene
  evelyne fabien fabienne fanny fernand fernande flavie florence francine franck francoise
  frederique gaelle gaetan gaston genevieve geoffrey georgette germaine ghislaine gisele gregory
  guy gwenaelle henriette herve honore hubert huguette ingrid irene jacqueline janine jeannine
  jeremy jocelyne joel joelle jonathan jordan josette josiane juliette justine laetitia laure
  laurence lea leo leonie liliane lionel loic lola lucette lucien lucienne ludivine ludovic lydie
  madeleine magali manon marcelle margaux margot marguerite marianne marielle marthe martine
  mathilde matthieu maud maxime melanie mireille monique morgane muriel nadege nadine nathan
  noemie odette odile olivia ophelie pascale paulette pierrette quentin raymonde regine regis remi
  renee roland rolande romane rosalie sabine samuel serge severine sidonie solene sonia suzanne
  sylvain sylviane tanguy thibault thibaut thierry tristan valentin vanessa victorine viviane yann
  yannick yoann yolande yvan yvette yvonne zoe
`;

/**
 * Words that make a phrase of any text beside those above, "fast track",
 * "blue screen", "tout le monde": a company whose every word is such a word is
 * found by its capitals, and not in a text all in capitals. One alone, the
 * others its own, or one that is the whole of a short name, names it still.
 */
const WORDS_OF_A_PHRASE = `
  about after again back base before break button cable card chain chair chart class clean clock
  cold core cover cross cut cycle dark dead deep desk door double down drive drop dry empty end
  eye face fact fall fill filter finger fix flag flash flat flight floor flow foot force frame
  front frozen gap gate ground guide half hand hard head heart heat heavy hidden high hit hold
  hole hot hour hours inside jump keep kick kit large launch layer leader left letter lift limit
  lock log long loop low lunch machine mail many map mass match memory minute minutes mirror mix
  near night north nothing only outside over pack page panel pass path peak people pick picture
  pin place plant plate plug pool port proof push range real red remote reset rest right ring road
  roll roof room root round run rush scale screen screw search seat section self shape share sharp
  sheet shelf shift side sign signal silent single size skin slot slow snap soft south space spare
  speed split spot stand station step stick still stop straight strong super switch table tag talk
  tape term thick thin thing things tip tire tool top touch track trail tree true tube turn twin
  under up very wait walk wall warm wash watch wave way weight west wet whole wide wild window
  wire wood words wrong zero
  free later sooner page three four five seven eight nine ten hundred thousand double triple early
  long short young major minor little tall tiny mini medium prime rapid swift sharp smooth steady
  simply indeed always never ever maybe wish guess hope care share trust spark pulse drift flow
  bolt stripe signal crown boot boots shoe shoes hat bird dove fox bear wolf lion tiger tide
  subway metro casino diesel petrol ghost sketch buffer linear nest fossil lime mint sage clay
  champion pioneer hero legend leaf root seed cloud clouds banks park night day days
  libre libres gratuit gratuite gratuits seulement ensemble aussi parfois jamais bientot simple
  simples utile boulanger boucher fleuriste coiffeur garagiste oiseau fleur fleurs arbre feuilles
  frei gratis kostenlos immer niemals zusammen blume baum vogel libre gratis juntos nunca siempre
  apres arret aucun aucune aujourd avant bas basse bien blocage bout bras bruit cas chaud chaude
  chemin chose choses cinq cle clef coeur cote coup courant cours court courte debut demain demi
  depuis dernier derniere deux droite eau ecran encore enfant enfants entree epais etat etoiles
  facile famille fenetre feuille fil fois fond forme froid froide gauche gens gris grise gros
  grosse haut haute heure heures hors idee jeune jours leger legere ligne liste longue lourd
  lourde mains matin meme midi mieux milieu mille moins mort mot mots nord nuit numero ouest
  ouvert panne papiers personne peu pied plein pleine porte quatre rapide rien sec seche sens seul
  seule six soir sous sud suite tete toujours tous tout toute toutes trois trop vide vieux vite
  vitesse vrai vraie
  alle alles ganze ganzen heute immer jeder kalt kein keine lang leer licht links morgen nacht
  nicht nichts nur offen rechts rot schnell tage uhr unten viel voll welt weg zeit zwei agua alto
  bajo casa cada dia dias donde hoy mano mas mejor menos mundo nada noche puerta punto tarde
  tiempo toda todas todo todos tres acqua alta basso bene dopo fuori giorno mondo notte ogni oggi
  ora ore porta sempre senza tempo tutta tutte tutti tutto agora hoje mais mesa noite dag deur
  geen heel hoog niet niets nu tijd wereld
`;

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));
const OF_A_TEXT = setOf(WORDS_OF_A_TEXT);
const NAMES = setOf(NAMES_OF_ANY_LINE);
const OF_ANY_LINE = setOf(WORDS_OF_ANY_LINE + NAMES_OF_ANY_LINE);
const OF_A_PHRASE = setOf(WORDS_OF_A_PHRASE);

/** Whether a word, without its case nor its accents, is one a sales or a support team writes in any text: "service", "order". */
export function isAWordOfWork(word: string): boolean {
  return OF_A_TEXT.has(word);
}

/** The fewest letters and digits of what is left of a name: "Air", "SAP" and "3M" are too short to say who. */
const FEWEST = 4;

/** A measure any text gives: "12 Volt" is a battery before it is a company. */
const A_MEASURE = /^\p{N}+ (?:volt|watt|ampere)s?$/u;

/** The words of a name, without their case nor their accents. */
function wordsOf(name: string): string[] {
  const plain = name.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  return plain.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Whether the name of a company, whatever its case, says the company and
 * nothing any text says: neither "Global", "Service Client" nor "SAP", which a
 * text that holds them may not have from its name.
 */
export function saysACompany(name: string): boolean {
  const words = wordsOf(name);
  if (words.join('').length < FEWEST || A_MEASURE.test(words.join(' '))) return false;
  if (words.length === 1) return !OF_A_TEXT.has(words[0]) && !OF_ANY_LINE.has(words[0]);
  return !words.every((word) => OF_A_TEXT.has(word));
}

/**
 * Whether every word of a name is one any text says, "Le Monde", "Black Box",
 * or a letter alone. A number is its own, "Studio 54".
 *
 * @param names - Whether a place and a first name are such words, "Marie
 *   Martin", as in a text in capitals.
 */
function saysAPhrase(name: string, names: boolean): boolean {
  return wordsOf(name).every(
    (word) =>
      (names || !NAMES.has(word)) &&
      (OF_A_TEXT.has(word) ||
        OF_ANY_LINE.has(word) ||
        OF_A_PHRASE.has(word) ||
        /^\p{L}$/u.test(word)),
  );
}

/** Whether what is left of a name says the company, by its capitals too. */
const saysWho = (rest: string): boolean => /\p{Lu}/u.test(rest) && saysACompany(rest);

/**
 * The name of a company without its legal form, as a text is read for it;
 * undefined for a name that ends with none, or whose rest any text may say.
 *
 * @param name - The name, as its record holds it.
 */
export function shortNameOf(name: string): string | undefined {
  let rest = name.trim();
  for (;;) {
    const before = AT_THE_END.map((form) => form.exec(rest)?.[1]).find(
      (each) => each !== undefined,
    );
    const left = before === undefined ? '' : bare(before);
    if (!left) break;
    rest = left;
  }
  return rest !== name.trim() && saysWho(rest) ? rest : undefined;
}

/**
 * How a text tied to a company is read for its name, beside the whole of it:
 * without its legal form where the rest says the company ({@link shortNameOf});
 * and, where any text says the whole, as its record writes it alone.
 */
export function asATextNames(name: string): { short?: string; asWritten?: true } {
  const short = shortNameOf(name);
  return {
    ...(short === undefined ? {} : { short }),
    ...(saysACompany(name) && !saysAPhrase(name, false) ? {} : { asWritten: true as const }),
  };
}

/** Where a legal form written just after a name ends, or where the name does. */
function pastItsLegalForm(text: string, end: number): number {
  let past = end;
  for (;;) {
    // The dot of one is no end of a sentence before another: "Co. KG".
    const from = past > end && text.charAt(past) === '.' ? past + 1 : past;
    const found = JUST_AFTER.map((form) => {
      form.lastIndex = from;
      return form.exec(text);
    }).find((each) => each !== null);
    // A word in lower case after it is the sentence's: "Acme co-signed".
    if (!found || !/^[^\p{L}]*(?:\p{Lu}|(?:and|et|und)\s+\p{Lu})/u.test(found[0])) return past;
    past = from + found[0].length;
    // The last dot of "S.A.S." is its own; that of "Inc." may end the sentence.
    if (found[1]?.includes('.') && text.charAt(past) === '.') past++;
  }
}

/** A character as a pattern reads it, and no more than it. */
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A word as a text in capitals writes it, each accent there or left out, "ł" as "L", "i" with its dot in Turkish. */
const inCapitals = (word: string): string =>
  [...word.normalize('NFC')]
    .map((letter) => {
      const capital = letter.toUpperCase();
      const lower = letter.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
      const plain = plainLetters(lower, true).toUpperCase();
      const each = [...new Set([capital, plain, ...(plain === 'I' ? ['\u0130'] : [])])];
      return each.length === 1 ? literal(capital) : `(?:${each.map(literal).join('|')})`;
    })
    .join('');

/**
 * Where a text names a company by its short name, start and end, a legal form
 * written after it included, in order.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 * @param short - The company's, by {@link shortNameOf}.
 * @param capitals - Whether it is found all in capitals too, as a run that
 *   anonymizes everything reads it.
 */
export function shortNamesIn(
  text: string,
  short: string,
  capitals = false,
): Array<[number, number]> {
  const words = plainDigits(short).split(/\s+/);
  const alone = words.length === 1;
  // Its capitals are its own: most texts are told without it by their letters alone.
  const inThem =
    capitals &&
    !alone &&
    new RegExp(inCapitals(words[0]), 'u').test(text) &&
    !saysAPhrase(short, true);
  if (!inThem && !text.includes(words[0])) return [];
  const written = [words.map(literal), ...(inThem ? [words.map(inCapitals)] : [])];
  const pattern = new RegExp(
    String.raw`(?<![\p{L}\p{M}\p{N}])(?:${written.map((each) => each.join(String.raw`\s+`)).join('|')})(?![\p{L}\p{M}\p{N}])`,
    'gu',
  );
  const found: Array<[number, number]> = [];
  for (const { index, 0: name } of text.matchAll(pattern)) {
    if (alone && AFTER_A_TITLE.test(text.slice(Math.max(0, index - 16), index))) {
      continue;
    }
    found.push([index, pastItsLegalForm(text, index + name.length)]);
  }
  return found;
}
