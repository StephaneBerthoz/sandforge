/**
 * First names, by which a text that says "Tor Lindqvist" is known to name
 * someone, though the run holds no Tor: a husband, a daughter, whose last name
 * is replaced and whose first name was left beside the made-up one.
 *
 * Those a seed draws from, in the six languages of the interface, and those
 * people of other countries have. None is a promise: a first name missing here
 * is told by its capital alone, where it stands within a sentence
 * (`firstNameBeside`).
 *
 * Pure.
 */

import { FIRST_NAMES } from '../seed/localeNames.js';
import { folded } from './firstNameAlone.js';

const MORE = `
  tor thor lars sven bjorn erik eric leif olaf olav olof nils niels jens anders magnus gustav gunnar
  hakan ingrid astrid sigrid solveig freya freja linnea elsa ebba saga tuva liv maja kari marit randi
  kjell knut rolf stig torsten torbjorn arne arvid axel emil hjalmar ivar kristian kristin kirsten
  lasse mikkel mads morten soren jorgen henrik fredrik johan johanna karin birgit birgitta britta
  gudrun gunilla helga inga inger kerstin maren merete mette ragnar runar sindre stellan svante tove
  trine trygve ulf ulla viggo vilhelm aino eero eino heikki jari juha jukka kaisa mika mikko outi paavo
  pekka petri risto sari seppo timo tuomas veikko
  jan piet pieter kees cees dirk daan bram sander jeroen joost maarten willem wouter ruud marijke
  anneke femke saskia sanne lotte lieke noor fleur hendrik gerrit klaas koen lieven bart els greet
  giovanni giuseppe antonio francesco alessandro alessandra andrea luca marco matteo lorenzo paolo
  pietro stefano roberto riccardo salvatore vincenzo federico filippo giacomo giorgio enrico fabio
  fabrizio massimo mauro maurizio simone tommaso umberto chiara elisa francesca giulia paola silvia
  valentina bianca caterina cristina daniela elena federica giovanna ilaria lucia luisa maddalena
  ornella raffaella roberta rosalia sabrina serena teresa
  piotr pawel krzysztof andrzej tomasz marcin michal jakub mateusz wojciech grzegorz jerzy zbigniew
  agnieszka malgorzata katarzyna magdalena joanna ewa zofia hanna karolina monika beata dorota
  vladimir sergei sergey dmitri dmitry alexei alexey andrei andrey nikolai mikhail ivan igor oleg olga
  svetlana natalia natasha tatiana tatyana irina ekaterina yekaterina anastasia ludmila galina yuri
  boris pavel petr jiri tomas vaclav milan zdenek jana hana lenka milos dragan goran zoran bojan nikola
  marija jelena ivana milica snezana vesna ana mihai ion gheorghe vasile florin adriana ioana elena
  istvan laszlo gabor zoltan ferenc attila balazs zsuzsanna eszter ildiko katalin
  yannis giorgos dimitris kostas nikos eleni katerina sofia stavros panagiotis
  mohamed mohammed muhammad ahmed ahmad ali omar umar hassan hussein youssef yusuf ibrahim ismail
  mustafa mehmet murat emre burak cem deniz elif zeynep ayse fatma fatima aicha aisha khadija leila
  layla nadia samira yasmine yasmina karim khalid rachid said samir tarek walid ziad amina amira
  farid hamid jamal kamel malik mounir nabil nadir omar rania salma sami soraya tariq zahra zineb
  abdel abdul abdallah abdoulaye mamadou ousmane fatou aminata moussa ibrahima cheikh kofi kwame ama
  chidi ngozi olu tunde chinedu amara thabo sipho nomsa
  amit anil anita arjun arun ashok deepa deepak divya ganesh gopal kavita kiran krishna lakshmi manish
  meena mohan neha nikhil nisha pooja pradeep prakash priya raj rahul rajesh rakesh ravi rohit sandeep
  sanjay shankar shreya sita sunil sunita suresh vijay vikram vinod
  wei ming xiaoming yan ying jie jing mei fang feng hao jian jun li lei ling min ning ping qiang qing
  tao xin yong yu zhen minh linh huong thuy trang tuan hung hai duc nam phuong thanh hoa lan quang
  jihoon minho seojun jiwoo minjun hyejin sora yuna eunji jisoo
  hiroshi kenji takashi satoshi yuki yuko keiko akira naoko haruka haruto sakura aiko emi hana kazuo
  kenta mariko masao michiko naoki noriko ryo shigeru tadashi takeshi taro tomoko yoko yumi hanako
  aidan alastair alistair angus archie barry bernadette bridget callum ciaran clive colin connor craig
  damian darren declan derek desmond dominic duncan eamonn eileen fiona gareth gavin geoffrey geoff
  giles gillian graham gwen hamish harriet hugh iain ian imogen jasper jeff jenny jill joan joanne
  kathy ken kieran liam lynn malcolm maureen mike moira neil nigel nora oliver oscar patsy percy
  philippa phoebe rhys rory rosemary rupert sally sheila siobhan stuart sue tim tom tony trevor vera
  wendy winifred yvonne bob bill dave dan ben sam steve chris nick greg joe jim matt pete rick ron
  ted fred alfred albert edith ethel hilda ida mabel maud beatrice cecilia cornelia
  adele agnes aline anais andre angelique armand armelle arlette aubin auguste augustin aurore axelle
  basile benedicte berengere bertrand blandine brice carine cecile christele christelle claire
  claudine clotilde corinne daphne diane dominique edith edouard eleonore eliane emeline emmanuel
  emmanuelle ernest estelle etienne eugene eugenie evelyne fabrice fanny felix fernand francine
  francis gael genevieve georges germaine gerald ghislaine gregory guy gwenaelle henri henriette
  honore hortense irene isidore jeanne jeannine joelle joel jocelyne jordan joseph laure leon leonie
  liliane loic lionel louisette luc lucette lucienne lydie madeleine marc marcel marcelle marguerite
  marie-claude marinette marius maryse maurice maud mickael mireille muriel myriam nadege nadine
  noel noelle nolwenn odette olivia oceane pascale paulette perrine raymonde regine regis remy renaud
  rene renee roland rolande sabine salome sebastien severine solange sonia suzanne sylvain sylviane
  tanguy thibaut timothee tiphaine valentine violette viviane yannick yohan yolande yvan yvonne
  achim andreas angelika anja anke annegret anneliese annette antje armin axel barbel bernd bernhard
  bettina brunhilde burkhard carsten christa christoph claudia cornelia detlef dieter dietmar doris
  eberhard eckhard edgar elfriede elke erich erika ernst erwin eva felix franz frieda friedrich fritz
  gabi gabriele georg gerd gerda gerhard gertrud gisela gottfried gunter gunther gunter hannelore hans
  harald hartmut heide heidi heike heiko heiner heinrich heinz helene helmut herbert hermann hildegard
  holger horst hubert ilse inge ingeborg ingo irmgard jochen johann johannes jorg jurgen jutta karl
  karsten kathe katja katrin klara klaus konrad kurt lieselotte lothar ludger ludwig lutz manfred
  marlene marlies martina mathias matthias mechthild monika norbert olaf oskar otto petra rainer
  ralf reinhard reinhold renate roland rosemarie rosi rudolf rudiger siegfried siegrid sigmund silke
  stefan steffen susanne tanja thorsten torsten traudl udo ulrich ulrike ursula ute uwe volker walter
  waltraud werner wilfried wilhelm willi winfried wolfgang
  abel adela adolfo agustin alberto alejandro alfonso alfredo alonso alvaro amparo ana andres angeles
  araceli armando arturo asuncion aurelio beatriz begona belen benito blanca camila carla carlos
  carmen carolina catalina cesar concepcion consuelo cristobal diego dolores domingo eduardo elvira
  emilio encarnacion enrique ernesto esteban eva fatima felipe fermin fernanda fernando francisca
  francisco gabriela gerardo gonzalo graciela guadalupe guillermo gustavo hector ignacio ines inmaculada
  isabel jaime javier jesus joaquin jorge jose josefa josefina juana julio leandro leonardo leticia
  lola lourdes luis lupe manuel manuela marcos margarita mariana mariano mario marta martina mercedes
  miguel miriam moises monica montserrat natividad nieves nuria octavio pablo paco paloma patricio
  pedro pepe pilar rafael ramiro ramon raquel raul remedios ricardo rocio rodolfo rodrigo rogelio
  rosario ruben salvador santiago sergio soledad susana ulises valeria veronica vicente victoria
  xavier ximena yolanda
  afonso aline amanda anderson aparecida bernardo bruna caio cassio celia cicero claudio conceicao
  debora denise edson eliane eunice everton fabiana flavia flavio gilberto gloria heitor helena helio
  henrique iara igor irene isabela ivone joana joao joaquim jose juliana juliano larissa leila lidia
  livia lourenco lucas luciana luciano luiz luiza marcela marcelo marcia marcio mateus mauricio nelson
  nilton otavio paulo priscila rafaela raimundo regina renata renato rogerio ronaldo rosangela sandro
  sebastiao silvio simone sueli tania tatiana thiago tiago valdir vanessa vera vitor wagner wellington
`;

const KNOWN: ReadonlySet<string> = new Set(
  [...Object.values(FIRST_NAMES).flat(), ...MORE.trim().split(/\s+/)].map(folded),
);

/**
 * Whether a word is a first name people have.
 *
 * @param word - The word, without its case nor its accents.
 */
export function isAFirstName(word: string): boolean {
  return KNOWN.has(word);
}
