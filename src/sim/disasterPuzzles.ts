/**
 * Disaster-Sculpting Puzzle Engine (`src/sim/disasterPuzzles.ts`)
 * ---------------------------------------------------------------
 * Pure simulation for the four 20-second physical survival scenarios:
 * 1. Flash Flood — shallow-water surge diverted by trenches or raised levees.
 * 2. Wildfire — spreading ember front doused by cupped-hands gusts, rain, or firebreaks.
 * 3. Rolling Boulder — physics-driven stone deflected by ridges or trapped in trenches.
 * 4. Hungry Giant — stomping giant slowed by deep moats, steep walls, or gusts.
 * Tracks cottage integrity, countdown timer, star ratings, and win/loss state.
 */
import {
  GRID_RES,
  IslandSimulation,
  SEA_LEVEL,
  clamp,
} from './islandSimulation';

export type PuzzleId = 'flood' | 'wildfire' | 'boulder' | 'giant';

export type PuzzleOutcome = 'idle' | 'playing' | 'victory' | 'defeat';

export interface PuzzleDefinition {
  id: PuzzleId;
  index: number;
  title: string;
  threatLabel: string;
  briefing: string;
  tip: string;
  recommendedPower: 'sculpt' | 'trench' | 'rain' | 'shield';
  durationSec: number;
}

export const PUZZLE_DEFINITIONS: readonly PuzzleDefinition[] = [
  {
    id: 'flood',
    index: 1,
    title: 'Tidal Surge',
    threatLabel: 'Flash Flood',
    briefing: 'A glacier breach is flooding from the north-west! Reshape the earth for 20s to save the village.',
    tip: 'Flat-swipe a Trench [2] to channel water off the cliff, or Pinch-Pull a Ridge [1] as a levee.',
    recommendedPower: 'trench',
    durationSec: 20,
  },
  {
    id: 'wildfire',
    index: 2,
    title: 'Ember Front',
    threatLabel: 'Wildfire',
    briefing: 'Dry brush is ablaze on the eastern ridge and spreading downwind toward the cottages!',
    tip: 'Cup hands to Blow/Gust [4] flames out, Spread Rain [3] to douse brush, or swipe a Trench [2] firebreak.',
    recommendedPower: 'shield',
    durationSec: 20,
  },
  {
    id: 'boulder',
    index: 3,
    title: 'Titan Stone',
    threatLabel: 'Rolling Boulder',
    briefing: 'A massive granite boulder is tumbling down the north peak straight at the village!',
    tip: 'Pinch-Pull a Ridge [1] ramp to deflect it off the cliff, or swipe a deep Trench [2] to trap it.',
    recommendedPower: 'sculpt',
    durationSec: 20,
  },
  {
    id: 'giant',
    index: 4,
    title: 'Hungry Giant',
    threatLabel: 'Hungry Giant',
    briefing: 'A towering mossy giant is stomping ashore to gobble the village! Stall or block it for 20s.',
    tip: 'Dig a deep Moat [2], raise a sheer Mountain Wall [1], or Cup-Hands Gust [4] to push it back!',
    recommendedPower: 'trench',
    durationSec: 20,
  },
];

export interface BoulderState {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  radius: number;
  rollAngleX: number;
  rollAngleZ: number;
  fallenOff: boolean;
  trappedTime: number;
}

export interface GiantState {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  stridePhase: number;
  staggerTimer: number;
  blockedTime: number;
  chompTimer: number;
  fallenOff: boolean;
}

export interface GustState {
  active: boolean;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  radius: number;
  strength: number;
}

export interface PuzzleSnapshot {
  mode: 'sandbox' | 'puzzle';
  puzzleId: PuzzleId | null;
  puzzleDef: PuzzleDefinition | null;
  outcome: PuzzleOutcome;
  timeRemaining: number;
  durationSec: number;
  telegraphRemaining: number;
  cottagesSaved: number;
  cottagesTotal: number;
  cottageHealth: number[];
  stars: number;
  summaryText: string;
}

const TELEGRAPH_SEC = 2.6;

/**
 * Pure physical disaster-sculpting puzzle engine layered directly over IslandSimulation's
 * live sculpted heightfield & moisture grids. Every disaster responds physically to ridges,
 * trenches, rain, and cupped-hand wind gusts!
 */
export class DisasterPuzzleEngine {
  readonly sim: IslandSimulation;

  mode: 'sandbox' | 'puzzle' = 'sandbox';
  activePuzzleId: PuzzleId | null = null;
  outcome: PuzzleOutcome = 'idle';
  timeRemaining = 20;
  durationSec = 20;
  elapsed = 0;
  stars = 0;
  summaryText = '';

  // Physical cellular fields on GRID_RES x GRID_RES
  readonly waterDepth = new Float32Array(GRID_RES * GRID_RES);
  private readonly waterNext = new Float32Array(GRID_RES * GRID_RES);
  readonly fireGrid = new Float32Array(GRID_RES * GRID_RES);
  private readonly fireNext = new Float32Array(GRID_RES * GRID_RES);
  readonly scorchGrid = new Float32Array(GRID_RES * GRID_RES);

  cottageHealth: number[] = [100, 100, 100];
  floodSource = {x: -0.22, z: -0.18};

  boulder: BoulderState = {
    active: false,
    x: 0,
    y: 0.16,
    z: -0.24,
    vx: 0,
    vz: 0,
    radius: 0.044,
    rollAngleX: 0,
    rollAngleZ: 0,
    fallenOff: false,
    trappedTime: 0,
  };

  giant: GiantState = {
    active: false,
    x: 0.02,
    y: 0.03,
    z: 0.3,
    vx: 0,
    vz: 0,
    facing: Math.PI,
    stridePhase: 0,
    staggerTimer: 0,
    blockedTime: 0,
    chompTimer: 0,
    fallenOff: false,
  };

  gust: GustState = {
    active: false,
    x: 0,
    z: 0,
    dirX: 1,
    dirZ: 0,
    radius: 0.165,
    strength: 0,
  };

  // Event counters so 3D visuals & audio can react crisply
  impactFlashCount = 0;
  lastImpactPoint = {x: 0, z: 0};
  gustExtinguishedCount = 0;

  constructor(sim: IslandSimulation) {
    this.sim = sim;
  }

  getDefinition(id: PuzzleId | null): PuzzleDefinition | null {
    if (!id) return null;
    return PUZZLE_DEFINITIONS.find((d) => d.id === id) ?? null;
  }

  exitToSandbox(): void {
    this.mode = 'sandbox';
    this.activePuzzleId = null;
    this.outcome = 'idle';
    this.clearHazardFields();
    this.sim.reset();
    this.sim.setPower('sculpt');
  }

  startPuzzle(id: PuzzleId): void {
    const def = this.getDefinition(id);
    if (!def) return;

    this.mode = 'puzzle';
    this.activePuzzleId = id;
    this.outcome = 'playing';
    this.durationSec = def.durationSec;
    this.timeRemaining = def.durationSec;
    this.elapsed = 0;
    this.stars = 0;
    this.summaryText = '';
    this.gustExtinguishedCount = 0;
    this.clearHazardFields();

    if (id === 'flood') {
      this.setupFloodLevel();
    } else if (id === 'wildfire') {
      this.setupWildfireLevel();
    } else if (id === 'boulder') {
      this.setupBoulderLevel();
    } else if (id === 'giant') {
      this.setupGiantLevel();
    }

    this.cottageHealth = this.sim.cottages.map(() => 100);
    this.sim.setPower(def.recommendedPower);
  }

  restartCurrentPuzzle(): void {
    if (this.activePuzzleId) {
      this.startPuzzle(this.activePuzzleId);
    }
  }

  nextPuzzleId(): PuzzleId {
    if (!this.activePuzzleId) return 'flood';
    const idx = PUZZLE_DEFINITIONS.findIndex((p) => p.id === this.activePuzzleId);
    return PUZZLE_DEFINITIONS[(idx + 1) % PUZZLE_DEFINITIONS.length].id;
  }

  private clearHazardFields(): void {
    this.waterDepth.fill(0);
    this.waterNext.fill(0);
    this.fireGrid.fill(0);
    this.fireNext.fill(0);
    this.scorchGrid.fill(0);
    this.boulder.active = false;
    this.boulder.fallenOff = false;
    this.boulder.trappedTime = 0;
    this.giant.active = false;
    this.giant.fallenOff = false;
    this.giant.blockedTime = 0;
    this.giant.staggerTimer = 0;
    this.gust.active = false;
    this.gust.strength = 0;
  }

  private setupFloodLevel(): void {
    this.floodSource = {x: -0.21, z: -0.18};
    // Sloping NW highland descending gently into the SE village basin
    this.sim.loadPuzzleLayout(
      (x, z, edge) => {
        const slope = (-x * 0.18 - z * 0.16) * edge;
        const nwPlateau =
          0.085 * Math.exp(-((x + 0.22) ** 2 + (z + 0.19) ** 2) / (2 * 0.11 * 0.11));
        const basin =
          -0.014 * Math.exp(-((x - 0.08) ** 2 + (z - 0.09) ** 2) / (2 * 0.13 * 0.13));
        return 0.058 * edge + slope + nwPlateau + basin;
      },
      (x, z) => 0.45 + 0.2 * Math.exp(-((x + 0.2) ** 2 + (z + 0.18) ** 2) / 0.04),
      [
        [0.08, 0.08, -0.5],
        [0.16, 0.02, 0.7],
        [0.02, 0.17, 1.2],
      ],
    );

    // Seed initial surge pool at the breach so player immediately sees where the water comes from
    this.addWaterAt(this.floodSource.x, this.floodSource.z, 0.05, 0.055);
  }

  private setupWildfireLevel(): void {
    // Dry eastern timber ridge sloping slightly down toward western village
    this.sim.loadPuzzleLayout(
      (x, z, edge) => {
        const eastHill =
          0.068 * Math.exp(-((x - 0.2) ** 2 + (z + 0.02) ** 2) / (2 * 0.12 * 0.12));
        const westMeadow =
          0.018 * Math.exp(-((x + 0.12) ** 2 + (z - 0.02) ** 2) / (2 * 0.14 * 0.14));
        return 0.048 * edge + eastHill + westMeadow;
      },
      (x) => clamp(0.16 + (0.25 - x) * 0.25, 0.1, 0.34), // dry tinder on east side
      [
        [-0.14, -0.05, 0.4],
        [-0.16, 0.09, -0.6],
        [-0.04, 0.14, 1.1],
      ],
    );

    // Ignite initial wildfire front along the eastern edge
    this.igniteFireAt(0.21, -0.05, 0.075, 0.95);
    this.igniteFireAt(0.2, 0.06, 0.07, 0.9);
  }

  private setupBoulderLevel(): void {
    // Steep northern mountain peak funneling down a natural chute toward the southern village!
    this.sim.loadPuzzleLayout(
      (x, z, edge) => {
        const northPeak =
          0.165 * Math.exp(-((x) ** 2 + (z + 0.24) ** 2) / (2 * 0.125 * 0.125));
        const centralChute =
          -0.018 * Math.exp(-(x ** 2) / (2 * 0.075 * 0.075)) * Math.max(0, 0.2 - Math.abs(z));
        const sideRidges =
          0.022 * Math.exp(-((Math.abs(x) - 0.16) ** 2) / (2 * 0.06 * 0.06)) * edge;
        return 0.052 * edge + northPeak + centralChute + sideRidges;
      },
      () => 0.52,
      [
        [-0.04, 0.15, 0.2],
        [0.06, 0.14, -0.4],
        [0.01, 0.22, 0.8],
      ],
    );

    const startX = 0.0;
    const startZ = -0.21;
    this.boulder = {
      active: true,
      x: startX,
      y: this.sim.sampleHeight(startX, startZ) + 0.044,
      z: startZ,
      vx: 0.008,
      vz: 0.025,
      radius: 0.044,
      rollAngleX: 0,
      rollAngleZ: 0,
      fallenOff: false,
      trappedTime: 0,
    };
  }

  private setupGiantLevel(): void {
    // Flat coastal approach from south shore toward north-central village
    this.sim.loadPuzzleLayout(
      (x, z, edge) => {
        const northTerrace =
          0.042 * Math.exp(-((x) ** 2 + (z + 0.12) ** 2) / (2 * 0.16 * 0.16));
        const flatPlain = 0.044 * edge;
        return flatPlain + northTerrace;
      },
      () => 0.58,
      [
        [-0.09, -0.14, 0.3],
        [0.09, -0.13, -0.5],
        [0.0, -0.21, 0.0],
      ],
    );

    const gx = 0.02;
    const gz = 0.28;
    this.giant = {
      active: true,
      x: gx,
      y: Math.max(SEA_LEVEL, this.sim.sampleHeight(gx, gz)),
      z: gz,
      vx: 0,
      vz: -0.055,
      facing: Math.PI,
      stridePhase: 0,
      staggerTimer: 0,
      blockedTime: 0,
      chompTimer: 0,
      fallenOff: false,
    };
  }

  /**
   * Cupped-Hands Gust / Blow power:
   * - Blows out & pushes back wildfire flames
   * - Pushes/staggers the Hungry Giant back
   * - Applies lateral/braking wind force to the Rolling Boulder
   */
  applyGustAt(x: number, z: number, dt: number, radius = 0.175): void {
    const safeDt = clamp(dt, 0, 0.1);
    this.gust.active = true;
    this.gust.x = x;
    this.gust.z = z;
    this.gust.radius = radius;
    this.gust.strength = Math.min(1, this.gust.strength + safeDt * 6);

    if (this.mode !== 'puzzle' || this.outcome !== 'playing') return;

    // 1. Extinguish wildfire flames under the cupped-hands breath cone!
    if (this.activePuzzleId === 'wildfire') {
      const rSq = radius * radius;
      let snuffed = 0;
      for (let gz = 0; gz < GRID_RES; gz++) {
        for (let gx = 0; gx < GRID_RES; gx++) {
          const idx = gz * GRID_RES + gx;
          if (this.fireGrid[idx] <= 0.01) continue;
          const pt = this.sim.gridToLocal(gx, gz);
          const dSq = (pt.x - x) ** 2 + (pt.z - z) ** 2;
          if (dSq > rSq * 1.4) continue;
          const w = 1 - Math.sqrt(dSq) / (radius * 1.2);
          const prev = this.fireGrid[idx];
          this.fireGrid[idx] = Math.max(0, prev - safeDt * 2.4 * Math.max(0.35, w));
          if (prev > 0.1 && this.fireGrid[idx] <= 0.1) snuffed++;
        }
      }
      if (snuffed > 0) {
        this.gustExtinguishedCount += snuffed;
        this.sim.harmonyScore += snuffed;
      }
    }

    // 2. Push/stagger the Hungry Giant back away from the village!
    if (this.activePuzzleId === 'giant' && this.giant.active && !this.giant.fallenOff) {
      const dx = this.giant.x - x;
      const dz = this.giant.z - z;
      const dist = Math.hypot(dx, dz);
      if (dist <= radius * 1.35) {
        // Blow giant away from village (primarily toward +Z / away from cursor)
        const pushX = dist > 0.01 ? dx / dist : 0;
        const pushZ = dist > 0.01 ? Math.max(0.35, dz / dist) : 1;
        const norm = Math.hypot(pushX, pushZ) || 1;
        this.giant.x += (pushX / norm) * safeDt * 0.15;
        this.giant.z += (pushZ / norm) * safeDt * 0.15;
        this.giant.staggerTimer = Math.max(this.giant.staggerTimer, 0.35);
      }
    }

    // 3. Deflect / slow the Rolling Boulder with wind gust
    if (this.activePuzzleId === 'boulder' && this.boulder.active && !this.boulder.fallenOff) {
      const dx = this.boulder.x - x;
      const dz = this.boulder.z - z;
      const dist = Math.hypot(dx, dz);
      if (dist <= radius * 1.35) {
        const pushX = dist > 0.01 ? dx / dist : 0.6;
        const pushZ = dist > 0.01 ? dz / dist : -0.4;
        this.boulder.vx += pushX * safeDt * 0.65;
        this.boulder.vz += pushZ * safeDt * 0.55;
      }
    }
  }

  stopGust(): void {
    this.gust.active = false;
  }

  private addWaterAt(x: number, z: number, radius: number, amount: number): void {
    const rSq = radius * radius;
    for (let gz = 0; gz < GRID_RES; gz++) {
      for (let gx = 0; gx < GRID_RES; gx++) {
        const idx = gz * GRID_RES + gx;
        if (this.sim.mask[idx] <= 0.05) continue;
        const pt = this.sim.gridToLocal(gx, gz);
        const dSq = (pt.x - x) ** 2 + (pt.z - z) ** 2;
        if (dSq <= rSq) {
          const w = 1 - Math.sqrt(dSq) / radius;
          this.waterDepth[idx] = Math.min(0.08, this.waterDepth[idx] + amount * w);
        }
      }
    }
  }

  private igniteFireAt(x: number, z: number, radius: number, intensity: number): void {
    const rSq = radius * radius;
    for (let gz = 0; gz < GRID_RES; gz++) {
      for (let gx = 0; gx < GRID_RES; gx++) {
        const idx = gz * GRID_RES + gx;
        if (this.sim.mask[idx] <= 0.05) continue;
        const pt = this.sim.gridToLocal(gx, gz);
        if ((pt.x - x) ** 2 + (pt.z - z) ** 2 <= rSq) {
          this.fireGrid[idx] = Math.max(this.fireGrid[idx], intensity);
        }
      }
    }
  }

  step(rawDt: number): void {
    const dt = clamp(rawDt, 0, 0.05);

    if (!this.gust.active) {
      this.gust.strength = Math.max(0, this.gust.strength - dt * 4.0);
    }

    if (this.mode !== 'puzzle' || this.outcome !== 'playing') return;

    this.elapsed += dt;
    this.timeRemaining = Math.max(0, this.durationSec - this.elapsed);

    // Rain always douses wildfire cells too!
    if (this.sim.rain.active && this.activePuzzleId === 'wildfire') {
      this.douseFireWithRain(this.sim.rain.x, this.sim.rain.z, this.sim.rain.radius, dt);
    }

    const activePhase = this.elapsed >= TELEGRAPH_SEC;

    if (this.activePuzzleId === 'flood') {
      this.stepFlood(dt, activePhase);
    } else if (this.activePuzzleId === 'wildfire') {
      this.stepWildfire(dt, activePhase);
    } else if (this.activePuzzleId === 'boulder') {
      this.stepBoulder(dt, activePhase);
    } else if (this.activePuzzleId === 'giant') {
      this.stepGiant(dt, activePhase);
    }

    this.checkOutcome();
  }

  private douseFireWithRain(rx: number, rz: number, radius: number, dt: number): void {
    const rSq = radius * radius;
    for (let gz = 0; gz < GRID_RES; gz++) {
      for (let gx = 0; gx < GRID_RES; gx++) {
        const idx = gz * GRID_RES + gx;
        if (this.fireGrid[idx] <= 0) continue;
        const pt = this.sim.gridToLocal(gx, gz);
        if ((pt.x - rx) ** 2 + (pt.z - rz) ** 2 <= rSq * 1.25) {
          this.fireGrid[idx] = Math.max(0, this.fireGrid[idx] - dt * 2.2);
        }
      }
    }
  }

  private stepFlood(dt: number, activePhase: boolean): void {
    // Pour glacial flood surge continuously from NW breach
    const inflow = activePhase ? dt * 0.19 : dt * 0.04;
    this.addWaterAt(this.floodSource.x, this.floodSource.z, 0.058, inflow);

    // Shallow-water downhill cellular redistribution (2 relaxation substeps for crisp flow)
    const substeps = 2;
    const flowRate = clamp(dt * 12.0, 0.05, 0.42);
    for (let s = 0; s < substeps; s++) {
      this.waterNext.set(this.waterDepth);
      for (let gz = 1; gz < GRID_RES - 1; gz++) {
        for (let gx = 1; gx < GRID_RES - 1; gx++) {
          const idx = gz * GRID_RES + gx;
          const wd = this.waterDepth[idx];
          if (wd <= 0.0008) continue;

          // Water drains freely off the cliff rim!
          if (this.sim.mask[idx] <= 0.08) {
            this.waterNext[idx] *= 0.25;
            continue;
          }

          const surf = this.sim.heights[idx] + wd;
          const nIndices = [idx - 1, idx + 1, idx - GRID_RES, idx + GRID_RES];
          let totalDiff = 0;
          const diffs = [0, 0, 0, 0];

          for (let k = 0; k < 4; k++) {
            const ni = nIndices[k];
            const nSurf =
              this.sim.mask[ni] <= 0.08
                ? this.sim.heights[idx] - 0.06
                : this.sim.heights[ni] + this.waterDepth[ni];
            const diff = surf - nSurf;
            if (diff > 0.0005) {
              diffs[k] = diff;
              totalDiff += diff;
            }
          }

          if (totalDiff > 0) {
            const outMax = Math.min(wd * 0.85, totalDiff * flowRate * 0.5);
            this.waterNext[idx] -= outMax;
            for (let k = 0; k < 4; k++) {
              if (diffs[k] > 0) {
                const ni = nIndices[k];
                const share = (diffs[k] / totalDiff) * outMax;
                if (this.sim.mask[ni] > 0.08) {
                  this.waterNext[ni] = Math.min(0.09, this.waterNext[ni] + share);
                }
              }
            }
          }
        }
      }
      this.waterDepth.set(this.waterNext);
    }

    // Flood damages submerged cottages
    if (activePhase) {
      this.sim.cottages.forEach((c, idx) => {
        if (this.cottageHealth[idx] <= 0) return;
        const depthHere = this.sampleField(this.waterDepth, c.x, c.z);
        if (depthHere > 0.011) {
          this.cottageHealth[idx] = Math.max(0, this.cottageHealth[idx] - dt * 26 * (depthHere / 0.02));
          if (this.cottageHealth[idx] <= 0) {
            this.recordImpact(c.x, c.z);
          }
        }
      });
    }
  }

  private stepWildfire(dt: number, activePhase: boolean): void {
    this.fireNext.set(this.fireGrid);

    let totalFire = 0;
    for (let gz = 1; gz < GRID_RES - 1; gz++) {
      for (let gx = 1; gx < GRID_RES - 1; gx++) {
        const idx = gz * GRID_RES + gx;
        const f = this.fireGrid[idx];
        const m = this.sim.mask[idx];
        if (m <= 0.06) {
          this.fireNext[idx] = 0;
          continue;
        }

        const h = this.sim.heights[idx];
        const moist = this.sim.moisture[idx];

        // Carved deep trenches (water/bare rock) or soaked terrain naturally block & extinguish fire!
        if (h < SEA_LEVEL + 0.008 || moist > 0.68) {
          this.fireNext[idx] = Math.max(0, f - dt * 1.4);
          continue;
        }

        if (f > 0.05) {
          this.scorchGrid[idx] = Math.min(1, this.scorchGrid[idx] + dt * 0.25 * f);
          totalFire += f;
          // Fire slowly decays on already-charred cells, keeping front alive
          const burnOut = this.scorchGrid[idx] > 0.92 ? dt * 0.16 : 0;
          this.fireNext[idx] = clamp(f - burnOut, 0, 1);

          // Spread to adjacent neighbors during active phase (pushed westward by breeze!)
          if (activePhase && f > 0.35) {
            const dirs: Array<[number, number, number]> = [
              [-1, 0, 1.55], // Westbound toward village (wind-assisted!)
              [1, 0, 0.5],
              [0, -1, 0.95],
              [0, 1, 0.95],
            ];
            for (const [dx, dz, windBias] of dirs) {
              const ni = (gz + dz) * GRID_RES + (gx + dx);
              if (this.sim.mask[ni] <= 0.06) continue;
              const nh = this.sim.heights[ni];
              const nMoist = this.sim.moisture[ni];
              // Trench or very steep rock cliff acts as physical firebreak!
              if (nh < SEA_LEVEL + 0.008 || nh > 0.145 || Math.abs(nh - h) > 0.032) continue;
              if (nMoist > 0.64) continue;
              const dryness = clamp(1.15 - nMoist, 0.2, 1.0);
              const spread = dt * 0.68 * windBias * dryness * f;
              if (this.scorchGrid[ni] < 0.85) {
                this.fireNext[ni] = Math.min(1, this.fireNext[ni] + spread);
              }
            }
          }
        }
      }
    }

    this.fireGrid.set(this.fireNext);

    // Check cottage fire damage
    if (activePhase) {
      this.sim.cottages.forEach((c, idx) => {
        if (this.cottageHealth[idx] <= 0) return;
        const flameHere = this.sampleField(this.fireGrid, c.x, c.z);
        if (flameHere > 0.22) {
          this.cottageHealth[idx] = Math.max(0, this.cottageHealth[idx] - dt * 34 * flameHere);
          if (this.cottageHealth[idx] <= 0) {
            this.recordImpact(c.x, c.z);
          }
        }
      });

      // Early victory if player completely extinguished the wildfire!
      if (totalFire < 0.15 && this.elapsed > TELEGRAPH_SEC + 1.5) {
        this.finishVictory('Wildfire extinguished! The village stands unscathed.');
      }
    }
  }

  private stepBoulder(dt: number, activePhase: boolean): void {
    if (!this.boulder.active || this.boulder.fallenOff) return;

    if (!activePhase) {
      // Tremble menacingly on the peak before rolling loose!
      this.boulder.y =
        this.sim.sampleHeight(this.boulder.x, this.boulder.z) + this.boulder.radius;
      return;
    }

    // Compute terrain gradient at boulder position via central differences
    const eps = 0.025;
    const hx1 = this.sim.sampleHeight(this.boulder.x + eps, this.boulder.z);
    const hx0 = this.sim.sampleHeight(this.boulder.x - eps, this.boulder.z);
    const hz1 = this.sim.sampleHeight(this.boulder.x, this.boulder.z + eps);
    const hz0 = this.sim.sampleHeight(this.boulder.x, this.boulder.z - eps);

    const gradX = (hx1 - hx0) / (2 * eps);
    const gradZ = (hz1 - hz0) / (2 * eps);

    // Downhill gravity acceleration + gentle forward momentum + rolling friction
    const gravity = 0.72;
    this.boulder.vx += -gradX * gravity * dt;
    this.boulder.vz += (-gradZ * gravity + 0.055) * dt;

    // Damping
    const drag = Math.exp(-0.55 * dt);
    this.boulder.vx *= drag;
    this.boulder.vz *= drag;

    // Clamp max rolling speed
    const speed = Math.hypot(this.boulder.vx, this.boulder.vz);
    if (speed > 0.42) {
      this.boulder.vx = (this.boulder.vx / speed) * 0.42;
      this.boulder.vz = (this.boulder.vz / speed) * 0.42;
    }

    this.boulder.x += this.boulder.vx * dt;
    this.boulder.z += this.boulder.vz * dt;
    this.boulder.rollAngleX += (this.boulder.vz * dt) / this.boulder.radius;
    this.boulder.rollAngleZ -= (this.boulder.vx * dt) / this.boulder.radius;

    // Check if boulder rolled right off the floating island cliff! (Instant clever win!)
    if (!this.sim.isInsideIsland(this.boulder.x, this.boulder.z)) {
      this.boulder.fallenOff = true;
      this.boulder.y -= dt * 0.8;
      this.finishVictory('Boulder deflected off the island cliff!');
      return;
    }

    this.boulder.y =
      Math.max(SEA_LEVEL - 0.03, this.sim.sampleHeight(this.boulder.x, this.boulder.z)) +
      this.boulder.radius;

    // Check if boulder is trapped in a player-carved crater/trench
    if (speed < 0.025 && this.elapsed > TELEGRAPH_SEC + 3.0) {
      this.boulder.trappedTime += dt;
      if (this.boulder.trappedTime > 2.4) {
        this.finishVictory('Boulder trapped safely in your earthworks!');
        return;
      }
    } else {
      this.boulder.trappedTime = 0;
    }

    // Check collision with cottages
    this.sim.cottages.forEach((c, idx) => {
      if (this.cottageHealth[idx] <= 0) return;
      const dist = Math.hypot(this.boulder.x - c.x, this.boulder.z - c.z);
      if (dist < this.boulder.radius + 0.032) {
        this.cottageHealth[idx] = 0;
        this.recordImpact(c.x, c.z);
        // Slightly bounce/slow after smashing a cottage
        this.boulder.vx *= 0.72;
        this.boulder.vz *= 0.72;
      }
    });
  }

  private stepGiant(dt: number, activePhase: boolean): void {
    if (!this.giant.active || this.giant.fallenOff) return;

    this.giant.chompTimer = Math.max(0, this.giant.chompTimer - dt);
    this.giant.staggerTimer = Math.max(0, this.giant.staggerTimer - dt);

    if (!this.sim.isInsideIsland(this.giant.x, this.giant.z)) {
      this.giant.fallenOff = true;
      this.finishVictory('You pushed the Hungry Giant right off the island!');
      return;
    }

    if (!activePhase) {
      this.giant.y = Math.max(SEA_LEVEL, this.sim.sampleHeight(this.giant.x, this.giant.z));
      this.giant.stridePhase += dt * 1.8;
      return;
    }

    // Find nearest standing cottage to march toward
    let bestIdx = -1;
    let bestDist = Infinity;
    this.sim.cottages.forEach((c, idx) => {
      if (this.cottageHealth[idx] <= 0) return;
      const d = Math.hypot(c.x - this.giant.x, c.z - this.giant.z);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });

    if (bestIdx === -1) return;
    const target = this.sim.cottages[bestIdx];
    const dx = target.x - this.giant.x;
    const dz = target.z - this.giant.z;
    const dist = Math.hypot(dx, dz) || 1;
    const dirX = dx / dist;
    const dirZ = dz / dist;

    this.giant.facing = Math.atan2(dirX, dirZ);

    if (this.giant.staggerTimer > 0) {
      this.giant.y = Math.max(SEA_LEVEL, this.sim.sampleHeight(this.giant.x, this.giant.z));
      return;
    }

    // Probe terrain directly ahead of the giant's stomping feet
    const probeDist = 0.048;
    const aheadX = this.giant.x + dirX * probeDist;
    const aheadZ = this.giant.z + dirZ * probeDist;
    const currH = this.sim.sampleHeight(this.giant.x, this.giant.z);
    const aheadH = this.sim.sampleHeight(aheadX, aheadZ);
    const stepRise = aheadH - currH;

    // A deep carved moat (< SEA_LEVEL + 0.002) OR steep sculpted cliff (rise > 0.036) blocks the giant!
    const blockedByMoat = aheadH < SEA_LEVEL + 0.002;
    const blockedByWall = stepRise > 0.034;

    if (blockedByMoat || blockedByWall) {
      this.giant.blockedTime += dt;
      // Giant tries to sidestep left/right along the obstacle, dramatically slowed!
      const sideSign = Math.sin(this.elapsed * 1.3) >= 0 ? 1 : -1;
      const sx = -dirZ * sideSign;
      const sz = dirX * sideSign;
      const sideX = this.giant.x + sx * dt * 0.028;
      const sideZ = this.giant.z + sz * dt * 0.028;
      if (
        this.sim.isInsideIsland(sideX, sideZ) &&
        this.sim.sampleHeight(sideX, sideZ) >= SEA_LEVEL + 0.002
      ) {
        this.giant.x = sideX;
        this.giant.z = sideZ;
      }
      this.giant.stridePhase += dt * 3.0;
    } else {
      // Clear ground: steady lumbering march toward the village
      const marchSpeed = 0.046;
      this.giant.x += dirX * marchSpeed * dt;
      this.giant.z += dirZ * marchSpeed * dt;
      this.giant.stridePhase += dt * 6.2;
    }

    this.giant.y = Math.max(SEA_LEVEL, this.sim.sampleHeight(this.giant.x, this.giant.z));

    // Chomp cottage if giant reaches it!
    if (dist < 0.068) {
      this.giant.chompTimer = 0.45;
      this.cottageHealth[bestIdx] = Math.max(0, this.cottageHealth[bestIdx] - dt * 52);
      if (this.cottageHealth[bestIdx] <= 0) {
        this.recordImpact(target.x, target.z);
      }
    }
  }

  private recordImpact(x: number, z: number): void {
    this.impactFlashCount += 1;
    this.lastImpactPoint = {x, z};
  }

  private checkOutcome(): void {
    if (this.outcome !== 'playing') return;

    const saved = this.cottageHealth.filter((hp) => hp > 0).length;
    if (saved === 0) {
      this.outcome = 'defeat';
      this.stars = 0;
      this.summaryText = 'The village was overwhelmed. Try sculpting a different defense!';
      return;
    }

    if (this.timeRemaining <= 0) {
      this.finishVictory(
        saved === this.cottageHealth.length
          ? 'Flawless defense! Every cottage survived the disaster.'
          : `${saved} of ${this.cottageHealth.length} cottages saved!`,
      );
    }
  }

  private finishVictory(message: string): void {
    if (this.outcome !== 'playing') return;
    const saved = this.cottageHealth.filter((hp) => hp > 0).length;
    const total = this.cottageHealth.length;
    this.outcome = 'victory';
    this.stars = saved === total ? 3 : saved >= Math.ceil(total * 0.66) ? 2 : 1;
    this.summaryText = message;
    this.sim.harmonyScore += this.stars * 30;
  }

  sampleField(field: Float32Array, x: number, z: number): number {
    const {gx, gz} = this.sim.localToGrid(x, z);
    const ix = clamp(Math.round(gx), 0, GRID_RES - 1);
    const iz = clamp(Math.round(gz), 0, GRID_RES - 1);
    return field[iz * GRID_RES + ix];
  }

  getSnapshot(): PuzzleSnapshot {
    const def = this.getDefinition(this.activePuzzleId);
    const saved = this.cottageHealth.filter((hp) => hp > 0).length;
    return {
      mode: this.mode,
      puzzleId: this.activePuzzleId,
      puzzleDef: def,
      outcome: this.outcome,
      timeRemaining: this.timeRemaining,
      durationSec: this.durationSec,
      telegraphRemaining: Math.max(0, TELEGRAPH_SEC - this.elapsed),
      cottagesSaved: saved,
      cottagesTotal: this.cottageHealth.length,
      cottageHealth: [...this.cottageHealth],
      stars: this.stars,
      summaryText: this.summaryText,
    };
  }
}
