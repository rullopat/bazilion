// The conversations of the evaluation: what three Agents (one for each Team) and their owner
// said to each other. Bazilion keeps every message of an Agent's conversations in its memory
// index (BAZ-156), so each Agent has two kinds here. A few are written by hand around things
// worth remembering, which the questions are about, with the small talk of any conversation in
// between. The others are the ordinary days that most of an Agent's conversations are, about
// other things, which no question is about: they are what a search has to look past. Small
// talk and ordinary days are made from fixed lists and a fixed seed. All of it is made up.

import type { Kind } from './questions.ts'

/** One thing said and its answer; `key` names the ones a question is about. */
type Exchange = [user: string, assistant: string, key?: string]

interface Talk {
  title: string
  said: readonly Exchange[]
}

/** A question about a conversation: what answers it is the exchange of that key. */
type Row = [ask: string, kind: Exclude<Kind, 'nothing' | 'other language'>, key: string]

interface Written {
  agent: string
  team: string
  talks: readonly (Talk & { questions: readonly Row[] })[]
}

const WRITTEN: readonly Written[] = [
  {
    agent: 'home-helper',
    team: 'household',
    talks: [
      {
        title: 'Kitchen refit',
        said: [
          [
            'The joiner sent his quote for the kitchen: 4,850 for the cabinets and the worktop, fitting included.',
            'Noted: 4,850 for cabinets and worktop with fitting. That is under the 5,500 you set aside.',
            'quote',
          ],
          [
            'He can start on Monday the 9th of March and needs the room empty by then.',
            'I have put it down: work starts on Monday 9 March, the kitchen cleared the weekend before.',
            'start',
          ],
          [
            'We picked the cabinet colour in the end: sage green, with the oak worktop.',
            'Sage green cabinets and an oak worktop it is.',
            'colour',
          ],
          [
            'The tiles behind the hob will be the small white ones from the shop on Canal Street, order number T-20417.',
            'Order T-20417, small white tiles, the Canal Street shop. I will remind you to collect them.',
            'tiles',
          ],
          [
            'Where do we cook while the kitchen is out of use?',
            'The camping stove and the microwave can go in the dining room; I have listed what to move there.',
          ],
          [
            'The electrician is called Jonas and comes the Thursday after the cabinets are in, for the sockets and the extractor.',
            'Jonas, the Thursday after the cabinets: sockets and the extractor fan.',
            'electrician',
          ],
          [
            'Do we need to tell the joiner about the uneven floor?',
            'Yes: he should see the kitchen floor before he fits the cabinets, so that the plinths are cut to it.',
          ],
          [
            'My cousin Imre takes the old fridge, he collects it on Saturday morning.',
            'Imre collects the old fridge on Saturday morning.',
            'fridge',
          ],
        ],
        questions: [
          ['How much is the joiner’s quote for the kitchen?', 'same words', 'quote'],
          ['What shade did we choose for the cupboards?', 'other words', 'colour'],
          ['What was order T-20417?', 'exact', 'tiles'],
          ['Who does the wiring once the units are in?', 'other words', 'electrician'],
        ],
      },
      {
        title: 'Holiday in the mountains',
        said: [
          [
            'I booked the cabin near Lake Arven from the 2nd to the 16th of August, the one with the wood stove.',
            'The Lake Arven cabin, 2 to 16 August, with the wood stove: fourteen nights.',
            'cabin',
          ],
          [
            'They want a deposit of 300 by the end of May, the rest on arrival.',
            'A deposit of 300 before 31 May; the remaining amount when you get there.',
            'deposit',
          ],
          [
            'We go by train this time: the 8:12 to Brennick, then the bus up the valley.',
            'The 8:12 train to Brennick and the valley bus from there.',
            'train',
          ],
          [
            'Pets are not allowed in the cabin, so the dog stays with my sister Vera for the two weeks.',
            'The dog goes to Vera for the fortnight.',
            'dog',
          ],
          [
            'The booking reference for the cabin is ARV-5531, keep it somewhere.',
            'ARV-5531 is the cabin’s booking reference.',
            'reference',
          ],
          [
            'Leo has outgrown his walking boots, he needs size 36 now.',
            'New walking boots for Leo, size 36, before August.',
            'boots',
          ],
          [
            'What should we pack for rainy days?',
            'Waterproofs for everyone, the card games and the big jigsaw.',
          ],
          [
            'Is there a shop near the cabin?',
            'A small one in the village, twenty minutes on foot; it closes at noon on Sundays.',
          ],
        ],
        questions: [
          ['When is the cabin by the lake booked?', 'same words', 'cabin'],
          ['How are we getting to the mountains this year?', 'other words', 'train'],
          ['What is ARV-5531?', 'exact', 'reference'],
          ['Who looks after our dog while we are away?', 'other words', 'dog'],
        ],
      },
      {
        title: 'Mila’s birthday party',
        said: [
          [
            'Mila’s party is on Saturday the 21st of June, from three to six, in the garden if it stays dry.',
            'Saturday 21 June, 3 to 6 pm, in the garden if the weather allows.',
            'date',
          ],
          [
            'She wants eleven children from her class and her two cousins.',
            'Thirteen guests then: eleven classmates and two cousins.',
            'guests',
          ],
          [
            'The cake is a lemon one with raspberries, from the bakery on Mill Road, to collect at eleven.',
            'A lemon and raspberry cake from the Mill Road bakery, picked up at 11.',
            'cake',
          ],
          [
            'One of the children, Tobias, must not have nuts, so nothing with nuts on the table.',
            'No nuts at all, because of Tobias.',
            'nuts',
          ],
          [
            'The magician costs 120 for forty minutes and wants paying in cash.',
            'The magician: 120 in cash for forty minutes.',
            'magician',
          ],
          [
            'Her present is the blue bicycle with the basket, it is hidden at Grandpa’s.',
            'The blue bicycle with the basket stays at Grandpa’s until the day.',
            'present',
          ],
          [
            'What games can they play if it rains?',
            'Musical statues, pass the parcel and a treasure hunt indoors.',
          ],
          [
            'Write the invitation text.',
            'Here it is: “Mila turns eight! Come and celebrate on Saturday afternoon. Please tell us if your child cannot eat something.”',
          ],
        ],
        questions: [
          ['How many guests does Mila want at her party?', 'same words', 'guests'],
          ['Which child has a food allergy?', 'other words', 'nuts'],
          ['How much do we pay the entertainer?', 'other words', 'magician'],
          ['What is on the 21st of June?', 'exact', 'date'],
        ],
      },
    ],
  },
  {
    agent: 'club-secretary',
    team: 'hiking-club',
    talks: [
      {
        title: 'Autumn weekend away',
        said: [
          [
            'The hostel at Tarn Head can take us on the weekend of the 17th of October: 22 beds in four rooms.',
            'Tarn Head hostel, the weekend of 17 October, 22 beds in four rooms.',
            'hostel',
          ],
          [
            'It is 31 a night per person with breakfast, and they want the names two weeks before.',
            '31 per person per night, breakfast included; the names are due two weeks ahead.',
            'price',
          ],
          [
            'Petra’s brother lends us his minibus, it seats nine, the rest share cars.',
            'A nine-seat minibus from Petra’s brother, and cars for the others.',
            'minibus',
          ],
          [
            'On Saturday we do the long round over Wether Fell, on Sunday only the short walk to the waterfall before lunch.',
            'Saturday: the Wether Fell round. Sunday: the short waterfall walk, back for lunch.',
            'walks',
          ],
          [
            'The key safe at the hostel opens with 4096, they said not to write it on the door.',
            'The key safe code is 4096, kept to ourselves.',
            'code',
          ],
          [
            'For Saturday dinner Hamid cooks his lentil stew for everyone, we only buy bread and cheese.',
            'Hamid’s lentil stew on Saturday; bread and cheese to buy.',
            'dinner',
          ],
          [
            'Draft the sign-up message for the members.',
            'Here it is: “Autumn weekend at Tarn Head! Two days of walking, one evening by the fire. Reply by the end of September to book a bed.”',
          ],
          ['How many have signed up so far?', 'Fourteen, and three more who said maybe.'],
        ],
        questions: [
          ['How many beds does the hostel have for us?', 'same words', 'hostel'],
          ['What does a night cost each of us?', 'other words', 'price'],
          ['What is the code 4096 for?', 'exact', 'code'],
          ['Who is making the evening meal on the Saturday?', 'other words', 'dinner'],
        ],
      },
      {
        title: 'First aid course',
        said: [
          [
            'The first aid trainer is a mountain rescue volunteer called Ingrid Solheim, she does a full day for groups.',
            'Ingrid Solheim from mountain rescue, a one-day course for a group.',
            'trainer',
          ],
          [
            'She can do Sunday the 8th of February in the village hall, nine to five.',
            'Sunday 8 February, the village hall, 9 to 5.',
            'day',
          ],
          [
            'The course costs 45 a head and the club pays half for walk leaders.',
            '45 each; leaders pay half and the club the rest.',
            'cost',
          ],
          [
            'There are twelve places and the leaders get them first.',
            'Twelve places, the leaders first.',
            'places',
          ],
          [
            'Everyone brings a mat and a triangular bandage, she brings the practice dummies.',
            'A mat and a triangular bandage each; the dummies come with her.',
            'kit',
          ],
          [
            'The certificate is valid for three years, so the next round is due in 2029.',
            'Valid for three years: to renew in 2029.',
            'certificate',
          ],
          ['Who has signed up?', 'Otto, Brigid, Dev, Noor and five others so far.'],
          ['Send a reminder a week before.', 'I will send it on the first of February.'],
        ],
        questions: [
          ['Who teaches the first aid course?', 'same words', 'trainer'],
          ['How long does the qualification last?', 'other words', 'certificate'],
          ['What do people need to take with them to the training day?', 'other words', 'kit'],
          ['What happens on the 8th of February?', 'exact', 'day'],
        ],
      },
      {
        title: 'Club T-shirts',
        said: [
          [
            'The shirts come from the print shop in Bridge Lane, they need the logo as a vector file.',
            'The Bridge Lane print shop; the logo as a vector file.',
            'printer',
          ],
          [
            'We voted for dark green shirts with the logo in white on the chest.',
            'Dark green, with a white logo on the chest.',
            'colour',
          ],
          [
            'They cost 13.50 each if we order at least thirty, otherwise 16.',
            '13.50 each from thirty shirts, 16 below that.',
            'price',
          ],
          [
            'So far it is 9 small, 14 medium, 8 large and 2 extra large.',
            '33 shirts: 9 S, 14 M, 8 L and 2 XL.',
            'sizes',
          ],
          [
            'Orders close on the 30th of April so the shirts are here for the summer walks.',
            'The order deadline is 30 April.',
            'deadline',
          ],
          [
            'The invoice number from the print shop is INV-0883, the treasurer needs it.',
            'INV-0883, passed on to the treasurer.',
            'invoice',
          ],
          ['Can children’s sizes be ordered too?', 'Yes, from age eight up, at the same price.'],
          ['Who collects the money?', 'Carrick, at the next two walks.'],
        ],
        questions: [
          ['What colour are the club shirts?', 'same words', 'colour'],
          ['How many do we have to buy to get the lower price?', 'other words', 'price'],
          ['What is INV-0883?', 'exact', 'invoice'],
          ['Until when can members still put their names down for one?', 'other words', 'deadline'],
        ],
      },
    ],
  },
  {
    agent: 'reading-helper',
    team: 'book-group',
    talks: [
      {
        title: 'Author visit',
        said: [
          [
            'The author who agreed to come is Helga Marsh, who wrote The Salt Road.',
            'Helga Marsh, the author of The Salt Road.',
            'author',
          ],
          [
            'She comes on Thursday the 12th of November at half past seven.',
            'Thursday 12 November, 7:30 pm.',
            'evening',
          ],
          [
            'She asks no fee, only her train fare, about 60, and a meal before.',
            'No fee: a train fare of about 60 and dinner beforehand.',
            'fee',
          ],
          [
            'We hold it in the back room of the Lantern café, it seats forty.',
            'The back room of the Lantern café, forty seats.',
            'venue',
          ],
          [
            'The bookshop brings twenty-five copies to sell and she signs them afterwards.',
            'Twenty-five copies on sale, and a signing at the end.',
            'copies',
          ],
          [
            'Wren collects everybody’s questions beforehand and asks them, so nobody is shy.',
            'Wren gathers the questions in advance and puts them to her.',
            'questions',
          ],
          [
            'Write a short announcement.',
            'Here it is: “An evening with a novelist: a reading, your questions and signed books. Free, but please book a seat.”',
          ],
          ['How many seats are taken?', 'Twenty-eight of the forty.'],
        ],
        questions: [
          ['Who is the author visiting us?', 'same words', 'author'],
          ['What does the writer charge for coming?', 'other words', 'fee'],
          ['Where does the evening take place?', 'other words', 'venue'],
          ['What happens on the 12th of November?', 'exact', 'evening'],
        ],
      },
      {
        title: 'Anniversary dinner',
        said: [
          [
            'For the ten-year dinner I reserved the long table at the Olive Press for sixteen.',
            'The Olive Press, the long table, sixteen people.',
            'restaurant',
          ],
          ['It is on Friday the 5th of September at seven.', 'Friday 5 September, 7 pm.', 'friday'],
          [
            'They offer a set menu at 38 with a vegetarian choice, drinks apart.',
            'A set menu at 38 with a vegetarian option, drinks extra.',
            'menu',
          ],
          [
            'We give Marguerite a first edition of her favourite novel as thanks for founding the group; everyone puts in 10.',
            'A first edition for Marguerite; 10 from each of you.',
            'gift',
          ],
          [
            'Ansel gives the speech, five minutes at most, he promised.',
            'Ansel speaks, for five minutes.',
            'speech',
          ],
          [
            'The restaurant’s reservation number is R-7742 and they hold the table until quarter past seven.',
            'Reservation R-7742; the table is held until 7:15.',
            'reservation',
          ],
          ['Who has not answered yet?', 'Three people: I will ask them again on Monday.'],
          [
            'Should we print a little booklet of the ten years?',
            'A folded sheet with the list of everything you have read would do.',
          ],
        ],
        questions: [
          ['Where is the anniversary dinner?', 'same words', 'restaurant'],
          ['What are we giving the founder?', 'other words', 'gift'],
          ['What is R-7742?', 'exact', 'reservation'],
          ['How much is the meal per head?', 'other words', 'menu'],
        ],
      },
      {
        title: 'A room at the library',
        said: [
          [
            'The library lets us use the reading room on the first Tuesday of each month, from six to eight.',
            'The reading room, the first Tuesday of the month, 6 to 8 pm.',
            'room',
          ],
          [
            'The person to talk to there is the librarian, Mr Okafor, he is in on weekdays until four.',
            'Mr Okafor, the librarian, on weekdays until 4.',
            'librarian',
          ],
          [
            'No food in the room, only drinks with a lid, and we stack the chairs when we leave.',
            'Drinks with a lid only, no food, and the chairs stacked at the end.',
            'rules',
          ],
          [
            'The side door is locked after six, we ring the bell marked Staff and someone lets us in.',
            'After six: the bell marked Staff at the side door.',
            'door',
          ],
          [
            'It is free as long as the meetings stay open to anyone with a library card.',
            'Free of charge while it is open to every card holder.',
            'free',
          ],
          [
            'In December the room is taken for the craft fair, so we meet at Wren’s instead.',
            'The December meeting is at Wren’s: the room has the craft fair.',
            'december',
          ],
          [
            'Tell the members about the new place.',
            'Here it is: “From next month we meet in the library’s reading room. Same day, new time: six o’clock.”',
          ],
          ['Is there parking?', 'A few spaces behind the building, free after five.'],
        ],
        questions: [
          ['Which evening can we have the reading room?', 'same words', 'room'],
          ['How do we get into the building once it has closed?', 'other words', 'door'],
          ['Are we allowed to bring snacks?', 'other words', 'rules'],
          ['Who is Mr Okafor?', 'exact', 'librarian'],
        ],
      },
    ],
  },
]

/** What is said in any conversation, between the things worth remembering. */
const SMALL_TALK: readonly Exchange[] = [
  ['Thanks, that helps.', 'You are welcome.'],
  ['Can you put that in a list?', 'Here it is as a list, the nearest date first.'],
  ['Is there anything I forgot?', 'Nothing I can see: everything on the list has a date.'],
  ['Let us go on with this tomorrow.', 'Fine. I will pick it up where we stopped.'],
  ['Make it shorter.', 'Done: three lines instead of eight.'],
  ['Read that back to me.', 'Here is what I have so far, in the order you said it.'],
  ['Wait, change the last one.', 'Changed. The others are as they were.'],
  ['Good morning.', 'Good morning. Shall we carry on from yesterday?'],
  ['Check the spelling of that.', 'Two typos fixed.'],
  ['Send me a summary when you are done.', 'I will, at the end of the day.'],
  ['OK.', 'Noted.'],
  ['What is still open?', 'Two things: I have put them at the top of the list.'],
  ['Who else needs to know?', 'Nobody yet. I will remind you once it is settled.'],
  ['That is not what I meant.', 'Sorry: tell me again and I will put it right.'],
  ['Can you find the message I sent about it?', 'It is the one from last week: I have it.'],
  ['How much does that come to in all?', 'I added it up: it is within what you planned.'],
]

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

/** How much small talk stands between two things worth remembering, at most. */
const BETWEEN = 3

/** What an Agent's ordinary days are about: none of it is in a conversation written by hand. */
interface Ordinary {
  people: readonly string[]
  things: readonly string[]
  places: readonly string[]
  matters: readonly string[]
  chores: readonly string[]
}

const ORDINARY: Record<string, Ordinary> = {
  'home-helper': {
    people: ['Ada', 'Bruno', 'Carla', 'Dario', 'Elsa', 'Fabio'],
    things: [
      'the ladder',
      'the drill',
      'the picnic basket',
      'the sewing machine',
      'the roof box',
      'the pressure washer',
    ],
    places: [
      'the garden centre',
      'the tip',
      'the swimming pool',
      'the vet',
      'the bike shop',
      'the post office',
    ],
    matters: [
      'the hedge',
      'the car inspection',
      'the school run',
      'the water bill',
      'the cat’s vaccination',
      'the bins',
      'the leaking tap',
      'the piano lessons',
    ],
    chores: [
      'water the tomatoes',
      'take the bottles back',
      'air the duvets',
      'defrost the freezer',
      'oil the garden gate',
      'sweep the cellar stairs',
    ],
  },
  'club-secretary': {
    people: ['Greta', 'Hugo', 'Ines', 'Janek', 'Kira', 'Lars'],
    things: [
      'the club compass',
      'the big thermos',
      'the spare map case',
      'the loppers',
      'the folding table',
      'the banner',
    ],
    places: [
      'the tool shed',
      'the village hall',
      'the car park at the quarry',
      'the outdoor shop',
      'the print shop',
      'the bakery',
    ],
    matters: [
      'the newsletter',
      'the membership list',
      'the waymarks on the ridge path',
      'the broken stile',
      'the website photos',
      'the annual meeting',
      'the noticeboard',
      'the path clearing day',
    ],
    chores: [
      'update the membership list',
      'post the newsletter',
      'check the waymarks',
      'empty the tool shed',
      'renew the web address',
      'count the cash box',
    ],
  },
  'reading-helper': {
    people: ['Marta', 'Nils', 'Olga', 'Pavel', 'Rosa', 'Stefan'],
    things: [
      'the reading lamp',
      'the folding chairs',
      'the box of bookmarks',
      'the big teapot',
      'the name badges',
      'the audiobook player',
    ],
    places: [
      'the second-hand bookshop',
      'the book fair',
      'the copy shop',
      'the tea room',
      'the school hall',
      'the bus stop',
    ],
    matters: [
      'the lending shelf',
      'next month’s book',
      'the poetry evening',
      'the book swap',
      'the reading pace',
      'the quiz',
      'the tea rota',
      'the membership cards',
    ],
    chores: [
      'tidy the lending shelf',
      'order next month’s book',
      'print the reading plan',
      'wash the teapot',
      'send the tea rota round',
      'label the new books',
    ],
  },
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const HOURS = ['nine', 'half past ten', 'noon', 'four', 'half past five', 'seven']

/** One of each thing an ordinary exchange can be about. */
interface Picked {
  person: string
  other: string
  thing: string
  place: string
  matter: string
  chore: string
  day: string
  hour: string
  minutes: number
  count: number
}

/** What is said on an ordinary day. */
const ANY_DAY: readonly ((picked: Picked) => Exchange)[] = [
  (p) => [`Remind me to ${p.chore} on ${p.day}.`, `I will: ${p.chore}, ${p.day}.`],
  (p) => [
    `Write ${p.person} a short message about ${p.matter}.`,
    `Here is a draft for ${p.person}: two friendly lines about ${p.matter}.`,
  ],
  (p) => [
    `Has ${p.person} answered about ${p.matter}?`,
    `Not yet. I will tell you when ${p.person} writes back.`,
  ],
  (p) => [
    `Note that ${p.person} has borrowed ${p.thing}.`,
    `Noted: ${p.thing} is with ${p.person} for now.`,
  ],
  (p) => [
    `How long does it take to get to ${p.place}?`,
    `About ${p.minutes} minutes to ${p.place} at that time of day.`,
  ],
  (p) => [
    `Is ${p.place} open on ${p.day}?`,
    `Yes, ${p.place} is open on ${p.day} until ${p.hour}.`,
  ],
  (p) => [
    `Put ${p.matter} on the list for ${p.day}.`,
    `It is on the list for ${p.day}, after what was there already.`,
  ],
  (p) => [`What did we say about ${p.matter}?`, `Only that it can wait until ${p.day}.`],
  (p) => [
    `${p.person} asks whether ${p.other} can bring back ${p.thing} by ${p.day}.`,
    `I have asked ${p.other}: ${p.day} should be fine.`,
  ],
  (p) => [
    'How many things are left to do this week?',
    `${p.count}, and ${p.matter} is the one that cannot wait.`,
  ],
  (p) => [`Did I already ${p.chore}?`, `Yes, last ${p.day}: I ticked it off then.`],
  (p) => [
    `Tell ${p.person} we meet at ${p.place} at ${p.hour}.`,
    `Told: ${p.place}, at ${p.hour}. ${p.person} has not read it yet.`,
  ],
]

/** How many ordinary conversations each Agent has, and how many exchanges each of them. */
const ORDINARY_TALKS = 10
const ORDINARY_EXCHANGES = 30

/** A message of a conversation, as the index is given it. */
export interface EvalMessage {
  number: number
  role: 'user' | 'assistant'
  at: number
  text: string
}

export interface EvalConversation {
  /** A conversation id as Bazilion gives them. */
  id: string
  title: string
  messages: readonly EvalMessage[]
}

export interface EvalAgent {
  id: string
  team: string
  /** The ones written by hand first, then its ordinary days. */
  conversations: readonly EvalConversation[]
}

/** A question about what an Agent's conversations said, with the messages that answer it. */
export interface SaidQuestion {
  agent: string
  ask: string
  kind: Row[1]
  conversation: string
  /** The numbers of the messages that answer it: what was said, and the reply that repeats it. */
  numbers: readonly number[]
}

const FIRST_DAY = Date.parse('2026-01-12T09:00:00Z')

function build(): { agents: EvalAgent[]; questions: SaidQuestion[] } {
  const random = seeded(20261231)
  // The ordinary days have numbers of their own: adding to them moves nothing written by hand.
  const ordinary = seeded(20270101)
  const agents: EvalAgent[] = []
  const questions: SaidQuestion[] = []
  let nth = 0
  /** A conversation being made: what is said in it gets the next numbers, a minute apart. */
  const start = () => {
    nth += 1
    const day = nth
    const messages: EvalMessage[] = []
    const where = new Map<string, number[]>()
    const say = ([user, assistant, key]: Exchange): void => {
      const number = messages.length + 1
      const at = FIRST_DAY + day * 86_400_000 + number * 60_000
      messages.push({ number, role: 'user', at, text: user })
      messages.push({ number: number + 1, role: 'assistant', at: at + 20_000, text: assistant })
      if (key) where.set(key, [number, number + 1])
    }
    return { id: `00000000-0000-4000-8000-${String(nth).padStart(12, '0')}`, messages, where, say }
  }
  for (const written of WRITTEN) {
    const conversations: EvalConversation[] = []
    for (const talk of written.talks) {
      const { id, messages, where, say } = start()
      for (const exchange of talk.said) {
        const between = Math.floor(random() * (BETWEEN + 1))
        for (let n = 0; n < between; n += 1) {
          say(SMALL_TALK[Math.floor(random() * SMALL_TALK.length)] as Exchange)
        }
        say(exchange)
      }
      conversations.push({ id, title: talk.title, messages })
      for (const [ask, kind, key] of talk.questions) {
        const numbers = where.get(key)
        if (!numbers) throw new Error(`"${talk.title}" has nothing said under "${key}"`)
        questions.push({ agent: written.agent, ask, kind, conversation: id, numbers })
      }
    }
    agents.push({ id: written.agent, team: written.team, conversations })
  }
  // After the ones written by hand, so that those keep the ids and the small talk they had.
  for (const agent of agents) {
    const about = ORDINARY[agent.id]
    if (!about) throw new Error(`the evaluation has no ordinary days for ${agent.id}`)
    const one = <T>(of: readonly T[]): T => of[Math.floor(ordinary() * of.length)] as T
    const conversations = [...agent.conversations]
    for (let week = 1; week <= ORDINARY_TALKS; week += 1) {
      const { id, messages, say } = start()
      for (let n = 0; n < ORDINARY_EXCHANGES; n += 1) {
        // One in four is small talk, as in any conversation.
        if (ordinary() < 0.25) {
          say(one(SMALL_TALK))
          continue
        }
        const person = one(about.people)
        say(
          one(ANY_DAY)({
            person,
            other: one(about.people.filter((each) => each !== person)),
            thing: one(about.things),
            place: one(about.places),
            matter: one(about.matters),
            chore: one(about.chores),
            day: one(DAYS),
            hour: one(HOURS),
            minutes: 5 + Math.floor(ordinary() * 12) * 5,
            count: 2 + Math.floor(ordinary() * 7),
          }),
        )
      }
      conversations.push({ id, title: `Week ${week}`, messages })
    }
    agent.conversations = conversations
  }
  return { agents, questions }
}

const BUILT = build()

/** The Agents of the evaluation, each with its conversations. */
export const evalAgents = (): readonly EvalAgent[] => BUILT.agents

/** The questions about what those conversations said. */
export const SAID_QUESTIONS: readonly SaidQuestion[] = BUILT.questions

/** A message as a search names it: its conversation and its number. */
export const saidKey = (conversation: string, number: number) => `${conversation}#${number}`
