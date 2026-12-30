// The notes of the evaluation that are made rather than written, from fixed lists and a fixed seed,
// so that every run searches the same ones:
//
// - the hiking club's walk reports and committee minutes: many notes that look alike, a few of
//   which hold something that happened once. A question about one of those has to find it among
//   the rest, which is where a search that goes by words alone, or by meaning alone, comes apart;
// - the household's log, a long note for each year: what was done about the house day by day, and
//   here and there something that happened once. A question about one of those is answered by one
//   line among hundreds, and by one year's log, not by the other two, which read the same.

export interface Note {
  /** The note's key in its Team's memory, `reports/2025-06-14.md`. */
  key: string
  text: string
}

/** A generator of numbers from 0 up to 1 that gives the same ones for the same seed. */
function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const ROUTES: readonly { name: string; km: number }[] = [
  { name: 'Ashdale Ridge', km: 17 },
  { name: 'Corran Falls', km: 9 },
  { name: 'Three Tarns', km: 22 },
  { name: 'Marsh Loop', km: 11 },
  { name: 'Old Railway', km: 14 },
  { name: 'Hollin Edge', km: 15 },
  { name: 'Wether Fell', km: 19 },
  { name: 'Silverbeck Gorge', km: 12 },
  { name: 'Kestrel Crag', km: 16 },
  { name: 'Larch Valley', km: 10 },
  { name: "Monk's Causeway", km: 13 },
  { name: 'Blackwater Reservoir', km: 18 },
  { name: "Fenner's Wood", km: 8 },
  { name: 'Lime Kiln Round', km: 14 },
]

const LEADERS = ['Sunniva', 'Otto', 'Brigid', 'Dev', 'Petra', 'Hamid', 'Ysolde', 'Carrick', 'Noor']

const WEATHER = [
  'clear and cold',
  'low cloud until noon',
  'steady rain all day',
  'warm with a breeze',
  'showers and bright spells',
  'strong wind on the tops',
  'mist in the valley',
  'hot, with little shade',
  'light snow above 500 m',
  'overcast and mild',
]

const REMARKS = [
  'Lunch was at the usual wall, out of the wind.',
  'The stiles on the second field are in poor repair.',
  'There were plenty of bilberries along the edge path.',
  'The car park was full by nine.',
  'We met the neighbouring club coming the other way.',
  'A good pace: back at the cars half an hour early.',
  'The beck was high but the footbridge was fine.',
  'Two walkers left at the halfway point, as arranged.',
  'The new waymarks made the middle section much easier.',
  'We saw a pair of buzzards over the plantation.',
  'The last mile on the lane was hard on the feet.',
  'Tea afterwards at the village hall.',
  'The gate by the barn is tied with string again.',
  'The bracken has grown over the lower path.',
  'Everyone was back before the light went.',
  'The view from the top made up for the climb.',
  'Boots were clean at the end, for once.',
  'A slow start: three people arrived late.',
  'The farmer waved us through the yard.',
  'Heather in flower all along the ridge.',
  'The descent was greasy after the night rain.',
  'We kept to the lower path, as the forecast advised.',
  'Somebody brought flapjack for everyone.',
  'The signpost at the crossroads has been turned round.',
]

/** What happened once: the report of that Saturday says so, and one question looks for it. */
export const HAPPENED = {
  ankle: {
    date: '2024-04-13',
    text: 'A walker twisted an ankle on the descent. The elastic bandage from the first-aid kit was used and must be replaced.',
  },
  keys: {
    date: '2024-06-22',
    text: 'We found a set of car keys at the summit cairn and left them at the café in the village.',
  },
  tree: {
    date: '2024-08-10',
    text: 'The riverside path was blocked by a fallen tree. We went round by the road, which added 2 km.',
  },
  crowd: {
    date: '2024-09-07',
    route: 'Corran Falls',
    walkers: 23,
    text: 'Twenty-three people turned up, far too many for one leader at the stepping stones.',
  },
  minibus: {
    date: '2024-11-16',
    text: 'The minibus arrived forty minutes late, so we cut out the loop to the viewpoint.',
  },
  mist: {
    date: '2024-12-14',
    text: 'In the mist we overshot the turning after the sheepfold and lost twenty minutes. A compass bearing would have saved it.',
  },
  cafe: {
    date: '2025-01-25',
    text: 'The café at the halfway point was closed for refurbishment: bring a flask next time.',
  },
  guests: {
    date: '2025-03-08',
    text: 'Two guests, Imre and Solveig, said that they will join the club.',
  },
  dog: {
    date: '2025-04-12',
    text: 'A guest brought a dog without a lead through the lambing fields. The leader asked her to carry it.',
  },
  bull: {
    date: '2025-05-17',
    text: 'A bull was loose in the field before the footbridge. We kept to the far hedge and told the farm.',
  },
  pole: {
    date: '2025-07-05',
    text: "Petra's walking pole was left at the lunch stop. Hamid went back for it on Sunday.",
  },
  water: {
    date: '2025-08-09',
    route: 'Three Tarns',
    text: 'Two walkers ran out of water by the second tarn. From now on the leader checks that everyone carries two litres on a hot day.',
  },
  bus: {
    date: '2025-10-11',
    route: 'Old Railway',
    text: 'We missed the 16:10 bus by five minutes and waited an hour for the next one.',
  },
  photo: {
    date: '2025-11-08',
    text: "The group photo at the trig point is the one on the front of December's newsletter.",
  },
  ice: {
    date: '2026-01-17',
    text: 'We turned back at the col because of ice on the slabs: nobody had spikes.',
  },
  birthday: {
    date: '2026-03-14',
    text: "It was Ysolde's seventieth birthday: cake at the top, carried up by Carrick.",
  },
  stile: {
    date: '2026-04-25',
    route: "Fenner's Wood",
    text: "The stile into the wood has collapsed. It was reported to the council's footpath officer, reference FP-2291.",
  },
  carPark: {
    date: '2026-07-18',
    route: 'Ashdale Ridge',
    text: 'The Ashdale car park now charges €6 and takes cards only.',
  },
  swim: {
    date: '2026-08-08',
    route: 'Blackwater Reservoir',
    text: 'Four of us swam in the reservoir at lunch, which the signs forbid. Not again.',
  },
} satisfies Record<string, { date: string; text: string; route?: string; walkers?: number }>

/** What the committee decided once, by the month of the meeting. */
export const DECIDED: Readonly<Record<string, string>> = {
  '2024-03':
    'The coach trip to the coast on 18 May was approved: a coach of 34 seats, at €22 a head.',
  '2024-05':
    'Agreed to buy a second first-aid kit and two emergency shelters, for up to €180 in all.',
  '2024-09':
    'After 23 people turned up for Corran Falls, a group is capped at sixteen walkers for one leader.',
  '2024-11':
    'Annual general meeting. Dogs: welcome on C walks on a lead, not on A or B walks through fields with livestock.',
  '2025-03':
    'The Stonebeck hut weekend moves from June to the first weekend of October, because of the works on the roof.',
  '2025-06':
    'The parish council offered the club a defibrillator. It was declined with thanks, since it cannot be carried on a walk.',
  '2025-09':
    'Agreed to raise the annual fee from €18 to €20 from January 2026. Members under 25 stay at €10.',
  '2025-11':
    'Annual general meeting. Brigid was re-elected chair and Dev treasurer. Otto takes over as membership secretary from Marguerite, who stands down after eleven years.',
  '2026-02':
    'The website moves to a new host in August, when the domain renews. The yearly cost falls from €96 to €60.',
  '2026-04':
    'Carrick stands down as a leader at the end of the year. Noor takes over the Wednesday evening walks.',
  '2026-06': 'The club will pay half of a first-aid course for any leader, up to €40 each.',
  '2026-09':
    'A complaint about the pace on B walks was discussed. Every leader now names a back marker, who walks last and keeps the group together.',
}

const BUSINESS = [
  'The walks programme for the next quarter was agreed.',
  "Thanks were recorded to the leaders of last month's walks.",
  'The newsletter went out on time.',
  'Three new members were welcomed.',
  'The first-aid kits were reported complete.',
  'The minibus is booked for the next away day.',
  'A letter from the federation about path closures was read.',
  'The stock of club badges is low; more are ordered.',
  'Two leaders offered to walk the new routes before the summer.',
  'The room at the Plough is booked for the rest of the year.',
  'No accidents were reported since the last meeting.',
  'The photo gallery was brought up to date.',
]

const COMMITTEE = ['Brigid', 'Dev', 'Sunniva', 'Otto', 'Petra', 'Hamid', 'Noor']

function pick<T>(next: () => number, from: readonly T[]): T {
  return from[Math.floor(next() * from.length)] as T
}

/** `14 June 2025` for `2025-06-14`. */
export function longDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  return `${day} ${MONTHS[month - 1]} ${year}`
}

/** The report of each Saturday from 6 January 2024 to 28 November 2026. */
function reports(): Note[] {
  const next = seeded(20240106)
  const happened = new Map<string, { text: string; route?: string; walkers?: number }>(
    Object.values(HAPPENED).map((event) => [event.date, event]),
  )
  const notes: Note[] = []
  const end = Date.UTC(2026, 10, 28)
  for (let day = Date.UTC(2024, 0, 6); day <= end; day += 7 * 24 * 60 * 60 * 1000) {
    const date = new Date(day).toISOString().slice(0, 10)
    const event = happened.get(date)
    const route = event?.route
      ? (ROUTES.find((each) => each.name === event.route) as { name: string; km: number })
      : pick(next, ROUTES)
    const leader = pick(next, LEADERS)
    const walkers = event?.walkers ?? 6 + Math.floor(next() * 13)
    const guests = Math.floor(next() * 4)
    const hours = (route.km / 4 + 0.5 + next()).toFixed(1)
    const weather = pick(next, WEATHER)
    const first = pick(next, REMARKS)
    let second = pick(next, REMARKS)
    while (second === first) second = pick(next, REMARKS)
    notes.push({
      key: `reports/${date}.md`,
      text: [
        `# Walk report: ${route.name}, ${longDate(date)}`,
        '',
        `Leader: ${leader}. ${walkers} walkers, ${guests} of them guests. ${route.km} km in ${hours} hours. Weather: ${weather}.`,
        '',
        `${first} ${second}`,
        ...(event ? ['', event.text] : []),
        '',
      ].join('\n'),
    })
  }
  return notes
}

/** The minutes of each month's committee meeting from January 2024 to November 2026. */
function minutes(): Note[] {
  const next = seeded(1901)
  const notes: Note[] = []
  let balance = 1840
  let members = 61
  for (let index = 0; index < 35; index += 1) {
    const year = 2024 + Math.floor(index / 12)
    const month = index % 12
    const stamp = `${year}-${String(month + 1).padStart(2, '0')}`
    balance += Math.round((next() - 0.42) * 260)
    members += Math.floor(next() * 3)
    const away = pick(next, COMMITTEE)
    const present = COMMITTEE.filter((name) => name !== away)
    const business = new Set<string>()
    while (business.size < 3) business.add(pick(next, BUSINESS))
    const decided = DECIDED[stamp]
    notes.push({
      key: `minutes/${stamp}.md`,
      text: [
        `# Committee meeting, ${MONTHS[month]} ${year}`,
        '',
        `Present: ${present.join(', ')}. Apologies: ${away}.`,
        '',
        `The treasurer reported a balance of €${balance.toLocaleString('en')}. The club has ${members} paid-up members.`,
        '',
        ...[...business].map((item) => `- ${item}`),
        ...(decided ? [`- ${decided}`] : []),
        '',
        `The next meeting is on the first Monday of ${MONTHS[(month + 1) % 12]}.`,
        '',
      ].join('\n'),
    })
  }
  return notes
}

/** What is done about a house again and again. */
const CHORES = [
  'Window cleaner came, paid €16 in cash.',
  'Mowed the lawn and trimmed the edges.',
  'Changed the filter in the water jug.',
  'Took paper and cardboard to the recycling centre.',
  'Took old clothes to the charity shop.',
  'Defrosted the small freezer in the cellar.',
  'Bled the radiator in the back bedroom.',
  'Swept the leaves from the front path.',
  'Cleaned the gutters at the back.',
  'Oiled the hinges of the garden gate.',
  'Washed the car and hoovered the seats.',
  'Replaced a bulb on the landing.',
  'Replaced the bulb in the porch light.',
  'Cleaned the oven.',
  'Put salt and rinse aid in the dishwasher.',
  'Checked the smoke alarms, all fine.',
  'Emptied the vacuum cleaner and washed its filter.',
  'Returned the library books.',
  'Cut back the hedge at the front.',
  'Fed the orchid and watered the house plants.',
  'Cleared the drain outside the kitchen door.',
  'Aired the cellar for the afternoon.',
  'Washed the windows on the inside.',
  'Sharpened the kitchen knives.',
  'Turned the mattress in the main bedroom.',
  'Descaled the kettle.',
  'Cleaned the filter of the cooker hood.',
  'Pumped up the tyres of all four bikes.',
  'Raked the moss out of the lawn.',
  'Tidied the shed and swept it out.',
  'Wiped down the fridge and threw out old jars.',
  'Took batteries and bulbs to the collection point.',
  'Washed the curtains of the front room.',
  'Read the water meter and wrote it in the book.',
  'Pulled the weeds between the paving stones.',
  'Cleaned the bathroom fan.',
  'Brushed down the cobwebs in the cellar stairs.',
  'Put out the garden furniture and washed it.',
  'Put the garden furniture away for the winter.',
  'Treated the wooden bench with oil.',
]

/**
 * What happened once and is asked about: each is one line of one year's log. `on` is its day,
 * `2025-04-26`.
 */
export const LOGGED = {
  chimney: {
    on: '2024-02-17',
    text: "The chimney sweep came for the first time since we moved in. He took an old bird's nest out of the flue and charged €70.",
  },
  ladder: {
    on: '2024-05-04',
    text: 'Bought the long ladder (three sections, 7 m) from the hardware shop on Canal Street. It hangs on the cellar wall.',
  },
  wasps: {
    on: '2024-09-21',
    text: "A wasps' nest under the eaves at the back was removed by Corvin Pest Control, job number WN-5503, €95.",
  },
  washer: {
    on: '2024-11-30',
    text: "The washing machine's pump was replaced under guarantee. The engineer said to clean the fluff filter every three months.",
  },
  leak: {
    on: '2025-01-18',
    text: 'Water came through the bathroom ceiling: a roof tile above it had slipped. The roofer, Aldous Perrin, put it back the same week.',
  },
  appleTree: {
    on: '2025-04-26',
    text: 'Planted the apple tree, a Discovery, in the back left corner of the garden.',
  },
  lock: {
    on: '2025-08-02',
    text: 'The key snapped in the front door lock, so the lock was replaced. The new cylinder takes the keys with the red caps.',
  },
  insulation: {
    on: '2025-10-11',
    text: 'The loft insulation was topped up to 30 cm by Brennar Insulation, invoice 2025-1184.',
  },
  alarm: {
    on: '2026-03-07',
    text: 'The smoke alarm on the landing kept chirping at night. Replaced it with a sealed one that lasts ten years.',
  },
  bees: {
    on: '2026-05-23',
    text: 'A swarm of bees settled in the hedge. Marit, a beekeeper from the allotments, came to collect the bees the same evening.',
  },
  powerCut: {
    on: '2026-07-11',
    text: 'Power cut from 14:10 to 17:45. The freezer stayed shut and nothing was lost.',
  },
  piano: {
    on: '2026-10-03',
    text: 'Sold the old piano to a music teacher for €350. It left through the front window on a crane.',
  },
} as const

/** `14 June` for `2025-06-14`. */
function dayAndMonth(date: string): string {
  return longDate(date).replace(/ \d+$/, '')
}

/** The household's log of 2024, 2025 and 2026: a long note a year, a line for most days. */
function logs(): Note[] {
  const next = seeded(4711)
  const logged = new Map<string, string>(
    Object.values(LOGGED).map((entry) => [entry.on, entry.text]),
  )
  return [2024, 2025, 2026].map((year) => {
    const lines = [`# House log ${year}`, '', 'What was done about the house and the garden.']
    let month = -1
    const end = Date.UTC(year, 11, 31)
    for (let day = Date.UTC(year, 0, 1); day <= end; day += 24 * 60 * 60 * 1000) {
      const date = new Date(day).toISOString().slice(0, 10)
      const once = logged.get(date)
      // Something is written on two days in three.
      const chore = next() < 2 / 3 ? pick(next, CHORES) : undefined
      if (!once && !chore) continue
      const at = new Date(day).getUTCMonth()
      if (at !== month) {
        month = at
        lines.push('', `## ${MONTHS[month]} ${year}`, '')
      }
      lines.push(`- ${dayAndMonth(date)}: ${once ?? chore}`)
    }
    return { key: `log/${year}.md`, text: `${lines.join('\n')}\n` }
  })
}

/** The generated notes of each Team that has some. */
export function generatedNotes(): Readonly<Record<string, Note[]>> {
  return {
    'hiking-club': [...reports(), ...minutes()],
    household: logs(),
  }
}

/** The year's log that holds something that happened once. */
export function logOf(entry: keyof typeof LOGGED): string {
  return `log/${LOGGED[entry].on.slice(0, 4)}.md`
}

/** The report of the Saturday something happened on. */
export function reportOf(event: keyof typeof HAPPENED): string {
  return `reports/${HAPPENED[event].date}.md`
}
