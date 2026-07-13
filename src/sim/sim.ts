// The simulation. Owns all state that persists; the render layer is a pure view of
// this. Design rule: there are no failure states — the civilization only ever moves
// forward. Weather and fire are spectacle, not punishment.
//
// The people used to be scenery. `eraProgress += dt / era.hours` was the whole engine:
// the age turned on a wall clock, population was a logistic curve on that same clock,
// and the villagers were *derived* from population and then sent to mime at whatever
// the clock had already decided. A scaffold finished in twenty-two seconds with nobody
// standing at it. A fire went out in thirty with nobody fighting it. You could delete
// every agent and the town would still reach the stars on schedule.
//
// Now it runs the other way, and every arrow points back at a person:
//
//     labour → food     → population → labour       (the engine)
//     labour → material → buildings  → seats        (the multiplier: places to work)
//     labour → insight  → the age    → yieldMul     (the ladder: tools per hand)
//
// There is no clock left. `eraProgress` is a *reading* — insight over what the age
// costs — and insight only exists because somebody is standing in the square arguing
// about it. Who stands where is decided by src/sim/jobs.ts: a pressure vector and a
// water-fill allocator, no learning, no model, no lookahead. Everything the town
// appears to intend is that one function reacting to a shortage.
//
// Forward-only still holds, and it is a property of the design, not an accident: the
// square always has seats, study pressure never falls to zero, and the allocator can
// never hand out zero hands while hands exist. Starve the town and the age still
// turns — slowly, because it is thinking on an empty stomach.

import { ERAS, FINAL_ERA, type EraDef } from './eras';
import { World, WATER_LEVEL } from './world';
import { mulberry32 } from './rng';
import {
  KINDS, KI, NKIND, tally, allocate, aptitudes,
  YIELD, EAT, GRANARY, FOOD_CAP, MAT_CAP, SKILL_CAP, SKILL_RATE, SITE_WORK, SITE_COST,
  type JobKind, type Opening, type Tally,
} from './jobs';

export type WeatherKind = 'clear' | 'rain' | 'storm' | 'drought' | 'snowmelt';
export type PoiKey = 'center' | 'shore' | 'peak' | 'forest' | 'wonder';

export interface SimEvents {
  // `by` is the villager the chronicle credits: the best pair of hands that was
  // standing at the thing when it happened. Absent when nobody was.
  discovery: { text: string; poi: PoiKey; eraIndex: number; by?: string };
  era: { era: EraDef; index: number };
  weather: { kind: WeatherKind };
  built: { slotIdx: number; wonder: boolean; by?: string };
  fire: { slotIdx: number };
  fireOut: { slotIdx: number };
  lightning: { ignited: boolean };
  festival: { season: number };
  offline: { seconds: number; erasGained: number; discoveries: number };
}

type Handler<K extends keyof SimEvents> = (e: SimEvents[K]) => void;

export class Bus {
  private handlers = new Map<string, Set<Function>>();
  on<K extends keyof SimEvents>(k: K, fn: Handler<K>) {
    if (!this.handlers.has(k)) this.handlers.set(k, new Set());
    this.handlers.get(k)!.add(fn);
  }
  emit<K extends keyof SimEvents>(k: K, e: SimEvents[K]) {
    this.handlers.get(k)?.forEach(fn => fn(e));
  }
}

export type BuildingPhase = 'hidden' | 'scaffold' | 'built' | 'burning' | 'rebuilding';

export interface BuildingState {
  slotIdx: number;
  phase: BuildingPhase;
  tier: number;       // era index of current appearance
  t: number;          // phase-local progress [0,1]
  upgradeAt: number;  // era progress at which this building upgrades to current era
  work: number;       // worker-seconds this site needs; t is workDone/work
  cost: number;       // timber it wants before a single hand will lift a beam
  paid: boolean;      // ...and whether the yard has handed it over
}

export type AgentTask =
  'wander' | 'forage' | 'build' | 'farm' | 'social' | 'douse' | 'celebrate' | 'sleep'
  | 'sitfire' | 'fish' | 'stroll' | 'tend' | 'haul' | 'study';

export interface PlantedTree { x: number; z: number; age: number; }

export interface Agent {
  x: number; z: number;
  tx: number; tz: number;
  heading: number;
  speed: number;
  task: AgentTask;
  linger: number;       // seconds left standing at target
  jobSeed: number;      // stable per-agent random
  /** What this pair of hands is naturally good at. Fixed at birth, from jobSeed. */
  apt: Float32Array;
  /** What it has got good at by doing. This is why one villager is not another. */
  skill: Float32Array;
  jobKind: JobKind | null;   // null = off duty (asleep, dancing, wandering)
  jobId: number;             // the opening being held, -1 for none
  jobSlot: number;           // that opening's building, -1 for a wild site
  /** Who she is. A town of anonymous instances is a screensaver with extra steps —
   *  you cannot be told that somebody raised the temple if nobody is anybody. */
  name: string;
  /** What she has actually put into the world, per kind, over her whole life. The
   *  units are the yield's own: bushels, logs, worker-seconds, insight. */
  ledger: Float32Array;
}

// A name is one of 24 × 20 = 480 possibilities, drawn off the same stable seed as
// the aptitudes, so a villager keeps her name across a save and across an era.
const NAME_A = [
  'A', 'Ka', 'Ta', 'Mi', 'Sa', 'Ru', 'Ve', 'Lo', 'Ni', 'Ha', 'Ur', 'Se',
  'Ba', 'Yo', 'Da', 'Fen', 'Ma', 'Or', 'Tul', 'Es', 'Ri', 'Nu', 'Kel', 'Ash',
];
const NAME_B = [
  'lun', 'ren', 'mir', 'sha', 'dor', 'vek', 'tia', 'nor', 'sel', 'wyn',
  'kai', 'rin', 'gal', 'the', 'mos', 'vay', 'len', 'ura', 'sik', 'nara',
];

function nameOf(seed: number): string {
  let h = Math.imul((seed * 0x7fffffff) | 0, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x165667b1);
  h = (h ^ (h >>> 13)) >>> 0;
  return NAME_A[h % NAME_A.length] + NAME_B[(h >>> 8) % NAME_B.length];
}

/** What the town would call her, if it had to put it on one line. */
export interface Card {
  name: string;
  trade: JobKind | null;
  mastery: string;        // rookie … master, off the skill she has in that trade
  doing: AgentTask;
  tally: number;          // her lifetime output in that trade
}

const MASTERY = ['a pair of hands', 'a hand', 'a journeyman', 'a master'];

const TASK_OF: Record<JobKind, AgentTask> = {
  farm: 'farm', fish: 'fish', forage: 'forage', haul: 'haul',
  build: 'build', study: 'study', douse: 'douse',
};

const DAY_LEN = 180;      // real seconds per in-world day at visual speed 1
const YEAR_DAYS = 8;      // in-world days per season cycle year
const SAVE_KEY = 'terrarium-save-v2';
const OFFLINE_CAP = 12 * 3600;
const BURN_ALONE = 90;    // seconds for an unfought fire to gutter out by itself
export const AGENT_CAP = 240;

/** Of the whole roster, the share actually standing at a station right now: the rest
 *  are asleep, walking there, or between jobs. Measured — it is the mean of
 *  `handsByPhase` times `staffed`. Upkeep is priced against it. */
const WORK_DAY = 0.40;

export class Sim {
  readonly world: World;
  readonly bus = new Bus();

  eraIndex = 0;
  pop = 6;
  year = ERAS[0].startYear;
  dayPhase = 0.3;      // 0 = midnight, 0.5 = noon
  seasonPhase = 0.05;  // 0 spring → 0.25 summer → 0.5 autumn → 0.75 winter
  speed = 1;

  /** The three stocks. Nothing puts anything in them except a person at a station. */
  food = 30;
  material = 0;
  insight = 0;

  weather: WeatherKind = 'clear';
  weatherT = 60;             // seconds until next weather roll
  lightningT = 0;            // >0 while a flash is live
  rainbow = 0;               // [0,1] intensity, decays

  festival = false;          // lantern-dance evening after each season turn
  blessT = 0;                // player blessing: builds hurry for a while
  planted: PlantedTree[] = [];
  private festivalPending = false;
  private lastSeason = -1;
  private fishSpot: { x: number; z: number } | null = null;
  private groves: { x: number; z: number }[] | null = null;

  /** When true (URL time-travel), never touch the real save. */
  ephemeral = false;
  /** Suppress events while integrating hours of absence in sixty-second gulps. */
  private quiet = false;
  /** Whose turn it is to be on shift while nobody is watching — see attribute(). */
  private shiftCursor = 0;

  buildings: BuildingState[] = [];
  agents: Agent[] = [];

  // ---- the job board -------------------------------------------------------
  private board: Opening[] = [];
  private boardT = 0;
  private seats: Tally = tally();
  private press: Tally = tally();
  private quota: Tally = tally();      // how many hands each kind is allowed
  private filled: Tally = tally();     // how many it has
  private crowdApt: Tally = tally(1);  // mean aptitude across the whole roster

  // What the offline estimator cannot derive and so must be told. All EWMAs, with a
  // time constant measured in days — a save written at midnight must not convince the
  // estimator that nobody in this town has ever worked.
  //
  // The starting values are not guesses. They are what these converge to, measured over
  // four islands and twenty-four sim-hours apiece; a town closed and reopened before it
  // has lived long enough to measure its own habits gets the average town's.
  /** Of the whole roster, the fraction the allocator has to hand — everyone not asleep,
   *  dancing or watching the sunset, including whoever is between jobs — sampled in
   *  eight buckets across the day.
   *
   *  It has to be a *profile* and not an average, and the reason is Jensen: allocate()
   *  is not linear in the size of the workforce, because seats run out. At noon the
   *  square is full and the surplus thinkers spill into the fields; at three in the
   *  morning six people are awake and nothing is full. Feeding the estimator one
   *  day-averaged headcount asks it what a town of half-strength does all day long,
   *  which is a town that is never seat-limited, which is a town that out-thinks the
   *  real one — by a whole age over a long absence. So the estimator integrates the
   *  day in eight bites instead, and the two curves come back together. */
  private handsByPhase = new Float32Array([0.19, 0.13, 0.35, 0.65, 0.85, 0.92, 0.81, 0.41]);
  /** Per hand the allocator assigns to a kind of work, how much of a hand ends up
   *  standing at a station doing it. Never one, and the shortfall has two halves.
   *
   *  Half is the walk: the square is in the middle of town and a woodcutter's tree is
   *  ninety metres out, so it has to be measured *per kind* — pooling the two overstates
   *  every distant job by a fifth.
   *
   *  The other half is that the town never quite fills its own board. A villager only
   *  looks up when her shift ends, so a seat that opened a moment ago stays empty for a
   *  moment; and a villager who finds every seat she wants spoken for wanders, while
   *  still counting as a hand the allocator has to place. Measured: the town seats 86%
   *  of the thinkers its own allocator asked for, and 67% of the builders. Dividing by
   *  the quota rather than by the people already holding the job is what puts that
   *  shortfall into the number — and it was the whole of the 20% by which the offline
   *  estimator used to out-think the live town. */
  private staffed: Tally = { farm: 0.53, fish: 0.38, forage: 0.67, haul: 0.66, build: 0.22, study: 0.61, douse: 0.42 };
  /** How much better the people who actually take a given job are at it than the town
   *  average — cohort mean(apt × skill) over crowd mean(apt × skill).
   *
   *  Two subtleties, both learned from a live-versus-offline disagreement. It has to be
   *  the mean of the *product*, because aptitude and skill are correlated inside a
   *  cohort: the allocator hands the furrow to whoever is best at furrows and she then
   *  gets better at furrows, so mean(apt)·mean(skill) understates the crop by a fifth.
   *  And it has to be stored as a *ratio* rather than an absolute, because the crowd's
   *  skill keeps climbing while you are away and a frozen absolute would leave the
   *  offline town rookie for ever. The ratio is stable; the crowd term is recomputed. */
  private sel: Tally = { farm: 1.06, fish: 1.06, forage: 1.07, haul: 1.05, build: 1.07, study: 1.02, douse: 1.06 };

  private discFired: number[] = ERAS.map(() => 0);
  private rand: () => number;
  private saveTimer = 0;

  constructor() {
    const saved = this.loadRaw();
    const seed = saved?.seed ?? ((Math.random() * 0xffffffff) >>> 0);
    this.world = new World(seed);
    this.rand = mulberry32(seed ^ 0x5eed);
    this.buildings = this.world.slots.map((_, i) => ({
      slotIdx: i, phase: 'hidden' as BuildingPhase, tier: 0, t: 0, upgradeAt: 0,
      work: 1, cost: 0, paid: false,
    }));
    if (saved) this.restore(saved);
    this.syncAgentCount();
    this.rebuildBoard();
  }

  get era(): EraDef { return ERAS[this.eraIndex]; }

  /** The bar in the corner. It is a reading, not a timer: this is how much of the
   *  age the town has actually worked out. */
  get eraProgress(): number { return Math.min(1, this.insight / this.era.insight); }

  /** How full the granary is, as the town would judge it. Drives growth and hunger. */
  get fed(): number { return clamp(this.food / Math.max(1, this.pop * GRANARY), 0, 1); }

  /** How full the timber yard is. Every frame in town was paid for out of this. */
  get yard(): number { return clamp(this.material / (30 + this.pop * MAT_CAP), 0, 1); }

  /**
   * Where the town's hands are, right now, as shares of the hands that are working.
   *
   * The only honest window on the engine, and the only quantity in the whole economy
   * that keeps moving: this town does not starve by design, so a granary gauge reads
   * full 99% of the arc and teaches nobody anything. The split does not. It swings to
   * the fields when the stores run low, it slams onto a roof when one catches, and when
   * the town is fat and safe it drifts into the square — which is the exact moment the
   * age bar starts to climb, because the square is the only place the age comes from.
   */
  get hands(): { at: number; food: number; wood: number; frame: number; think: number } {
    const f = this.filled;
    const at = f.farm + f.fish + f.forage + f.haul + f.build + f.study + f.douse;
    if (at < 1) return { at: 0, food: 0, wood: 0, frame: 0, think: 0 };
    return {
      at,
      food: (f.farm + f.fish + f.forage) / at,
      wood: f.haul / at,
      frame: (f.build + f.douse) / at,
      think: f.study / at,
    };
  }

  get isNight(): boolean { return this.dayPhase < 0.23 || this.dayPhase > 0.79; }
  get season(): number { return Math.floor(this.seasonPhase * 4) % 4; }

  private signal<K extends keyof SimEvents>(k: K, e: SimEvents[K]) {
    if (!this.quiet) this.bus.emit(k, e);
  }

  /** Catch up after the tab was hidden. The same economy runs, in sixty-second
   *  gulps, off the same allocator — see coarse(). */
  catchUp(seconds: number, cap = 3600 * 4) {
    let left = Math.min(seconds, cap) * this.speed;
    this.quiet = true;
    while (left > 0) {
      const step = Math.min(left, 60);
      this.coarse(step);
      left -= step;
    }
    this.quiet = false;
  }

  // ---- main tick -----------------------------------------------------------

  update(dtReal: number) {
    const raw = Math.min(dtReal, 0.1);
    const dt = raw * this.speed;                        // sim seconds: the economy
    const vdt = raw * Math.min(this.speed, 5);          // the sun and the seasons
    const mdt = raw * Math.min(this.speed, 3);          // legs, so nobody strobes

    this.dayPhase = (this.dayPhase + vdt / DAY_LEN) % 1;
    this.seasonPhase = (this.seasonPhase + vdt / (DAY_LEN * YEAR_DAYS)) % 1;

    // Agents walk on mdt and produce on dt. The gap is deliberate and it is what
    // keeps the books straight: a villager's *duty cycle* — the share of her day
    // spent standing at a station rather than walking to one — is the same at 1×
    // and at 10×, so output per sim-second does not change when you pull the slider,
    // only how many sim-seconds go by. Integrate the work on mdt instead and the
    // whole economy silently throttles at 3×.
    this.updateAgents(mdt, dt);
    this.updateBuildings(dt);
    this.consume(dt);
    this.advance();
    this.updateWeather(vdt);

    if (this.blessT > 0) this.blessT -= vdt;
    for (const p of this.planted) p.age += vdt;

    // festival: the evening after each season turns, the town dances
    const season = this.season;
    if (this.lastSeason === -1) this.lastSeason = season;
    if (season !== this.lastSeason) { this.lastSeason = season; this.festivalPending = true; }
    const eveningWindow = this.dayPhase > 0.80 && this.dayPhase < 0.955;
    if (this.festivalPending && eveningWindow && !this.festival) {
      this.festival = true;
      this.festivalPending = false;
      this.bus.emit('festival', { season });
    }
    if (this.festival && !eveningWindow) this.festival = false;

    this.saveTimer += dtReal;
    if (this.saveTimer > 20) { this.saveTimer = 0; this.save(); }
  }

  /** The town eats, then grows on what is left over. A famine slows the cradle; it
   *  never empties it. `pop` has a floor of six and no term anywhere can subtract. */
  private consume(dt: number) {
    this.food = clamp(this.food - this.pop * EAT * dt, 0, this.pop * GRANARY * FOOD_CAP);
    this.material = Math.min(this.material, 30 + this.pop * MAT_CAP);
    const era = this.era;
    const r = 5 / (era.hours * 3600);
    this.pop = Math.max(6, this.pop + r * this.pop * (1 - this.pop / era.popCap) * this.fed * dt);
  }

  /** Era bookkeeping. It reads the insight stock; it does not fill it. */
  private advance() {
    this.syncAgentCount();

    const era = this.era;
    while (this.discFired[this.eraIndex] < era.discoveries.length) {
      const d = era.discoveries[this.discFired[this.eraIndex]];
      if (this.eraProgress < d.at) break;
      this.discFired[this.eraIndex]++;
      this.signal('discovery', {
        text: d.text, poi: d.poi ?? 'center', eraIndex: this.eraIndex,
        by: this.creditNear(this.world.townX, this.world.townZ, 'study'),
      });
      if (d.poi === 'wonder') this.unlockWonder(this.eraIndex);
    }

    this.unlockSlots();
    this.rollUpgrades();

    if (this.eraProgress >= 1 && this.eraIndex < FINAL_ERA) {
      this.eraIndex++;
      this.insight = 0;
      this.scheduleUpgrades();
      this.signal('era', { era: this.era, index: this.eraIndex });
    }
    // the year is a readout of the age, so it can never disagree with the plaque
    this.year = this.era.startYear + this.era.yearsSpanned * this.eraProgress;
  }

  private slotTarget(kind: 'house' | 'farm'): number {
    const era = this.era;
    const prev = this.eraIndex > 0 ? ERAS[this.eraIndex - 1] : null;
    const from = prev ? (kind === 'house' ? prev.houseSlots : prev.farmSlots) : 0;
    const to = kind === 'house' ? era.houseSlots : era.farmSlots;
    return Math.floor(from + (to - from) * Math.min(1, this.eraProgress / 0.9));
  }

  /** What a site costs to raise, in hands and in timber. Both grow with the age —
   *  a luminous spire is not a hide tent — but the *yield* multiplier deliberately
   *  does not apply to building. Better tools raise a grander wall, not a faster one,
   *  which is the only reason a scaffold is still something you can watch go up in
   *  the last age instead of a pop and a puff of dust. */
  private budget(b: BuildingState) {
    const kind = this.world.slots[b.slotIdx].kind;
    const scale = 1 + this.eraIndex * 0.55;
    b.work = SITE_WORK[kind] * scale;
    b.cost = SITE_COST[kind] * scale;
    b.paid = false;
    b.t = 0;
  }

  private unlockSlots() {
    for (const kind of ['house', 'farm'] as const) {
      const want = this.slotTarget(kind);
      let have = 0;
      for (const b of this.buildings) {
        if (this.world.slots[b.slotIdx].kind !== kind) continue;
        if (b.phase !== 'hidden') { have++; continue; }
        if (have < want) {
          have++;
          b.phase = 'scaffold';
          b.tier = this.eraIndex;
          this.budget(b);
        }
      }
    }
  }

  private unlockWonder(eraIdx: number) {
    for (const b of this.buildings) {
      const s = this.world.slots[b.slotIdx];
      if (s.kind === 'wonder' && s.wonderEra === eraIdx && b.phase === 'hidden') {
        b.phase = 'scaffold';
        b.tier = eraIdx;
        this.budget(b);
      }
    }
  }

  /** On era change, every standing house/farm gets a random moment during the new
   *  era at which it re-scaffolds into the new look. Wonders never change: they stay
   *  as monuments of their age. */
  private scheduleUpgrades() {
    for (const b of this.buildings) {
      const s = this.world.slots[b.slotIdx];
      if (s.kind === 'wonder') continue;
      if (b.phase === 'built' && b.tier < this.eraIndex) {
        b.upgradeAt = 0.08 + this.rand() * 0.55;
      }
    }
  }

  private rollUpgrades() {
    for (const b of this.buildings) {
      const s = this.world.slots[b.slotIdx];
      if (s.kind === 'wonder' || b.phase !== 'built') continue;
      if (b.tier < this.eraIndex && this.eraProgress >= b.upgradeAt) {
        b.phase = 'scaffold';
        b.tier = this.eraIndex;
        this.budget(b);
      }
    }
  }

  /**
   * Sites draw timber from the yard, and fires burn down.
   *
   * A scaffold does not advance here. It advances in contribute(), one builder-second
   * at a time, and only after the yard has paid for it — an unpaid frame just stands
   * there waiting for the woodcutters, which the scaffold mesh already reads as. That
   * pause is not a stall: the shortfall is exactly what drives haul pressure, so the
   * town's answer to a frame it cannot afford is to walk into the forest.
   */
  private updateBuildings(dt: number) {
    for (const b of this.buildings) {
      if (b.phase === 'scaffold' || b.phase === 'rebuilding') {
        if (!b.paid && this.material >= b.cost) {
          this.material -= b.cost;
          b.paid = true;
        }
        if (b.t >= 1) {
          const s = this.world.slots[b.slotIdx];
          const wonder = s.kind === 'wonder';
          // credit before the phase flips: the moment it is `built` the seats vanish
          // off the board and the crew scatters, and there is nobody left to name
          const by = wonder ? this.creditNear(s.x, s.z, 'build') : undefined;
          b.phase = 'built'; b.t = 0;
          this.signal('built', { slotIdx: b.slotIdx, wonder, by });
        }
      } else if (b.phase === 'burning') {
        b.t += dt / BURN_ALONE;     // dousers pour into the same t, in contribute()
        if (b.t >= 1) {
          b.phase = 'rebuilding';
          this.budget(b);           // and the town pays for the timber a second time
          this.signal('fireOut', { slotIdx: b.slotIdx });
        }
      }
    }
  }

  // ---- weather -------------------------------------------------------------

  private updateWeather(vdt: number) {
    this.weatherT -= vdt;
    if (this.lightningT > 0) this.lightningT -= vdt;
    if (this.rainbow > 0) this.rainbow = Math.max(0, this.rainbow - vdt / 40);

    if (this.weather === 'storm' && this.lightningT <= 0 && Math.random() < vdt * 0.12) {
      this.lightningT = 0.4 + Math.random() * 0.4;
      // rare: a strike sets a standing building alight (it always gets rebuilt)
      const ignited = Math.random() < 0.10;
      if (ignited) this.igniteRandomBuilding();
      this.bus.emit('lightning', { ignited });
    }

    if (this.weatherT <= 0) {
      const prev = this.weather;
      const summer = this.season === 1;
      const roll = Math.random();
      let next: WeatherKind = 'clear';
      if (roll < 0.16) next = 'storm';
      else if (roll < 0.45) next = 'rain';
      else if (roll < 0.5 && summer) next = 'drought';
      this.weather = next;
      this.weatherT = next === 'clear' ? 90 + Math.random() * 180
        : next === 'drought' ? 120 + Math.random() * 120
        : 45 + Math.random() * 75;
      if ((prev === 'rain' || prev === 'storm') && next === 'clear' && !this.isNight) {
        this.rainbow = 1;
      }
      if (next !== prev) this.bus.emit('weather', { kind: next });
    }
  }

  igniteRandomBuilding() {
    const candidates = this.buildings.filter(b =>
      b.phase === 'built' && this.world.slots[b.slotIdx].kind === 'house' && b.tier < 6);
    if (!candidates.length) return;
    const b = candidates[(Math.random() * candidates.length) | 0];
    b.phase = 'burning'; b.t = 0;

    // Post the seats *now* rather than on the next board tick, then raise the alarm:
    // nobody looks up from a furrow of their own accord until their shift ends, and a
    // house that takes ninety seconds to burn cannot wait out a twenty-second shift.
    // Order matters — the openings must exist before anyone is told to go and think
    // again, or the whole street files back out to the fields.
    this.rebuildBoard();
    const s = this.world.slots[b.slotIdx];
    for (const a of this.agents) {
      if (a.task === 'sleep' || a.task === 'celebrate') continue;
      if (Math.hypot(a.x - s.x, a.z - s.z) < 110 && Math.random() < 0.65) this.rethink(a);
    }
    this.bus.emit('fire', { slotIdx: b.slotIdx });
  }

  // ---- the job board --------------------------------------------------------

  /** The trees the town actually works: close enough to carry a log back from. */
  private grove(): { x: number; z: number }[] {
    if (this.groves) return this.groves;
    const near = this.world.trees
      .filter(t => t.townDist > 14 && t.townDist < 95)
      .sort((a, b) => a.townDist - b.townDist)
      .slice(0, 18)
      .map(t => ({ x: t.x, z: t.z }));
    this.groves = near.length ? near
      : [{ x: this.world.townX + 20, z: this.world.townZ + 20 }];
    return this.groves;
  }

  /** Last dry step on the shore walk — where the anglers stand. */
  private fishingSpot(): { x: number; z: number } {
    if (this.fishSpot) return this.fishSpot;
    const sh = this.world.pois.shore;
    let x = sh.x, z = sh.z;
    const back = Math.atan2(this.world.townZ - sh.z, this.world.townX - sh.x);
    for (let k = 0; k < 12 && !this.world.isLand(x, z, 1.0); k++) {
      x += Math.cos(back) * 2; z += Math.sin(back) * 2;
    }
    this.fishSpot = { x, z };
    return this.fishSpot;
  }

  /**
   * Every place in the world a pair of hands could go, right now.
   *
   * One enumeration, two readers: the live board takes the openings, the offline
   * estimator takes only the seat counts. They cannot drift apart because there is
   * nothing to drift — it is the same walk over the same buildings.
   */
  private enumerate(emit: (kind: JobKind, key: number, x: number, z: number, seats: number, slot: number) => void) {
    for (const b of this.buildings) {
      const s = this.world.slots[b.slotIdx];
      if (b.phase === 'burning') {
        emit('douse', b.slotIdx, s.x, s.z, 8, b.slotIdx);
      } else if ((b.phase === 'scaffold' || b.phase === 'rebuilding') && b.paid) {
        emit('build', b.slotIdx, s.x, s.z, 5, b.slotIdx);
      } else if (b.phase === 'built') {
        if (s.kind === 'farm') emit('farm', b.slotIdx, s.x, s.z, 4, b.slotIdx);
        // a wonder is a place to think: a hearth, a library, a fusion hall
        else if (s.kind === 'wonder') emit('study', b.slotIdx, s.x, s.z, 4, b.slotIdx);
      }
    }
    // The square. Whatever else the town has, it always has this, and that single
    // fact is what makes forward-only a theorem rather than a hope: there is always
    // somewhere to think, so insight always rises, so the age always turns.
    emit('study', 90000, this.world.townX, this.world.townZ,
      4 + this.eraIndex * 2 + Math.floor(this.pop / 30), -1);

    if (this.eraIndex >= 1) {
      const sp = this.fishingSpot();
      emit('fish', 90001, sp.x, sp.z, 6, -1);
    }
    const grove = this.grove();
    for (let i = 0; i < grove.length; i++) {
      emit('haul', 50000 + i, grove[i].x, grove[i].z, 2, -1);
      emit('forage', 51000 + i, grove[i].x, grove[i].z, 2, -1);
    }
  }

  private seatCount(): Tally {
    const t = tally();
    this.enumerate((kind, _k, _x, _z, seats) => { t[kind] += seats; });
    return t;
  }

  /**
   * What the town is short of, scaled so that a shortage outweighs a preference.
   *
   * This is the whole "AI". Seven numbers. A fire outweighs everything by an order of
   * magnitude; hunger swamps curiosity; timber gets urgent only when a frame is
   * standing unpaid. And study never reaches zero — that floor is the forward-only
   * guarantee, and it is why a starving town still, eventually, invents the plough.
   */
  private pressure(): Tally {
    // the *uncapped* ratio, not `fed`: a granary that saturates at 1 leaves hunger
    // stuck at a quarter forever, and a quarter of a hungry town's worth of farmers,
    // farming, for ever, into a barn that cannot hold it
    const stock = this.food / Math.max(1, this.pop * GRANARY);
    const hunger = clamp(1.3 - stock, 0, 1);

    // ...and what it costs to *stay* fed, priced in hands.
    //
    // Hunger is a stock signal, and a stock signal falls silent the moment the barn is
    // nearly full. That is why the old town solved food once, in its first hour, and
    // then sent everybody to the square for the rest of history: a full granary reads
    // as a solved problem, so nine tenths of every age was spent thinking. Upkeep is
    // the flow: how much of the workforce it takes to put back what the town eats
    // today. With flint tools and no skill that is most of the village. Ten thousand
    // years of yield multipliers later it is a handful — and the hands that agriculture
    // frees are precisely the ones that end up in the square. The whole arc of the
    // civilisation is this one ratio falling.
    const power = this.crowdPower();
    const perHand = Math.max(1e-4, this.era.yieldMul *
      (YIELD.farm * power.farm + YIELD.fish * power.fish + YIELD.forage * power.forage) / 3);
    const mouths = (this.pop * EAT) / perHand;              // hands, if they never walked
    const upkeep = clamp(mouths / Math.max(1, this.agents.length * WORK_DAY), 0, 1);

    let owed = 0;
    let alight = false;
    for (const b of this.buildings) {
      if (b.phase === 'burning') alight = true;
      else if ((b.phase === 'scaffold' || b.phase === 'rebuilding') && !b.paid) owed += b.cost;
    }
    const short = owed > 0 ? clamp(owed / Math.max(6, this.material + owed), 0, 1) : 0;
    const buffer = clamp(1 - this.material / (25 + this.pop * MAT_CAP * 0.8), 0, 1);

    return {
      douse: alight ? 8 : 0,
      farm: 0.10 + hunger * 2.4 + upkeep * 1.90,
      fish: 0.08 + hunger * 1.8 + upkeep * 1.35,
      forage: 0.07 + hunger * 1.3 + upkeep * 1.00,
      haul: 0.10 + short * 1.9 + buffer * 0.45,
      build: 1.5,        // the seats only exist once the timber is paid for
      study: 0.85,
    };
  }

  /**
   * Post the board and decide how many hands each kind of work may have.
   *
   * Nobody is dragged off a job mid-shift — the quota bites when a villager next
   * looks up and asks what needs doing, which is why a crisis takes half a minute to
   * mobilise the town instead of teleporting it. The exception is a fire, which
   * raises the alarm and makes everyone look up at once.
   */
  private rebuildBoard() {
    const board = this.board;
    board.length = 0;
    this.enumerate((kind, key, x, z, seats, slot) => {
      board.push({ kind, id: KI[kind] * 100000 + key, x, z, seats, taken: 0, slotIdx: slot });
    });

    this.seats = tally();
    for (const o of board) this.seats[o.kind] += o.seats;

    // recount who is holding what, straight off the roster: no release bookkeeping,
    // and an agent whose site finished or burned out simply finds it gone and rethinks
    const byId = new Map<number, Opening>();
    for (const o of board) byId.set(o.id, o);

    this.filled = tally();
    const cohortPow = tally(), atWork = tally();
    const crowdPow = this.crowdPower();
    let hands = 0;

    for (const a of this.agents) {
      if (a.jobKind === null) {
        if (this.onDuty(a)) hands++;       // between jobs, but available
        continue;
      }
      const o = byId.get(a.jobId);
      if (!o) { this.rethink(a); continue; }
      o.taken++;
      this.filled[a.jobKind]++;
      hands++;
      if (Math.hypot(a.tx - a.x, a.tz - a.z) < 1.2 && a.linger > 0) atWork[a.jobKind]++;
      const ki = KI[a.jobKind];
      cohortPow[a.jobKind] += a.apt[ki] * a.skill[ki];
    }

    this.press = this.pressure();
    this.quota = allocate(hands, this.press, this.crowdApt, this.seats);

    // ...and tell the offline estimator what it just watched
    const n = Math.max(1, this.agents.length);
    const k = 0.0007;                       // τ ≈ 12 in-world days of board ticks
    const phase = Math.min(7, (this.dayPhase * 8) | 0);
    // each bucket is only visited an eighth of the time, so it gets eight times the step
    this.handsByPhase[phase] += (hands / n - this.handsByPhase[phase]) * k * 8;
    for (const kind of KINDS) {
      // against the quota, not against the people already holding the job: the ones who
      // wanted this work and found no seat are exactly the ones offline must not conjure
      const want = this.quota[kind];
      if (want >= 0.5) {
        const s = clamp(atWork[kind] / want, 0, 1.5);
        this.staffed[kind] += (s - this.staffed[kind]) * k;
      }
      const held = this.filled[kind];
      if (held >= 1 && crowdPow[kind] > 0) {
        const s = (cohortPow[kind] / held) / crowdPow[kind];
        this.sel[kind] += (s - this.sel[kind]) * k;
      }
    }
  }

  /** Mean aptitude × skill across the whole roster, per kind of work. Cheap, and the
   *  offline estimator needs it fresh every gulp: skills keep climbing while nobody
   *  is watching, and a frozen figure would leave the town rookie for ever. */
  private crowdPower(): Tally {
    const t = tally();
    const n = Math.max(1, this.agents.length);
    for (const a of this.agents) {
      for (let k = 0; k < NKIND; k++) t[KINDS[k]] += a.apt[k] * a.skill[k];
    }
    for (const kind of KINDS) t[kind] /= n;
    return t;
  }

  /** Not asleep, not dancing, not watching the sunset: available for work. */
  private onDuty(a: Agent): boolean {
    return a.task !== 'sleep' && a.task !== 'celebrate'
      && a.task !== 'sitfire' && a.task !== 'stroll' && a.task !== 'tend';
  }

  /** Drop what you are doing and pick again on the next tick. */
  private rethink(a: Agent) {
    a.tx = a.x; a.tz = a.z; a.linger = 0;
    a.jobKind = null; a.jobId = -1; a.jobSlot = -1;
  }

  /**
   * What this particular villager goes and does.
   *
   * Two stages, and the split is load-bearing. *Kind* first, from how far that work is
   * below the quota the allocator set, scaled by what this pair of hands brings to it —
   * so a veteran with the knack keeps outbidding rookies for the furrow she is best at,
   * and keeps getting better at it. Then *site*, purely by the walk, so the near field
   * fills before the far one.
   *
   * The obvious implementation — score every opening by need × talent ÷ distance and
   * take the best of a dozen sampled at random — is wrong, and wrong in a way that took
   * a live-versus-offline disagreement to expose. The square is *one* opening with ten
   * seats, sitting on a board next to thirty-six single trees. Sample uniformly and a
   * villager who ought to be thinking never even sees it, so study came in a third
   * under quota and the offline estimator, which allocates rather than samples, ran
   * away from the live town. Choosing the kind first makes `filled` converge on `quota`
   * by construction, which is the whole reason the two agree at all.
   */
  private bestOpening(a: Agent): Opening | null {
    let kind: JobKind | null = null;
    let bestScore = 0;
    for (const k of KINDS) {
      const room = this.quota[k] - this.filled[k];
      if (room <= 0) continue;
      // a fractional seat is taken fractionally, so filled lands on quota in
      // expectation rather than always rounding up and quietly overworking a hamlet
      if (room < 1 && Math.random() > room) continue;
      const ki = KI[k];
      const s = this.press[k] * a.apt[ki] * a.skill[ki];
      if (s > bestScore) { bestScore = s; kind = k; }
    }
    if (kind === null) return null;

    let best: Opening | null = null;
    let bestD = Infinity;
    for (const o of this.board) {
      if (o.kind !== kind || o.taken >= o.seats) continue;
      // jitter the walk so a crowd spreads across the near fields instead of queueing
      const d = Math.hypot(o.x - a.x, o.z - a.z) * (0.75 + Math.random() * 0.5);
      if (d < bestD) { bestD = d; best = o; }
    }
    return best;
  }

  private pickTask(a: Agent): void {
    a.jobKind = null; a.jobId = -1; a.jobSlot = -1;

    // festival night: almost everyone circles the hearth square
    if (this.festival && a.jobSeed < 0.85) {
      const h = this.hearthXZ() ?? { x: this.world.townX, z: this.world.townZ };
      const ang = Math.random() * Math.PI * 2;
      const r = 4 + Math.random() * 7;
      this.sendTo(a, 'celebrate', h.x + Math.cos(ang) * r, h.z + Math.sin(ang) * r, 2 + Math.random() * 4);
      return;
    }

    if (this.isNight) {
      const evening = this.dayPhase > 0.79 && this.dayPhase < 0.93;
      const hearth = this.hearthXZ();
      if (evening && hearth && a.jobSeed >= 0.50 && a.jobSeed < 0.80) {
        const ang = (a.jobSeed * 40) % (Math.PI * 2);
        this.sendTo(a, 'sitfire', hearth.x + Math.cos(ang) * 3.6, hearth.z + Math.sin(ang) * 3.6, 25 + Math.random() * 25);
        return;
      }
      // A tenth of the town keeps the night watch and the rest go home. The old cut
      // was `jobSeed < 0.8`, which handed a fifth of the village a lifetime of
      // insomnia — they paced the fields until dawn, every night, forever.
      if (a.jobSeed >= 0.10) {
        const homes = this.buildings.filter(b => b.phase === 'built' && this.world.slots[b.slotIdx].kind === 'house');
        if (homes.length) {
          const s = this.world.slots[homes[Math.floor(a.jobSeed * 1237) % homes.length].slotIdx];
          this.sendTo(a, 'sleep', s.x, s.z, 20 + Math.random() * 20);
        } else {
          this.sendTo(a, 'sleep', this.world.townX + (a.jobSeed - 0.4) * 16, this.world.townZ + (a.jobSeed * 7 % 1 - 0.5) * 16, 15);
        }
        return;
      }
    }

    // dusk: a few walk out toward the water to watch the light go
    if (this.dayPhase > 0.70 && this.dayPhase < 0.79 && a.jobSeed >= 0.28 && a.jobSeed < 0.38) {
      const sp = this.fishingSpot();
      const k = 0.35 + Math.random() * 0.55;
      this.sendTo(a, 'stroll',
        this.world.townX + (sp.x - this.world.townX) * k,
        this.world.townZ + (sp.z - this.world.townZ) * k,
        5 + Math.random() * 8);
      return;
    }

    const o = this.bestOpening(a);
    if (o) {
      this.sendTo(a, TASK_OF[o.kind], o.x, o.z, 12 + Math.random() * 14);
      a.jobKind = o.kind; a.jobId = o.id; a.jobSlot = o.slotIdx;
      o.taken++;
      this.filled[o.kind]++;
      return;
    }

    // every seat in town is spoken for: drift. sqrt for a uniform disc, not a pile
    const R = 10 + this.eraIndex * 6;
    const ang = Math.random() * Math.PI * 2;
    const r = R * (0.25 + 0.75 * Math.sqrt(Math.random()));
    this.sendTo(a, Math.random() < 0.5 ? 'social' : 'wander',
      this.world.townX + Math.cos(ang) * r,
      this.world.townZ + Math.sin(ang) * r,
      2 + Math.random() * 6);
  }

  /**
   * One villager, standing at her station, for `dt` seconds of the world's time.
   *
   * This is the only place in the entire simulation where food, timber, insight or a
   * finished wall come from. Delete this function and the town is a screensaver again.
   */
  private contribute(a: Agent, dt: number) {
    const kind = a.jobKind!;
    const ki = KI[kind];
    const hands = a.apt[ki] * a.skill[ki];
    const tech = this.era.yieldMul;

    // she is also getting better at it, which is what makes her *her* and not a
    // headcount: a veteran farmer is worth roughly two rookies, and the allocator
    // will keep giving her the furrow
    a.skill[ki] += (SKILL_CAP - a.skill[ki]) * SKILL_RATE * dt;

    switch (kind) {
      case 'farm': this.food += YIELD.farm * hands * tech * dt; break;
      case 'fish': this.food += YIELD.fish * hands * tech * dt; break;
      case 'forage':
        this.food += YIELD.forage * hands * tech * dt;
        this.material += YIELD.forageMat * hands * tech * dt;
        break;
      case 'haul': this.material += YIELD.haul * hands * tech * dt; break;
      case 'study': this.insight += YIELD.study * hands * tech * dt; break;
      case 'build': {
        const b = this.buildings[a.jobSlot];
        if (!b || !b.paid || (b.phase !== 'scaffold' && b.phase !== 'rebuilding')) break;
        const bless = this.blessT > 0 ? 2 : 1;
        b.t += (YIELD.build * hands * bless * dt) / b.work;
        break;
      }
      case 'douse': {
        const b = this.buildings[a.jobSlot];
        if (!b || b.phase !== 'burning') break;
        b.t += YIELD.douse * hands * dt;
        break;
      }
    }

    // and it goes on her account. This is the only record in the town of who did
    // what, and it is what lets the chronicle put a name to the temple.
    a.ledger[ki] += (YIELD[kind as keyof typeof YIELD] as number) * hands * tech * dt;
  }

  // ---- agents ---------------------------------------------------------------

  private syncAgentCount() {
    const want = Math.min(AGENT_CAP, Math.round(6 + this.pop * 0.30));
    if (this.agents.length >= want) return;
    while (this.agents.length < want) this.agents.push(this.newAgent(this.rand()));
    this.crowd();
  }

  private newAgent(seed: number): Agent {
    const a = this.rand() * Math.PI * 2;
    const r = 4 + this.rand() * 14;
    return {
      x: this.world.townX + Math.cos(a) * r,
      z: this.world.townZ + Math.sin(a) * r,
      tx: this.world.townX, tz: this.world.townZ,
      heading: this.rand() * Math.PI * 2,
      speed: 2.0 + this.rand() * 0.9,
      task: 'wander', linger: this.rand() * 4,
      jobSeed: seed,
      apt: aptitudes(seed),
      skill: new Float32Array(NKIND).fill(1),
      jobKind: null, jobId: -1, jobSlot: -1,
      name: nameOf(seed),
      ledger: new Float32Array(NKIND),
    };
  }

  /** The trade she has done most of. Not what she is doing this minute — what she is. */
  trade(a: Agent): JobKind | null {
    let best: JobKind | null = null;
    let most = 0;
    for (let k = 0; k < NKIND; k++) {
      // the ledgers are in different units, so they are compared against the yield
      // that produced them: a farmer's bushels against a scholar's insight
      const rate = YIELD[KINDS[k] as keyof typeof YIELD] as number | undefined;
      const norm = a.ledger[k] / Math.max(0.005, rate ?? 1);
      if (norm > most) { most = norm; best = KINDS[k]; }
    }
    // in worker-seconds: about a minute of actually doing the thing. Below that she
    // has not got a trade, she has had a go at something, and the card says so
    return most > 60 ? best : null;
  }

  /** Everything the HUD needs to say who this is. */
  card(i: number): Card | null {
    const a = this.agents[i];
    if (!a) return null;
    const t = this.trade(a);
    const ki = t ? KI[t] : -1;
    const skill = ki >= 0 ? a.skill[ki] : 1;
    const step = Math.min(3, Math.max(0, Math.floor((skill - 1) / (SKILL_CAP - 1) * 3.999)));
    return {
      name: a.name,
      trade: t,
      mastery: t ? MASTERY[step] : 'still finding her feet',
      doing: a.task,
      tally: ki >= 0 ? a.ledger[ki] : 0,
    };
  }

  /** The villager most responsible for a thing, so the chronicle can say her name. */
  private creditNear(x: number, z: number, kind: JobKind): string | undefined {
    let best: Agent | null = null;
    let score = 0;
    const ki = KI[kind];
    for (const a of this.agents) {
      if (a.jobKind !== kind) continue;
      if (Math.hypot(a.x - x, a.z - z) > 26) continue;
      const s = a.skill[ki] * a.apt[ki] + a.ledger[ki] * 0.0004;
      if (s > score) { score = s; best = a; }
    }
    return best?.name;
  }

  /** The era-1 hearth wonder, once it stands — the town's eternal gathering spot. */
  hearthXZ(): { x: number; z: number } | null {
    for (const b of this.buildings) {
      const s = this.world.slots[b.slotIdx];
      if (s.kind === 'wonder' && s.wonderEra === 1 && b.phase === 'built') return { x: s.x, z: s.z };
    }
    return null;
  }

  private sendTo(a: Agent, task: AgentTask, x: number, z: number, linger: number) {
    if (!this.world.isLand(x, z)) { x = this.world.townX; z = this.world.townZ; }
    a.task = task;
    a.tx = x + (Math.random() - 0.5) * 3;
    a.tz = z + (Math.random() - 0.5) * 3;
    a.linger = linger;
    a.jobKind = null; a.jobId = -1; a.jobSlot = -1;
  }

  /** A blessing from above: nearby folk wave, and builds hurry for a bit. */
  bless(x: number, z: number) {
    this.blessT = 45;
    this.celebrateAt(x, z);
  }

  /** Player planted a sapling; the nearest idler walks over to tend it. */
  plantTree(x: number, z: number): boolean {
    if (!this.world.isLand(x, z, 1.0)) return false;
    if (this.planted.length >= 48) this.planted.shift();
    this.planted.push({ x, z, age: 0 });
    let best: Agent | null = null, bestD = Infinity;
    for (const a of this.agents) {
      if (a.task !== 'wander' && a.task !== 'social') continue;
      const d = Math.hypot(a.x - x, a.z - z);
      if (d < bestD) { bestD = d; best = a; }
    }
    if (best && bestD < 120) this.sendTo(best, 'tend', x, z, 6 + Math.random() * 5);
    this.save();
    return true;
  }

  /** Send nearby agents to a point to mill about — used on discoveries. */
  celebrateAt(x: number, z: number) {
    let sent = 0;
    for (const a of this.agents) {
      if (sent > 24) break;
      if (Math.hypot(a.x - x, a.z - z) < 70 && Math.random() < 0.6) {
        this.sendTo(a, 'celebrate', x, z, 8 + Math.random() * 8);
        sent++;
      }
    }
  }

  private updateAgents(mdt: number, wdt: number) {
    if (mdt <= 0) return;
    this.syncAgentCount();

    this.boardT -= mdt;
    if (this.boardT <= 0) { this.boardT = 0.5; this.rebuildBoard(); }

    for (const a of this.agents) {
      const dx = a.tx - a.x, dz = a.tz - a.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 1.2) {
        if (a.jobKind !== null && a.linger > 0) this.contribute(a, wdt);
        a.linger -= mdt;
        if (a.linger <= 0) this.pickTask(a);
        continue;
      }
      const want = Math.atan2(dz, dx);
      // steer smoothly; veer off if water dead ahead
      let turn = angleDelta(a.heading, want);
      const aheadX = a.x + Math.cos(a.heading) * 4;
      const aheadZ = a.z + Math.sin(a.heading) * 4;
      if (this.world.heightAt(aheadX, aheadZ) < WATER_LEVEL + 0.5) turn += 1.8;
      a.heading += clamp(turn, -2.4 * mdt * 2, 2.4 * mdt * 2);
      a.x += Math.cos(a.heading) * a.speed * mdt;
      a.z += Math.sin(a.heading) * a.speed * mdt;
    }
  }

  // ---- absence ---------------------------------------------------------------

  /**
   * One sixty-second gulp of a day you did not watch.
   *
   * The estimator does not model a single villager. It asks the *same allocator* how the
   * town would split its hands — eight times, once for each eighth of the day, because
   * seats saturate and a saturating function must be integrated, not averaged — and then
   * multiplies by the three things it cannot derive and so was told: how many hands are
   * up at each hour (handsByPhase), how much of an assigned hand actually ends up
   * standing at the work rather than walking to it or finding the seat taken (staffed,
   * per kind), and how much better than the town average the people who take a given job
   * are at it (sel). All are measured live and ride in the save. The crowd's raw skill is
   * recomputed here rather than stored, because it keeps climbing while you are away.
   *
   * Which is the point: live and offline are not two economies that were carefully made
   * to agree. They are one economy, read at two resolutions.
   */
  private coarse(dt: number) {
    this.syncAgentCount();
    const n = this.agents.length;
    const press = this.pressure();
    const seats = this.seatCount();

    // eight bites of one day. Averaging the workforce first and allocating once is the
    // same mistake as averaging the input of any saturating function: it never sees the
    // square fill up at noon, so it hands the whole surplus to the thinkers.
    const want = tally();
    for (let b = 0; b < 8; b++) {
      const w = allocate(n * this.handsByPhase[b], press, this.crowdApt, seats);
      for (const kind of KINDS) want[kind] += w[kind] / 8;
    }

    const tech = this.era.yieldMul;
    const crowd = this.crowdPower();
    const at = (k: JobKind) => want[k] * this.staffed[k] * crowd[k] * this.sel[k];

    this.food += (YIELD.farm * at('farm') + YIELD.fish * at('fish') + YIELD.forage * at('forage')) * tech * dt;
    this.material += (YIELD.haul * at('haul') + YIELD.forageMat * at('forage')) * tech * dt;
    this.insight += YIELD.study * at('study') * tech * dt;

    // everyone gets a little better at what the town spent the night doing. The share
    // is over the whole roster, not over `hands` — the sleepers learn nothing.
    const roster = Math.max(1, this.agents.length);
    for (let k = 0; k < NKIND; k++) {
      const share = (want[KINDS[k]] / roster) * this.staffed[KINDS[k]];
      if (share <= 0) continue;
      for (const a of this.agents) a.skill[k] += (SKILL_CAP - a.skill[k]) * SKILL_RATE * share * dt;
    }

    this.attribute(want, at, tech, dt);

    this.updateBuildings(dt);
    const crew = at('build') * YIELD.build * (this.blessT > 0 ? 2 : 1);
    const open = this.buildings.filter(b =>
      (b.phase === 'scaffold' || b.phase === 'rebuilding') && b.paid);
    if (open.length) {
      const each = crew / open.length;
      for (const b of open) b.t += (each * dt) / b.work;
    }
    const alight = this.buildings.filter(b => b.phase === 'burning');
    if (alight.length) {
      const bucket = at('douse') * YIELD.douse / alight.length;
      for (const b of alight) b.t += bucket * dt;
    }

    this.consume(dt);
    this.advance();
  }

  /**
   * Whose book the night's work goes in.
   *
   * The aggregate is already right — `at(kind)` is what the town produced — so this
   * only has to answer *who did it*, and it has to answer it the way the live board
   * would have. That board does not spread a trade thinly over everyone: it seats
   * the best available pair of hands and nobody else touches the furrow. Split the
   * output by raw talent instead and every villager ends up with a little of every
   * trade, every villager's largest ledger is the same one (whatever the town did
   * most of), and the whole roster comes back from one night away as scholars.
   *
   * So it seats them. Rank every (villager, kind) pair by what she would bring to
   * it, take them in order, and fill each kind up to the quota the allocator set.
   * That is the same greedy the crowd runs on itself, and it hands back the same
   * thing the live town has: specialists, and a `sel` ratio above one.
   *
   * But seat them out of the *whole* roster and the greedy is deterministic: the same
   * best hands take every seat of every gulp and the other half of the town, who are
   * idle in the live sim only in the sense that they are idle *this minute*, never
   * work a day in their lives. So the shift rotates. Each gulp takes the next slice of
   * the roster, a little wider than the seats to be filled so talent still decides who
   * sits where, and the cursor walks on. Over a night everyone works; over a night the
   * greedy still hands each of them the furrow they are best at.
   */
  private attribute(want: Tally, at: (k: JobKind) => number, tech: number, dt: number) {
    const n = this.agents.length;
    if (!n) return;

    let seats = 0;
    for (const k of KINDS) seats += want[k];
    const shift = Math.min(n, Math.max(1, Math.ceil(seats * 1.3)));

    const pairs: { a: number; k: number; s: number }[] = [];
    for (let j = 0; j < shift; j++) {
      const i = (this.shiftCursor + j) % n;
      const ag = this.agents[i];
      for (let k = 0; k < NKIND; k++) {
        const s = ag.apt[k] * ag.skill[k];
        if (s > 0) pairs.push({ a: i, k, s });
      }
    }
    this.shiftCursor = (this.shiftCursor + shift) % n;
    pairs.sort((p, q) => q.s - p.s);

    const room = KINDS.map(k => want[k]);
    const taken = new Int8Array(n).fill(-1);
    const crew: number[][] = KINDS.map(() => []);
    for (const p of pairs) {
      if (taken[p.a] >= 0 || room[p.k] < 0.5) continue;
      taken[p.a] = p.k;
      room[p.k] -= 1;
      crew[p.k].push(p.a);
    }

    for (let k = 0; k < NKIND; k++) {
      const kind = KINDS[k];
      const total = at(kind) * (YIELD[kind as keyof typeof YIELD] as number) * tech * dt;
      if (total <= 0 || !crew[k].length) continue;
      let pow = 0;
      for (const i of crew[k]) pow += this.agents[i].apt[k] * this.agents[i].skill[k];
      if (pow <= 0) continue;
      for (const i of crew[k]) {
        const a = this.agents[i];
        a.ledger[k] += total * (a.apt[k] * a.skill[k]) / pow;
      }
    }
  }

  // ---- persistence -----------------------------------------------------------

  private loadRaw(): SaveData | null {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw) as SaveData;
      return s.v === 2 ? s : null;
    } catch { return null; }
  }

  private restore(s: SaveData) {
    this.eraIndex = s.eraIndex;
    this.insight = s.insight;
    this.food = s.food; this.material = s.material;
    this.pop = s.pop; this.year = s.year;
    this.seasonPhase = s.seasonPhase; this.dayPhase = s.dayPhase;
    this.speed = s.speed ?? 1;
    this.discFired = s.discFired ?? ERAS.map(() => 0);
    this.planted = (s.planted ?? []).map(([x, z, age]) => ({ x, z, age }));
    if (s.handsByPhase?.length === 8) this.handsByPhase.set(s.handsByPhase);
    for (let k = 0; k < NKIND; k++) {
      if (s.staffed?.[k] !== undefined) this.staffed[KINDS[k]] = s.staffed[k];
      if (s.sel?.[k] !== undefined) this.sel[KINDS[k]] = s.sel[k];
    }
    for (const [seed, ...rest] of s.people ?? []) {
      const a = this.newAgent(seed);
      for (let k = 0; k < NKIND; k++) {
        a.skill[k] = rest[k] ?? 1;
        // saves written before the town knew anyone's name have no ledger; those
        // villagers simply start their book today rather than being handed one
        a.ledger[k] = rest[NKIND + k] ?? 0;
      }
      this.agents.push(a);
    }
    this.crowd();

    if (s.buildings) {
      for (const [i, phase, tier, upgradeAt, t, work, cost, paid] of s.buildings) {
        const b = this.buildings[i];
        if (!b) continue;
        // no fire burns unattended for twelve hours: it went out, and the frame is
        // standing there waiting for timber, which is exactly `rebuilding` unpaid
        b.phase = phase === 'burning' ? 'rebuilding' : phase;
        b.tier = tier; b.upgradeAt = upgradeAt;
        b.t = phase === 'burning' ? 0 : t;
        b.work = work; b.cost = cost;
        b.paid = phase === 'burning' ? false : !!paid;
      }
    }

    const elapsed = Math.min(Math.max(0, (Date.now() - s.savedAt) / 1000), OFFLINE_CAP);
    if (elapsed > 60) {
      const eraBefore = this.eraIndex;
      let discBefore = 0; for (const n of this.discFired) discBefore += n;
      this.catchUp(elapsed, OFFLINE_CAP);
      let discAfter = 0; for (const n of this.discFired) discAfter += n;
      queueMicrotask(() => this.bus.emit('offline', {
        seconds: elapsed,
        erasGained: this.eraIndex - eraBefore,
        discoveries: discAfter - discBefore,
      }));
    }
  }

  /** Mean aptitude across the whole roster — what the allocator assumes it can call on. */
  private crowd() {
    const t = tally();
    const n = Math.max(1, this.agents.length);
    for (const a of this.agents) for (let k = 0; k < NKIND; k++) t[KINDS[k]] += a.apt[k];
    for (const k of KINDS) t[k] /= n;
    this.crowdApt = t;
  }

  save() {
    if (this.ephemeral) return;
    const r3 = (x: number) => Math.round(x * 1000) / 1000;
    const data: SaveData = {
      v: 2, seed: this.world.seed, savedAt: Date.now(),
      eraIndex: this.eraIndex, insight: this.insight,
      food: this.food, material: this.material,
      pop: this.pop, year: this.year,
      seasonPhase: this.seasonPhase, dayPhase: this.dayPhase,
      speed: this.speed, discFired: this.discFired,
      handsByPhase: Array.from(this.handsByPhase, r3),
      staffed: KINDS.map(k => r3(this.staffed[k])),
      sel: KINDS.map(k => r3(this.sel[k])),
      people: this.agents.map(a =>
        [r3(a.jobSeed), ...Array.from(a.skill, r3), ...Array.from(a.ledger, r3)] as SavedPerson),
      planted: this.planted.map(p => [p.x, p.z, p.age] as [number, number, number]),
      buildings: this.buildings
        .filter(b => b.phase !== 'hidden')
        .map(b => [b.slotIdx, b.phase, b.tier, b.upgradeAt,
          r3(b.t), r3(b.work), r3(b.cost), b.paid] as SavedBuilding),
    };
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(data)); } catch { /* storage full/blocked: skip */ }
  }

  static wipe() { localStorage.removeItem(SAVE_KEY); }
}

type SavedBuilding = [number, BuildingPhase, number, number, number, number, number, boolean];
type SavedPerson = [number, ...number[]];   // jobSeed, a skill per kind, then a ledger per kind

interface SaveData {
  v: number; seed: number; savedAt: number;
  eraIndex: number; insight: number;
  food: number; material: number;
  pop: number; year: number;
  seasonPhase: number; dayPhase: number;
  speed: number;
  discFired: number[];
  handsByPhase: number[];
  staffed: number[];
  sel: number[];
  people?: SavedPerson[];
  planted?: [number, number, number][];
  buildings: SavedBuilding[];
}

function clamp(x: number, a: number, b: number) { return Math.min(b, Math.max(a, x)); }

function angleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}
