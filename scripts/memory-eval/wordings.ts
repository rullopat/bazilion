// What an Agent could add to its search of each question: other words for what it is looking for
// (`words`), and a sentence as a note might put the answer (`answer`).
//
// They were written by a small model that was shown the questions and what kind of group each
// Team is, and not one note: so they say what a model guesses from a question alone, as an Agent
// does, and nothing that only the notes know. They stand in for what Agents really add, which
// depends on the model an Agent runs on.

export const WORDINGS: Readonly<Record<string, { words: string; answer: string }>> = {
  'household: What pressure should the boiler show?': {
    words: 'boiler pressure bar gauge normal reading heating system pressure gauge level',
    answer:
      'The boiler pressure should sit within the normal range marked on its gauge when the system is cold.',
  },
  'household: Which day is the recycling collected?': {
    words: 'recycling collection day bin pickup refuse schedule calendar week',
    answer: 'Recycling is collected on the day listed in the household waste collection schedule.',
  },
  'household: What colour is the hallway painted?': {
    words: 'hallway paint colour wall shade decorating hall walls paint code',
    answer: 'The hallway walls are painted in the colour recorded in the decorating notes.',
  },
  'household: Who has a spare key to the front door?': {
    words: 'spare key front door keyholder copy neighbour locksmith key safe',
    answer: 'A spare key to the front door is held by the person named in the keys list.',
  },
  'household: When are the winter tyres put on?': {
    words: 'winter tyres swap change snow tyres seasonal tyre storage garage',
    answer:
      'Winter tyres are fitted in the autumn when temperatures start to drop, as recorded in the car notes.',
  },
  'household: How often does the cat get flea treatment?': {
    words: 'cat flea treatment pipette worming vet parasite prevention schedule monthly',
    answer: 'The cat gets flea treatment on the schedule the vet set, recorded in the pet notes.',
  },
  'household: When does the cloud storage subscription renew?': {
    words: 'cloud storage subscription renewal renews billing date plan backup payment',
    answer:
      'The cloud storage subscription renews on its billing date shown in the subscriptions list.',
  },
  'household: What time does the night train leave?': {
    words: 'night train departure timetable railway station platform ticket sleeper',
    answer: 'The night train departs at the time printed on the booked ticket.',
  },
  "household: What did we forget on last year's camping trip?": {
    words: 'camping trip packing list forgot forgotten items tent gear checklist last year',
    answer: "Last year's camping trip notes record the items that were forgotten.",
  },
  "household: When is Grandma Ruth's birthday?": {
    words: 'Grandma Ruth birthday date Ruth grandmother birthday celebration gift',
    answer: "Grandma Ruth's birthday is on the date stored in the family calendar.",
  },
  'household: How much does Nadia charge for babysitting?': {
    words: 'Nadia babysitting rate charge hourly fee babysitter Nadia payment',
    answer: "Nadia's babysitting rate is recorded in the babysitter contacts with her hourly fee.",
  },
  'household: When is the spring half-term?': {
    words: 'spring half-term school holiday break dates term calendar week off',
    answer: 'Spring half-term is the school break listed in the school term dates calendar.',
  },
  'household: How do I descale the coffee machine?': {
    words:
      'coffee machine descale descaling decalcify vinegar citric acid limescale cleaning cycle',
    answer:
      'Descale the coffee machine by running a descaling cycle with the descaler listed in its manual.',
  },
  'household: At what height should the lawn be mown?': {
    words: 'lawn mowing height cutting mower setting grass length blade lawn care',
    answer:
      'The lawn should be mown at the cutting height set on the mower recorded in the garden notes.',
  },
  'household: The heating has gone cold and shows an error, what do I do?': {
    words: 'heating error code cold radiators boiler fault reset pressure troubleshoot',
    answer:
      'When the heating goes cold and shows an error, check the boiler pressure and reset it as the manual describes, or call the installer.',
  },
  'household: The internet stopped working.': {
    words: 'internet down wifi router broken connection modem outage restart provider',
    answer:
      "When the internet stops, restart the router and modem, then check the provider's status page or call them.",
  },
  'household: Are our bikes protected against theft when we are out?': {
    words: 'bike bicycle theft lock locked garage secure storage insurance cover',
    answer:
      'Whether the bikes are protected against theft when the household is out is recorded in the house security notes.',
  },
  'household: Where do empty bottles and jars go?': {
    words: 'empty bottles jars glass recycling bank container bin disposal',
    answer: 'Empty bottles and jars go in the glass recycling container.',
  },
  'household: Who looks after our pet while we travel?': {
    words: 'pet sitter pet care travel holiday cat dog kennel boarding feeding',
    answer:
      'The pet is looked after during trips by the sitter or boarding arrangement recorded in the pet notes.',
  },
  "household: What can't the cat eat?": {
    words: 'cat food forbidden toxic foods onion chocolate grapes unsafe diet',
    answer: 'Cats must not eat foods toxic to them, listed in the pet care notes.',
  },
  'household: Who prepares our tax declaration, and when does she need the documents?': {
    words: 'tax return declaration accountant documents deadline tax form filing return',
    answer:
      'The accountant prepares the tax declaration and needs the documents by the deadline noted in the tax folder.',
  },
  'household: How long do I bake the bread, and how hot?': {
    words: 'bread baking oven temperature minutes loaf recipe bake bread kitchen',
    answer: 'Bake the bread for the time and at the oven temperature given in the bread recipe.',
  },
  'household: What should I get an elderly relative who loves puzzles?': {
    words: 'gift present puzzles jigsaw elderly relative crossword brain games idea',
    answer: 'A gift idea for the elderly relative who loves puzzles is recorded in the gift notes.',
  },
  'household: Which flowers should we never bring to grandmother?': {
    words: 'flowers grandmother avoid unlucky lilies allergy gift bouquet grandma',
    answer: 'The flowers to avoid bringing to grandmother are listed in the family gift notes.',
  },
  "household: When can't we count on the student to mind the children?": {
    words: 'student babysitter childcare unavailable mind children exam days availability',
    answer:
      'The student cannot mind the children on the days noted as unavailable in the childcare schedule.',
  },
  'household: On which days is the school shut for staff?': {
    words: 'school closed staff training inset teacher day closure dates calendar',
    answer:
      'The school is closed to pupils on the staff training days listed in the term calendar.',
  },
  'household: Who collects the kids on swimming day?': {
    words: 'swimming day school pickup carpool collect kids lift drop off',
    answer: 'The children are collected on swimming day by the person on the carpool rota.',
  },
  'household: Why did we postpone switching to electric heating?': {
    words: 'electric heating switch postponed decision heat pump plan delay reasons',
    answer:
      'The switch to electric heating was postponed for the reasons recorded in the home project notes.',
  },
  'household: Which material did we pick for the floor we renovated, and why?': {
    words: 'floor renovation flooring material oak laminate tile choice reason renovated',
    answer:
      'The renovated floor uses the flooring material chosen for its durability, recorded with the reasons in the renovation notes.',
  },
  'household: Do we cook meat during the week?': {
    words: 'meat weekday dinner plan cooking meals menu vegetarian week',
    answer: 'Meat is cooked on the days listed in the weekly meal plan.',
  },
  'household: The house is cold in the morning: when does the heating come on?': {
    words: 'heating timer schedule morning come on programmer thermostat boiler start time',
    answer: 'The heating comes on at the morning start time set on the thermostat timer.',
  },
  'household: A radiator is warm at the bottom but not at the top.': {
    words: 'radiator cold top warm bottom bleed air trapped sludge valve',
    answer:
      'A radiator that is warm at the bottom but cold at the top needs bleeding to release trapped air.',
  },
  'household: When do I plant out the seedlings I started in March?': {
    words: 'seedlings planting out sow March transplant hardening off vegetable garden',
    answer:
      'The seedlings started in March are planted out once the frosts are over and they are hardened off.',
  },
  'household: What must not be thrown on the heap behind the shed?': {
    words: 'heap compost behind shed not allowed garden waste rubbish do not compost',
    answer: 'Items on the list of things not to compost are kept off the heap behind the shed.',
  },
  'household: Where do we pick up the keys for our seaside accommodation?': {
    words: 'seaside accommodation keys pickup check in holiday rental key collection',
    answer:
      'The keys for the seaside accommodation are picked up at the place named in the trip notes.',
  },
  'household: Do I need coins or notes on the island?': {
    words: 'island currency coins notes cash money payment cards local money',
    answer: "The island's local currency is what the trip notes say to bring for shops and cafes.",
  },
  'household: How much can I spend without asking first?': {
    words: 'spending limit approval budget ask first purchase threshold allowance',
    answer: 'Spending up to the limit in the household budget needs no approval before it is made.',
  },
  'household: Is the car due for its inspection soon?': {
    words: 'car inspection MOT due test certificate annual vehicle check date',
    answer: "The car's inspection due date is recorded in the vehicle notes.",
  },
  'household: What do I need to renew so that we can park in our street?': {
    words: 'residents parking permit street renew zone visitor council permit',
    answer:
      "Renewing the residents' parking permit for the street is what allows the car to park there.",
  },
  "household: When are the children's teeth next looked at?": {
    words: 'children dentist check-up teeth dental appointment next visit',
    answer: "The children's next dental check-up is listed in the appointments calendar.",
  },
  'household: What is policy HX-20417?': {
    words: 'HX-20417 policy number insurance policy HX-20417 cover',
    answer: 'Policy HX-20417 is the insurance policy recorded in the insurance folder.',
  },
  'household: What is the booking reference QF7KLM for?': {
    words: 'QF7KLM booking reference QF7KLM reservation code flight hotel confirmation',
    answer:
      'The booking reference QF7KLM is the confirmation code for the reservation listed in the trip notes.',
  },
  'household: Which provider is contract 77-4410-B with?': {
    words: '77-4410-B contract number provider contract 77-4410-B supplier',
    answer: 'Contract 77-4410-B is with the supplier named in the contracts list.',
  },
  'household: What does fault F28 mean?': {
    words: 'fault code F28 error boiler appliance manual meaning troubleshoot',
    answer: "Fault F28 is explained in the appliance manual's error code table.",
  },
  'household: Whose account number is 5-880-231?': {
    words: '5-880-231 account number account reference bank utility customer number',
    answer: 'Account number 5-880-231 belongs to the account holder recorded in the accounts list.',
  },
  'household: Parking permit C-31877: when does it run out?': {
    words: 'parking permit C-31877 expiry expires valid until renewal permit number',
    answer: 'Parking permit C-31877 runs out on the expiry date printed on the permit.',
  },
  'household: What was booking number 4471?': {
    words: 'booking number 4471 reservation 4471 booking confirmation reference',
    answer: 'Booking number 4471 is the reservation recorded in the bookings notes.',
  },
  'household: How do I look after the Brevetto 300?': {
    words: 'Brevetto 300 maintenance service care manual cleaning oil upkeep',
    answer:
      'The Brevetto 300 is looked after by following the maintenance steps in its manual and service schedule.',
  },
  "household: Quando scade l'assicurazione della casa?": {
    words: 'assicurazione casa scadenza home insurance expiry renewal polizza',
    answer: 'The home insurance expires on the renewal date recorded in the insurance papers.',
  },
  'household: Wie oft wird die Heizung gewartet?': {
    words: 'Heizung Wartung Heizungswartung boiler service maintenance annual inspection schedule',
    answer: 'The heating is serviced on the schedule recorded in the boiler maintenance notes.',
  },
  'household: ¿Qué día pasan a recoger la basura?': {
    words: 'basura recogida recycling collection rubbish pickup day waste schedule',
    answer: 'The rubbish is collected on the day listed in the waste collection schedule.',
  },
  "household: Où sont rangés les pneus d'hiver ?": {
    words: "pneus d'hiver winter tyres storage garage rangement tyres stored",
    answer: 'The winter tyres are kept in the place recorded in the car storage notes.',
  },
  "household: How long does grandma's meat sauce have to simmer?": {
    words: 'grandma meat sauce ragu simmer simmering time cooking hours recipe',
    answer: "Grandma's meat sauce simmers for the time given in her recipe.",
  },
  'household: From what time can we arrive at the mountain hut, and how do we pay?': {
    words: 'mountain hut arrival check-in time payment pay cash card hut booking',
    answer:
      'Arrival at the mountain hut is possible from the check-in time, and payment is made as stated in the booking confirmation.',
  },
  'household: A che ora parte il treno notturno?': {
    words: 'treno notturno partenza orario night train departure timetable ticket',
    answer: 'The night train leaves at the departure time printed on the ticket.',
  },
  'household: Was darf die Katze nicht fressen?': {
    words: 'Katze Futter nicht fressen toxic cat food toxic foods Lebensmittel giftig',
    answer: 'The cat must not eat the foods listed as toxic in the pet notes.',
  },
  'household: Where is the long ladder kept?': {
    words: 'long ladder storage stored shed garage hook wall location',
    answer: 'The long ladder is kept in the place recorded in the tool notes.',
  },
  'household: Why was the front door lock replaced?': {
    words: 'front door lock replaced locksmith new lock reason broken key',
    answer:
      'The front door lock was replaced for the reason recorded in the house maintenance log.',
  },
  'household: Who came to collect the bees?': {
    words: 'beekeeper bees collection swarm removal hive honey visit',
    answer: 'The bees were collected by the beekeeper on the visit recorded in the garden log.',
  },
  'household: Has the flue ever been cleaned out?': {
    words: 'chimney flue sweep cleaned sweeping spazzacamino log record',
    answer: 'The flue cleaning is recorded in the house maintenance log with its date.',
  },
  'household: What did the repair man tell us to do regularly with the washer?': {
    words: 'washing machine washer repair advice regularly clean filter drum maintenance repairman',
    answer:
      "The repairman's advice on regular washer maintenance is recorded in the appliance log.",
  },
  'household: Did rain ever get into the house?': {
    words: 'rain leak water damage damp ingress roof flooding wet walls',
    answer: 'Rain got into the house on the occasion recorded in the damage notes.',
  },
  'household: Which variety is the fruit tree, and where does it stand?': {
    words: 'fruit tree variety apple pear cultivar planted position garden orchard',
    answer: "The fruit tree's variety and its spot in the garden are recorded in the garden plan.",
  },
  'household: Which of our detectors was swapped for a new one?': {
    words: 'smoke detector carbon monoxide alarm replaced swapped new detector battery',
    answer: 'The detector that was swapped for a new one is recorded in the maintenance log.',
  },
  'household: How long were we without electricity?': {
    words: 'power cut outage electricity off blackout restored duration fuse',
    answer: 'The length of the power outage is recorded in the house log.',
  },
  'household: What happened to our old instrument?': {
    words: 'old instrument sold given repaired guitar piano music instrument',
    answer: 'The old instrument was sold or given away, as recorded in the household inventory.',
  },
  'household: What was job WN-5503?': {
    words: 'job WN-5503 work order job number repair task log',
    answer: 'Job WN-5503 is the house job recorded in the job log.',
  },
  'household: What is invoice 2025-1184 for?': {
    words: 'invoice 2025-1184 bill payment for service supplier invoice number',
    answer: 'Invoice 2025-1184 is for the work or goods listed in the invoices folder.',
  },
  'household: Quando è venuto lo spazzacamino?': {
    words: 'spazzacamino chimney sweep visit date sweep fumista chimney cleaning',
    answer: 'The chimney sweep came on the date recorded in the house maintenance log.',
  },
  'household: When is the car insurance due?': {
    words: 'car insurance renewal due date policy premium motor cover expiry',
    answer: 'The car insurance is due on the renewal date in the insurance papers.',
  },
  'household: What is the password of the office Wi-Fi?': {
    words: 'office Wi-Fi password wifi network key login wireless passphrase',
    answer: 'The office Wi-Fi password is stored in the home network notes.',
  },
  'household: Which airline do we fly with to the island?': {
    words: 'airline flight island carrier booked flights airways ticket travel',
    answer: 'The flights to the island are with the airline named on the booking.',
  },
  'book-group: Which book do we read in October?': {
    words: 'October reading book month schedule next book chosen title',
    answer: "The book for October is named in the group's reading schedule.",
  },
  'book-group: When do tickets for the book festival go on sale?': {
    words: 'book festival tickets on sale date booking opens',
    answer: "The date tickets for the book festival go on sale is written in the group's notes.",
  },
  "book-group: Who can't have peanuts?": {
    words: 'peanuts peanut allergy nut allergic snacks food allergies',
    answer: 'The member who cannot have peanuts is listed in the notes on food and allergies.',
  },
  "book-group: Where do I leave the car at Odile's?": {
    words: 'Odile car parking leave car park where drop off',
    answer:
      "The car is left at a specific place at Odile's house, given in the notes on getting there.",
  },
  "book-group: How are titles picked for next year's reading?": {
    words: "next year's reading list titles picked chosen vote selection process",
    answer:
      "Titles for next year's reading are picked by the group in a stated way, recorded in the notes.",
  },
  'book-group: Why did we stop buying expensive editions?': {
    words: 'expensive editions hardback cost budget buying books price',
    answer:
      'The group stopped buying expensive editions to keep costs down, as recorded in its notes.',
  },
  'book-group: Do we get together in the holidays?': {
    words: 'holidays christmas summer break meet together no meeting winter break',
    answer: 'The notes say whether the group meets during the holidays or takes a break.',
  },
  'book-group: Who wrote The Glass Orchard?': {
    words: 'The Glass Orchard author written by novel writer',
    answer: "The author of The Glass Orchard is named in the group's book notes.",
  },
  'book-group: Qui apporte à manger ?': {
    words: 'qui apporte manger nourriture apporter à manger snacks food who brings',
    answer: 'The notes name who brings food to the meeting.',
  },
  'book-group: Which e-reader does the group recommend?': {
    words: 'e-reader recommended device ereader recommendation Kindle Kobo group',
    answer: "The group's notes name the e-reader it recommends.",
  },
  'hiking-club: How much is the annual membership fee?': {
    words: 'annual membership fee subscription price per year cost',
    answer: "The annual membership fee is stated in the club's fees notes.",
  },
  'hiking-club: Who is the treasurer?': {
    words: 'treasurer club officer committee role who holds the purse',
    answer: "The treasurer is named among the club's committee officers.",
  },
  'hiking-club: How many seats does the minibus have?': {
    words: 'minibus seats seating capacity passengers vehicle',
    answer: "The minibus's seating capacity is given in the club's transport notes.",
  },
  'hiking-club: How much is the deposit for the Stonebeck hut?': {
    words: 'Stonebeck hut deposit booking fee bond',
    answer: 'The deposit for the Stonebeck hut is stated in the hut booking notes.',
  },
  'hiking-club: When is the deadline for the newsletter?': {
    words: 'newsletter deadline submission contributions copy due date',
    answer: "The newsletter deadline is given in the club's notes on the newsletter.",
  },
  'hiking-club: What does grade B mean?': {
    words: 'grade B grading walk difficulty grade rating scale',
    answer: "Grade B is the walk grading level described in the club's grading notes.",
  },
  'hiking-club: How long is the tunnel on the Old Railway route?': {
    words: 'Old Railway route tunnel length distance km walk',
    answer: 'The length of the tunnel on the Old Railway route is given in its route description.',
  },
  'hiking-club: What is the rule about dogs on walks?': {
    words: 'dogs dog rules walks pets leads on walks',
    answer: "The club's rule on dogs on walks is set out in its walking rules.",
  },
  'hiking-club: When was the minibus late?': {
    words: 'minibus late delay ran late transport timing',
    answer: 'The date the minibus was late is recorded in the report of that walk.',
  },
  "hiking-club: What happened to Petra's walking pole?": {
    words: 'Petra walking pole broken lost damaged incident',
    answer:
      "What happened to Petra's walking pole is recorded in the report of the walk where it occurred.",
  },
  'hiking-club: Who takes over the Wednesday evening walks?': {
    words: 'Wednesday evening walks take over leader handover',
    answer: 'The notes name who takes over the Wednesday evening walks.',
  },
  'hiking-club: When did we miss the bus?': {
    words: 'missed the bus missed coach late departure transport',
    answer: 'The date we missed the bus is recorded in the report of that walk.',
  },
  'hiking-club: Who has to approve it when the club spends a lot of money?': {
    words: 'spending approval committee large expense approve cost authorisation',
    answer: "Large spending is approved by the committee, as set out in the club's rules.",
  },
  'hiking-club: What are we covered for if someone has an accident on a walk?': {
    words: 'insurance cover accident liability walk injury public liability',
    answer:
      "The club's insurance covers members on walks in the case of an accident, as stated in its insurance notes.",
  },
  'hiking-club: What do I have to do before I can take a group out myself?': {
    words: 'leader training qualification before lead walk group first walks',
    answer:
      'Before leading a group, a member must complete the training or sign-off the club requires.',
  },
  'hiking-club: Which walk suits a beginner when the weather is very warm?': {
    words: 'beginner easy walk hot weather warm heat short route suitable',
    answer:
      'A short, easy walk with shade and water is the one suited to beginners in warm weather.',
  },
  'hiking-club: Which route should we avoid when it is blowing hard?': {
    words: 'wind strong gale exposed ridge route avoid blowing',
    answer: 'Exposed high routes should be avoided when strong winds are forecast.',
  },
  'hiking-club: Where is there no mobile reception?': {
    words: 'no mobile signal reception coverage dead zone',
    answer: 'The notes list the walks and places where there is no mobile reception.',
  },
  'hiking-club: How do we get back to the start from the one-way walk?': {
    words: 'one-way walk return back to start transport bus taxi linear route',
    answer:
      'From the one-way walk, the group returns to the start by the transport arranged in the route notes.',
  },
  'hiking-club: How many people can one leader take?': {
    words: 'group size ratio leader maximum walkers per leader limit',
    answer: 'The club sets a maximum number of walkers that one leader can take.',
  },
  'hiking-club: Why do we set off earlier in the cold months?': {
    words: 'early start winter daylight short days set off time earlier',
    answer: 'Walks set off earlier in the cold months to make the most of short daylight.',
  },
  'hiking-club: Can I get my money back if I cancel a coach trip?': {
    words: 'coach trip cancellation refund cancel booking money back',
    answer: 'Refunds for cancelled coach trips depend on the cancellation terms in the trip notes.',
  },
  'hiking-club: May I post pictures of members online?': {
    words: 'photographs members photos consent social media publish pictures',
    answer:
      "Member photos may be posted online only with the member's consent, as the club's photo policy states.",
  },
  'hiking-club: Has anyone been hurt on a walk?': {
    words: 'injury hurt accident incident first aid walk injured',
    answer: 'Any injuries on walks are recorded in the incident and walk reports.',
  },
  'hiking-club: Did we ever find something that somebody had lost?': {
    words: 'lost property found item left behind',
    answer: 'Lost items found on walks are recorded in the walk reports.',
  },
  'hiking-club: When did we have to go a longer way round because the path was shut?': {
    words: 'path closed diversion detour longer route shut',
    answer:
      "A walk had to take a longer way round when the path was closed, as noted in that walk's report.",
  },
  'hiking-club: Where could we not get a hot drink as planned?': {
    words: 'hot drink tea cafe café planned stop not open',
    answer: "A planned cafe stop had no hot drinks available, as recorded in that walk's report.",
  },
  'hiking-club: Was there ever trouble with farm animals?': {
    words: 'farm animals cattle bull sheep livestock trouble incident',
    answer: 'Trouble with farm animals is recorded in the walk reports, if it happened.',
  },
  'hiking-club: How much water does everyone have to carry in summer?': {
    words: 'water carry litres hydration summer heat',
    answer: 'Everyone must carry a set amount of water in summer, as the walking rules say.',
  },
  'hiking-club: Which outing was cut short by winter conditions?': {
    words: 'cut short winter conditions snow ice abandoned walk',
    answer: 'The walk that was cut short by snow and ice is named in its report.',
  },
  'hiking-club: Have we ever lost our way?': {
    words: 'lost our way navigation wrong path mistake lost',
    answer: 'Any occasion the group lost its way is recorded in the walk reports.',
  },
  'hiking-club: Did somebody bring a pet they could not control?': {
    words: 'dog out of control pet unruly off lead incident',
    answer: 'A dog the owner could not control on a walk is recorded in the walk reports.',
  },
  'hiking-club: Which walk had far too many people?': {
    words: 'crowded walk numbers overcrowded too many people',
    answer: 'The walk with far too many people is named in its report.',
  },
  'hiking-club: Did anyone go bathing where it is not allowed?': {
    words: 'swimming bathing lake river no swimming prohibited',
    answer: 'Bathing where it was not allowed is recorded in the walk reports.',
  },
  'hiking-club: Whose big birthday did we mark on a summit?': {
    words: 'birthday summit celebration party top mountain marked',
    answer: "A big birthday was marked on a summit, as recorded in that walk's report.",
  },
  "hiking-club: Where was the picture on the cover of December's newsletter taken?": {
    words: 'newsletter cover photo December picture taken location',
    answer:
      'The location of the December newsletter cover picture is credited in the newsletter notes.',
  },
  'hiking-club: Why was the hut weekend moved to the autumn?': {
    words: 'hut weekend moved autumn rescheduled postponed date change',
    answer: 'The hut weekend was moved to autumn for a reason given in the committee minutes.',
  },
  'hiking-club: Why does the club not carry a defibrillator?': {
    words: 'defibrillator AED not carried first aid kit decision',
    answer: 'The club does not carry a defibrillator, for the reason given in the first-aid notes.',
  },
  'hiking-club: Will the club help pay for my first-aid training?': {
    words: 'first-aid training course funding reimbursement pay members',
    answer: "The club's notes say whether it helps pay for first-aid training.",
  },
  'hiking-club: Who makes sure nobody is left behind at the rear?': {
    words: 'rear marshal sweep back of group tail end walker',
    answer: "The walk's rear marshal makes sure nobody is left behind at the back of the group.",
  },
  'hiking-club: At which meeting was the fee increase agreed?': {
    words: 'fee increase agreed meeting minutes committee vote date',
    answer: 'The fee increase was agreed at the committee meeting recorded in the minutes.',
  },
  'hiking-club: What is changing about where the website is hosted?': {
    words: 'website hosting move host provider change server',
    answer: "The website's hosting is changing to a new host, as the committee minutes record.",
  },
  'hiking-club: What is certificate RWF-11842?': {
    words: 'certificate RWF-11842 reference number',
    answer: "Certificate RWF-11842 is listed in the club's certificate records.",
  },
  'hiking-club: What was reported under reference FP-2291?': {
    words: 'FP-2291 reference report incident form',
    answer: "Reference FP-2291 is the reference of a report recorded in the club's notes.",
  },
  'hiking-club: On which walk did Imre and Solveig come along?': {
    words: 'Imre Solveig walk attended joined participants',
    answer: 'Imre and Solveig came along on the walks listed in the walk reports.',
  },
  'hiking-club: Who led the walk on 14 June 2025?': {
    words: '14 June 2025 walk leader led',
    answer: "The leader of the walk on 14 June 2025 is named in that walk's report.",
  },
  'hiking-club: What was the weather on the walk of 5 October 2024?': {
    words: '5 October 2024 walk weather conditions',
    answer: "The weather on the walk of 5 October 2024 is described in that walk's report.",
  },
  'hiking-club: How many walkers were out on 21 March 2026?': {
    words: '21 March 2026 walkers attendance numbers',
    answer: "The number of walkers on 21 March 2026 is recorded in that walk's report.",
  },
  "hiking-club: What was the club's bank balance in April 2025?": {
    words: 'bank balance April 2025 treasurer account finances',
    answer:
      "The club's bank balance in April 2025 is recorded in the committee minutes or treasurer's notes.",
  },
  'hiking-club: How many members did the club have in January 2026?': {
    words: 'January 2026 membership count number of members',
    answer: "The number of members in January 2026 is recorded in the club's membership notes.",
  },
  'hiking-club: What does the Ashdale car park cost now?': {
    words: 'Ashdale car park charge fee price',
    answer: "The current charge for the Ashdale car park is stated in the club's route notes.",
  },
  'hiking-club: How many seats did the coach to the coast have?': {
    words: 'coach to the coast seats capacity',
    answer: "The number of seats on the coach to the coast is recorded in that trip's notes.",
  },
  "hiking-club: Quanto costa l'iscrizione annuale?": {
    words: 'iscrizione annuale quota costo quota annuale',
    answer: "The annual membership fee is stated in the club's fees notes.",
  },
  'hiking-club: Dürfen Hunde mitkommen?': {
    words: 'Hunde dogs allowed Hund dog rules',
    answer: "The club's rule on whether dogs may come on walks is set out in its walking rules.",
  },
  'hiking-club: ¿Cuántas personas caben en el refugio?': {
    words: 'refugio capacidad personas plazas hut capacity sleeping places',
    answer: 'The number of people the hut can hold is stated in the hut notes.',
  },
  "hiking-club: Quelqu'un s'est-il blessé pendant une randonnée ?": {
    words: 'blessé randonnée accident blessure injury',
    answer: 'Any injury during a walk is recorded in the walk reports.',
  },
  "hiking-club: What is the club's policy on drones?": {
    words: 'drones drone policy UAV flying',
    answer: "The club's policy on drones is set out in its rules.",
  },
  'hiking-club: Who won the photo competition?': {
    words: 'photo competition winner photography contest',
    answer: "The winner of the photo competition is named in the club's notes.",
  },
  'hiking-club: Which map app do the leaders use?': {
    words: 'map app navigation leaders OS Maps app',
    answer: "The leaders' recommended map app is named in the club's navigation notes.",
  },
}
