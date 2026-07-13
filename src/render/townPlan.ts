// The town's ground plan: every lot the town has raised, and the lanes that
// connect them.
//
// One graph, two consumers. The terrain stains the ground *under* the lanes; the
// ground layer lays a real surface *on* them. Computed twice they would disagree,
// and a road whose dirt shoulder runs somewhere else reads as a bug, so it is
// computed once, here.
//
// The rule that makes it look like a street plan rather than a cat's cradle: a new
// lot hooks to the nearest node that is *not* its next-door neighbour. A lane to
// the house eight metres away lies entirely underneath both houses and shows
// nothing; banning the short hop forces every lot to send a real lane out toward
// the square or onto an older lane, which is exactly how a village grows.

import { mulberry32 } from '../sim/rng';

export interface Lot { x: number; z: number; kind: string; rot: number; slotIdx: number; }

export interface Lane {
  x1: number; z1: number;    // the older node this lane leaves from
  cx: number; cz: number;    // bezier control point — feet cut corners, they do not rule lines
  x2: number; z2: number;    // the new lot
  main: boolean;             // a street (houses, monuments) vs a field track
  fromIdx: number;           // node it leaves — its traffic sets the road's width
}

export interface Node { x: number; z: number; traffic: number; }

const NEIGHBOUR_BAN = 30;    // squared: 5.5 m. Closer than this and the lane hides under the lots.

export class TownPlan {
  readonly nodes: Node[] = [];
  readonly lanes: Lane[] = [];
  private keys = new Set<string>();

  constructor(readonly townX: number, readonly townZ: number, private seed: number) {
    this.nodes.push({ x: townX, z: townZ, traffic: 0 });   // the square: node zero, always
  }

  /** The square wears wider as the town that crosses it grows. */
  plazaRadius(era: number): number {
    return 4.6 + era * 0.62 + Math.min(6, this.nodes.length * 0.06);
  }

  /** Hook up any lots that are new. Returns only the lanes that were just laid. */
  add(lots: Lot[]): Lane[] {
    const fresh: Lane[] = [];
    for (const p of lots) {
      const key = `${Math.round(p.x * 4)}:${Math.round(p.z * 4)}`;
      if (this.keys.has(key)) continue;
      this.keys.add(key);

      let fromIdx = 0;
      let best = Infinity;
      for (let i = 0; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        const d = (n.x - p.x) ** 2 + (n.z - p.z) ** 2;
        if (d < NEIGHBOUR_BAN) continue;
        if (d < best) { best = d; fromIdx = i; }
      }
      const from = this.nodes[fromIdx];

      const dx = p.x - from.x, dz = p.z - from.z;
      const len = Math.hypot(dx, dz) || 1;
      const rand = mulberry32(this.seed + ((p.x * 7 + p.z * 13) | 0));
      const bow = (rand() - 0.5) * Math.min(3.6, len * 0.28);
      // control point placed so the curve actually passes through the bowed midpoint
      const mx = (from.x + p.x) / 2 - (dz / len) * bow;
      const mz = (from.z + p.z) / 2 + (dx / len) * bow;

      const lane: Lane = {
        x1: from.x, z1: from.z,
        cx: 2 * mx - (from.x + p.x) / 2,
        cz: 2 * mz - (from.z + p.z) / 2,
        x2: p.x, z2: p.z,
        main: p.kind !== 'farm',
        fromIdx,
      };
      from.traffic++;
      this.lanes.push(lane);
      fresh.push(lane);
      this.nodes.push({ x: p.x, z: p.z, traffic: 0 });
    }
    return fresh;
  }
}

/** Point on a lane, t ∈ [0,1]. Quadratic bezier through the bowed midpoint. */
export function laneAt(l: Lane, t: number, out: { x: number; z: number }) {
  const u = 1 - t;
  out.x = u * u * l.x1 + 2 * u * t * l.cx + t * t * l.x2;
  out.z = u * u * l.z1 + 2 * u * t * l.cz + t * t * l.z2;
}
