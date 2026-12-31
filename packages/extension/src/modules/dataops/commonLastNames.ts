/**
 * Last names that are a word of any sentence as well: "Petit" of "petit
 * colis", "Long" of "a long call", "Costa" of "la costa", "Klein" of "klein".
 *
 * A last name alone is looked for in the texts about its person whatever its
 * case, "lindqvist a rappelé", but one of these only with its capital: in
 * lower case the sentence says the word. A word missing here costs a word in
 * a text about the one person who has it for a name.
 *
 * Only folded words are read, without their case nor their accents. Pure.
 */

import {
  isAPlaceToo,
  isAThingAsWell,
  isAWordInLowerCase,
  isAWordOfASentence,
} from './commonWordNames.js';

const setOf = (...lists: readonly string[]): ReadonlySet<string> =>
  new Set(lists.join(' ').trim().split(/\s+/));

/** English, and what a support or a sales team writes in it. */
const ENGLISH = `
  abbey apple autumn bags banks bean beans bear beard beer bells berry better big bill bird birds
  bishop black bliss blue books boss bow bowl box boxes boy boys brass brave bride bridge bridges
  bright broad brook brothers brown brush bull bunch burden bush cable cage camp cane care case
  cash castle castles champion chapel chase cherry child children church clerk cloud coach coffee
  coin coins cone conflict cook copper corn cotton counter court cove craft crisp crop cross crow
  cup dance darling day deal dean dear dial diamond diamonds dice dollar door dove drive driver
  drum duke eagle early east edge elder else england english fair faith farm fast father fear
  fence field fields fine finger first fish flag flame flash fleet flint flood floor flower ford forest fortune
  forward found fountain fox france free fresh friend friends frost gale gate gates gear gentle
  garden gardens germany giant glass glory gold golden good goose grace gray great greatest green grey grim groom
  gross guest gun guy hail hall ham hammer handy harbor harbour harvest hawk hawks hay head heap
  heart heater high highway hill hills holland honey hook hope horse hour house hunt ireland irish
  iron island jewel joy judge justice keen keep key kid kind king kings kitchen knight knights
  ladder lake lamb lane large last later laws lead leaf leaves legge lemon less letter letters level
  lights lily link lion little lively lock locks loose lord loud love loving low luck mace main
  major mark market master mayor meek merchant mild mint mist mix moody moon moss motion mouse
  mouth music mustard neat needle nest nets new newer nickel night noble noon notes novel oak oaks
  oats ocean old olive orange organ outing outlaw oven owl owner page palace pale palm parcel
  pastor patch path peace pearl pebble peel pen pencil pennies penny people perfect petty pierce
  pilot pine pipe pipes plain plate player plenty pool poor pope pot pound power present pretty
  price pride prime prince print proud pull purple purse quarter queen quick quiet race rail
  rainbow reach reader reading ready real red reed rice rich ride right ring rise river rivers road robin rock
  rocks roof root roots rose rough round royal ruby rush salt sand sands savage scarce school
  scope score screen seal second self senior settle shade shadow sharp shell shine ship shoe shore
  short shot shoulders side sides sight signal silence silk silver simple singer single skill sky
  slack slate sleep slow small smart smooth snow social sole sound soup sparks sparrow spear speed
  spice spirit sport spot spring square staff stamp star stars state steel steep stick still stock
  stocks stone stones storey storm storms story stout straight stranger streets strong style sugar
  summer sun sunshine sweet swift swords table tape target tea temple tent thick tidy tile tiller
  times tin toast token toner tool tower towers towns trader trail trainer travel treasure
  treasurer tree trees trick trim truly trust twin valley venture village violet virtue wait wake
  walker walkers wallet walls want war ward warm waterfall waters wax wealth weather week weeks
  wells west westerly wheel wheels whistle white wide widow wild wind window wine winner winter
  winters wise wish wolf wonder woods wool workman worth yield young youth
`;

/** French. */
const FRENCH = `
  abbe acier agneau aine allemand ami amis amour ancien ancienne anglais aout argent automne avril
  baron barre barriere bas basse bataille beau bel belle berger blanc blanche bleu bleue boeuf
  bois bon bonheur bonjour bonne bonnet boucher boulanger bourgeois brun brune cadet capitaine
  cardinal carre carrefour carton cerisier champ champs chance change chapeau chapelle charge
  charme charpentier chasseur chateau chaux chemin chene cheval chevalier clou coffre colis
  colonel commande compagnon comte comtesse conte content coq corbeau cordon coste cote court
  courte courtois cousin couture creux croix cuivre cure dame danse departement dernier derniere
  desert detail dimanche douce doux drapeau droit droite duc echo eglise enfant entier epine
  esperance espoir est ete etranger eveque fabrique faible farine fautif fer ferme fermier feuille
  fidele fils fin flamme fleche fleur fleurs fontaine fontaines foret fort forte fosse four frais
  franc francais frere froid fromage gage galop gant garde gauche geant gendre general gentil
  gentille gloire gomme grand grande gris grise gros grosse gue guerre guide habit haie hasard
  haut haute herbe heureux hiver honnete hote huile humble image janvier jardin jardins jaune
  jeune joie joli jolie jour journal jours joyeux juge juste lac laine langue lapin large legal
  leger legere lent lettre levant levier libre lien ligne linge livraison livre long longue lot
  louange louche loup lourd lundi lys maigre maillot maire maison maisons maitre majeur malin
  manteau marbre marchand marchande marche mardi mare marechal mariage mars marteau masse matin
  medecin menu mer merci merle mesure metier midi miel mineur miroir modeste moine moitie monnaie
  mont montagne monts mort mot mouche moulin moulins mouton moyen mur muret musique natif navet
  neige net neuf neuve neveu noble noel noir noire noisette noix nord nouveau nouvelle nuit oeuf
  oiseau ombre or orange orge ouest page paille pain paix palais panier pape parc pareil parent
  parents parfait parfaite paris parole part partage pas passage patient patte pauvre paysan
  pecheur peintre pelle perle personne petit petite petites petits pic pied pierre pierres pigeon
  pin piquet pire place plaine plante plat plein plomb pluie plume poil point pointe poisson
  poivre pomme pont ponts port porte portes portier pot poteau potier pouce poulet poussin pre
  premier premiere pres pretre principal printemps prix prochain propre puce puits quartier rame
  rang rapide rate recent regard reine renard reste retour riche rideau riviere roche rocher
  rochers roi rond ronde rose rossignol rouge rousse route roux royal rue sables sabot sac saint
  salle samedi sanglier sapin saumon sauvage savant sec second seconde secret seigneur sel serein
  sergent seul silence simple soin soir sol soldat soleil solide souche source souris sud suisse
  sur tablier tailleur tambour tard temple tendre terrasse terre tete tigre tonneau tour tours
  tout trouve utile vache vaillant valable valet valeur vallee vase veau veille vent verger verre
  vert verte vicaire victoire vieille vieux vif vigne vignes village ville vin vive voile voisin
  voix volant voyage vrai
`;

/** German, whose nouns are written with their capital in any text. */
const GERMAN = `
  abend adler alt alte alter apfel arm august bach bauer baum bayer berg berge besser best beste
  bier birne bischof blau blaue blitz blume boden braun braune brot brucke bruder bruecke brunnen
  burg busch dach deutsch dorf drucker eisen ende engel ernst essen falke feld felder fest fett
  frei freitag freude freund freunde friede frieden frisch frische fromm fruhling fuchs fuerst
  furst fuss garten gast gelb geld gewinn glas gluck glueck gold graf grau gross grosse grosser
  gruen grun grune gut gute hahn hammer hart hase haus herbst herr herzog hirsch hof holz hut
  insel jung junge junger kaiser kalt kammer kasten keller kern kessel kette kind kinder kirsche
  kiste klein kleine kleiner knecht koch koenig kohl konig kopf korn kraft krieger kuchen kunde
  kupfer kurz kurze laden lang lange langer lehrer licht lieb liebe lieber maerz mai mann mantel
  markt marz mauer meister milch mittag moench monch montag morgen nacht nagel neu neue neuer nuss
  paket papst pfarrer pfeffer pfennig pilger post rad rauch recht regen reich reiche rein richter
  ring ritter rock rose rot rote ruhe rund salz samstag sand satt sauer schade schall scharf
  schatz scheer schild schlecht schlicht schmal schmied schnabel schnee schnell schoen schoene
  schon schone schreiber schuetz schuh schutz schwarz schwarze see seide seiler silber sommer
  sonne sonntag sorge spatz speck spiegel sprung stadt stahl stange starke staub stein steine
  still stolz storch strasse streit streng strom stube stumpf sturm sues suess tag taler taube
  teich teufel tor trost turm ubel uebel ufer vogel waage wach wagen wahl wald wall weg wege weich
  weide wein weise weiss weisse welt wenig wetter wild wind winter wirt wohl wolf wunder wunsch
  zahl zahn zart zaun zeiger zeit ziel zimmer zirkel zorn zucker zweig
`;

/** Spanish, and some of Italian. */
const SPANISH = `
  abril abuelo aguila alegre alta alto amico amiga amigo angel arroyo azul baja bajo barba barrera
  barreras basso bella bello bianco blanca blanco bosque bosques bravo buena bueno caballero
  cabello cabeza cadena cadenas calle calvo camino caminos campo campos caro casa casas castillo
  castillos cavallo cazador cerro cierto ciudad clara claro clavel cobre comino conde conti copa
  coral cordero corona corral correa corta corti corto costa costas cruces cruz cuadrado cubero
  cuello cuenca cuerda cuerdo cuesta cueva cuevas dato dedo delgado domingo dueno duque enero
  espejo esperanza espina estrada extremo feliz fiel fierro fino fiore flor flores florido fortuna
  frio fuente fuentes gallo gato gordo gracia grande grandi grano grasso guardia guerra guerrero
  guia hermano hermoso herrero hierro higuera hija hijo hoja hombre honrado humilde iglesia
  iglesias izquierdo jardin joven jurado justo ladron lago laguna lanza lanzas larga largo leal
  leche leon libre lima llave lobo luna lunes lungo luz macho madera madero madre maestre maestro
  malo manso manzano mar marca marinero mayor melon menor mercado mesa miel mina minas mira
  molinero monje monte montes mora moral morena moreno naranjo nave negra negro neri nero nieve
  nieves noble noche nogal nogales nube nueva nuevo obispo oliva olivares orden oro orso otero
  oveja padre palacio palacios palma palmas paloma palomo pan panadero papa parado pardo pared
  paredes parra paso pasos pastor pato paz pelado pena penas perla piazza pico piedra piedras
  pinar pino pinos pinto plata playa playas plaza pluma pobre polo porta pozos primero primo
  puente puentes puerta puerto puntas quemado querido quinta rama ramas ramo ramos redondo reina
  rey reyes ribera rico rincon rio rios roble roca rocas roja rojas rojo romano ronda rosa rosal
  rosario rosas rossa rosso rubia rubio rueda ruedas russo sabado sabio sala salado salas salinas
  salto san santa santo santos seco segura seguro sello senado sereno serra sierra sierras siervo
  silencio sobrino sol solar soldado sordo suelo tela temprano testa tierra tinto tomas toro torre
  torres trigo triste vaca valiente valle valles vara varon vela velez venta ventas ventura vera
  verde verdi verdugo vescovo vicario vieja viejo vinas vino virtudes vista viva vivo zapatero
  zorro
`;

/** Portuguese. */
const PORTUGUESE = `
  alegria amado amor bandeira bispo boa bom bonito branca branco calado caldeira camara campos
  capela carneiro casa casas castelo cavaleiro cebola chaves cidade coelho cordeiro coroa correia
  costa cruz dia dias doce duarte esperanca faria feijao feira ferreiro ferro flor flores fogo
  folha fonte fontes forte freire galo gama gato grande guarda guerra horta jardim leal leao leite
  leste lima lobo lua macieira madeira manso mar marinho moinho monte mula negrao negro neves
  nobre noite norte nova novo oeste ouro paixao palma palmeira passo passos pastor paz pedra
  pedras penha pequena pequeno pessoa pimenta pinhal pinheiro pinto pires poco ponte porta portas
  portela porto praia prata preta preto primeiro quadros queijo quinta quintal rainha ramo ramos
  rei reis ribeira ribeiro rico rio rios rocha rochas roda rodas rosa sales santa santo santos
  seco sereno serra simples sol sul tapada terra terras tigre torre torres trigo valente velha
  velho ventura verdade verde vinha vinho
`;

/** Towns, regions and countries, which a text about anyone names. */
const PLACES = `
  alsace anvers arles austin avignon avila bahia basel berlin bern bogota bonn bordeaux boston
  bourgogne braga brasilia bremen bretagne bristol bruges brussels bruxelles burgos calais
  cambridge cannes cartagena champagne charleston chester china cleveland coimbra cordoba dallas
  denver england espagne essen florence france gand geneve genova germany granada guadalajara
  guimaraes hamburg hessen holland houston huesca india ireland israel italia italy jackson jordan
  kent koln lancaster lausanne laval leon liege lille lima limoges lincoln lisboa lisbonne london
  londres lorient lorraine lugo lyon madison madrid mainz marseille memphis merida metz milan
  milano namur nancy nantes napoli nice normandie orlando orleans oxford parana paris parma pise
  porto portugal raleigh recife reims rennes roma rome rouen saintes santiago scotland segovia
  sevilla spain torino toulouse tours valencia venise verona vienna wales washington wien zamora
  zaragoza zurich
`;

/**
 * Last names of one to three letters that are the small words of a sentence:
 * "le", "do", "an", and the abbreviations a text writes as often, "id", "tv".
 * Looked for after a civility, or with their capital where no name starts
 * there: "Mme Le Goff" is no Mme Le.
 */
const SMALL = setOf(
  `
  ad ae ag ah ai ao ap bi ci dj ea ed eg eh ep eq fa fe fi go ia id ie if io ip ir iv ko lu mo my nu
  op ot ou oz pa pe pi po pu qa qi qu re ri ro sa si su te ti tv ua ue uh uk um ur us ut uv vi vr
  yr`,
  `
  a ab all am an any are art as at au auf aus auto be bei bin bis but by ca can car ce ces che chi co
  com con cual da dan das de del dem den der des dia die dir do don dos du e ein el elle em en er es
  est et etc eu ex far fin for from fur ganz gar gen get go ha had han has hat he her hi hier hin his
  ho how i ich ihr il im in ins is ist it its ja je job jo kam kein la las le les li lo los lui ma mal
  man mas me mei mes mi min mir mis mit mon mu na ne nel ni no noch non nos not nous nur o ob oder of
  oh ok on or os ou our out par pas per por pour pro qua que qui quo sa se see sein ses she si sich sie
  sin so son soy sua sub sul sun sur ta te tem than the they this to too tu tua tue two um un una und
  une uno up us va van ve vem via vo vom von vor vos vu was we wie wir wo ya yes you zu zum zur
`,
);

/**
 * What a last name field holds that is no one's name: a service, a contact
 * made for a test. A text says it all day.
 */
const NO_ONE = setOf(`
  account accounts admin administration administrator agency agence anonymous anonyme assistance
  beratung bestellung billing buchhaltung business buyer cliente clientes client clients comercial
  commercial commerciale compta comptabilite company contact contacto contacts contato customer
  customers default demo department desconocido desk direccao direccion direction director einkauf
  email empresa engineer equipe equipo example exemple facturacion facturation finance finances first
  guest hotline info information inconnu inconnue integration interessent interne kontakt kunde kunden
  lead leads lastname management manager marketing name nachname nobody nom office operations order
  orders owner partner partners prospect prospects prueba reception rechnung rh sales sample secretariat
  secretary service services servicio servico soporte sender staff standard supplier support team tech
  technical technik technique technicien tecnico test tester teste tests unbekannt unknown user users
  utilisateur vendas vendor ventas vente ventes vertrieb verwaltung website zentrale xxx
`);

/**
 * What a text says right after someone, of a number of theirs or of what it is
 * about: "M. Martin Tel 06 12 34 56 78", "M. Martin Dossier 12". None is a last
 * name, but for "Port" and its like, which are left out.
 */
const LABEL = setOf(`
  tel tels tlf tfno telephone telephones telefon telefono telefone telefoon gsm fax mob movil celular
  portable whatsapp ref refs reference references num numero no nr id ticket tickets dossier dossiers
  fichier facture factures devis contrat contrats commande commandes relance relances rappel rappels
  incident incidents reclamation reclamations livraison livraisons demande demandes panne rdv sav
  objet sujet betreff asunto assunto urgent suite adresse adresses address courriel correo iban rib
  bic siret siren tva nir ssn invoice invoices rechnung angebot vertrag mahnung factura presupuesto
  contrato pedido fatura fattura cordialement bonjour hello hallo hola
`);

/** Months and seasons, and the days: a date where a number or a preposition stands beside them. */
const CALENDAR = setOf(`
  january march april may june july august march mai mars avril juin juillet aout janvier marz maerz
  januar juni juli abril enero marzo mayo junio julio agosto maio janeiro junho julho lundi mardi
  mercredi jeudi vendredi samedi dimanche monday friday sunday saturday montag freitag samstag sonntag
  domingo lunes sabado summer winter spring autumn hiver ete printemps automne sommer herbst noel
`);

const COMMON = setOf(ENGLISH, FRENCH, GERMAN, SPANISH, PORTUGUESE, PLACES);
const PLACE = setOf(PLACES);

/** Particles of a last name, which no one is called by alone: "de la Tour" is Tour as well. */
const PARTICLE = setOf(`
  d da das de degl degli dei del della delle dello den der des di do dos du e el en et ibn bin ben abu
  het l la las le les lo los mac mc o of op s san santa santo saint sainte st ste t te ten ter thi und
  van vande vanden vander von y z zu zum zur
`);

/** How a last name reads in a sentence: a small word of it, a common one, or no word at all. */
export type ReadsAs = 'small' | 'word' | 'name';

/** One letter, or two consonants, "tv", "kg", which only Ng and its like are a name of. */
const ABBREVIATION = /^(?:[a-z]|(?!ng$)[b-df-hj-np-tv-xz]{2})$/;

/**
 * How a last name of one word reads. One of two letters no sentence says is a
 * name as any other: "wu a rappelé", "RAPPELER NG".
 *
 * @param last - The word, without its case nor its accents.
 */
export function readsAs(last: string): ReadsAs {
  if (SMALL.has(last) || ABBREVIATION.test(last)) return 'small';
  const isAWord =
    COMMON.has(last) ||
    CALENDAR.has(last) ||
    isAWordOfASentence(last) ||
    isAWordInLowerCase(last) ||
    isAThingAsWell(last) ||
    isAPlaceToo(last);
  return isAWord ? 'word' : 'name';
}

/** Whether a word is a particle of a last name: "de", "van", "la". */
export function isAParticle(word: string): boolean {
  return PARTICLE.has(word);
}

/** Whether what a last name field holds names no one: "Test", "Customer Service", "Inconnu"; and not "Le" nor "Van". */
export function isNoOnesName(lasts: readonly string[]): boolean {
  return (
    lasts.some((word) => NO_ONE.has(word)) &&
    lasts.every((word) => NO_ONE.has(word) || isAParticle(word))
  );
}

/** Whether a word names no one, a service or a role a text says all day. */
export function isAWordOfWork(word: string): boolean {
  return NO_ONE.has(word);
}

/** Whether a word is what a text says right after someone, and no last name: "Tel", "Dossier". */
export function isALabel(word: string): boolean {
  return LABEL.has(word);
}

/** Whether a word is a town or a country, which a note says someone is in. */
export function isAPlace(word: string): boolean {
  return PLACE.has(word);
}

/** Whether a last name is a month, a day or a season as well. */
export function isOfTheCalendar(last: string): boolean {
  return CALENDAR.has(last);
}

/** English, French and German, a list of words each; Spanish and Portuguese join two last names. */
const WORDS_OF_A_LANGUAGE = [ENGLISH, FRENCH, GERMAN].map((words) => setOf(words));

/** Whether words are all of one language's common ones: "Green Field", "Grand Moulin", and not "Cruz Torres". */
export function areWordsOfOneLanguage(words: readonly string[]): boolean {
  return WORDS_OF_A_LANGUAGE.some((language) => words.every((word) => language.has(word)));
}

/** Whether a word is a German one, which a text writes with a capital wherever it stands. */
const GERMAN_WORDS = setOf(GERMAN);
export function isAGermanWord(word: string): boolean {
  return GERMAN_WORDS.has(word);
}
