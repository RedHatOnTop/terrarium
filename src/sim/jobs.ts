// The labour model. Everything the town has — the food in the granary, the timber
// in the yard, the insight that ends an age — was put there by somebody standing
// somewhere doing something. There is no wall clock behind any of it.
//
// Two callers share this file and that is the entire point. The live sim posts a
// job board and lets agents take seats off it; the offline estimator asks the same
// allocator what the split *would* be and integrates that directly. Twelve hours
// watched and twelve hours away land in the same place because it is one function.

export type JobKind = 'farm' | 'fish' | 'forage' | 'haul' | 'build' | 'study' | 'douse';

export const KINDS = ['farm', 'fish', 'forage', 'haul', 'build', 'study', 'douse'] as const;
export const KI: Record<JobKind, number> = {
  farm: 0, fish: 1, forage: 2, haul: 3, build: 4, study: 5, douse: 6,
};
export const NKIND = 7;

export type Tally = Record<JobKind, number>;
export const tally = (v = 0): Tally =>
  ({ farm: v, fish: v, forage: v, haul: v, build: v, study: v, douse: v });

/** One place a pair of hands can go. Rebuilt from world state twice a second. */
export interface Opening {
  kind: JobKind;
  id: number;         // stable across rebuilds: the same field is the same opening
  x: number; z: number;
  slotIdx: number;    // -1 for wild sites (trees, the shore, the square)
  seats: number;      // how many can work here at once
  taken: number;      // how many are on their way or already there
}

/** Output per worker-second at aptitude 1, skill 1, era multiplier 1. */
export const YIELD = {
  farm: 0.200,        // food
  fish: 0.150,        // food
  forage: 0.105,      // food
  forageMat: 0.028,   // ...and the deadfall they carry back
  haul: 0.150,        // material
  study: 0.0330,      // insight. A scarcer scholar has to be worth more: the eras are
                      // authored in hours (see eras.ts) and once food takes two thirds
                      // of a stone-age village there are a third as many people in the
                      // square to pay for them.
  build: 1.000,       // worker-seconds into a site's `work` budget
  douse: 0.030,       // burn-out progress per second, on top of the fire's own
};

// Food eaten per soul per second. It is the denominator of the whole civilisation: a
// pair of stone-age hands raises ~0.16 food a second, so at this rate feeding the town
// takes three quarters of a stone-age village and about a tenth of a luminous city.
// Set it low — it was a third of this — and one farmer feeds twenty souls in 50,000 BCE,
// the granary is full by the first evening, and every villager who ever lived is a
// philosopher.
export const EAT = 0.030;
export const GRANARY = 20;    // food per soul that reads as a full granary
export const SKILL_CAP = 2.0;
export const SKILL_RATE = 1 / 1500;   // ~25 min on a job to get most of the way

/** What the town can physically keep. Without these the granary grows to thirteen
 *  million and the yard to six, because a stock nobody can overfill is a stock the
 *  pressure vector can never call satisfied — the whole village farms forever. A
 *  surplus past the walls of the barn is not stored. It is simply not gathered. */
export const FOOD_CAP = 1.7;  // × pop × GRANARY
export const MAT_CAP = 2.6;   // × pop, plus a floor for a village of six

/** Worker-seconds and timber a site costs, at era 0. Both scale with the age. */
export const SITE_WORK: Record<string, number> = { house: 26, farm: 20, wonder: 90 };
export const SITE_COST: Record<string, number> = { house: 10, farm: 7, wonder: 34 };

/**
 * Aptitude: what this particular pair of hands is good at. Derived from the agent's
 * one stable seed by hashing it seven ways, so it is free to store and stable across
 * a save. Spread is deliberately narrow — this is a *bias*, not a caste. The old
 * code gated jobs on seed bands, which handed a fifth of the village a lifetime of
 * having nothing whatsoever to do.
 */
export function aptitudes(seed: number): Float32Array {
  const a = new Float32Array(NKIND);
  for (let k = 0; k < NKIND; k++) {
    let h = Math.imul((seed * 0x7fffffff) | 0, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
    h = (h ^ (h >>> 13)) >>> 0;
    a[k] = 0.72 + (h / 0xffffffff) * 0.70;   // 0.72 … 1.42
  }
  return a;
}

/**
 * How the town wants to split the hands it has right now.
 *
 * Water-fill: score each kind of work by how badly it is needed times how good the
 * crowd is at it, hand out the workforce in proportion, clamp anyone past the seats
 * that physically exist, and redistribute what spilled. Five passes is plenty for
 * seven kinds — each pass closes at least one kind or exhausts the pool.
 *
 * Deterministic, allocation-free in the hot path's terms, and the *only* thing that
 * decides who does what. Every emergent behaviour in the town — the swarm on a fire,
 * the run on the woods when the timber yard empties, the drift into the square once
 * everyone is fed — is this function reacting to a pressure vector.
 */
export function allocate(hands: number, press: Tally, apt: Tally, seats: Tally): Tally {
  const out = tally();
  const w = tally();
  const open = new Set<JobKind>();
  for (const k of KINDS) {
    w[k] = Math.max(0, press[k]) * Math.max(0.05, apt[k]);
    if (w[k] > 0 && seats[k] > 0) open.add(k);
  }
  let left = Math.max(0, hands);
  for (let pass = 0; pass < 5 && left > 1e-4 && open.size > 0; pass++) {
    let total = 0;
    for (const k of open) total += w[k];
    if (total <= 0) break;
    let handed = 0;
    for (const k of [...open]) {
      const give = Math.min(left * (w[k] / total), seats[k] - out[k]);
      out[k] += give;
      handed += give;
      if (out[k] >= seats[k] - 1e-6) open.delete(k);
    }
    if (handed <= 1e-9) break;
    left -= handed;
  }
  return out;
}
