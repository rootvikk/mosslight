# Roaming Animals Plan — Mosslight

A curated list of roaming ground and water animals tailored to **Mosslight's** cozy, storybook ink-and-wash world, its four biomes (`meadow`, `woods`, `marsh`, `scrubland`), and the river/lily pond.

> **Existing Wildlife & Avatars**
> - `src/wildlife.ts` already manages ambient **butterflies/moths**, **dragonflies**, and **high-flying sky birds**.
> - `src/meadowAnimals.ts` manages roaming **meadow** critters (`rabbit`, `songbird`, `mouse` under `assets/sprites/animals/`).
> - `assets/characters/avatars/` already includes **cozy-fox**, **cozy-frog**, **little-owl**, and **red-panda** as selectable player avatars.
> - The animals below focus on roaming world critters that complement those without causing visual confusion.

---

## 1. Sunlit Oak Meadow (`meadow`) — Implemented
*Open grassy clearings, wildflowers, and sunlit paths.*

- [x] **Cottontail Rabbit / Bunny** — Hops between grass tufts and bushes; pauses to twitch ears or nibble clover. (`assets/sprites/animals/rabbit/`, `src/meadowAnimals.ts`)
- [x] **Songbird / Robin / Sparrow** *(ground-hopping)* — Pecks around dirt paths and flower patches, fluttering a short distance if the player walks close. (`assets/sprites/animals/songbird/`, `src/meadowAnimals.ts`)
- [x] **Field Mouse / Harvest Mouse** — Tiny, quick scurrying critter near tall grass and fallen twigs. (`assets/sprites/animals/mouse/`, `src/meadowAnimals.ts`)
- ~~**Honeybee / Bumblebee** *(optional)*~~ — *Excluded (skipped in favor of the procedural butterflies in `src/wildlife.ts`).*

---

## 2. Mossy Woods (`woods`)
*Cooler, shaded forest with dense trees, logs, and mushrooms.*

- [x] **Squirrel** *(warm russet or grey-brown)* — Scurries between tree trunks and stumps, pausing upright with a curled tail. (`assets/sprites/animals/squirrel/`, `src/woodsAnimals.ts`)
- [x] **Hedgehog** — Slow, cozy waddle along mossy ground and near fallen logs; curls slightly if startled. (`assets/sprites/animals/hedgehog/`, `src/woodsAnimals.ts`)
- **Fawn / Small Deer** — Quietly grazes in deeper forest clearings and trots away gently when approached.
- **Badger** — Stocky, low-slung dusk/nocturnal roamer foraging near roots and rocks.

---

## 3. Willow & Fern Marsh / River & Lily Pond (`marsh` & water)
*Wet banks, reeds, lily pads, and slow-moving river.*

- [x] **Mallard Duck / Duckling** — Waddles along muddy banks and paddles across the river/lily pond, leaving subtle water ripples. (`assets/sprites/animals/duck/`, `src/marshAnimals.ts`)
- [x] **Pond Turtle / Terrapin** — Slowly crawls on riverbanks or suns itself on flat stones and logs near the water. (`assets/sprites/animals/turtle/`, `src/marshAnimals.ts`)
- **Small Frog / Toad** — Hops near reeds and lily banks (kept smaller and simpler than the `cozy-frog` player avatar so it reads clearly as a wild critter).
- **Heron / Egret** — Tall, calm wading bird standing in shallow banks or taking slow, graceful steps along the shore.

---

## 4. Warm Scrubland (`scrubland`)
*Drier, sandy patches, warm stones, and low scrub bushes.*

- [x] **Lizard / Skink** — Basks on warm boulders (`stone1`/`stone2`) and darts into scrub bushes when approached. (`assets/sprites/animals/lizard/`, `src/scrublandAnimals.ts`)
- **Box Tortoise** — Slow, steady roamer with a chunky rounded shell that fits the bold-outline art style well.
- **Quail** *(or small ground bird)* — Trots in little stops and starts between dry grass and rocks.

---

## Recommended First Batch (4–6 Animals)
Best candidates to generate first—they cover every biome and have strong, readable silhouettes in Mosslight's chunky 3/4 top-down ink-and-wash style:

1. [x] **Rabbit** (`meadow`) — implemented in `src/meadowAnimals.ts`
2. [x] **Squirrel** (`woods`) — implemented in `src/woodsAnimals.ts`
3. [x] **Duck** (`marsh` / river) — implemented in `src/marshAnimals.ts`
4. [x] **Hedgehog** (`woods` / `meadow` edge) — implemented in `src/woodsAnimals.ts`
5. [x] **Pond Turtle** (`marsh` / banks) — implemented in `src/marshAnimals.ts`
6. [x] **Lizard** (`scrubland`) — implemented in `src/scrublandAnimals.ts`
