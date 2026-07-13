// DOM chrome: era plaque, stats, chronicle feed, era toast, speed control.
// Subscribes to the sim bus; nothing here touches three.js.

import type { Sim, AgentTask } from '../sim/sim';
import type { JobKind } from '../sim/jobs';
import { SEASONS } from '../render/palette';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// What the town would call her, and what she is doing about it right now.
const TRADE: Record<JobKind, string> = {
  farm: 'farmer', fish: 'fisher', forage: 'forager', haul: 'woodcutter',
  build: 'builder', study: 'scholar', douse: 'firefighter',
};
const UNIT: Record<JobKind, string> = {
  farm: 'bushels raised', fish: 'catches landed', forage: 'baskets gathered',
  haul: 'logs carried', build: 'days on the scaffold', study: 'insights set down',
  douse: 'fires fought',
};
const DOING: Record<AgentTask, string> = {
  farm: 'turning the soil', fish: 'waiting on the line', forage: 'in the undergrowth',
  haul: 'under a log, walking home', build: 'up on the frame', study: 'arguing in the square',
  douse: 'running with a bucket', wander: 'walking, nowhere in particular',
  social: 'talking to a neighbour', celebrate: 'dancing', sleep: 'asleep',
  sitfire: 'sitting by the fire', stroll: 'out watching the light go',
  tend: 'tending a young tree',
};

export class Hud {
  private eraName = $('era-name');
  private eraEpithet = $('era-epithet');
  private plaque = $('plaque');
  private pop = $('stat-pop');
  private year = $('stat-year');
  private season = $('stat-season');
  private handCount = $('hand-count');
  private handBars = (['food', 'wood', 'frame', 'think'] as const).map(k => [k, $(`hand-${k}`)] as const);
  private chronicle = $('chronicle');
  private progress = $('progress-bar');
  private toast = $('toast');
  private hint = $('camera-hint');
  private card = $('villager');
  private cardName = $('v-name');
  private cardTrade = $('v-trade');
  private cardDoing = $('v-doing');
  private statTimer = 0;
  private zenT = 0;
  private followed = -1;

  constructor(private sim: Sim) {
    this.setPlaque();

    sim.bus.on('discovery', e => this.addEntry(e.text, e.by && `${e.by} saw it first`));
    sim.bus.on('built', e => {
      if (e.wonder && e.by) this.addEntry('The last beam is set. It is finished.', `raised under ${e.by}`);
    });
    sim.bus.on('era', e => {
      this.showToast('a new age', e.era.name, e.era.epithet);
      this.plaque.classList.add('turning');
      setTimeout(() => { this.setPlaque(); this.plaque.classList.remove('turning'); }, 1200);
    });
    sim.bus.on('offline', e => {
      const hrs = Math.max(1, Math.round(e.seconds / 3600));
      const what = e.erasGained > 0
        ? `${e.erasGained} new age${e.erasGained > 1 ? 's' : ''} dawned`
        : e.discoveries > 0 ? `${e.discoveries} discoveries were made` : 'life went quietly on';
      this.showToast('while you were away', what, `~${hrs} hour${hrs > 1 ? 's' : ''} passed`);
    });
    sim.bus.on('fire', () => this.addEntry('Lightning! A roof catches fire — everyone runs with buckets.'));
    sim.bus.on('fireOut', () => this.addEntry('The fire is out. Neighbors are already rebuilding.'));
    sim.bus.on('festival', e => {
      this.showToast('festival night', `the ${SEASONS[e.season]} festival`, 'the whole town dances by the fire');
      this.addEntry('A festival! Drums and dancing around the hearth until late.');
    });

    // zen mode: leave it alone for a minute and the chrome melts away
    const app = document.getElementById('app')!;
    const wake = () => { this.zenT = 0; app.classList.remove('zen'); };
    for (const ev of ['pointerdown', 'pointermove', 'wheel', 'keydown'] as const) {
      window.addEventListener(ev, wake, { passive: true });
    }

    for (const btn of document.querySelectorAll<HTMLButtonElement>('.speed')) {
      btn.addEventListener('click', () => {
        sim.speed = Number(btn.dataset.speed);
        this.syncSpeed();
      });
    }
    this.syncSpeed();
  }

  private syncSpeed() {
    for (const btn of document.querySelectorAll<HTMLButtonElement>('.speed')) {
      btn.classList.toggle('active', Number(btn.dataset.speed) === this.sim.speed);
    }
  }

  private setPlaque() {
    this.eraName.textContent = this.sim.era.name;
    this.eraEpithet.textContent = this.sim.era.epithet;
  }

  /** Who the camera is on, so the card can say who she is. -1 for nobody. */
  follow(i: number) {
    this.followed = i;
    document.getElementById('app')!.classList.toggle('following', i >= 0);
    this.card.classList.toggle('show', i >= 0);
    if (i >= 0) this.drawCard();
  }

  private drawCard() {
    const c = this.sim.card(this.followed);
    if (!c) { this.follow(-1); return; }
    this.cardName.textContent = c.name;
    this.cardTrade.textContent = c.trade
      ? `${c.mastery} · ${TRADE[c.trade]}`
      : 'a pair of hands, yet to find its work';
    const doing = DOING[c.doing] ?? 'about her business';
    this.cardDoing.textContent = c.trade && c.tally >= 1
      ? `${doing} — ${Math.round(c.tally).toLocaleString()} ${UNIT[c.trade]} to her name`
      : doing;
  }

  private addEntry(text: string, by?: string) {
    const el = document.createElement('div');
    el.className = 'entry';
    el.textContent = text;
    if (by) {
      const b = document.createElement('span');
      b.className = 'by';
      b.textContent = by;
      el.appendChild(b);
    }
    this.chronicle.prepend(el);
    const entries = [...this.chronicle.children] as HTMLElement[];
    entries.forEach((e, i) => {
      e.classList.toggle('old', i >= 2);
      if (i >= 4) {
        e.classList.add('fading');
        setTimeout(() => e.remove(), 2600);
      }
    });
  }

  private showToast(kicker: string, title: string, sub: string) {
    this.toast.innerHTML =
      `<div class="toast-kicker">${kicker}</div>` +
      `<div class="toast-title">${title}</div>` +
      `<div class="toast-sub">${sub}</div>`;
    this.toast.classList.remove('show');
    void this.toast.offsetWidth; // restart the animation
    this.toast.classList.add('show');
  }

  update(dt: number, manualCamera: boolean) {
    this.zenT += dt;
    if (this.zenT > 60) document.getElementById('app')!.classList.add('zen');

    this.statTimer -= dt;
    if (this.statTimer > 0) return;
    this.statTimer = 0.5;

    if (this.followed >= 0) this.drawCard();

    this.pop.textContent = String(Math.round(this.sim.pop));
    const y = Math.round(this.sim.year);
    this.year.textContent = y < 0 ? `${(-y).toLocaleString()} BCE` : y.toLocaleString();
    this.season.textContent = SEASONS[this.sim.season];
    const hands = this.sim.hands;
    // the roster is proxies, not souls: scale the headcount back up to the town it stands for
    this.handCount.textContent = String(Math.round(hands.at * (this.sim.pop / this.sim.agents.length)));
    for (const [k, el] of this.handBars) el.style.width = `${(hands[k] * 100).toFixed(0)}%`;
    this.progress.style.width = `${(this.sim.eraProgress * 100).toFixed(1)}%`;
    this.hint.style.opacity = manualCamera ? '0.4' : '1';
    this.hint.textContent = manualCamera ? 'the camera is yours · idle to hand it back' : 'drag to look · release to drift';
  }
}
