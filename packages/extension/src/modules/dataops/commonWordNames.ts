/**
 * First and last names that are words of any sentence as well: "luz roja" is a
 * red light where a contact is named Luz Roja, "Max power 3.5 kW" names no Max
 * Power, "Summer sale starts in June" no Summer Sale.
 *
 * A name made of two words a sentence may put side by side is looked for with
 * a capital to each of them: a text says those words in lower case, and the
 * first of a sentence takes its capital from its place. Without them it is a
 * name in a text about that person, or beside a word that says someone. Any
 * other name — "rose dupont", "pierre blanc", "will müller" — is found
 * whatever its case.
 *
 * What stays read as a name: the two words with their capitals, "12 Hope
 * Street", "Mark Down Q3". A real name left in a copy costs more than a
 * sentence that lost two words.
 *
 * Pure: folded words in, a yes or a no out.
 */

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/**
 * Words that say one thing side by side, a first name's then a last name's.
 *
 * `capital` where the language writes such a word with a capital: a title in
 * English, any noun in German.
 */
interface Pairs {
  first: ReadonlySet<string>;
  last: ReadonlySet<string>;
  capital?: true;
}

/**
 * By what a sentence may put side by side in one language: "pierre blanche" is
 * a white stone and "pierre blanc" no French at all, but Pierre Blanc typed in
 * haste. A word is here only with those it may stand before.
 */
const PAIRS: readonly Pairs[] = [
  // Colours, stones, flowers, seasons, months, towns, and words that are a verb or an adjective.
  {
    capital: true,
    first: setOf(`
      rose olive amber ruby pearl crystal lily daisy iris violet hazel holly heather ginger jade opal
      ivy summer autumn dawn eve may june april august art star sky ocean river forest rock stone cash
      penny clay cliff glen heath dale brook chip peg rusty sunny sandy misty stormy rich max frank
      miles skip carry pat wade pierce lance paris sydney london dallas austin houston jordan chelsea`),
    last: setOf(`
      price down hall case page pages work works street power bank park brook
      field stone wood woods forest river rivers lake bridge church cross day days light
      lights night nights winter summer spring snow rain storm frost best good sharp strong swift bright
      small little long short full high low hard black white brown green gray grey gold silver blue red
      rich law house homes mills marsh moss reed berry bean rice cherry lemon pepper bacon ham
      sales sale bond cash penny pound post mail chance north south east west line lines order orders
      ball office service bell glass garden gardens land shore water key keys flower flowers`),
  },
  // Virtues and words for someone: "justice day", "christian church", "guy light".
  {
    capital: true,
    first: setOf(`
      grace hope faith joy mercy charity patience prudence constance honor honour verity felicity
      clarity trinity harmony melody justice destiny christian guy jack dean ray gene angel robin
      norman prince duke king buddy`),
    last: setOf(`
      price page order orders post mail light lights day days night nights house homes street church
      chance hall line lines bridge cross work works power office service sale sales`),
  },
  // French: a feminine word, then a masculine one, each with its adjectives.
  {
    first: setOf(`
      pierre marine rose violette victoire france aurore fleur reine barbe marguerite capucine
      clementine cerise prune olive perle ambre opale emeraude anemone eglantine melodie harmonie
      garance colombe prudence constance aube oceane fortune`),
    last: setOf(`
      petite grande grosse belle bonne longue courte haute basse forte douce blanche brune noire grise
      verte rouge bleue jaune rousse neuve vieille premiere derniere royale marchande claire nord sud
      est ouest`),
  },
  {
    first: setOf('jean marin noel ange avril mai juste parfait'),
    last: setOf(`
      petit grand gros beau bel bon long court haut bas fort doux blanc noir gris vert rouge bleu jaune
      neuf vieux premier dernier royal clair`),
  },
  // German writes its nouns with a capital: its adjectives are left.
  {
    capital: true,
    first: setOf('ernst rein'),
    last: setOf('fall sache klein gross gut neu kurz'),
  },
  // Spanish and Italian.
  {
    first: setOf(`
      rosa luz paz soledad esperanza concepcion victoria alma marina perla nieves cruz gracia gloria
      estrella flor primavera azucena margarita violeta aurora gema luce stella viola speranza
      vittoria mercedes`),
    last: setOf(`
      blanca roja verde negra azul amarilla real mayor menor buena feliz interior exterior nueva bella
      pequena alta baja clara santa bonita viva fria larga solar central
      bianca rossa nera nuova piccola`),
  },
  {
    first: setOf('mercedes sol domingo rosario rocio consuelo amparo socorro mar coral'),
    last: setOf(`
      blanco rojo verde negro azul amarillo real mayor menor bueno feliz nuevo bello pequeno alto bajo
      claro santo bonito vivo frio largo central`),
  },
  // Portuguese.
  {
    first: setOf(`
      rosa luz paz vitoria gloria esperanca graca felicidade conceicao aurora linda bela clara branca
      serena flor`),
    last: setOf(`
      branca preta vermelha roxa amarela nova clara bela linda boa real verde azul grande serra
      matriz`),
  },
];

/**
 * First names that are a verb of any sentence as well: "we will price it"
 * names no Will Price. Before a last name a sentence may say after the verb
 * ({@link maySayTheVerb}), looked for with their capitals; before any other,
 * "will müller", "hope de la tour", whatever the case.
 */
const ALSO_A_VERB: ReadonlySet<string> = setOf(
  'will may can mark grant bill rob sue drew chase hope',
);

/** Of these, those that stand before another verb: "we will price it", "may I call". */
const BEFORE_A_VERB: ReadonlySet<string> = setOf('will may can');

/**
 * What a sentence says after these: a verb, or what stands before one or in
 * its place, "will best serve"; after the "will" of German, which wants
 * something, a word of German. A name that is no such word, "Brown" or
 * "Stone", is a person's.
 */
const AFTER_WILL: ReadonlySet<string> = setOf(`
  act add agree aid aim answer apply arrange arrive ask attend back bake bank be bear beat become
  begin bid bill bless block bloom boil bolt bond book borrow bow box brace break bridge bring brush
  build burn buy call camp cancel care carry carve cash cast catch cause chance change charge chase
  check choose claim clean clear climb close coach collect come complete confirm consider contact
  continue convert cook cool cope copy cost count cover craft create cross crush cry cure cut dance
  dare dash date deal decide delay deliver depend dig discuss do draft draw dream dress drift drink
  drive drop dry earn ease eat edit email end enter escalate evolve expire explain extend face fail
  fall farm feed feel field file fill find finish fire fish fit fix flag fly focus fold follow force
  forge forward free freeze fry fund gain get give glow go grant grow guard guess guide handle hang
  happen have head heal hear heat help hide hire hit hold hope host hunt hurry improve include
  increase inform install introduce investigate invite invoice issue join judge jump keep know land
  last launch lay lead learn leave lend let lift light like link list listen live load lock look lose
  love mail make manage march mark match mean meet mend merge mind miss move name need note notify
  offer open order organize pack page paint park part pass pay phone pick pitch place plan plant play
  please pledge post pour power pray prepare present press price print process produce provide pull
  purchase push put quote raise rate reach read receive recommend reduce refer reject remain remind
  remove renew rent repair replace reply report request require resolve respond rest return review
  ride ring rise rock roll rule run rush save say schedule seal search see seek sell send serve set
  settle shape share shed shift shine ship shop show shut sign sing sit skip sleep slide smile solve
  sort sound spare speak speed spell spend spring stand start state stay steer step stick stop store
  strike study submit suit supply support swear swim swing switch take talk teach tell tend test
  thank think throw toss touch track trade train transfer travel treat trust try turn update upgrade
  use visit vote wade wait wake walk want warn wash waste watch wave wear weigh win wire wish work
  worry write yield
  a all also always an any as at both by either even ever first for from he her his i if in it its
  just likely more my never no not now of on once only or our out probably she so soon still than that
  the their then there these they this those to too us we well with you your
  best better early easily exceed further fully late later long occur suffer vary
  auch bald bekommen bestellen es haben heute ihn jetzt kaufen mehr morgen nicht noch nur sein sie
  sofort sprechen wissen zahlen`);

/**
 * What a sentence says after "mark", "grant", "bill" and the like: the thing,
 * or a small word. Any other name, "Mark Nowak", is a person's.
 */
const AFTER_A_VERB_OF_A_THING: ReadonlySet<string> = setOf(`
  will may can a against all an and any as at both by down each every for from her him his in it its me most my no
  not of off on or our out so some that the their them there these this those time to up us we when
  with you your
  access account accounts bank banks bond bonds boot boots box boxes bridge bush card cards case cases
  cash change church contact contacts corner cost costs court credit customer customers day days
  deal deals expense expenses fee fees field fields file files flower flowers garden gardens ground
  grounds hall hand hands home homes house houses item items job jobs judge key keys lake land lane
  lead leads lease leave light lights line lines list lists loan loans mail marks mill mills money
  office order orders page pages paper papers park parks part parts pass payment payments permission
  place places plan plans point points port post posts pound pounds power powers price prices project
  projects rain read rent request requests right rights river road room rooms sale sales school seal
  service services shop shops space spot spots spring stage star stars station step steps stock stocks
  stone stones store stores street streets summer task tasks test tests text title town trade trades
  train trust unit view wall walls water waters way ways well wells winter word words work works yard
  year years`);

/** What "mark" alone is said with besides: "mark green the paid lines". */
const AFTER_MARK: ReadonlySet<string> = setOf(`
  black blue brown gold gray green grey orange pink purple red silver white yellow
`);

/** First names that are a word a business text writes with a capital as often: a month, a title, a tool. */
const WITH_A_CAPITAL: ReadonlySet<string> = setOf(`
  june juni juli august noel major marshal bishop baron sterling royal case page job ford
  sage ward lane van west winter mercedes alexa siri
`);

/** First names that are a town, a region, a state or a country as often: "Ship to Victoria, BC". */
const A_PLACE_TOO: ReadonlySet<string> = setOf(`
  nancy lorraine lourdes florence valence france paris
  london chelsea chester kent devon brittany ireland holland milan verona vienna geneva
  charlotte virginia georgia carolina dakota montana savannah brooklyn madison phoenix austin
  dallas houston boston denver orlando washington lincoln memphis cheyenne aspen raleigh cleveland
  victoria alberta adelaide sydney wellington kingston
  valencia trinidad
  israel jordan chad kenya india china asia
`);

/**
 * Brands and people known by their two names, whom no text about anyone of
 * the same first name means: "Thomas Cook voucher", "place Victor Hugo".
 */
const KNOWN_BY_BOTH: ReadonlySet<string> = setOf(`
  thomas-cook philip-morris john-deere john-lewis jack-daniel jack-daniels louis-vuitton
  christian-dior christian-louboutin ralph-lauren calvin-klein tommy-hilfiger hugo-boss marc-jacobs
  michael-kors michael-page paul-smith pierre-cardin jimmy-choo harry-winston william-hill
  edward-jones raymond-james charles-schwab charles-tyrwhitt martin-marietta oscar-mayer ernst-young
  robert-half robert-bosch karl-lagerfeld karl-marx walter-reed yves-rocher helena-rubinstein
  elizabeth-arden estee-lauder laura-ashley sara-lee daniel-wellington
  victor-hugo pierre-curie marie-curie louis-pasteur louis-armand louis-bleriot claude-bernard
  claude-monet jean-jaures jean-moulin jean-monnet jean-mermoz jules-ferry jules-verne jules-guesde
  robert-schuman emile-zola gustave-eiffel anatole-france leon-blum leon-gambetta aristide-briand
  georges-clemenceau georges-pompidou gabriel-peri marcel-proust albert-camus albert-einstein
  simone-veil henri-dunant edouard-herriot george-washington abraham-lincoln benjamin-franklin
  martin-luther simon-bolivar pablo-picasso pablo-neruda rosa-parks rosa-luxemburg anne-frank
  maria-montessori miguel-hidalgo benito-juarez giuseppe-garibaldi giuseppe-verdi guglielmo-marconi
`);

/** What stands before a word of French, Spanish or Italian that is no name: an article. */
const ARTICLE: ReadonlySet<string> = setOf('le la les l un une el los las una il lo gli');

/** What stands before the thing a word also says, in any of the languages: "the Dean called", "la Marine a signé". */
const BEFORE_A_THING: ReadonlySet<string> = setOf(`
  the a an this that these those our your his her their its my no each every any some new
  der die das den dem des ein eine einen einem einer unser unsere kein keine
  ce cet cette ces notre votre leur nos vos son sa ses mon ma mes du au aux
  este esta ese esa nuestro nuestra su mi questo questa nostro nostra o os as um uma nosso nossa
`);

/**
 * First names that are a short word of any sentence too, in one of the
 * languages the texts are read in: "avec elle", "grazie per", "avec les
 * équipes", "con una", "with love", "with long delays". No text typed in
 * lower case says which of the two.
 */
const A_WORD_IN_ANY_SENTENCE: ReadonlySet<string> = setOf(`
  elle ella elles lui les des mes nos cher chere mai avril juste parfait bon bien bonne chance vite
  per don una mia tua sua mina dina nella della vera cara cari bella norma sole amor vida
  sol mar sal dia bela linda clara serena
  dan dag else nur gut frei neu ben man bin min mit
  love lucky precious blessing happy sincere desire true noble loyal early young long song sun son
  sam sonny honey sugar candy cherry ebony ivory red blue gray gale storm trace tad roman legend
  general you her him they any all
`);

/** Of these, a word of a language no text is read in: "ben" and "sam" are someone. */
const NO_WORD_HERE: ReadonlySet<string> = setOf('ben dan dag sam');

/**
 * First names that, typed in lower case, are a word a text about that very
 * person may say of a thing: "la situation est claire", "il aime le produit",
 * "this summer", without their accents.
 */
const SAID_OF_A_THING: ReadonlySet<string> = setOf(`
  claire clair clement clemente constant constante modeste aime aimee desire desiree blanche blanca
  bianca honore prospere fidele celeste amado amada justo dolores remedios salvador kit dot don herb
  basil april avril summer autumn cash art star
`);

/** What stands after one that says of what, or where: "Pierre de taille". */
const OF_WHAT: ReadonlySet<string> = setOf('de du des d en');

/** Last names that are a first name as often: "Invite Martin, Rose and Paul" lists three people. */
const LAST_AND_FIRST: ReadonlySet<string> = setOf(`
  martin thomas robert richard bernard michel simon laurent david vincent nicolas henry henri francois
  andre denis marie lucas arnaud gerard robin clement noel claude mathieu remy louis charles daniel
  gilbert raymond rene roger antoine alexandre gabriel benoit joseph julien paul philippe pierre
  jacques jean georges maurice victor lambert germain etienne pascal felix blaise bruno rose blanche
  claire james john william george jordan paris london sydney dallas austin chelsea anthony allan allen
  alan gordon howard lewis mitchell morgan taylor parker carter mason hunter cooper kelly jack grant
  craig douglas dean glenn graham neil ross russell scott stanley stuart stewart terry todd tyler warren
  wayne arthur benjamin francis patrick oliver owen peter philip samuel stephen frank ray clay dale
  barry perry christian mark will bill
  werner walter ernst otto friedrich ludwig heinrich lorenz gunther dietrich albrecht hermann wilhelm
  franz fritz karl konrad hans stefan jakob klaus
  pascual vicente santiago lorenzo alonso marin domingo tomas jaime salvador mercedes cruz leon jorge
  clara
`);

/**
 * Whether a first and a last name are words a sentence may put side by side.
 *
 * @param first - The first name, one word without its case nor its accents.
 * @param last - The last name, so written.
 */
export function bothAreWords(first: string, last: string): boolean {
  return PAIRS.some((pairs) => pairs.first.has(first) && pairs.last.has(last));
}

/** Whether a first name, one word without its case nor its accents, is a verb of any sentence as well. */
export function isAVerbToo(first: string): boolean {
  return ALSO_A_VERB.has(first);
}

/** Whether a first name, so written, is a verb that stands before another one, "will". */
export function isBeforeAVerb(first: string): boolean {
  return BEFORE_A_VERB.has(first);
}

/**
 * Whether a first name that is a verb reads as the verb before a word of a
 * sentence, "will price", "mark down", and not before "müller" nor "de".
 *
 * @param first - The first name, one word without its case nor its accents.
 * @param after - The word after it, so written.
 */
export function maySayTheVerb(first: string, after: string): boolean {
  if (!ALSO_A_VERB.has(first)) return false;
  if (first === 'mark' && AFTER_MARK.has(after)) return true;
  return (BEFORE_A_VERB.has(first) ? AFTER_WILL : AFTER_A_VERB_OF_A_THING).has(after);
}

/** After "will", what stands before the verb: alone, "call will long", it is a last name. */
const BEFORE_ITS_VERB: ReadonlySet<string> = setOf(
  'best better early easily further fully late later long',
);

/**
 * Whether a word a sentence says after a first name that is a verb says
 * nothing by itself: "will best serve", "mark green the paid lines" go on.
 */
export function goesOnAfterTheVerb(first: string, last: string): boolean {
  return first === 'mark' ? AFTER_MARK.has(last) : BEFORE_ITS_VERB.has(last);
}

/** What no verb is, after "will best" or "voir will": a day, or what goes on about someone. */
const NO_VERB: ReadonlySet<string> = setOf(`
  today tomorrow yesterday tonight monday tuesday wednesday thursday friday saturday sunday now at on in
  for from by about and or
  hier demain aujourd lundi mardi mercredi jeudi vendredi samedi dimanche ce le au a pour sur chez et ou
  puis
  heute morgen gestern am und ayer hoy manana el y para ontem hoje amanha
`);

/** Whether a word, without its case nor its accents, is no verb wherever it stands: a day, "for". */
export function isNoVerb(word: string): boolean {
  return NO_VERB.has(word);
}

/** Whether a last name, so written, is a word a sentence may say after its first one: "May brown spots appear?". */
export function isAWordOfASentence(last: string): boolean {
  return (
    AFTER_WILL.has(last) ||
    AFTER_A_VERB_OF_A_THING.has(last) ||
    PAIRS.some((pairs) => pairs.last.has(last))
  );
}

/**
 * Whether a first name written with a capital and no last name beside it is
 * as well the word it also is, "Dean", "Summer", "May". One of French, Spanish,
 * Italian or Portuguese, which give a noun no capital, is one after an
 * article or before what tells the thing: "la Victoire", "Pierre blanche".
 *
 * @param first - The first name, one word without its case nor its accents.
 * @param before - The word before it, so written; empty for none.
 * @param after - The word after it, likewise.
 */
export function isAWordAlone(first: string, before: string, after: string): boolean {
  if (ALSO_A_VERB.has(first) || WITH_A_CAPITAL.has(first)) return true;
  const pairs = PAIRS.filter((each) => each.first.has(first));
  if (pairs.length === 0) return false;
  return (
    pairs.some((each) => each.capital === true || each.last.has(after)) ||
    ARTICLE.has(before) ||
    OF_WHAT.has(after)
  );
}

/**
 * Whether a first name typed in lower case is a word any sentence may say
 * there: a verb, a month, a word of English or German, which give a name its
 * capital and these none.
 *
 * @param first - The first name, one word without its case nor its accents.
 */
export function isAWordInLowerCase(first: string): boolean {
  return (
    ALSO_A_VERB.has(first) ||
    WITH_A_CAPITAL.has(first) ||
    A_WORD_IN_ANY_SENTENCE.has(first) ||
    PAIRS.some((pairs) => pairs.capital === true && pairs.first.has(first))
  );
}

/**
 * Whether a first name typed in lower case stays a word in a text that has
 * named its person already: a verb, a month, "with", "claire".
 *
 * @param first - The first name, one word without its case nor its accents.
 * @param before - The word before it, so written; empty for none.
 * @param after - The word after it, likewise.
 */
export function staysAWord(first: string, before: string, after: string): boolean {
  if (ALSO_A_VERB.has(first) || WITH_A_CAPITAL.has(first) || SAID_OF_A_THING.has(first))
    return true;
  if (A_WORD_IN_ANY_SENTENCE.has(first) && !NO_WORD_HERE.has(first)) return true;
  // "La pierre", "une rose": a language that gives a noun no capital.
  const aThing = PAIRS.some((pairs) => pairs.capital !== true && pairs.first.has(first));
  return (aThing && ARTICLE.has(before)) || bothAreWords(first, after);
}

/** Whether a first name, so written, is a word of French, Spanish, Italian or Portuguese as well: "pierre", "luz". */
export function isAThingAsWell(first: string): boolean {
  return PAIRS.some((pairs) => pairs.first.has(first));
}

/**
 * Whether what stands beside a first name that is a word as well says the
 * word, whatever says someone there too: "the Dean called", "la Marine a
 * signé", "Email Summer sale".
 */
export function saysTheThing(first: string, before: string, after: string): boolean {
  return BEFORE_A_THING.has(before) || ARTICLE.has(before) || bothAreWords(first, after);
}

/** Whether a first name, one word without its case nor its accents, is a town's or a country's as often. */
export function isAPlaceToo(first: string): boolean {
  return A_PLACE_TOO.has(first);
}

/** Whether a first name and the word after it, so written, are a brand's or someone's whom any text may say. */
export function isKnownByBoth(first: string, after: string): boolean {
  return KNOWN_BY_BOTH.has(`${first}-${after}`);
}

/** Whether a last name, one word without its case nor its accents, is a first name as often. */
export function isFirstNameToo(last: string): boolean {
  return LAST_AND_FIRST.has(last);
}

/** A word that joins the last of a list to the others, in the languages the texts are read in. */
const AND: ReadonlySet<string> = setOf('and or et ou und oder y e o ed en');

/** Whether a word, without its case, joins the last of a list to the others. */
export function joinsAList(word: string): boolean {
  return AND.has(word);
}
