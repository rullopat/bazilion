// The questions of the evaluation, each with the notes that answer it. They are written the way
// an Agent asks its memory: a sentence, sometimes in the note's own words, more often not.

import { LOGGED, logOf, reportOf } from './generated.ts'

/**
 * How a question stands to the note that answers it:
 * - `same words`: it uses the note's own main words;
 * - `other words`: it says the same thing differently;
 * - `exact`: it names a number, a code, a name or a date that the note holds;
 * - `other language`: the question and the note are in different languages;
 * - `nothing`: no note answers it.
 */
export type Kind = 'same words' | 'other words' | 'exact' | 'other language' | 'nothing'

export const KINDS: readonly Kind[] = [
  'same words',
  'other words',
  'exact',
  'other language',
  'nothing',
]

export interface Question {
  team: string
  ask: string
  kind: Kind
  /** The keys of the notes that answer it: any of them is a right answer. */
  notes: readonly string[]
  /** The one line of a long note that answers it: a hit of that note should show it. */
  line?: string
}

/** What answers a question: a note, any of several, or one line of a long note. */
type Answer = string | readonly string[] | { note: string; line: string }
type Row = [ask: string, kind: Kind, answer: Answer]

function team(name: string, rows: readonly Row[]): Question[] {
  return rows.map(([ask, kind, answer]) => {
    const question = { team: name, ask, kind }
    if (typeof answer === 'string') return { ...question, notes: [answer] }
    if ('note' in answer) return { ...question, notes: [answer.note], line: answer.line }
    return { ...question, notes: answer }
  })
}

/** What happened once, as the line of its year's log that says so. */
const logged = (entry: keyof typeof LOGGED) => ({ note: logOf(entry), line: LOGGED[entry].text })

const household = team('household', [
  ['What pressure should the boiler show?', 'same words', 'home/boiler.md'],
  ['Which day is the recycling collected?', 'same words', 'home/bins.md'],
  ['What colour is the hallway painted?', 'same words', 'home/paint-colours.md'],
  ['Who has a spare key to the front door?', 'same words', 'home/spare-keys.md'],
  ['When are the winter tyres put on?', 'same words', 'car/tyres.md'],
  ['How often does the cat get flea treatment?', 'same words', 'pets/miso.md'],
  ['When does the cloud storage subscription renew?', 'same words', 'money/subscriptions.md'],
  ['What time does the night train leave?', 'same words', 'trips/coast-night-train.md'],
  ["What did we forget on last year's camping trip?", 'same words', 'trips/camping-list.md'],
  ["When is Grandma Ruth's birthday?", 'same words', 'people/grandma-ruth.md'],
  ['How much does Nadia charge for babysitting?', 'same words', 'people/babysitters.md'],
  ['When is the spring half-term?', 'same words', 'school/term-dates.md'],
  ['How do I descale the coffee machine?', 'same words', 'how-to/coffee-machine.md'],
  ['At what height should the lawn be mown?', 'same words', 'garden/lawn.md'],
  ['The heating has gone cold and shows an error, what do I do?', 'other words', 'home/boiler.md'],
  ['The internet stopped working.', 'other words', 'home/wifi.md'],
  ['Are our bikes protected against theft when we are out?', 'other words', 'home/insurance.md'],
  ['Where do empty bottles and jars go?', 'other words', 'home/bins.md'],
  ['Who looks after our pet while we travel?', 'other words', 'pets/miso.md'],
  ["What can't the cat eat?", 'other words', 'pets/miso.md'],
  [
    'Who prepares our tax declaration, and when does she need the documents?',
    'other words',
    'money/tax-papers.md',
  ],
  ['How long do I bake the bread, and how hot?', 'other words', 'kitchen/sourdough.md'],
  [
    'What should I get an elderly relative who loves puzzles?',
    'other words',
    'people/grandma-ruth.md',
  ],
  ['Which flowers should we never bring to grandmother?', 'other words', 'people/grandma-ruth.md'],
  [
    "When can't we count on the student to mind the children?",
    'other words',
    'people/babysitters.md',
  ],
  ['On which days is the school shut for staff?', 'other words', 'school/term-dates.md'],
  ['Who collects the kids on swimming day?', 'other words', 'school/pickup-rota.md'],
  [
    'Why did we postpone switching to electric heating?',
    'other words',
    'decisions/2026-heat-pump.md',
  ],
  [
    'Which material did we pick for the floor we renovated, and why?',
    'other words',
    'decisions/2026-kitchen-floor.md',
  ],
  [
    'Do we cook meat during the week?',
    'other words',
    ['preferences.md', 'kitchen/sunday-roast.md'],
  ],
  [
    'The house is cold in the morning: when does the heating come on?',
    'other words',
    'how-to/heating-timer.md',
  ],
  ['A radiator is warm at the bottom but not at the top.', 'other words', 'how-to/radiators.md'],
  ['When do I plant out the seedlings I started in March?', 'other words', 'garden/tomatoes.md'],
  ['What must not be thrown on the heap behind the shed?', 'other words', 'garden/compost.md'],
  [
    'Where do we pick up the keys for our seaside accommodation?',
    'other words',
    'trips/coast-night-train.md',
  ],
  ['Do I need coins or notes on the island?', 'other words', 'trips/ferry.md'],
  ['How much can I spend without asking first?', 'other words', 'preferences.md'],
  ['Is the car due for its inspection soon?', 'other words', 'car/service.md'],
  [
    'What do I need to renew so that we can park in our street?',
    'other words',
    'car/parking-permit.md',
  ],
  ["When are the children's teeth next looked at?", 'other words', 'health/dentist.md'],
  ['What is policy HX-20417?', 'exact', 'home/insurance.md'],
  ['What is the booking reference QF7KLM for?', 'exact', 'trips/coast-night-train.md'],
  ['Which provider is contract 77-4410-B with?', 'exact', 'home/wifi.md'],
  ['What does fault F28 mean?', 'exact', 'home/boiler.md'],
  ['Whose account number is 5-880-231?', 'exact', 'home/meters.md'],
  ['Parking permit C-31877: when does it run out?', 'exact', 'car/parking-permit.md'],
  ['What was booking number 4471?', 'exact', 'trips/ferry.md'],
  ['How do I look after the Brevetto 300?', 'exact', 'how-to/coffee-machine.md'],
  ["Quando scade l'assicurazione della casa?", 'other language', 'home/insurance.md'],
  ['Wie oft wird die Heizung gewartet?', 'other language', 'home/boiler.md'],
  ['¿Qué día pasan a recoger la basura?', 'other language', 'home/bins.md'],
  ["Où sont rangés les pneus d'hiver ?", 'other language', 'car/tyres.md'],
  [
    "How long does grandma's meat sauce have to simmer?",
    'other language',
    'kitchen/ragu-della-nonna.md',
  ],
  [
    'From what time can we arrive at the mountain hut, and how do we pay?',
    'other language',
    'trips/berghuette.md',
  ],
  ['A che ora parte il treno notturno?', 'other language', 'trips/coast-night-train.md'],
  ['Was darf die Katze nicht fressen?', 'other language', 'pets/miso.md'],
  ['Where is the long ladder kept?', 'same words', logged('ladder')],
  ['Why was the front door lock replaced?', 'same words', logged('lock')],
  ['Who came to collect the bees?', 'same words', logged('bees')],
  ['Has the flue ever been cleaned out?', 'other words', logged('chimney')],
  [
    'What did the repair man tell us to do regularly with the washer?',
    'other words',
    logged('washer'),
  ],
  ['Did rain ever get into the house?', 'other words', logged('leak')],
  ['Which variety is the fruit tree, and where does it stand?', 'other words', logged('appleTree')],
  ['Which of our detectors was swapped for a new one?', 'other words', logged('alarm')],
  ['How long were we without electricity?', 'other words', logged('powerCut')],
  ['What happened to our old instrument?', 'other words', logged('piano')],
  ['What was job WN-5503?', 'exact', logged('wasps')],
  ['What is invoice 2025-1184 for?', 'exact', logged('insulation')],
  ['Quando è venuto lo spazzacamino?', 'other language', logged('chimney')],
  ['When is the car insurance due?', 'nothing', []],
  ['What is the password of the office Wi-Fi?', 'nothing', []],
  ['Which airline do we fly with to the island?', 'nothing', []],
])

const bookGroup = team('book-group', [
  ['Which book do we read in October?', 'same words', 'reading-list-2026.md'],
  ['When do tickets for the book festival go on sale?', 'same words', 'summer-outing.md'],
  ["Who can't have peanuts?", 'other words', ['members.md', 'snacks.md']],
  ["Where do I leave the car at Odile's?", 'other words', 'hosts.md'],
  ["How are titles picked for next year's reading?", 'other words', 'rules.md'],
  ['Why did we stop buying expensive editions?', 'other words', 'decisions/2026-06-paperbacks.md'],
  ['Do we get together in the holidays?', 'other words', 'schedule.md'],
  ['Who wrote The Glass Orchard?', 'exact', 'reading-list-2026.md'],
  ['Qui apporte à manger ?', 'other language', 'hosts.md'],
  ['Which e-reader does the group recommend?', 'nothing', []],
])

const hikingClub = team('hiking-club', [
  ['How much is the annual membership fee?', 'same words', ['club/fees.md', 'minutes/2025-09.md']],
  ['Who is the treasurer?', 'same words', ['club/committee.md', 'minutes/2025-11.md']],
  ['How many seats does the minibus have?', 'same words', 'club/minibus.md'],
  ['How much is the deposit for the Stonebeck hut?', 'same words', 'club/hut.md'],
  ['When is the deadline for the newsletter?', 'same words', 'club/newsletter.md'],
  ['What does grade B mean?', 'same words', 'club/grading.md'],
  ['How long is the tunnel on the Old Railway route?', 'same words', 'routes/old-railway.md'],
  [
    'What is the rule about dogs on walks?',
    'same words',
    ['decisions/dogs.md', 'minutes/2024-11.md'],
  ],
  ['When was the minibus late?', 'same words', reportOf('minibus')],
  ["What happened to Petra's walking pole?", 'same words', reportOf('pole')],
  ['Who takes over the Wednesday evening walks?', 'same words', 'minutes/2026-04.md'],
  ['When did we miss the bus?', 'same words', reportOf('bus')],
  ['Who has to approve it when the club spends a lot of money?', 'other words', 'club/bank.md'],
  [
    'What are we covered for if someone has an accident on a walk?',
    'other words',
    'club/insurance.md',
  ],
  ['What do I have to do before I can take a group out myself?', 'other words', 'club/leaders.md'],
  [
    'Which walk suits a beginner when the weather is very warm?',
    'other words',
    'routes/corran-falls.md',
  ],
  [
    'Which route should we avoid when it is blowing hard?',
    'other words',
    'routes/ashdale-ridge.md',
  ],
  ['Where is there no mobile reception?', 'other words', 'routes/three-tarns.md'],
  [
    'How do we get back to the start from the one-way walk?',
    'other words',
    'routes/old-railway.md',
  ],
  [
    'How many people can one leader take?',
    'other words',
    ['decisions/group-size.md', 'minutes/2024-09.md'],
  ],
  ['Why do we set off earlier in the cold months?', 'other words', 'decisions/winter-start.md'],
  ['Can I get my money back if I cancel a coach trip?', 'other words', 'decisions/refunds.md'],
  [
    'May I post pictures of members online?',
    'other words',
    ['decisions/photos.md', 'club/website.md'],
  ],
  ['Has anyone been hurt on a walk?', 'other words', reportOf('ankle')],
  ['Did we ever find something that somebody had lost?', 'other words', reportOf('keys')],
  [
    'When did we have to go a longer way round because the path was shut?',
    'other words',
    reportOf('tree'),
  ],
  ['Where could we not get a hot drink as planned?', 'other words', reportOf('cafe')],
  ['Was there ever trouble with farm animals?', 'other words', reportOf('bull')],
  ['How much water does everyone have to carry in summer?', 'other words', reportOf('water')],
  ['Which outing was cut short by winter conditions?', 'other words', reportOf('ice')],
  ['Have we ever lost our way?', 'other words', reportOf('mist')],
  ['Did somebody bring a pet they could not control?', 'other words', reportOf('dog')],
  ['Which walk had far too many people?', 'other words', [reportOf('crowd'), 'minutes/2024-09.md']],
  ['Did anyone go bathing where it is not allowed?', 'other words', reportOf('swim')],
  ['Whose big birthday did we mark on a summit?', 'other words', reportOf('birthday')],
  [
    "Where was the picture on the cover of December's newsletter taken?",
    'other words',
    reportOf('photo'),
  ],
  ['Why was the hut weekend moved to the autumn?', 'other words', 'minutes/2025-03.md'],
  ['Why does the club not carry a defibrillator?', 'other words', 'minutes/2025-06.md'],
  ['Will the club help pay for my first-aid training?', 'other words', 'minutes/2026-06.md'],
  ['Who makes sure nobody is left behind at the rear?', 'other words', 'minutes/2026-09.md'],
  ['At which meeting was the fee increase agreed?', 'other words', 'minutes/2025-09.md'],
  [
    'What is changing about where the website is hosted?',
    'other words',
    ['club/website.md', 'minutes/2026-02.md'],
  ],
  ['What is certificate RWF-11842?', 'exact', 'club/insurance.md'],
  ['What was reported under reference FP-2291?', 'exact', reportOf('stile')],
  ['On which walk did Imre and Solveig come along?', 'exact', reportOf('guests')],
  ['Who led the walk on 14 June 2025?', 'exact', 'reports/2025-06-14.md'],
  ['What was the weather on the walk of 5 October 2024?', 'exact', 'reports/2024-10-05.md'],
  ['How many walkers were out on 21 March 2026?', 'exact', 'reports/2026-03-21.md'],
  ["What was the club's bank balance in April 2025?", 'exact', 'minutes/2025-04.md'],
  ['How many members did the club have in January 2026?', 'exact', 'minutes/2026-01.md'],
  ['What does the Ashdale car park cost now?', 'exact', reportOf('carPark')],
  ['How many seats did the coach to the coast have?', 'exact', 'minutes/2024-03.md'],
  ["Quanto costa l'iscrizione annuale?", 'other language', ['club/fees.md', 'minutes/2025-09.md']],
  ['Dürfen Hunde mitkommen?', 'other language', ['decisions/dogs.md', 'minutes/2024-11.md']],
  ['¿Cuántas personas caben en el refugio?', 'other language', 'club/hut.md'],
  ["Quelqu'un s'est-il blessé pendant une randonnée ?", 'other language', reportOf('ankle')],
  ["What is the club's policy on drones?", 'nothing', []],
  ['Who won the photo competition?', 'nothing', []],
  ['Which map app do the leaders use?', 'nothing', []],
])

export const QUESTIONS: readonly Question[] = [...household, ...bookGroup, ...hikingClub]
