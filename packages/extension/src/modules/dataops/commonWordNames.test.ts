import { describe, expect, it } from 'vitest';
import { bothAreWords, isFirstNameToo, maySayTheVerb } from './commonWordNames.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText } from './textRedaction.js';

/** First names of five languages, many of them words. */
const FIRST: Readonly<Record<string, string>> = {
  en: `
    James Mary John Patricia Robert Jennifer Michael Linda William Elizabeth David Barbara
    Richard Susan Joseph Jessica Thomas Sarah Charles Karen Daniel Nancy Matthew Lisa
    Anthony Betty Mark Sandra Paul Ashley Steven Kimberly Andrew Donna Kenneth Emily George
    Carol Kevin Michelle Brian Amanda Will Bill Rose Grace Hope Faith Joy May June April
    Summer Dawn Art Max Grant Chase Drew Rob Sue Jack Frank Dean Earl Victor Miles Rich Guy
    Olive Ivy Lily Daisy Crystal Amber Ruby Pearl Penny Austin Dallas Jordan Chelsea Paris
    Sydney London Christian Norman Gene Ray Clay Cliff Glen Heath Dale Brook Rusty Buddy
    Sunny Angel Jean Pat Chip Peg Skip Wade Pierce Carry Lance Melody Harmony Justice
    Destiny Robin Martin`,
  fr: `
    Jean Marie Pierre Michel André Philippe Jacques Bernard Alain Nathalie Isabelle Sylvie
    Catherine Françoise Claire Rose Marguerite Violette Blanche Olivier Victoire France
    Florence Pascal Marine Aurore Prudence Constance Modeste Aimé Désiré Clément Juste
    Parfait Fleur Lucie Camille Claude Dominique Ange Reine Solange Marin Noël Barbe`,
  de: `
    Hans Peter Wolfgang Klaus Jürgen Dieter Manfred Uwe Günther Horst Karin Monika Ursula
    Renate Helga Ernst Frank Rosa Christian Mark Kai Wilma Viola Erika Heide Rein Falk Wolf
    Bernd Gerd Franz Dirk Stefan Sabine Petra`,
  es: `
    Antonio José Manuel Francisco Juan Carmen Ana Isabel Dolores Pilar Mercedes Rosa Luz Paz
    Consuelo Soledad Esperanza Rosario Concepción Angel Salvador Domingo Victoria Blanca
    Clara Alma Marina Perla Sol Nieves Rocío Cruz Justo Amado`,
  pt: `
    João Maria António José Francisco Ana Rosa Glória Vitória Luz Fátima Conceição Esperança
    Graça Clara Branca Felicidade Paz Socorro Céu Aurora Linda Serena Jorge Rui`,
};

/** Last names of the same languages. */
const LAST: Readonly<Record<string, string>> = {
  en: `
    Smith Johnson Williams Brown Jones Miller Davis Wilson Moore Taylor Anderson Thomas
    Jackson White Harris Martin Thompson Young King Wright Hill Green Baker Carter Mitchell
    Turner Parker Edwards Collins Stewart Morris Rogers Cook Morgan Bell Bailey Cooper Price
    Down Hall Case Page Work Street Power Waters Banks Marks Parks Brooks Fields Field Stone
    Wood Woods Forest Rivers Lake Bridge Church Cross Day Light Night Winter Summer Snow
    Rain Storm Frost Best Good Goodman Sharp Strong Swift Bright Small Little Long Short
    Black Gray Gold Silver Rich Wise Noble Savage Bishop Pope Knight Duke Marshall Major
    Sergeant Judge Law Chambers House Homes Barnes Mills Porter Butler Carpenter Mason
    Potter Shepherd Hunter Fisher Archer Bowman Walker Rider Driver Ford Park Marsh Moss
    Reed Berry Bean Rice Cherry Lemon Pepper Bacon Ham Sales Bond Cash Penny Pound Post Mail
    Chance Love Joy Paris London York England French English Holland West East North Winn
    Line Order Ball Sale Office Service`,
  fr: `
    Martin Bernard Petit Robert Richard Durand Dubois Moreau Laurent Simon Michel Leroy Roux
    David Bertrand Morel Fournier Girard Bonnet Dupont Lambert Fontaine Rousseau Vincent
    Muller Lefevre Faure Andre Mercier Blanc Blanche Guerin Boyer Garnier Chevalier Francois
    Legrand Gauthier Garcia Perrin Robin Clement Morin Nicolas Henry Roussel Mathieu Gautier
    Masson Marchand Duval Denis Dumont Marie Lemaire Noel Meyer Dufour Meunier Brun
    Blanchard Giraud Joly Riviere Lucas Brunet Gaillard Barbier Arnaud Martinez Gerard Roche
    Renard Schmitt Roy Leroux Colin Vidal Caron Picard Bon Grand Beau Bois Marchande Maison
    Maitre Leclerc Page Pages Poulain Lebon Marin Nord Midi Rose Sucre Neige`,
  de: `
    Müller Schmidt Schneider Fischer Weber Meyer Wagner Becker Schulz Hoffmann Koch Bauer
    Richter Klein Wolf Schröder Neumann Schwarz Zimmermann Braun Krüger Hofmann Hartmann
    Lange Schmitt Werner Krause Meier Lehmann Schmid Schulze Maier Köhler Herrmann König
    Walter Mayer Huber Kaiser Fuchs Peters Lang Scholz Möller Weiß Jung Hahn Vogel Friedrich
    Keller Günther Frank Berger Winkler Roth Beck Lorenz Baumann Franke Albrecht Schuster
    Simon Ludwig Böhm Winter Kraus Martin Schumacher Krämer Vogt Stein Jäger Otto Sommer
    Groß Seidel Heinrich Brandt Haas Schreiber Graf Schulte Dietrich Ziegler Kuhn Kühn Pohl
    Engel Horn Busch Bergmann Thomas Voigt Sauer Arnold Wolff Pfeiffer Reich Fall Sache
    Blume Kirche`,
  es: `
    García Fernández González Rodríguez López Martínez Sánchez Pérez Gómez Martín Jiménez
    Ruiz Hernández Díaz Moreno Álvarez Muñoz Romero Alonso Gutiérrez Navarro Torres
    Domínguez Vázquez Ramos Gil Ramírez Serrano Blanco Blanca Molina Morales Suárez Ortega
    Delgado Castro Ortiz Rubio Marín Sanz Iglesias Medina Garrido Cortés Castillo Santos
    Lozano Guerrero Cano Prieto Méndez Cruz Calvo Gallego Vidal León Márquez Herrera Peña
    Flores Cabrera Campos Vega Fuentes Carrasco Reyes Caballero Nieto Aguilar Pascual
    Santana Herrero Lorenzo Montero Hidalgo Giménez Ibáñez Ferrer Durán Santiago Benítez
    Mora Vicente Roja Rojo Real Mayor Bueno Buena Feliz Interior`,
  pt: `
    Silva Santos Ferreira Pereira Oliveira Costa Rodrigues Martins Jesus Sousa Fernandes
    Gonçalves Gomes Lopes Marques Alves Almeida Ribeiro Pinto Carvalho Teixeira Moreira
    Correia Mendes Nunes Soares Vieira Monteiro Cardoso Rocha Raposo Neves Coelho Cruz Cunha
    Pires Ramos Reis Simões Antunes Matos Fonseca Machado Araújo Barbosa Tavares Lourenço
    Castro Figueiredo Azevedo Freitas Branca Branco Nova Novo Clara Bela Matriz Leite Pão
    Porto Campo Serra Ventura Bastos`,
};

/** People whose two names are words side by side, one at least of the sentences below holding each. */
const HARD = `
  Rose Martin, Will Price, Mark Down, Paris Hall, Jean Bon, Sue Case, Bill Page, Art Work,
  Hope Street, Max Power, Grant Page, May Day, Summer Sale, Pierre Blanche, Marine Marchande,
  Mercedes Blanco, Luz Roja, Frank Reich, Joy Order, Rich Price, Christian Church, Victoria
  Real, Vitória Nova, Rosa Branca, Paz Interior, Penny Price, Jack Post, Guy Light, Olive
  Green, Amber Light, Crystal Ball, Christian Fall`;

/** Sentences that name none of them, in five languages. */
const SENTENCES = [
  'We will price it next week and mark down the old stock.',
  'Will price the renewal at 10% below list.',
  'Mark Down Q3: clearance items',
  'The Paris hall is booked for the kick-off.',
  'Please sue case by case, says legal.',
  'Bill page 3 is missing from the PDF.',
  'Art work approved, print on Friday.',
  'Deliver to 12 Hope Street, London.',
  'Max power 3.5 kW, voltage 230 V.',
  'Max. power: 250 W',
  'Grant page access to the finance team.',
  'Closed on May Day and Christmas Day.',
  'Summer sale starts in June.',
  'The crystal ball exercise for next year forecast',
  'Olive green cover, size L',
  'The amber light on the panel stays on',
  'Rose waters the garden while Mark parks the van.',
  'Invite Martin, Rose and Paul to the demo.',
  'Offices in Paris, Jordan and Dallas.',
  'James, Thomas and Mary attended the call.',
  'Frank price discussion with the buyer',
  'Rich text field does not save',
  'Rob banks on this deal closing.',
  'May brown spots appear on the leather?',
  'Can Will light the stand?',
  'Pat, Bill and Grant order lunch.',
  'June sales up, April sales down',
  'Chase bond paperwork before Friday',
  'Red Rose, London: two rooms',
  'Penny post for the newsletter',
  'Pose d’une pierre blanche devant le hall.',
  'Vente de jambon et jean bon marché',
  'La marine marchande renouvelle son contrat.',
  'Livraison : Paris, Rose et Martin présents',
  'Le pont de Pierre, Marie et Paul viendront.',
  'Rose, Blanche et Claire sont en congé.',
  'Le grand jean petit modèle est en rupture.',
  'Commande de fleur blanche pour le stand',
  'Victoire nord : 3 à 1 pour le service commercial',
  'Appel de Claire, Fontaine de bureau à remplacer',
  'Der Vertrag ist rein klein gedruckt.',
  'Christian, Peter und Klaus kommen am Montag.',
  'Das ist ein ernst Fall für die Rechtsabteilung.',
  'Rosa Blume auf dem Katalogtitel',
  'Frank, Reich und Schön GmbH',
  'Wolf und Fuchs im Logo',
  'Un Mercedes blanco para el director',
  'La luz roja del equipo parpadea.',
  'La victoria real fue el contrato de Lima.',
  'Paz interior y otros libros en stock',
  'Cruz roja: donación anual',
  'Rosa blanca en la portada',
  'Alma buena, dijo el cliente',
  'Domingo santo cerrado',
  'A vitória nova do comercial',
  'Rosa branca para o evento',
  'Luz clara no escritório',
  'Paz e luz, fim de ano',
  'Glória, Maria e José na reunião',
  'Linda serra, foto do catálogo',
  'Help desk ticket reopened',
  'Order 4500123 for James Miller Ltd',
  'Meeting with Jean, Martin and Marie, Robert excused.',
];

const LANGUAGES = Object.keys(FIRST);
const words = (list: string): string[] => list.trim().split(/\s+/);
const digest = (): string => 'a'.repeat(64);
const written = (): { first: string; last: string } => ({ first: 'Alex', last: 'Ashbury' });

function run(people: ReadonlyArray<readonly [string, string]>): (text: string) => string {
  const names = new RunNames();
  for (const [index, [first, last]] of people.entries()) {
    names.addPerson({ id: `003${String(index).padStart(12, '0')}`, first, last }, written);
  }
  const around = names.around({});
  return (text) => {
    const long = redactText(text, { names: around, digest });
    expect(redactShortText(text, { names: around, digest })).toBe(long);
    return long;
  };
}

/** Five thousand people drawn from the lists, the same for one seed. */
function drawn(seed: number): Array<[string, string]> {
  let at = seed;
  const next = (below: number): number => {
    at = (Math.imul(at, 1103515245) + 12345) & 0x7fffffff;
    return at % below;
  };
  return Array.from({ length: 5000 }, () => {
    const language = LANGUAGES[next(LANGUAGES.length)];
    const [firsts, lasts] = [words(FIRST[language]), words(LAST[language])];
    return [firsts[next(firsts.length)], lasts[next(lasts.length)]];
  });
}

const HARD_PEOPLE = HARD.trim()
  .split(/,\s+/)
  .map((name) => name.split(/\s+/) as [string, string]);

const damaged = (read: (text: string) => string): string[] =>
  SENTENCES.filter((sentence) => read(sentence) !== sentence);

describe('names that are words of any sentence', () => {
  it('leaves the sentences that say the words, those with a capital to each alone replaced', () => {
    expect(HARD_PEOPLE).toHaveLength(32);
    expect(damaged(run([...HARD_PEOPLE, ...drawn(42)]))).toEqual([
      'Mark Down Q3: clearance items',
      'Deliver to 12 Hope Street, London.',
      'Closed on May Day and Christmas Day.',
    ]);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('leaves them for a draw of people, %i', (seed) => {
    const capitals = ['Rosa Blume', 'Mark Down', 'Hope Street', 'May Day'];
    const lost = damaged(run(drawn(seed)));
    expect(lost.filter((text) => !capitals.some((name) => text.includes(name)))).toEqual([]);
  });

  it('finds each of these people by their names with their capitals, in either order', () => {
    const read = run(HARD_PEOPLE);
    for (const [first, last] of HARD_PEOPLE) {
      expect(read(`Spoke to ${first} ${last} today`)).toBe('Spoke to Alex Ashbury today');
      expect(read(`Spoke to ${last.toUpperCase()} ${first} today`)).toBe(
        'Spoke to Ashbury Alex today',
      );
      expect(read(`Attendee: ${last}, ${first}`)).toBe('Attendee: Ashbury, Alex');
    }
  });

  it.each(LANGUAGES)(
    'loses no name written with its capitals, nor another in lower case: %s',
    (language) => {
      const firsts = words(FIRST[language]);
      const lasts = words(LAST[language]);
      const names = new RunNames();
      for (const first of firsts) {
        for (const last of lasts) {
          names.addPerson({ id: `${first} ${last}`, first, last }, written);
        }
      }
      const found = (text: string): number => names.foundIn(text).length;
      const fold = (word: string): string =>
        word
          .toLowerCase()
          .replace(/ß/g, 'ss')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
      const lost: string[] = [];
      for (const first of firsts) {
        for (const last of lasts) {
          if (found(`With ${first} ${last}`) !== 1) lost.push(`${first} ${last}`);
          if (bothAreWords(fold(first), fold(last))) continue;
          // A verb before a word that may follow it takes its capitals.
          if (maySayTheVerb(fold(first), fold(last))) continue;
          const lower = `${first} ${last}`.toLowerCase();
          if (found(`with ${lower}`) !== 1) lost.push(lower);
        }
      }
      expect(lost).toEqual([]);
    },
  );

  it.each([
    ['Pierre', 'Blanc'],
    ['Jean', 'Marchand'],
    ['Claire', 'Fontaine'],
    ['Marie', 'Petit'],
    ['Rose', 'Dupont'],
    ['Grace', 'Brown'],
    ['Rosa', 'Flores'],
    ['Luz', 'Santos'],
  ])('finds %s %s typed in haste', (first, last) => {
    expect(bothAreWords(first.toLowerCase(), last.toLowerCase())).toBe(false);
    expect(run([[first, last]])(`call ${first} ${last}`.toLowerCase())).toBe('call Alex Ashbury');
  });
});

describe('a first name that is a verb as well', () => {
  const CONTACT = '003000000000001AAA';
  /** A text about someone else, and one about the person: long and short alike. */
  const read = (first: string, last: string, text: string, about = false): string => {
    const names = new RunNames();
    names.addPerson({ id: CONTACT, first, last }, written);
    const around = names.around(about ? { WhoId: CONTACT } : {});
    const long = redactText(text, { names: around, digest });
    expect(redactShortText(text, { names: around, digest })).toBe(long);
    return long;
  };

  it.each([
    ['Will', 'Müller', 'Vu avec Will Müller au comptoir, puis avec will müller au téléphone.'],
    [
      'Hope',
      'Young-Durand',
      'Vu avec Hope Young-Durand au comptoir, puis avec hope young-durand au téléphone.',
    ],
    [
      'Hope',
      'de la Tour',
      'Vu avec Hope de la Tour au comptoir, puis avec hope de la tour au téléphone.',
    ],
  ])('is found before a last name that no verb is said with: %s %s', (first, last, text) => {
    const expected = 'Vu avec Alex Ashbury au comptoir, puis avec Alex Ashbury au téléphone.';
    expect(read(first, last, text)).toBe(expected);
    expect(read(first, last, text, true)).toBe(expected);
  });

  it.each([
    ['Mark', 'van Dyke', 'MARK VAN DYKE; Mark van Dyke; mark van dyke; Mark Van Dyke'],
    ['Grant', 'de Vries', 'Grant de Vries; grant De Vries; GRANT DE VRIES; Grant de vries'],
    ['Sue', 'von der Heide', 'Sue von der Heide; sue von der heide; Sue Von der Heide'],
    ['Will', 'dos Santos', 'Will dos Santos; will dos santos; WILL DOS SANTOS'],
    ['Drew', 'El Amrani', 'Drew el Amrani; drew el amrani; Drew El Amrani'],
    ['Bill', 'Lefèvre', 'Bill Lefevre; bill lefevre; bill Lefèvre; Bill lefèvre'],
  ])('asks no capital of a particle, an accent nor a last name: %s %s', (first, last, text) => {
    const each = text.split('; ').map(() => 'Alex Ashbury');
    expect(read(first, last, text)).toBe(each.join('; '));
  });

  it.each([
    ['Will', 'Müller', 'müller will; müller, will', 'Ashbury Alex; Ashbury, Alex'],
    ['Hope', 'de la Tour', 'de la Tour Hope; de la tour, hope', 'Ashbury Alex; Ashbury, Alex'],
  ])('is found last name first, whatever the case: %s %s', (first, last, text, expected) => {
    expect(read(first, last, text)).toBe(expected);
  });

  it.each([
    ['Will', 'Price', 'We will price it next week. Will price the renewal at 10% below list.'],
    ['Will', 'Power', 'she will power on the server'],
    ['Will', 'Cook', 'The team will cook on Friday.'],
    ['Will', 'Do', 'Will do, thanks'],
    ['Will', 'Müller', 'Müller will call back tomorrow, Müller, will you confirm?'],
    ['Will', 'Smith', 'smith will send the contract; Smith will undertake the work'],
    ['Drew', 'Miller', 'Miller drew up the plan'],
    ['May', 'Brown', 'May brown spots appear on the leather?'],
    ['Mark', 'Stone', 'please mark stone samples as sent'],
    ['Mark', 'Case', 'please mark Case 00012345 as closed'],
    ['Grant', 'Page', 'Grant page access to the finance team'],
    ['Bill', 'To', 'The address to bill to'],
    ['Will', 'Morgen', 'Der Kunde will morgen anrufen'],
  ])('leaves the verb of a sentence about someone else: %s %s', (first, last, text) => {
    expect(read(first, last, text)).toBe(text);
  });

  it('is found before a word of a sentence beside what says someone', () => {
    expect(read('Mark', 'Stone', 'puis avec mark stone, mark stone called')).toBe(
      'puis avec Alex Ashbury, Alex Ashbury called',
    );
    expect(read('Rose', 'Petite', 'rappeler rose petite demain')).toBe(
      'rappeler Alex Ashbury demain',
    );
    expect(read('Will', 'Price', 'vu avec will price, puis will Price')).toBe(
      'vu avec Alex Ashbury, puis Alex Ashbury',
    );
    expect(read('Will', 'Close', 'The call will close at five')).toBe(
      'The call will close at five',
    );
  });

  it.each([
    ['Will', 'Power', 'will power au téléphone'],
    ['Mark', 'Stone', 'mark stone au téléphone'],
    ['Rose', 'Petite', 'rose petite au téléphone'],
    ['Luz', 'Roja', 'Luz roja au téléphone'],
  ])('is their name in a text about them, two words as it is: %s %s', (first, last, text) => {
    expect(read(first, last, text, true)).toBe('Alex Ashbury au téléphone');
    expect(read(first, last, text)).toBe(text);
  });

  it('is their name in a text about them, and the verb of someone else in any other', () => {
    expect(read('Rose', 'Waters', 'Rose waters the garden', true)).toBe('Alex Ashbury the garden');
    expect(read('Rose', 'Waters', 'Rose waters the garden')).toBe('Rose waters the garden');
  });

  it('leaves the verb its subject says, in a text about them too', () => {
    const text = 'she will power on the server, who may';
    expect(read('Will', 'Power', text, true)).toBe(text);
  });

  it.each([
    ['Will', 'Best', 'We will best serve you. I will best do it'],
    ['Will', 'Long', 'This will long remain, how long will it take'],
    ['Will', 'Power', 'it will power on, the heater will power on, you will power it'],
    ['Will', 'Price', 'the price will go up'],
    ['May', 'Best', 'it may best suit you'],
  ])(
    'leaves "will" and "may" after their subject, whatever follows: %s %s',
    (first, last, text) => {
      expect(read(first, last, text)).toBe(text);
      expect(read(first, last, text, true)).toBe(text);
    },
  );

  it('takes the last name alone after them where it is no word, in a text about its person', () => {
    expect(read('Will', 'Müller', 'that will müller')).toBe('that will müller');
    expect(read('Will', 'Müller', 'that will müller', true)).toBe('that will Ashbury');
  });

  it.each([
    ['Will', 'Best', 'will best serve you, the tool will best withstand it'],
    ['Will', 'Further', 'a delay will further harm us'],
    ['May', 'Vary', 'prices may vary'],
    ['Mark', 'Green', 'please mark green the paid lines, please mark green'],
    ['Mark', 'Brown', 'Mark brown the last box'],
  ])('leaves what goes on after the verb: %s %s', (first, last, text) => {
    expect(read(first, last, text)).toBe(text);
  });

  it.each([
    ['Will', 'Best', 'vu avec will best; mail from will best tomorrow'],
    ['Will', 'Long', 'call will long; call will long tomorrow; is this will long?'],
    ['Will', 'Price', 'rappeler will price; ask will price about it'],
    ['Mark', 'Green', 'vu mark green hier; colis de mark green; mark green called'],
    ['Mark', 'Brown', 'vu Mark brown hier; MARK BROWN'],
  ])('is found there where no verb goes on: %s %s', (first, last, text) => {
    const name = new RegExp(`${first} ${last}`, 'gi');
    expect(read(first, last, text)).toBe(text.replace(name, 'Alex Ashbury'));
  });
});

describe('a list of first names', () => {
  const read = run([
    ['Rose', 'Martin'],
    ['Marie', 'Dupont'],
  ]);

  it.each([
    'Invite Martin, Rose and Paul to the demo.',
    'Livraison : Martin, Rose et Paul présents',
    'Mit Martin, Rose und Paul.',
  ])('names no one last name first: %s', (text) => {
    expect(read(text)).toBe(text);
  });

  it.each([
    ['Invite Martin, Rose', 'Invite Ashbury, Alex'],
    ['Martin, Rose and Durand, Paul', 'Ashbury, Alex and Durand, Paul'],
    ['Martin, Rose and Paul Durand', 'Ashbury, Alex and Paul Durand'],
    ['Martin, Rose and the team', 'Ashbury, Alex and the team'],
    ['Dupont, Marie et Paul', 'Ashbury, Alex et Paul'],
  ])('is none where a last name stands first: %s', (text, expected) => {
    expect(isFirstNameToo('dupont')).toBe(false);
    expect(read(text)).toBe(expected);
  });
});
