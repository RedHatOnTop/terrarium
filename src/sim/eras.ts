// The eight ages. Discoveries fire at fixed fractions of era progress and feed the
// chronicle, the toast, and the cinematic camera.
//
// `hours` is no longer a clock. An age ends when the town has thought its way to the
// end of it — `insight` worth of it, put there by people standing in the square
// talking — so `hours` is now only the design anchor the costs were tuned against:
// what a town that keeps itself fed and built takes, at 1×. A town that keeps
// burning down takes longer. It still gets there. Nothing here can go backwards.

export interface Discovery {
  at: number;      // era progress fraction [0,1] where this fires
  text: string;    // chronicle line
  poi?: 'center' | 'shore' | 'peak' | 'forest' | 'wonder';
}

export interface EraDef {
  id: string;
  name: string;
  epithet: string;
  hours: number;          // design anchor: real hours at 1× for a well-run town
  insight: number;        // what the age actually costs, in insight
  yieldMul: number;       // what the age's tools do to a pair of hands
  popCap: number;
  yearsSpanned: number;   // cosmetic year counter advance across the era
  startYear: number;      // cosmetic display year at era start (negative = BCE)
  houseSlots: number;     // cumulative building slots unlocked by era end
  farmSlots: number;      // cumulative farm/utility slots
  discoveries: Discovery[];
}

export const ERAS: EraDef[] = [
  {
    id: 'dawn', name: 'The Dawn', epithet: 'before words, before fire',
    hours: 2, insight: 348, yieldMul: 1.00, popCap: 12, yearsSpanned: 40000, startYear: -50000,
    houseSlots: 0, farmSlots: 0,
    discoveries: [
      { at: 0.12, text: 'The troop shelters beneath the old cliff.', poi: 'peak' },
      { at: 0.30, text: 'A stick becomes a tool.', poi: 'forest' },
      { at: 0.52, text: 'Clams pried from the shallows — the sea can feed.', poi: 'shore' },
      { at: 0.74, text: 'Fire is carried home from a lightning-struck tree.', poi: 'center' },
      { at: 0.92, text: 'Around the flames, the first stories are told.', poi: 'center' },
    ],
  },
  {
    id: 'stone', name: 'The Stone Age', epithet: 'flint, hide and firelight',
    hours: 4, insight: 1534, yieldMul: 1.35, popCap: 28, yearsSpanned: 6000, startYear: -10000,
    houseSlots: 6, farmSlots: 1,
    discoveries: [
      { at: 0.10, text: 'Hides stretched over bent boughs — the first huts.', poi: 'center' },
      { at: 0.28, text: 'Flint knapped into blades and scrapers.', poi: 'center' },
      { at: 0.46, text: 'A hunter paints an aurochs on the cave wall.', poi: 'peak' },
      { at: 0.64, text: 'The dead are laid to rest with flowers.', poi: 'forest' },
      { at: 0.82, text: 'A wolf pup sleeps by the fire. It will stay.', poi: 'center' },
      { at: 0.95, text: 'Seeds dropped by the midden begin to sprout.', poi: 'wonder' },
    ],
  },
  {
    id: 'agrarian', name: 'The Agrarian Age', epithet: 'the land learns to give',
    hours: 5, insight: 5289, yieldMul: 1.90, popCap: 60, yearsSpanned: 3000, startYear: -4000,
    houseSlots: 14, farmSlots: 6,
    discoveries: [
      { at: 0.10, text: 'Rows of einkorn sown in the river loam.', poi: 'wonder' },
      { at: 0.26, text: 'Clay coils become pots; pots hold plenty.', poi: 'center' },
      { at: 0.42, text: 'A loom clacks — the first woven cloth.', poi: 'center' },
      { at: 0.58, text: 'A well is dug at the village heart.', poi: 'center' },
      { at: 0.74, text: 'Barley left too long in water becomes... interesting.', poi: 'center' },
      { at: 0.90, text: 'The harvest festival — everyone dances.', poi: 'center' },
    ],
  },
  {
    id: 'ancient', name: 'The Ancient Age', epithet: 'stone remembers names',
    hours: 6, insight: 14310, yieldMul: 2.70, popCap: 120, yearsSpanned: 1500, startYear: -1000,
    houseSlots: 24, farmSlots: 10,
    discoveries: [
      { at: 0.10, text: 'Copper and tin meet in the crucible: bronze.', poi: 'center' },
      { at: 0.25, text: 'Marks pressed in clay begin to speak — writing.', poi: 'wonder' },
      { at: 0.42, text: 'A sail catches the offshore wind.', poi: 'shore' },
      { at: 0.58, text: 'A temple of white columns rises on the hill.', poi: 'wonder' },
      { at: 0.74, text: 'Stargazers chart the slow wheel of heaven.', poi: 'peak' },
      { at: 0.90, text: 'An aqueduct carries the spring to the square.', poi: 'center' },
    ],
  },
  {
    id: 'medieval', name: 'The Medieval Age', epithet: 'bells over timbered roofs',
    hours: 6, insight: 29574, yieldMul: 3.90, popCap: 220, yearsSpanned: 900, startYear: 500,
    houseSlots: 36, farmSlots: 14,
    discoveries: [
      { at: 0.10, text: 'A windmill turns its face to the weather.', poi: 'wonder' },
      { at: 0.26, text: 'The bell tower rings the hours across the fields.', poi: 'wonder' },
      { at: 0.42, text: 'Glassblowers coax light into colored panes.', poi: 'center' },
      { at: 0.58, text: 'A market charter — stalls crowd the square.', poi: 'center' },
      { at: 0.74, text: 'Movable type: a page a minute, a library a year.', poi: 'center' },
      { at: 0.90, text: 'Star charts and sea charts meet; the world grows round.', poi: 'shore' },
    ],
  },
  {
    id: 'industrial', name: 'The Industrial Age', epithet: 'iron lungs, steam breath',
    hours: 6, insight: 62547, yieldMul: 6.00, popCap: 400, yearsSpanned: 160, startYear: 1760,
    houseSlots: 48, farmSlots: 16,
    discoveries: [
      { at: 0.10, text: 'A kettle’s complaint is harnessed: the steam engine.', poi: 'wonder' },
      { at: 0.26, text: 'Rails stitch the island together.', poi: 'center' },
      { at: 0.42, text: 'Gaslight, then arc light, then the bulb.', poi: 'center' },
      { at: 0.58, text: 'A voice crosses a wire.', poi: 'center' },
      { at: 0.74, text: 'Vaccines — the fevers lose their grip.', poi: 'center' },
      { at: 0.90, text: 'A moving picture flickers in a darkened hall.', poi: 'center' },
    ],
  },
  {
    id: 'modern', name: 'The Modern Age', epithet: 'glass, signal and flight',
    hours: 6, insight: 141226, yieldMul: 9.50, popCap: 700, yearsSpanned: 100, startYear: 1920,
    houseSlots: 58, farmSlots: 16,
    discoveries: [
      { at: 0.10, text: 'A machine heavier than air refuses to fall.', poi: 'shore' },
      { at: 0.26, text: 'Towers of glass catch the morning.', poi: 'wonder' },
      { at: 0.42, text: 'Rooms of humming valves learn arithmetic.', poi: 'center' },
      { at: 0.58, text: 'Every library, every letter, one network.', poi: 'center' },
      { at: 0.74, text: 'A footprint in gray dust, relayed live.', poi: 'peak' },
      { at: 0.90, text: 'The genome, read end to end.', poi: 'center' },
    ],
  },
  {
    id: 'hyper', name: 'The Luminous Age', epithet: 'the city dreams in light',
    hours: 8, insight: 434776, yieldMul: 15.00, popCap: 1200, yearsSpanned: 300, startYear: 2040,
    houseSlots: 66, farmSlots: 16,
    discoveries: [
      { at: 0.08, text: 'A star is kindled in a bottle: fusion.', poi: 'wonder' },
      { at: 0.20, text: 'The arcology opens its thousand gardens.', poi: 'wonder' },
      { at: 0.34, text: 'Minds of light keep the old ones company.', poi: 'center' },
      { at: 0.48, text: 'Weather, gently asked, agrees to cooperate.', poi: 'peak' },
      { at: 0.62, text: 'Gliders ride the gravity lanes between spires.', poi: 'center' },
      { at: 0.76, text: 'The reefs replanted, the skies full of birds again.', poi: 'shore' },
      { at: 0.90, text: 'A seed-ship clears the harbor of the sky.', poi: 'peak' },
      { at: 0.99, text: 'And still, every evening, they gather to watch the sun set.', poi: 'shore' },
    ],
  },
];

export const FINAL_ERA = ERAS.length - 1;
