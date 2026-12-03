# terrarium

An ambient idle simulation of a small island civilisation, rendered in real time with
three.js. Villagers work, buildings go up, a roof catches fire and is fought, and the
town thinks its way through eight ages while an automatic camera drifts from shot to
shot.

The island is generated from a single seed: terrain, town site, building slots, trees,
rocks, and the villagers' names and aptitudes all derive from it.

## What the simulation does

The economy has three stocks — food, material (timber) and insight — and nothing puts
anything in them except a person standing at a station.

* **Labour.** Seven kinds of work: `farm`, `fish`, `forage`, `haul`, `build`, `study`
  and `douse`. A board of openings is rebuilt twice a second from the world state; the
  pressure vector in `sim.ts` scores what the town is short of, and the water-fill
  allocator in `jobs.ts` splits the hands across those kinds, clamped to the seats that
  physically exist. Villagers pick the kind that needs them most, weighted by their own
  aptitude and accumulated skill, then the nearest free site.
* **No clock, no failure.** `eraProgress` is a reading of insight over what the age
  costs, not a timer. The square always offers study seats, so insight always rises and
  an age always turns, however slowly. Population has a floor of six and no term can
  subtract from it.
* **Eras.** Eight, from The Dawn to The Luminous Age, each with an insight cost, a yield
  multiplier, a population cap, cumulative house and farm slots, and a list of
  discoveries that fire at fixed fractions of era progress, feeding the chronicle and
  the camera.
* **Buildings.** `hidden` to `scaffold` to `built`, paid for in timber before builders
  can work; lightning can set a finished house `burning`, which the town douses and then
  `rebuilding`.
* **Villagers.** Each has a stable seed, a name, per-trade aptitudes and skills that
  improve with use, and a lifetime ledger. Click one to follow her.
* **Time and weather.** Day phase and seasons run on 180-second in-world days, eight
  days to a year. Weather is clear, rain, storm or summer drought, with lightning and a
  rare resulting fire.
* **Persistence.** State is saved to `localStorage` under `terrarium-save-v2` every
  twenty seconds and on unload; returning after an absence replays up to twelve hours
  through a coarse estimator that uses the same allocator.

## What the renderer draws

All of it is procedural geometry and shaders; there are no model or texture assets.

| File | Layer |
| --- | --- |
| `palette.ts` | One colour system: seasonal ground palettes, a day-phase sky score, water and foliage colours, per-era wardrobe |
| `terrain.ts` | 170-segment non-indexed plane with flat per-face colour; season, drought and rain crossfade on the CPU; worn shoulders along the lanes |
| `townPlan.ts` | The lot/lane graph; each new lot hooks to the nearest non-adjacent node along a bowed bezier |
| `ground.ts` | Real paving — lanes, plaza, a doorstep under every lot — re-laid each age, plus furrowed farm parcels and additive lane glow in the last age |
| `groundcover.ts` | About 13,000 instanced grass tufts with flowers, pebbles and reeds, carved away wherever the town paves |
| `vegetation.ts` | Instanced broadleaf and conifer canopies with a wind-sway vertex patch, seasonal tints, rocks, and player-planted saplings; trees fold away as the clearing grows |
| `water.ts` | Shader sea: vertex swell, depth tint, shore foam, rain ripples, a sun and moon glitter path, hand-rolled fog |
| `sky.ts` | Shader dome with sun glow and aurora, star points, moon, shadow-casting sun, hemisphere fill and fog |
| `skyfx.ts` | Shooting stars and the eased aurora strength |
| `clouds.ts` | Thirteen instanced cloud puffs with dithered shadows drifting over the island |
| `mist.ts` | Six stacked sheets displaced onto a baked heightfield texture, settling in the low ground |
| `buildings.ts` | Procedural architecture for every era, merged into one vertex-coloured mesh per building, with a scaffold cage, a clip-plane construction reveal, staggered window lights, snow caps and windmill/holo/beacon parts |
| `agentsView.ts` | Villagers as instanced head, torso, arms and legs plus seven carried tools, with walk, work, dance and sitting poses |
| `particles.ts` | Pooled rain, snow, chimney smoke, fire, fireflies and petals, with two flickering point lights |
| `critters.ts` | Deer that startle, butterflies, and fish arcing out of the bay |
| `birds.ts` | A flock and gulls as instanced chevrons |
| `boats.ts` | Canoe, sailboat, cargo ship and hover ferry on deep-water orbits, unlocked by era |
| `cameraDirector.ts` | Orbit controls for the user plus an automatic director that picks shots, cuts to events, and takes the lens back after 25 seconds idle |
| `post.ts` | Effect composer: bloom, god rays, horizontal and vertical tilt-shift, output pass, then a grade with split toning, vignette and grain |

Sound is synthesised at runtime in `src/audio`: wind, surf, rain, rumble, crickets,
birdsong and fire crackle mixed from what the camera is looking at, over generative
pentatonic music whose voices follow the era. There are no audio files.

## Entry point

`index.html` holds the canvas and the DOM chrome and loads `/src/main.ts`. `main.ts`
creates the `WebGLRenderer`, the `Sim`, every render layer, the camera director, the
post chain, the HUD and the audio graph, wires sim events to camera cuts and music, and
runs the `requestAnimationFrame` loop.

## Controls

* Drag to look; let go and the camera drifts again after a while.
* Click a villager to follow her, or empty ground to plant a tree.
* Press and hold on the ground for a blessing that hurries construction.
* `P` toggles photo mode (chrome off), `S` saves a PNG still.
* Buttons set speed to 1x, 2x, 4x, 8x or 20x and toggle sound.

`main.ts` also accepts URL parameters for development and screenshots: `?fresh` wipes the
save, `?ff=<hours>` fast-forwards without saving, `?day=`, `?season=`, `?speed=`,
`?weather=`, `?ignite`, `?look=`, `?follow=`, `?hold=`, `?sound` and `?mist=`. In the
console, `window.terrarium` exposes `sim`, `speed(x)` and `wipe()`.

## Directory layout

```
.
├── index.html          page shell: canvas plus the DOM chrome
├── package.json        scripts and dependencies
├── package-lock.json   locked dependency tree
├── tsconfig.json       strict TypeScript config, noEmit
└── src
    ├── main.ts         entry point: renderer, wiring, frame loop
    ├── audio/          WebAudio synthesis (engine, ambience, music)
    ├── render/         three.js layers, camera director and post chain
    ├── sim/            seeded world, economy, job allocator, agents, eras
    └── ui/             HUD and stylesheet
```

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Type-check with `tsc`, then build to `dist/` with Vite |
| `npm run preview` | Serve the production build locally |

Install dependencies with `npm install` first. There is no test or lint script.

## License

Released under the MIT License. See [LICENSE](LICENSE).
