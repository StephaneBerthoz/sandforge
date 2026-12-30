/**
 * Words of a sentence that are also a last name with a letter before it or
 * after it: "brand" is Rand with a b, "martini" Martin with an i, "cross" Ross
 * with a c. A login made of someone's names has that very shape,
 * "zquorvath", so one of these is read as the word, whoever the run copies:
 * "user brand guidelines", "/users/vegan".
 *
 * Those of English and of French, for the last names many people have. A word
 * missing here costs a word where a text says a login, and only where the
 * letter is the initial of someone of that last name.
 *
 * Only folded words are read, without their case nor their accents. Pure.
 */

import { readsAs } from './commonLastNames.js';
import { isAFirstName } from './firstNamesKnown.js';

const LIKE_ONE: ReadonlySet<string> = new Set(
  `
  abode adorn agiles allant aloft alone along amendes amount amuse anons apace appele appels
  archers archery ardent arene arise arrows ashen ashes asters atoll avance aviez aware awing
  backer bakery baron barre basher basse bassin battled battler battles bells better black bleach
  bleak bleary blind blinder bling blink blister blower blunt blush bolder bollard bolted bolter
  booths borne botter bought bounce bouquets branche brand brande brands brandy brash brave
  brewers brewery brick bridge brings brink brisk broach broads brood brook broth brown broyer
  bucks burgers butlers cable calves cannons canoe canon canot carbonee carpenters carry carvers
  carvery casher casson caster catkins cavie ceder cells cesser chale chandlers change chanson
  chant charms chene chess chewer chicks child choir choix chopper chough clack clash clatter
  clear clements clever climb cling clore clover coche colder collets colliery colline colons
  colony cooked cooker coopers coopery cotter coulons crack crane craned cranes crank crash crave
  craven crick croller crook cross crouse crown crude crumble crust cumber currys dames dasher
  dotter draine drakes drank drink dripper drive dross drove drown dumber dunno dweller dwelling
  earls early eastern ecole egale elans elever elopes erode etait etang events fable faker fallen
  fanon farmers farrow faster feaster feller felling fells ferric ferry fetter finks fishers
  fishery flack flaker flash flatter flees fling flore flower flowery flush flute folder fonte
  fonts forme fosters fought frank franker fridge frisk fritz frole froth frown fullers funky
  gable galant gallic galon gambled gambler gambles games gammon ganders garden garners garrisons
  gauger gelling gentiles geste gestes getter gills glover glower gnash graine graines grand
  granger grave graven gravest greener greniers griddle griffins gripper grope gross grouse grout
  grove grown gruff grumble grunge gusher hable hacker haled haler hales halves hames hammy harden
  harmony harrow hells herrings hewers hewing hinds hippo hippy holder holders holdings holes
  hollers honed honer hones honey hoods hookers hopped hopper hoppers horme horned hornet horns
  horny hostler hotter huffs huffy hulls humer hunger hunters hurts hussy isoler jauger jelling
  jells jostler jotter jounce knolls label lacker lacks laker lames lasher layers leaders leaks
  leaky learn legal legally leggy lemma lesser leste lestes letter levers leves lighters limbo
  limbs lingo linked linker listers locked locker locket lodged lodger lodges lofts lofty loose
  lotte lotto lovers lowed lower lowers lowery lumber lundi lunger lusher lusts lusty madam madams
  maker makers males mallard mallets mallows malls mangled mangler mangles manners mantled mantles
  marbled marbles marcher mariee marier maries marin markers marriages marrow marrows marshalls
  martela martens martini martins martyr masher masons master mated mater maters mates matey
  matters mauls maxima maxims meadows meager meals mealy measured measurer measures melon melos
  mercers merry messer mewing middles mights mighty miked millers millets minera miners minora
  minore minors mired mires mittens moats moche mocks molds moldy moles molle mollo monks moore
  moored moors moots morels morgues morrows morsel moths motte motto mountains mounts muddy mused
  musee muser muses musher musky musts musty names narrow nations navet netter nettled nettles
  newts nippers normande normands norme novices number nutters nutty ocher ogled ogles orchards
  ormes ostlers otait otters ounces overtone owing paced pacer paces pacey packer packers pagans
  pained painters paire pairs paling pante panto pants panty pared parer pares parias paris
  parking parrots parry partings partridges party pasta paste pasted pastel pastes pasts pastured
  pastures pasty patee paten patene patent pater patterns pavie pawls payers peachy peacocks
  peaked peaks peaky pears peart pella pelle pelte pelts penne pennis perking perks perky perry
  persona persons peste pestes phone pickers piked piker pikes pilgrims pillars pille pills pinks
  pipers pitchers pitta planks platter pleader plover plower plumb plumbers plumbs plume plump
  plums plumy plush poche pointers poled poles polie polir polis polit polka polls ponds pontil
  pooled poppers poppy porters posed posee poser poses posez postman potter potters pottery pounce
  power prance prank prick pricker priera priests priori priors priory prive prole proper prophete
  prophets prospere prospers prout prove prover provosts prude pulleys punchs punchy pusher racks
  rained raines raker rames randy rangers ranked ranker ranking ranks ransoms rappel rasher rashs
  raster raved ravel raven ravens raver raves reader reason reasons regal renders renes reste
  restes revent reves rhume richards riddled riddler riddles riders ridged ridges rinks rinsed
  rinser rinses rippers risks risky ritzy rival rived river rivet rivez roche rockers rockery
  rodent rodeo roder rodes roles rollers rooks roped roper ropers ropes rosse roused rouser rouses
  route routs roved rover rovers roves rowed rowel rower rudders ruddy ruder rudes ruffled ruffler
  ruffles ruffs rumbled rumbler rumbles runners rusher rusks russe rusts rusty sable sacker salle
  sally salmons salon salves salvia scamps scooper scurry season seller selling sells serree
  serrer serres serrez setter seves sewing sextons shale sharpen sharper shawl shepherds shine
  shines shins shiny shone shoppe shopper shunter singletons skinners slack slander slanders slash
  slaters sleigh slighter sling slogan slopes slower slush smack small smarten smartens smarty
  smash smatter smatters smite smiths smithy smitten smock solar solder sought sowens space spang
  spare sparker sparry spate speak spear spears speck spell spender spike spill spinal spinner
  spooler spotter stack stall stand stank start state steal steeled stern still stinker stopping
  strands strap stroll strow stuck stumbler styler sunder swale swansong sweller swelling swills
  swing swink switch table tacker tacks tacky taker talla talle tally talon tames tango tangs
  tangy tanners tannery tappers tarin tarry tarte tarts tarty taster tates tears teary teller
  tellers telling tells tennis terne terni teste testes testis tetter thaws thirst thorn thorns
  thorny though threats thrifts thrifty tians tille tills timbers tined tines tinkers tippers
  toddlers toddy toles tolls tongs toothy toppings totter toured tourer touret track traine
  traines tramps trance trans transom traps trash trave treason trente trick tripper trole trolls
  troops trope trotte trotters trousseau trout trouts trove trover truffle trumps truss trust
  truth tubby tuckers tucks tufts tufty tulle tumblers turban turcos turners turnery twang tweed
  twink twinkler twists twisty twitch urane urbane ushers valves vaster vegan vesser veste vestes
  villas vitales voles waled wales walling wanders waned wanes warden wardens wares warez warmers
  warrens warriors warty washer waster weald weals weavers webby weeds weedy weird weirs welche
  welling wetter whale whaled whaler whales wheelers whets whines whips whipt whisks whisky white
  whitings whits whittled whittler whittles whooper whopper wicks widens wigging wiled wiles
  willed winced winces winders wings winks withers witty wolfed wrath wrens wrings yarrow yelling
  yells zeste zestes
`
    .trim()
    .split(/\s+/),
);

/** Whether what may be a login is a word of a sentence, or a first name, before it is one: "brand", "martina". */
export const isAWordBeforeALogin = (word: string): boolean =>
  LIKE_ONE.has(word) || readsAs(word) !== 'name' || isAFirstName(word);
