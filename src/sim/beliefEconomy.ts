/**
 * Belief Economy & Villager Opinions (`src/sim/beliefEconomy.ts`)
 * ---------------------------------------------------------------
 * Pure simulation for villagers' prayers, moods, and faith mechanics:
 * - Spawns specific prayer requests (`bridge`, `rain`, `wolves`) with patience timers.
 * - Answering prayers with matching gestures earns Belief (boosting sculpting &
 *   miracle power) and turns villager faces happy.
 * - Ignored prayers raise Doubt, turn faces skeptical, and eventually cause
 *   skeptics to erect a Rival Obsidian Shrine that drains Belief until faith is
 *   restored or the shrine is physically sunk/shattered.
 */
import {IslandSimulation, SEA_LEVEL, clamp} from './islandSimulation';
import type {PuzzleId} from './disasterPuzzles';

export type PrayerKind = 'bridge' | 'rain' | 'wolves';

export type VillagerExpression = 'calm' | 'praying' | 'happy' | 'scared' | 'doubtful';

export interface PrayerRequest {
  id: number;
  villagerId: number;
  kind: PrayerKind;
  label: string;
  gestureHint: string;
  x: number;
  z: number;
  progress: number; // 0..1
  patience: number; // seconds remaining
  maxPatience: number;
}

export interface WolfEntity {
  id: number;
  prayerId: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  gaitPhase: number;
  scared: boolean;
  scareTimer: number;
}

export interface RivalShrineState {
  active: boolean;
  x: number;
  y: number;
  z: number;
  integrity: number; // 0..100
  buildProgress: number; // 0..1 animation
  pulsePhase: number;
}

export interface PrayerOrbEvent {
  id: number;
  x: number;
  y: number;
  z: number;
  positive: boolean; // gold orb (true) vs purple doubt spark (false)
  age: number;
}

export interface BeliefSnapshot {
  belief: number; // 0..100
  doubt: number; // 0..100
  powerMultiplier: number; // 0.85..1.45
  prayersAnswered: number;
  prayersIgnored: number;
  activePrayers: PrayerRequest[];
  wolvesCount: number;
  rivalShrineActive: boolean;
  rivalShrineIntegrity: number;
  lastEventMessage: string;
}

export interface HazardThreatPoint {
  x: number;
  z: number;
  radius: number;
}

const PRAYER_META: Record<PrayerKind, {label: string; gestureHint: string}> = {
  bridge: {
    label: 'Raise a bridge!',
    gestureHint: 'Pinch-pull terrain [1] near the praying villager',
  },
  rain: {
    label: 'Rain for crops!',
    gestureHint: 'Spread fingers / Rain [3] over their patch',
  },
  wolves: {
    label: 'Protect from wolves!',
    gestureHint: 'Cup hands / Shield [4] over the hut to scatter wolves',
  },
};

const PRAYER_CYCLE: readonly PrayerKind[] = ['rain', 'bridge', 'wolves'];

/**
 * Pure Belief Economy simulation:
 * - Villagers pray for specific physical miracles ('bridge', 'rain', 'wolves').
 * - Answering prayers with gestures earns Belief (boosting sculpt/miracle power) & joyful faces.
 * - Ignoring prayers builds Doubt, turning faces skeptical and spawning a Rival Obsidian Shrine
 *   that drains Belief until you either win back faith or sink/shatter the shrine physically!
 */
export class BeliefEconomy {
  readonly sim: IslandSimulation;

  belief = 45;
  doubt = 0;
  prayersAnswered = 0;
  prayersIgnored = 0;

  activePrayers: PrayerRequest[] = [];
  wolves: WolfEntity[] = [];
  orbEvents: PrayerOrbEvent[] = [];

  rivalShrine: RivalShrineState = {
    active: false,
    x: 0.22,
    y: 0.05,
    z: -0.15,
    integrity: 0,
    buildProgress: 0,
    pulsePhase: 0,
  };

  readonly villagerExpressions = new Map<number, VillagerExpression>();
  private readonly villagerHappyTimers = new Map<number, number>();
  private readonly villagerDoubtTimers = new Map<number, number>();

  // Audio/UI event counters
  answeredFlashCount = 0;
  ignoredFlashCount = 0;
  shrineSpawnFlashCount = 0;
  wolfSpawnFlashCount = 0;
  lastEventMessage = '';

  private nextPrayerId = 1;
  private nextWolfId = 1;
  private nextOrbId = 1;
  private cycleCursor = 0;
  private spawnCooldown = 2.0;
  private inPuzzleMode = false;

  constructor(sim: IslandSimulation) {
    this.sim = sim;
    this.resetForSandbox();
  }

  resetForSandbox(): void {
    this.inPuzzleMode = false;
    this.belief = 45;
    this.doubt = 0;
    this.prayersAnswered = 0;
    this.prayersIgnored = 0;
    this.activePrayers = [];
    this.wolves = [];
    this.orbEvents = [];
    this.rivalShrine.active = false;
    this.rivalShrine.integrity = 0;
    this.rivalShrine.buildProgress = 0;
    this.villagerExpressions.clear();
    this.villagerHappyTimers.clear();
    this.villagerDoubtTimers.clear();
    this.spawnCooldown = 1.6;
    this.lastEventMessage = '';
    // Spawn an opening prayer quickly so players see villagers' opinions right away!
    this.spawnPrayer('rain');
  }

  startForPuzzle(puzzleId: PuzzleId): void {
    this.inPuzzleMode = true;
    // Keep belief rewarding across puzzles while clearing transient hazards/shrine
    this.belief = clamp(Math.max(40, this.belief), 40, 100);
    this.doubt = Math.min(this.doubt, 30);
    this.activePrayers = [];
    this.wolves = [];
    this.orbEvents = [];
    this.rivalShrine.active = false;
    this.rivalShrine.integrity = 0;
    this.rivalShrine.buildProgress = 0;
    this.villagerHappyTimers.clear();
    this.villagerDoubtTimers.clear();
    this.spawnCooldown = 7.5;
    this.lastEventMessage = '';

    // Thematic opening prayer that creates genuine tension with the 20s disaster!
    const openingKind: PrayerKind =
      puzzleId === 'flood'
        ? 'bridge'
        : puzzleId === 'wildfire'
          ? 'rain'
          : puzzleId === 'boulder'
            ? 'wolves'
            : 'wolves';
    this.spawnPrayer(openingKind, 9.5);
  }

  getPowerMultiplier(): number {
    // 0 belief -> 0.85x, 50 belief -> 1.12x, 100 belief -> 1.42x; Rival Shrine penalizes -0.18x
    const base = 0.85 + (this.belief / 100) * 0.57;
    const shrinePenalty = this.rivalShrine.active ? 0.18 : 0;
    return clamp(base - shrinePenalty, 0.72, 1.45);
  }

  spawnPrayer(forcedKind?: PrayerKind, customPatience?: number): PrayerRequest | null {
    const maxConcurrent = this.inPuzzleMode ? 1 : 2;
    if (this.activePrayers.length >= maxConcurrent) return null;
    if (this.sim.villagers.length === 0) return null;

    // Pick a villager who isn't already praying
    const busyIds = new Set(this.activePrayers.map((p) => p.villagerId));
    const candidates = this.sim.villagers.filter((v) => !busyIds.has(v.id));
    if (candidates.length === 0) return null;

    const villager = candidates[this.nextPrayerId % candidates.length];
    const kind = forcedKind ?? PRAYER_CYCLE[this.cycleCursor++ % PRAYER_CYCLE.length];
    const meta = PRAYER_META[kind];
    const maxPatience = customPatience ?? (this.inPuzzleMode ? 9.5 : 13.0);

    const req: PrayerRequest = {
      id: this.nextPrayerId++,
      villagerId: villager.id,
      kind,
      label: meta.label,
      gestureHint: meta.gestureHint,
      x: villager.x,
      z: villager.z,
      progress: 0,
      patience: maxPatience,
      maxPatience,
    };
    this.activePrayers.push(req);

    if (kind === 'wolves') {
      this.spawnWolfPackForPrayer(req);
    }

    return req;
  }

  private spawnWolfPackForPrayer(req: PrayerRequest): void {
    // Spawn 2 miniature timber wolves near the island's rim heading toward the praying villager
    const baseAng = Math.atan2(req.z, req.x) + 1.85;
    for (let i = 0; i < 2; i++) {
      const ang = baseAng + (i === 0 ? -0.22 : 0.22);
      const r = this.sim.getBoundaryRadius(ang) * 0.76;
      const wx = Math.cos(ang) * r;
      const wz = Math.sin(ang) * r;
      const wy = Math.max(SEA_LEVEL, this.sim.sampleHeight(wx, wz));
      this.wolves.push({
        id: this.nextWolfId++,
        prayerId: req.id,
        x: wx,
        y: wy,
        z: wz,
        vx: 0,
        vz: 0,
        facing: Math.atan2(req.x - wx, req.z - wz),
        gaitPhase: i * 1.9,
        scared: false,
        scareTimer: 0,
      });
    }
    this.wolfSpawnFlashCount++;
  }

  spawnRivalShrine(): void {
    if (this.rivalShrine.active) return;

    // Choose a dry outer terrace away from cottages so the obsidian totem stands out clearly
    const candidates: Array<[number, number]> = [
      [0.21, -0.15],
      [-0.22, 0.14],
      [0.19, 0.17],
      [-0.2, -0.17],
    ];
    let bestX = 0.21;
    let bestZ = -0.15;
    let bestScore = -Infinity;

    for (const [cx, cz] of candidates) {
      if (!this.sim.isInsideIsland(cx, cz)) continue;
      const h = this.sim.sampleHeight(cx, cz);
      if (h < SEA_LEVEL + 0.01) continue;
      let minCottageDist = Infinity;
      for (const c of this.sim.cottages) {
        minCottageDist = Math.min(minCottageDist, Math.hypot(cx - c.x, cz - c.z));
      }
      if (minCottageDist > bestScore) {
        bestScore = minCottageDist;
        bestX = cx;
        bestZ = cz;
      }
    }

    this.rivalShrine = {
      active: true,
      x: bestX,
      y: Math.max(SEA_LEVEL, this.sim.sampleHeight(bestX, bestZ)),
      z: bestZ,
      integrity: 100,
      buildProgress: 0.05,
      pulsePhase: 0,
    };
    this.shrineSpawnFlashCount++;
    this.lastEventMessage = 'Doubt grew! Skeptics built a Rival Shrine — answer prayers or sink it!';
    this.emitOrb(bestX, this.rivalShrine.y + 0.06, bestZ, false);
  }

  // --- Player Gesture Hooks ---

  /** Pinch-pulling terrain upward answers nearby 'bridge' prayers! */
  onTerrainRaised(x: number, z: number, deltaHeight: number): void {
    if (deltaHeight <= 0) return;
    for (let i = this.activePrayers.length - 1; i >= 0; i--) {
      const p = this.activePrayers[i];
      if (p.kind !== 'bridge') continue;
      const dist = Math.hypot(p.x - x, p.z - z);
      if (dist <= 0.24) {
        p.progress = clamp(p.progress + deltaHeight * 34, 0, 1);
        if (p.progress >= 1) {
          this.completePrayer(i);
        }
      }
    }
  }

  /** Swiping a trench under a Rival Shrine physically crumbles & sinks it! */
  onTerrainCarved(x: number, z: number, depth: number): void {
    if (!this.rivalShrine.active || depth <= 0) return;
    const dist = Math.hypot(this.rivalShrine.x - x, this.rivalShrine.z - z);
    const groundH = this.sim.sampleHeight(this.rivalShrine.x, this.rivalShrine.z);
    if (dist <= 0.14) {
      this.rivalShrine.integrity = Math.max(0, this.rivalShrine.integrity - depth * 1150);
    }
    if (groundH < SEA_LEVEL + 0.008 || this.rivalShrine.integrity <= 0) {
      this.dispelRivalShrine('You sank the Rival Shrine! The villagers watch in awe.');
    }
  }

  /** Spreading fingers for Rain answers nearby 'rain' prayers! */
  onRainPoured(x: number, z: number, radius: number, dt: number): void {
    for (let i = this.activePrayers.length - 1; i >= 0; i--) {
      const p = this.activePrayers[i];
      if (p.kind !== 'rain') continue;
      const dist = Math.hypot(p.x - x, p.z - z);
      if (dist <= radius + 0.1) {
        p.progress = clamp(p.progress + dt * 0.92, 0, 1);
        if (p.progress >= 1) {
          this.completePrayer(i);
        }
      }
    }
  }

  /** Cupping hands (Shield/Gust) scatters prowling wolves, answers 'wolves' prayers, and weakens Rival Shrines! */
  onShieldOrGust(x: number, z: number, radius: number, dt: number): void {
    // Scatter any wolves inside or near the cupped-hands sanctuary/gust zone
    let scatteredCount = 0;
    const newlyScaredPrayerIds = new Map<number, number>();
    for (const w of this.wolves) {
      const dist = Math.hypot(w.x - x, w.z - z);
      if (dist <= radius + 0.13) {
        if (!w.scared) {
          newlyScaredPrayerIds.set(
            w.prayerId,
            (newlyScaredPrayerIds.get(w.prayerId) ?? 0) + 1
          );
        }
        w.scared = true;
        w.scareTimer = 3.5;
        scatteredCount++;
      }
    }

    // Fulfill 'wolves' prayers when protecting the praying villager or scattering all threatening wolves
    for (let i = this.activePrayers.length - 1; i >= 0; i--) {
      const p = this.activePrayers[i];
      if (p.kind !== 'wolves') continue;
      const dist = Math.hypot(p.x - x, p.z - z);
      const newlyScared = newlyScaredPrayerIds.get(p.id) ?? 0;
      const remainingUnscared = this.wolves.filter(
        (w) => w.prayerId === p.id && !w.scared
      ).length;

      if (newlyScared > 0) {
        p.progress = clamp(p.progress + newlyScared * 0.4, 0, 1);
      }
      if (remainingUnscared === 0 && (scatteredCount > 0 || p.progress > 0)) {
        p.progress = 1;
      } else if (dist <= radius + 0.14 || scatteredCount > 0) {
        p.progress = clamp(p.progress + dt * (scatteredCount > 0 ? 1.35 : 0.95), 0, 1);
      }

      if (p.progress >= 1) {
        // Ensure all wolves tied to this prayer flee immediately
        for (const w of this.wolves) {
          if (w.prayerId === p.id) {
            w.scared = true;
            w.scareTimer = 3.5;
          }
        }
        this.completePrayer(i);
      }
    }

    // Gusting directly over the Rival Shrine also erodes its dark aura
    if (this.rivalShrine.active) {
      const sDist = Math.hypot(this.rivalShrine.x - x, this.rivalShrine.z - z);
      if (sDist <= radius * 0.95) {
        this.rivalShrine.integrity = Math.max(0, this.rivalShrine.integrity - dt * 36);
        if (this.rivalShrine.integrity <= 0) {
          this.dispelRivalShrine('Your gust shattered the Rival Shrine!');
        }
      }
    }
  }

  private completePrayer(index: number): void {
    const p = this.activePrayers[index];
    this.activePrayers.splice(index, 1);

    this.prayersAnswered += 1;
    this.belief = clamp(this.belief + 18, 0, 100);
    this.doubt = clamp(this.doubt - 22, 0, 100);
    this.sim.harmonyScore += 16;
    this.answeredFlashCount += 1;
    this.lastEventMessage = `Prayer answered (${p.label})! +18 Belief — powers boosted!`;

    const y = Math.max(SEA_LEVEL, this.sim.sampleHeight(p.x, p.z));
    this.emitOrb(p.x, y + 0.04, p.z, true);

    // Make nearby villagers beam with joy & celebrate!
    for (const v of this.sim.villagers) {
      if (v.id === p.villagerId || Math.hypot(v.x - p.x, v.z - p.z) < 0.2) {
        this.villagerHappyTimers.set(v.id, 4.0);
        this.villagerDoubtTimers.delete(v.id);
        v.state = 'celebrating';
        v.morale = clamp(v.morale + 0.25, 0, 1);
      }
    }

    // Winning back faith dispels the Rival Shrine peacefully!
    if (this.rivalShrine.active && this.doubt <= 24) {
      this.dispelRivalShrine('Faith restored! Villagers dismantled the Rival Shrine.');
    }
  }

  private ignorePrayer(index: number): void {
    const p = this.activePrayers[index];
    this.activePrayers.splice(index, 1);

    this.prayersIgnored += 1;
    this.doubt = clamp(this.doubt + 28, 0, 100);
    this.belief = clamp(this.belief - 10, 0, 100);
    this.ignoredFlashCount += 1;
    this.lastEventMessage = `Ignored "${p.label}" — Doubt rose to ${Math.round(this.doubt)}%!`;

    const y = Math.max(SEA_LEVEL, this.sim.sampleHeight(p.x, p.z));
    this.emitOrb(p.x, y + 0.04, p.z, false);

    // Scatter leftover wolves from expired wolf prayer after they frighten villagers
    for (const w of this.wolves) {
      if (w.prayerId === p.id) {
        w.scared = true;
        w.scareTimer = 2.5;
      }
    }

    // Turn nearby villagers doubtful & grumpy
    for (const v of this.sim.villagers) {
      if (v.id === p.villagerId || Math.hypot(v.x - p.x, v.z - p.z) < 0.22) {
        this.villagerDoubtTimers.set(v.id, 6.5);
        v.morale = clamp(v.morale - 0.22, 0.1, 1);
      }
    }

    if (this.doubt >= 55 && !this.rivalShrine.active) {
      this.spawnRivalShrine();
    }
  }

  private dispelRivalShrine(message: string): void {
    if (!this.rivalShrine.active) return;
    this.emitOrb(this.rivalShrine.x, this.rivalShrine.y + 0.06, this.rivalShrine.z, true);
    this.rivalShrine.active = false;
    this.rivalShrine.integrity = 0;
    this.doubt = clamp(this.doubt - 30, 0, 100);
    this.belief = clamp(this.belief + 14, 0, 100);
    this.lastEventMessage = message;
  }

  private emitOrb(x: number, y: number, z: number, positive: boolean): void {
    this.orbEvents.push({
      id: this.nextOrbId++,
      x,
      y,
      z,
      positive,
      age: 0,
    });
    if (this.orbEvents.length > 16) {
      this.orbEvents.shift();
    }
  }

  step(rawDt: number, activeThreats: HazardThreatPoint[] = []): void {
    const dt = clamp(rawDt, 0, 0.05);

    // 1. Update orb particle lifetimes
    for (let i = this.orbEvents.length - 1; i >= 0; i--) {
      this.orbEvents[i].age += dt;
      if (this.orbEvents[i].age > 1.6) {
        this.orbEvents.splice(i, 1);
      }
    }

    // 2. Periodically spawn new villager prayers
    this.spawnCooldown -= dt;
    if (this.spawnCooldown <= 0) {
      const spawned = this.spawnPrayer();
      this.spawnCooldown = spawned
        ? this.inPuzzleMode
          ? 8.5
          : 7.2
        : 2.2;
    }

    // 3. Advance active prayers (track their villager's live position & tick down patience)
    for (let i = this.activePrayers.length - 1; i >= 0; i--) {
      const p = this.activePrayers[i];
      const v = this.sim.villagers.find((u) => u.id === p.villagerId);
      if (v) {
        p.x = v.x;
        p.z = v.z;
        // Praying villager pauses briefly to look up and pray
        v.waitTimer = Math.max(v.waitTimer, 0.35);
      }
      p.patience -= dt;
      if (p.patience <= 0) {
        this.ignorePrayer(i);
      }
    }

    // 4. Advance prowling timber wolves
    this.stepWolves(dt);

    // 5. Rival Shrine aura drain & animation
    if (this.rivalShrine.active) {
      this.rivalShrine.buildProgress = Math.min(1, this.rivalShrine.buildProgress + dt * 1.4);
      this.rivalShrine.pulsePhase += dt * 3.0;
      const shY = this.sim.sampleHeight(this.rivalShrine.x, this.rivalShrine.z);
      this.rivalShrine.y = Math.max(SEA_LEVEL, shY);
      this.belief = clamp(this.belief - dt * 2.1, 0, 100);
      if (shY < SEA_LEVEL + 0.008) {
        this.dispelRivalShrine('The Rival Shrine collapsed into your trench!');
      }
    }

    // 6. Compute expressive tiny faces for every villager!
    this.updateVillagerExpressions(dt, activeThreats);
  }

  private stepWolves(dt: number): void {
    for (let i = this.wolves.length - 1; i >= 0; i--) {
      const w = this.wolves[i];
      if (w.scared) {
        w.scareTimer -= dt;
        // Run radially outward away from center & vanish off rim
        const rad = Math.hypot(w.x, w.z) || 0.01;
        const dirX = w.x / rad;
        const dirZ = w.z / rad;
        w.x += dirX * dt * 0.22;
        w.z += dirZ * dt * 0.22;
        w.facing = Math.atan2(dirX, dirZ);
        w.gaitPhase += dt * 18;
        w.y = Math.max(SEA_LEVEL, this.sim.sampleHeight(w.x, w.z));
        if (w.scareTimer <= 0 || !this.sim.isInsideIsland(w.x, w.z)) {
          this.wolves.splice(i, 1);
        }
        continue;
      }

      const prayer = this.activePrayers.find((p) => p.id === w.prayerId);
      if (!prayer) {
        w.scared = true;
        w.scareTimer = 2.0;
        continue;
      }

      const dx = prayer.x - w.x;
      const dz = prayer.z - w.z;
      const dist = Math.hypot(dx, dz) || 1;

      if (dist > 0.075) {
        const dirX = dx / dist;
        const dirZ = dz / dist;
        const nextX = w.x + dirX * dt * 0.048;
        const nextZ = w.z + dirZ * dt * 0.048;
        const nextH = this.sim.sampleHeight(nextX, nextZ);
        const currH = this.sim.sampleHeight(w.x, w.z);
        // Wolves stop at deep moats or steep cliffs just like physical creatures!
        if (nextH >= SEA_LEVEL + 0.004 && nextH - currH < 0.032) {
          w.x = nextX;
          w.z = nextZ;
          w.gaitPhase += dt * 10.5;
        } else {
          // Pace sideways around obstacle
          w.x += -dirZ * dt * 0.025;
          w.z += dirX * dt * 0.025;
          w.gaitPhase += dt * 6;
        }
        w.facing = Math.atan2(dirX, dirZ);
      } else {
        // Circle menacingly around the villager/hut
        const ang = Math.atan2(w.z - prayer.z, w.x - prayer.x) + dt * 1.4;
        w.x = prayer.x + Math.cos(ang) * 0.075;
        w.z = prayer.z + Math.sin(ang) * 0.075;
        w.facing = Math.atan2(prayer.x - w.x, prayer.z - w.z);
        w.gaitPhase += dt * 8.5;
      }

      w.y = Math.max(SEA_LEVEL, this.sim.sampleHeight(w.x, w.z));
    }
  }

  private updateVillagerExpressions(dt: number, activeThreats: HazardThreatPoint[]): void {
    const prayingIds = new Set(this.activePrayers.map((p) => p.villagerId));

    for (const [id, t] of this.villagerHappyTimers) {
      if (t - dt <= 0) this.villagerHappyTimers.delete(id);
      else this.villagerHappyTimers.set(id, t - dt);
    }
    for (const [id, t] of this.villagerDoubtTimers) {
      if (t - dt <= 0) this.villagerDoubtTimers.delete(id);
      else this.villagerDoubtTimers.set(id, t - dt);
    }

    for (const v of this.sim.villagers) {
      let scared = !v.shielded && this.sim.weatherPhase === 'storm';

      if (!scared) {
        for (const w of this.wolves) {
          if (!w.scared && Math.hypot(v.x - w.x, v.z - w.z) < 0.14) {
            scared = true;
            break;
          }
        }
      }
      if (!scared) {
        for (const th of activeThreats) {
          if (Math.hypot(v.x - th.x, v.z - th.z) < th.radius) {
            scared = true;
            break;
          }
        }
      }

      let expr: VillagerExpression = 'calm';
      if (scared) {
        expr = 'scared';
      } else if (prayingIds.has(v.id)) {
        expr = 'praying';
      } else if (this.villagerHappyTimers.has(v.id) || (v.shielded && this.sim.weatherPhase === 'storm')) {
        expr = 'happy';
      } else if (
        this.villagerDoubtTimers.has(v.id) ||
        this.doubt >= 50 ||
        (this.rivalShrine.active && Math.hypot(v.x - this.rivalShrine.x, v.z - this.rivalShrine.z) < 0.18)
      ) {
        expr = 'doubtful';
      }

      this.villagerExpressions.set(v.id, expr);
    }
  }

  getSnapshot(): BeliefSnapshot {
    return {
      belief: Math.round(this.belief),
      doubt: Math.round(this.doubt),
      powerMultiplier: Number(this.getPowerMultiplier().toFixed(2)),
      prayersAnswered: this.prayersAnswered,
      prayersIgnored: this.prayersIgnored,
      activePrayers: this.activePrayers.map((p) => ({...p})),
      wolvesCount: this.wolves.filter((w) => !w.scared).length,
      rivalShrineActive: this.rivalShrine.active,
      rivalShrineIntegrity: Math.round(this.rivalShrine.integrity),
      lastEventMessage: this.lastEventMessage,
    };
  }
}
