/**
 * Core Island Simulation (`src/sim/islandSimulation.ts`)
 * ------------------------------------------------------
 * Pure, Three.js-free simulation of the miniature floating island:
 * - Heightfield & moisture grid (`sculptAt`, `digTrenchSegment`, `pourRainAt`),
 *   biome classification, and deterministic island generation.
 * - Autonomous villagers, village cottages, growing trees, storm/lightning
 *   weather cycles, and cupped-hands sanctuary shielding.
 */
export type GodPower = 'sculpt' | 'trench' | 'rain' | 'shield';

export type WeatherPhase = 'sunny' | 'gathering' | 'storm' | 'clearing';

export type VillagerState =
  | 'wandering'
  | 'gathering'
  | 'celebrating'
  | 'fleeing'
  | 'sheltering';

export type BiomeType = 'water' | 'sand' | 'dry' | 'meadow' | 'lush' | 'rock' | 'snow';

export interface Villager {
  id: number;
  x: number;
  z: number;
  y: number;
  vx: number;
  vz: number;
  targetX: number;
  targetZ: number;
  facing: number;
  gaitPhase: number;
  bounce: number;
  morale: number;
  state: VillagerState;
  shielded: boolean;
  tunicColor: number;
  hatType: 'straw' | 'hood' | 'cap';
  homeIndex: number;
  waitTimer: number;
}

export interface Cottage {
  id: number;
  x: number;
  z: number;
  y: number;
  rotation: number;
  scale: number;
  roofColor: number;
  builtProgress: number;
}

export interface TreeSpot {
  id: number;
  x: number;
  z: number;
  y: number;
  growth: number;
  maxScale: number;
  kind: 'pine' | 'oak' | 'blossom';
  yaw: number;
}

export interface LightningEvent {
  id: number;
  x: number;
  z: number;
  y: number;
  deflected: boolean;
  shieldX: number;
  shieldZ: number;
  shieldRadius: number;
  age: number;
}

export interface RainActionState {
  active: boolean;
  x: number;
  z: number;
  radius: number;
  intensity: number;
}

export interface ShieldActionState {
  active: boolean;
  x: number;
  z: number;
  radius: number;
  strength: number;
}

export interface SculptActionState {
  active: boolean;
  x: number;
  z: number;
  radius: number;
  direction: number; // +1 raise, -1 lower, 0 idle
}

export interface IslandStats {
  villagerCount: number;
  cottageCount: number;
  lushPercent: number;
  happyPercent: number;
  harmonyScore: number;
  shieldedCount: number;
  savedFromStorm: number;
  deflectedStrikes: number;
  sculptCount: number;
  weatherPhase: WeatherPhase;
  stormIntensity: number;
  activePower: GodPower;
}

export const GRID_RES = 41;
export const ISLAND_RADIUS = 0.42;
export const SEA_LEVEL = 0.015;
export const MIN_HEIGHT = -0.055;
export const MAX_HEIGHT = 0.24;

const TUNIC_PALETTE = [
  0xd9534f,
  0x3b82c4,
  0xe8a838,
  0x57a773,
  0xb565a7,
  0xde7a3e,
  0x4aa3a2,
];

const ROOF_PALETTE = [0xc95a3c, 0xb84a39, 0xd4763b, 0x9e4b3a, 0xc26c3a, 0xa84836];

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

export function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function classifyBiome(height: number, moisture: number): BiomeType {
  if (height < SEA_LEVEL + 0.004) return 'water';
  if (height < SEA_LEVEL + 0.022) return 'sand';
  if (height > 0.165) return 'snow';
  if (height > 0.125) return 'rock';
  if (moisture > 0.56) return 'lush';
  if (moisture > 0.28) return 'meadow';
  return 'dry';
}

/**
 * Pure simulation core for the Tiny World tabletop floating island.
 * Zero Three.js dependencies so all mechanics are fast and unit-testable.
 */
export class IslandSimulation {
  readonly gridRes = GRID_RES;
  readonly radius = ISLAND_RADIUS;
  readonly heights: Float32Array;
  readonly moisture: Float32Array;
  readonly mask: Float32Array;

  villagers: Villager[] = [];
  cottages: Cottage[] = [];
  trees: TreeSpot[] = [];
  lightningEvents: LightningEvent[] = [];

  activePower: GodPower = 'sculpt';
  weatherPhase: WeatherPhase = 'sunny';
  weatherTimer = 0;
  stormIntensity = 0;
  windAngle = 0.6;
  elapsedTime = 0;

  rain: RainActionState = {active: false, x: 0, z: 0, radius: 0.15, intensity: 0};
  shield: ShieldActionState = {active: false, x: 0, z: 0, radius: 0.17, strength: 0};
  sculpt: SculptActionState = {active: false, x: 0, z: 0, radius: 0.12, direction: 0};

  harmonyScore = 24;
  savedFromStorm = 0;
  deflectedStrikes = 0;
  sculptCount = 0;
  terrainDirty = true;
  moistureDirty = true;

  private rng: () => number;
  private nextLightningTimer = 2.5;
  private nextLightningId = 1;
  private nextCottageCooldown = 0;
  private saveAccumulator = 0;
  private harmonyAccumulator = 0;

  constructor(seed = 20260412) {
    this.rng = createSeededRng(seed);
    this.heights = new Float32Array(GRID_RES * GRID_RES);
    this.moisture = new Float32Array(GRID_RES * GRID_RES);
    this.mask = new Float32Array(GRID_RES * GRID_RES);
    this.reset(seed);
  }

  reset(seed = 20260412): void {
    this.rng = createSeededRng(seed);
    this.weatherPhase = 'sunny';
    this.weatherTimer = 0;
    this.stormIntensity = 0;
    this.elapsedTime = 0;
    this.harmonyScore = 24;
    this.savedFromStorm = 0;
    this.deflectedStrikes = 0;
    this.sculptCount = 0;
    this.nextLightningTimer = 2.4;
    this.nextCottageCooldown = 4;
    this.saveAccumulator = 0;
    this.harmonyAccumulator = 0;
    this.lightningEvents = [];
    this.rain = {active: false, x: 0, z: 0, radius: 0.15, intensity: 0};
    this.shield = {active: false, x: 0, z: 0, radius: 0.17, strength: 0};
    this.sculpt = {active: false, x: 0, z: 0, radius: 0.12, direction: 0};

    this.generateInitialTerrain();
    this.spawnInitialVillage();
    this.spawnInitialTrees();
    this.terrainDirty = true;
    this.moistureDirty = true;
  }

  /**
   * Configures a custom deterministic terrain & village layout for a Disaster Puzzle level.
   */
  loadPuzzleLayout(
    heightFn: (x: number, z: number, edgeFalloff: number) => number,
    moistureFn: (x: number, z: number) => number,
    cottageSpecs: Array<[number, number, number]>,
  ): void {
    this.weatherPhase = 'sunny';
    this.weatherTimer = 0;
    this.stormIntensity = 0;
    this.lightningEvents = [];
    this.rain = {active: false, x: 0, z: 0, radius: 0.15, intensity: 0};
    this.shield = {active: false, x: 0, z: 0, radius: 0.17, strength: 0};
    this.sculpt = {active: false, x: 0, z: 0, radius: 0.12, direction: 0};

    for (let gz = 0; gz < this.gridRes; gz++) {
      for (let gx = 0; gx < this.gridRes; gx++) {
        const idx = gz * this.gridRes + gx;
        const {x, z} = this.gridToLocal(gx, gz);
        const dist = Math.hypot(x, z);
        const angle = Math.atan2(z, x);
        const bound = this.getBoundaryRadius(angle);
        const normR = dist / bound;

        if (normR >= 1.0) {
          this.mask[idx] = 0;
          this.heights[idx] = MIN_HEIGHT;
          this.moisture[idx] = 0.2;
          continue;
        }
        const edgeFalloff = Math.pow(clamp(1 - Math.pow(normR, 2.4), 0, 1), 0.72);
        this.mask[idx] = edgeFalloff;
        this.heights[idx] = clamp(heightFn(x, z, edgeFalloff), MIN_HEIGHT, MAX_HEIGHT);
        this.moisture[idx] = clamp(moistureFn(x, z), 0.05, 0.95);
      }
    }

    this.cottages = cottageSpecs.map(([x, z, rot], i) => ({
      id: i + 1,
      x,
      z,
      y: Math.max(SEA_LEVEL + 0.012, this.sampleHeight(x, z)),
      rotation: rot,
      scale: 1,
      roofColor: ROOF_PALETTE[i % ROOF_PALETTE.length],
      builtProgress: 1,
    }));

    const hats: Array<Villager['hatType']> = ['straw', 'hood', 'cap'];
    this.villagers = [];
    for (let i = 0; i < 6; i++) {
      const home = this.cottages[i % this.cottages.length];
      const ang = (i / 6) * Math.PI * 2 + 0.4;
      const vx = home.x + Math.cos(ang) * 0.045;
      const vz = home.z + Math.sin(ang) * 0.045;
      this.villagers.push({
        id: i + 1,
        x: vx,
        z: vz,
        y: Math.max(SEA_LEVEL, this.sampleHeight(vx, vz)),
        vx: 0,
        vz: 0,
        targetX: vx,
        targetZ: vz,
        facing: ang,
        gaitPhase: i * 0.8,
        bounce: 0,
        morale: 85,
        state: 'wandering',
        shielded: false,
        tunicColor: TUNIC_PALETTE[i % TUNIC_PALETTE.length],
        hatType: hats[i % hats.length],
        homeIndex: i % this.cottages.length,
        waitTimer: 1.0,
      });
    }

    this.spawnInitialTrees();
    this.terrainDirty = true;
    this.moistureDirty = true;
  }

  /** Converts grid coordinates (gx, gz) in [0, GRID_RES - 1] to local island (x, z) meters. */
  gridToLocal(gx: number, gz: number): {x: number; z: number} {
    const u = (gx / (this.gridRes - 1)) * 2 - 1;
    const v = (gz / (this.gridRes - 1)) * 2 - 1;
    return {x: u * this.radius, z: v * this.radius};
  }

  /** Converts local island (x, z) meters to fractional grid coordinates. */
  localToGrid(x: number, z: number): {gx: number; gz: number} {
    const u = (x / this.radius + 1) * 0.5;
    const v = (z / this.radius + 1) * 0.5;
    return {
      gx: clamp(u * (this.gridRes - 1), 0, this.gridRes - 1),
      gz: clamp(v * (this.gridRes - 1), 0, this.gridRes - 1),
    };
  }

  /** Organic scalloped boundary radius at angle theta. */
  getBoundaryRadius(angle: number): number {
    const scallop =
      1.0 +
      0.065 * Math.sin(angle * 3 + 0.5) +
      0.045 * Math.cos(angle * 5 - 1.1) +
      0.025 * Math.sin(angle * 7 + 2.2);
    return this.radius * 0.92 * scallop;
  }

  isInsideIsland(x: number, z: number): boolean {
    const dist = Math.hypot(x, z);
    const angle = Math.atan2(z, x);
    return dist <= this.getBoundaryRadius(angle);
  }

  private generateInitialTerrain(): void {
    for (let gz = 0; gz < this.gridRes; gz++) {
      for (let gx = 0; gx < this.gridRes; gx++) {
        const idx = gz * this.gridRes + gx;
        const {x, z} = this.gridToLocal(gx, gz);
        const dist = Math.hypot(x, z);
        const angle = Math.atan2(z, x);
        const bound = this.getBoundaryRadius(angle);
        const normR = dist / bound;

        if (normR >= 1.0) {
          this.mask[idx] = 0;
          this.heights[idx] = MIN_HEIGHT;
          this.moisture[idx] = 0.2;
          continue;
        }

        const edgeFalloff = Math.pow(clamp(1 - Math.pow(normR, 2.4), 0, 1), 0.72);
        this.mask[idx] = edgeFalloff;

        // Gentle central plateau + scenic north-west hill + cove bay on south-east
        const baseDome = 0.052 * edgeFalloff;
        const nwPeak =
          0.088 *
          Math.exp(-((x + 0.13) ** 2 + (z + 0.12) ** 2) / (2 * 0.095 * 0.095));
        const neRidge =
          0.048 *
          Math.exp(-((x - 0.14) ** 2 + (z + 0.07) ** 2) / (2 * 0.09 * 0.09));
        const seLagoon =
          -0.068 *
          Math.exp(-((x - 0.14) ** 2 + (z - 0.14) ** 2) / (2 * 0.095 * 0.095));
        const ripples =
          0.008 * Math.sin(x * 16 + 0.4) * Math.cos(z * 14 - 0.3) +
          0.005 * Math.sin((x + z) * 24);

        const h = clamp(baseDome + nwPeak + neRidge + seLagoon + ripples, MIN_HEIGHT, MAX_HEIGHT);
        this.heights[idx] = h;

        // Start with half-meadow, half-sun-baked patch so player's Rain power produces immediate blooming magic
        const sunPatch = Math.exp(-((x - 0.05) ** 2 + (z - 0.04) ** 2) / (2 * 0.18 * 0.18));
        this.moisture[idx] = clamp(0.48 - sunPatch * 0.2 + nwPeak * 1.4, 0.18, 0.72);
      }
    }
  }

  private spawnInitialVillage(): void {
    this.cottages = [];
    const presets: Array<[number, number, number]> = [
      [-0.08, 0.09, 0.5],
      [0.08, -0.08, -0.8],
      [-0.16, -0.02, 1.3],
    ];
    presets.forEach(([x, z, rot], i) => {
      const y = Math.max(SEA_LEVEL + 0.012, this.sampleHeight(x, z));
      this.cottages.push({
        id: i + 1,
        x,
        z,
        y,
        rotation: rot,
        scale: 1,
        roofColor: ROOF_PALETTE[i % ROOF_PALETTE.length],
        builtProgress: 1,
      });
    });

    this.villagers = [];
    const hats: Array<Villager['hatType']> = ['straw', 'hood', 'cap'];
    for (let i = 0; i < 9; i++) {
      const home = this.cottages[i % this.cottages.length];
      const angle = (i / 9) * Math.PI * 2 + 0.3;
      const dist = 0.05 + this.rng() * 0.08;
      const x = clamp(home.x + Math.cos(angle) * dist, -0.24, 0.22);
      const z = clamp(home.z + Math.sin(angle) * dist, -0.22, 0.22);
      const y = Math.max(SEA_LEVEL, this.sampleHeight(x, z));
      this.villagers.push({
        id: i + 1,
        x,
        z,
        y,
        vx: 0,
        vz: 0,
        targetX: x,
        targetZ: z,
        facing: angle,
        gaitPhase: this.rng() * Math.PI * 2,
        bounce: 0,
        morale: 76 + this.rng() * 14,
        state: 'wandering',
        shielded: false,
        tunicColor: TUNIC_PALETTE[i % TUNIC_PALETTE.length],
        hatType: hats[i % hats.length],
        homeIndex: i % this.cottages.length,
        waitTimer: this.rng() * 1.5,
      });
    }
  }

  private spawnInitialTrees(): void {
    this.trees = [];
    const kinds: Array<TreeSpot['kind']> = ['pine', 'oak', 'blossom'];
    let attempts = 0;
    while (this.trees.length < 24 && attempts < 220) {
      attempts++;
      const angle = this.rng() * Math.PI * 2;
      const r = (0.16 + this.rng() * 0.66) * this.radius;
      const x = Math.cos(angle) * r;
      const z = Math.sin(angle) * r;
      if (!this.isInsideIsland(x, z)) continue;

      const h = this.sampleHeight(x, z);
      if (h < SEA_LEVEL + 0.018 || h > 0.145) continue;

      // Avoid center windmill and cottages
      if (Math.hypot(x - 0.0, z - 0.01) < 0.07) continue;
      if (this.cottages.some((c) => Math.hypot(c.x - x, c.z - z) < 0.068)) continue;
      if (this.trees.some((t) => Math.hypot(t.x - x, t.z - z) < 0.048)) continue;

      const m = this.sampleMoisture(x, z);
      this.trees.push({
        id: this.trees.length + 1,
        x,
        z,
        y: h,
        growth: clamp(0.45 + m * 0.55, 0.35, 1),
        maxScale: 0.8 + this.rng() * 0.45,
        kind: kinds[this.trees.length % kinds.length],
        yaw: this.rng() * Math.PI * 2,
      });
    }
  }

  sampleHeight(x: number, z: number): number {
    return this.sampleGrid(this.heights, x, z);
  }

  sampleMoisture(x: number, z: number): number {
    return this.sampleGrid(this.moisture, x, z);
  }

  private sampleGrid(grid: Float32Array, x: number, z: number): number {
    const {gx, gz} = this.localToGrid(x, z);
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const x1 = Math.min(x0 + 1, this.gridRes - 1);
    const z1 = Math.min(z0 + 1, this.gridRes - 1);
    const fx = gx - x0;
    const fz = gz - z0;

    const h00 = grid[z0 * this.gridRes + x0];
    const h10 = grid[z0 * this.gridRes + x1];
    const h01 = grid[z1 * this.gridRes + x0];
    const h11 = grid[z1 * this.gridRes + x1];

    const h0 = h00 + (h10 - h00) * fx;
    const h1 = h01 + (h11 - h01) * fx;
    return h0 + (h1 - h0) * fz;
  }

  setPower(power: GodPower): void {
    this.activePower = power;
    if (power !== 'rain') this.rain.active = false;
    if (power !== 'shield') this.shield.active = false;
    if (power !== 'sculpt' && power !== 'trench') this.sculpt.active = false;
  }

  /**
   * Flat-swipe Trench carving: carves a continuous recessed channel between (x0, z0) and (x1, z1).
   * Ideal for diverting floods, creating wildfire firebreaks, catching boulders, or digging moats.
   */
  digTrenchSegment(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    width = 0.068,
    depth = 0.048,
  ): number {
    const segDx = x1 - x0;
    const segDz = z1 - z0;
    const segLenSq = segDx * segDx + segDz * segDz;
    const rSq = width * width;
    let totalCarved = 0;

    for (let gz = 0; gz < this.gridRes; gz++) {
      for (let gx = 0; gx < this.gridRes; gx++) {
        const idx = gz * this.gridRes + gx;
        const m = this.mask[idx];
        if (m <= 0.02) continue;

        const pt = this.gridToLocal(gx, gz);
        let t = 0;
        if (segLenSq > 1e-6) {
          t = clamp(((pt.x - x0) * segDx + (pt.z - z0) * segDz) / segLenSq, 0, 1);
        }
        const cx = x0 + segDx * t;
        const cz = z0 + segDz * t;
        const distSq = (pt.x - cx) ** 2 + (pt.z - cz) ** 2;
        if (distSq > rSq * 2.2) continue;

        const weight = Math.exp(-distSq / (2 * rSq * 0.34));
        const prev = this.heights[idx];
        const next = clamp(prev - depth * weight, MIN_HEIGHT, MAX_HEIGHT);
        if (next < prev) {
          this.heights[idx] = next;
          totalCarved += prev - next;
        }
      }
    }

    if (totalCarved > 0) {
      this.terrainDirty = true;
      this.sculptCount += 1;
      this.sculpt.active = true;
      this.sculpt.x = x1;
      this.sculpt.z = z1;
      this.sculpt.radius = width * 1.1;
      this.sculpt.direction = -1;
      this.harmonyAccumulator += totalCarved * 18;
      this.syncPropsToTerrain();
    }
    return totalCarved;
  }

  /**
   * Pinch-and-pull sculpting: positive deltaHeight raises terrain, negative carves valleys.
   * Returns total height volume displaced.
   */
  sculptAt(x: number, z: number, deltaHeight: number, brushRadius = 0.125): number {
    if (!Number.isFinite(deltaHeight) || Math.abs(deltaHeight) < 1e-6) return 0;

    const rSq = brushRadius * brushRadius;
    let totalChange = 0;

    for (let gz = 0; gz < this.gridRes; gz++) {
      for (let gx = 0; gx < this.gridRes; gx++) {
        const idx = gz * this.gridRes + gx;
        const m = this.mask[idx];
        if (m <= 0.02) continue;

        const pt = this.gridToLocal(gx, gz);
        const dx = pt.x - x;
        const dz = pt.z - z;
        const distSq = dx * dx + dz * dz;
        if (distSq > rSq * 2.4) continue;

        const weight = Math.exp(-distSq / (2 * rSq * 0.36)) * Math.min(1, m * 1.45);
        const prev = this.heights[idx];
        const next = clamp(prev + deltaHeight * weight, MIN_HEIGHT, MAX_HEIGHT);
        if (next !== prev) {
          this.heights[idx] = next;
          totalChange += Math.abs(next - prev);
        }
      }
    }

    if (totalChange > 0) {
      this.terrainDirty = true;
      this.sculptCount += 1;
      this.sculpt.active = true;
      this.sculpt.x = x;
      this.sculpt.z = z;
      this.sculpt.radius = brushRadius;
      this.sculpt.direction = deltaHeight >= 0 ? 1 : -1;
      this.harmonyAccumulator += totalChange * 25;
      this.syncPropsToTerrain();
    }
    return totalChange;
  }

  /**
   * Spread-fingers Rain power: hydrates terrain, blooms foliage, cheers villagers.
   */
  pourRainAt(x: number, z: number, dt: number, radius = 0.16): number {
    const safeDt = clamp(dt, 0, 0.1);
    this.rain.active = true;
    this.rain.x = x;
    this.rain.z = z;
    this.rain.radius = radius;
    this.rain.intensity = Math.min(1, this.rain.intensity + safeDt * 4);

    const rSq = radius * radius;
    let moistureAdded = 0;
    for (let gz = 0; gz < this.gridRes; gz++) {
      for (let gx = 0; gx < this.gridRes; gx++) {
        const idx = gz * this.gridRes + gx;
        if (this.mask[idx] <= 0.02) continue;
        const pt = this.gridToLocal(gx, gz);
        const distSq = (pt.x - x) ** 2 + (pt.z - z) ** 2;
        if (distSq > rSq * 2.2) continue;

        const w = Math.exp(-distSq / (2 * rSq * 0.45));
        const prev = this.moisture[idx];
        const next = clamp(prev + safeDt * 0.55 * w, 0, 1);
        if (next > prev) {
          this.moisture[idx] = next;
          moistureAdded += next - prev;
        }
      }
    }

    if (moistureAdded > 0) {
      this.moistureDirty = true;
      this.harmonyAccumulator += moistureAdded * 0.45;
    }

    // Bloom trees under the raincloud
    for (const tree of this.trees) {
      if (Math.hypot(tree.x - x, tree.z - z) <= radius * 1.25) {
        tree.growth = clamp(tree.growth + safeDt * 0.45, 0.25, 1.0);
      }
    }

    // Gentle rain delights villagers (outside severe storms)
    if (this.weatherPhase !== 'storm') {
      for (const v of this.villagers) {
        if (Math.hypot(v.x - x, v.z - z) <= radius * 1.15) {
          v.morale = clamp(v.morale + safeDt * 10, 0, 100);
          v.state = 'celebrating';
        }
      }
    }

    return moistureAdded;
  }

  /**
   * Cup-hands Shield power: creates a protective sanctuary dome over villagers.
   */
  setShield(active: boolean, x = 0, z = 0, radius = 0.175): void {
    this.shield.active = active;
    if (active) {
      this.shield.x = clamp(x, -this.radius * 0.78, this.radius * 0.78);
      this.shield.z = clamp(z, -this.radius * 0.78, this.radius * 0.78);
      this.shield.radius = radius;
    }
  }

  triggerStorm(): void {
    this.weatherPhase = 'gathering';
    this.weatherTimer = 0;
    this.nextLightningTimer = 1.6;
  }

  clearStorm(): void {
    this.weatherPhase = 'clearing';
    this.weatherTimer = 0;
  }

  syncPropsToTerrain(): void {
    for (const c of this.cottages) {
      c.y = Math.max(SEA_LEVEL + 0.004, this.sampleHeight(c.x, c.z));
    }
    for (const t of this.trees) {
      t.y = this.sampleHeight(t.x, t.z);
    }
    for (const v of this.villagers) {
      v.y = Math.max(SEA_LEVEL, this.sampleHeight(v.x, v.z));
    }
  }

  step(rawDt: number): void {
    const dt = clamp(rawDt, 0, 0.05);
    this.elapsedTime += dt;
    this.windAngle += dt * 0.18;

    // Fade transient action strengths
    if (!this.rain.active) {
      this.rain.intensity = Math.max(0, this.rain.intensity - dt * 2.6);
    }
    if (this.shield.active) {
      this.shield.strength = Math.min(1, this.shield.strength + dt * 5.0);
    } else {
      this.shield.strength = Math.max(0, this.shield.strength - dt * 3.5);
    }

    this.stepWeather(dt);
    this.stepMoistureEvaporation(dt);
    this.stepVillagers(dt);
    this.stepVillageGrowth(dt);
    this.stepLightning(dt);

    if (this.harmonyAccumulator >= 1) {
      const gained = Math.floor(this.harmonyAccumulator);
      this.harmonyScore += gained;
      this.harmonyAccumulator -= gained;
    }
  }

  private stepWeather(dt: number): void {
    this.weatherTimer += dt;

    if (this.weatherPhase === 'sunny') {
      this.stormIntensity = Math.max(0, this.stormIntensity - dt * 0.45);
      // Calm opening window (~24s) so the island thrives peacefully before first storm
      if (this.weatherTimer >= 24) {
        this.weatherPhase = 'gathering';
        this.weatherTimer = 0;
      }
    } else if (this.weatherPhase === 'gathering') {
      this.stormIntensity = clamp(this.weatherTimer / 4.0, 0, 0.55);
      if (this.weatherTimer >= 4.0) {
        this.weatherPhase = 'storm';
        this.weatherTimer = 0;
        this.nextLightningTimer = 1.2;
      }
    } else if (this.weatherPhase === 'storm') {
      this.stormIntensity = clamp(0.55 + Math.min(1, this.weatherTimer / 2.5) * 0.45, 0, 1);
      // Storm hydrates island slightly too
      if (this.weatherTimer >= 16) {
        this.weatherPhase = 'clearing';
        this.weatherTimer = 0;
      }
    } else if (this.weatherPhase === 'clearing') {
      this.stormIntensity = Math.max(0, this.stormIntensity - dt * 0.35);
      if (this.stormIntensity <= 0.01 || this.weatherTimer >= 3.5) {
        this.stormIntensity = 0;
        this.weatherPhase = 'sunny';
        this.weatherTimer = 0;
      }
    }
  }

  private stepMoistureEvaporation(dt: number): void {
    if (this.weatherPhase === 'sunny' && !this.rain.active) {
      // Very gentle sun evaporation
      const evap = dt * 0.005;
      for (let i = 0; i < this.moisture.length; i++) {
        if (this.mask[i] > 0.02 && this.moisture[i] > 0.22) {
          this.moisture[i] = Math.max(0.22, this.moisture[i] - evap);
        }
      }
    } else if (this.weatherPhase === 'storm') {
      const soak = dt * 0.02;
      let changed = false;
      for (let i = 0; i < this.moisture.length; i++) {
        if (this.mask[i] > 0.02 && this.moisture[i] < 0.85) {
          this.moisture[i] = Math.min(0.85, this.moisture[i] + soak);
          changed = true;
        }
      }
      if (changed) this.moistureDirty = true;
    }
  }

  private stepVillagers(dt: number): void {
    const isStormy = this.weatherPhase === 'storm' || this.weatherPhase === 'gathering';
    let shieldedNow = 0;

    for (const v of this.villagers) {
      const distToShield = Math.hypot(v.x - this.shield.x, v.z - this.shield.z);
      v.shielded = this.shield.active && distToShield <= this.shield.radius * 0.96;

      if (v.shielded) {
        shieldedNow++;
      }

      if (this.weatherPhase === 'storm') {
        if (v.shielded) {
          v.state = 'sheltering';
          v.morale = clamp(v.morale + dt * 9, 0, 100);
          this.saveAccumulator += dt * 0.8;
          this.harmonyAccumulator += dt * 0.9;
        } else {
          v.state = 'fleeing';
          v.morale = clamp(v.morale - dt * 4.5, 18, 100);
        }
      } else if (this.weatherPhase === 'gathering') {
        v.state = v.shielded ? 'sheltering' : 'fleeing';
      } else if (this.rain.active && Math.hypot(v.x - this.rain.x, v.z - this.rain.z) <= this.rain.radius) {
        v.state = 'celebrating';
        v.morale = clamp(v.morale + dt * 6, 0, 100);
      } else {
        if (v.state === 'fleeing' || v.state === 'sheltering' || v.state === 'celebrating') {
          v.state = 'wandering';
        }
        v.morale = clamp(v.morale + dt * 1.2, 0, 100);
      }

      // Target selection
      if (isStormy && this.shield.active) {
        // Run toward the player's cupped-hand sanctuary shield!
        const angle = (v.id * 2.17) % (Math.PI * 2);
        const ring = Math.min(0.055, this.shield.radius * 0.42);
        v.targetX = this.shield.x + Math.cos(angle) * ring;
        v.targetZ = this.shield.z + Math.sin(angle) * ring;
      } else if (isStormy) {
        const home = this.cottages[v.homeIndex % this.cottages.length];
        if (home) {
          v.targetX = home.x + Math.cos(v.id * 1.7) * 0.032;
          v.targetZ = home.z + Math.sin(v.id * 1.7) * 0.032;
        }
      } else {
        v.waitTimer -= dt;
        const distToTarget = Math.hypot(v.targetX - v.x, v.targetZ - v.z);
        if (distToTarget < 0.018 || v.waitTimer <= 0) {
          this.pickSafeTargetFor(v);
          v.waitTimer = 2.8 + this.rng() * 3.8;
        }
      }

      // Move toward target
      const dx = v.targetX - v.x;
      const dz = v.targetZ - v.z;
      const dist = Math.hypot(dx, dz);
      const baseSpeed = v.state === 'fleeing' ? 0.092 : v.state === 'celebrating' ? 0.035 : 0.048;

      if (dist > 0.008) {
        const stepLen = Math.min(dist, baseSpeed * dt);
        const nx = v.x + (dx / dist) * stepLen;
        const nz = v.z + (dz / dist) * stepLen;
        const nextH = this.sampleHeight(nx, nz);

        if (this.isInsideIsland(nx, nz) && nextH >= SEA_LEVEL + 0.002) {
          v.vx = (nx - v.x) / Math.max(dt, 1e-4);
          v.vz = (nz - v.z) / Math.max(dt, 1e-4);
          v.x = nx;
          v.z = nz;
          v.facing = Math.atan2(dx, dz);
          v.gaitPhase += stepLen * 58;
        } else {
          // Gently steer back toward island center if blocked by carved lagoon
          this.pickSafeTargetFor(v);
        }
      } else {
        v.vx = 0;
        v.vz = 0;
      }

      // If terrain was carved beneath the villager, nudge toward higher land
      const currentH = this.sampleHeight(v.x, v.z);
      if (currentH < SEA_LEVEL + 0.002) {
        v.x *= 0.94;
        v.z *= 0.94;
      }
      v.y = Math.max(SEA_LEVEL, this.sampleHeight(v.x, v.z));

      // Expressive bounce during celebrations or walking
      if (v.state === 'celebrating' || (v.shielded && this.weatherPhase === 'storm')) {
        v.bounce = Math.abs(Math.sin(this.elapsedTime * 7.5 + v.id)) * 0.011;
      } else {
        const speed = Math.hypot(v.vx, v.vz);
        v.bounce = speed > 0.005 ? Math.abs(Math.sin(v.gaitPhase)) * 0.005 : 0;
      }
    }

    if (this.weatherPhase === 'storm' && shieldedNow > 0 && this.saveAccumulator >= 1) {
      const gained = Math.floor(this.saveAccumulator);
      this.savedFromStorm += gained;
      this.saveAccumulator -= gained;
    }
  }

  private pickSafeTargetFor(v: Villager): void {
    for (let attempt = 0; attempt < 12; attempt++) {
      const angle = this.rng() * Math.PI * 2;
      const r = (0.08 + this.rng() * 0.65) * this.radius;
      const tx = Math.cos(angle) * r;
      const tz = Math.sin(angle) * r;
      if (!this.isInsideIsland(tx, tz)) continue;
      const h = this.sampleHeight(tx, tz);
      if (h >= SEA_LEVEL + 0.008 && h <= 0.16) {
        v.targetX = tx;
        v.targetZ = tz;
        return;
      }
    }
    v.targetX = 0;
    v.targetZ = 0;
  }

  private stepVillageGrowth(dt: number): void {
    for (const c of this.cottages) {
      if (c.builtProgress < 1) {
        c.builtProgress = Math.min(1, c.builtProgress + dt * 0.9);
      }
    }

    this.nextCottageCooldown -= dt;
    if (this.nextCottageCooldown > 0 || this.cottages.length >= 6) return;

    const lush = this.computeLushPercent();
    const targetCottages = Math.min(6, 3 + Math.floor((lush - 42) / 14) + Math.floor(this.harmonyScore / 70));

    if (targetCottages > this.cottages.length) {
      this.trySpawnCottage();
      this.nextCottageCooldown = 6;
    }
  }

  private trySpawnCottage(): void {
    for (let attempt = 0; attempt < 36; attempt++) {
      const angle = this.rng() * Math.PI * 2;
      const r = (0.24 + this.rng() * 0.44) * this.radius;
      const x = Math.cos(angle) * r;
      const z = Math.sin(angle) * r;
      if (!this.isInsideIsland(x, z)) continue;
      const h = this.sampleHeight(x, z);
      if (h < SEA_LEVEL + 0.015 || h > 0.115) continue;
      if (Math.hypot(x, z) < 0.085) continue;
      if (this.cottages.some((c) => Math.hypot(c.x - x, c.z - z) < 0.11)) continue;

      const id = this.cottages.length + 1;
      this.cottages.push({
        id,
        x,
        z,
        y: h,
        rotation: this.rng() * Math.PI * 2,
        scale: 0.92 + this.rng() * 0.16,
        roofColor: ROOF_PALETTE[(id - 1) % ROOF_PALETTE.length],
        builtProgress: 0.05,
      });

      // Spawn a new villager to celebrate the cottage!
      if (this.villagers.length < 14) {
        const hats: Array<Villager['hatType']> = ['straw', 'hood', 'cap'];
        const vid = this.villagers.length + 1;
        this.villagers.push({
          id: vid,
          x: x + 0.02,
          z: z + 0.02,
          y: h,
          vx: 0,
          vz: 0,
          targetX: x,
          targetZ: z,
          facing: 0,
          gaitPhase: 0,
          bounce: 0,
          morale: 92,
          state: 'celebrating',
          shielded: false,
          tunicColor: TUNIC_PALETTE[vid % TUNIC_PALETTE.length],
          hatType: hats[vid % hats.length],
          homeIndex: id - 1,
          waitTimer: 1.5,
        });
      }
      return;
    }
  }

  private stepLightning(dt: number): void {
    // Age & expire existing lightning visuals
    for (let i = this.lightningEvents.length - 1; i >= 0; i--) {
      this.lightningEvents[i].age += dt;
      if (this.lightningEvents[i].age > 0.55) {
        this.lightningEvents.splice(i, 1);
      }
    }

    if (this.weatherPhase !== 'storm') return;

    this.nextLightningTimer -= dt;
    if (this.nextLightningTimer > 0) return;

    this.nextLightningTimer = 1.6 + this.rng() * 1.9;

    // Aim strike near island interior (often near villagers so shielding feels heroic!)
    let sx = (this.rng() - 0.5) * this.radius * 1.1;
    let sz = (this.rng() - 0.5) * this.radius * 1.1;
    if (this.villagers.length > 0 && this.rng() < 0.65) {
      const target = this.villagers[Math.floor(this.rng() * this.villagers.length)];
      sx = target.x + (this.rng() - 0.5) * 0.06;
      sz = target.z + (this.rng() - 0.5) * 0.06;
    }

    const sy = Math.max(SEA_LEVEL, this.sampleHeight(sx, sz));
    const deflected =
      this.shield.active &&
      Math.hypot(sx - this.shield.x, sz - this.shield.z) <= this.shield.radius * 1.08;

    if (deflected) {
      this.deflectedStrikes += 1;
      this.harmonyScore += 12;
      this.savedFromStorm += 1;
    } else {
      // Slightly shock nearby unshielded villagers
      for (const v of this.villagers) {
        if (!v.shielded && Math.hypot(v.x - sx, v.z - sz) < 0.14) {
          v.morale = clamp(v.morale - 12, 15, 100);
        }
      }
    }

    this.lightningEvents.push({
      id: this.nextLightningId++,
      x: sx,
      z: sz,
      y: sy,
      deflected,
      shieldX: this.shield.x,
      shieldZ: this.shield.z,
      shieldRadius: this.shield.radius,
      age: 0,
    });
  }

  computeLushPercent(): number {
    let landCells = 0;
    let moistureSum = 0;
    for (let i = 0; i < this.heights.length; i++) {
      if (this.mask[i] > 0.05 && this.heights[i] >= SEA_LEVEL + 0.008) {
        landCells++;
        moistureSum += this.moisture[i];
      }
    }
    if (landCells === 0) return 0;
    return Math.round(clamp((moistureSum / landCells) * 100, 0, 100));
  }

  getStats(): IslandStats {
    const happyAvg =
      this.villagers.length > 0
        ? this.villagers.reduce((acc, v) => acc + v.morale, 0) / this.villagers.length
        : 0;
    const shieldedCount = this.villagers.filter((v) => v.shielded).length;
    return {
      villagerCount: this.villagers.length,
      cottageCount: this.cottages.length,
      lushPercent: this.computeLushPercent(),
      happyPercent: Math.round(happyAvg),
      harmonyScore: this.harmonyScore,
      shieldedCount,
      savedFromStorm: this.savedFromStorm,
      deflectedStrikes: this.deflectedStrikes,
      sculptCount: this.sculptCount,
      weatherPhase: this.weatherPhase,
      stormIntensity: this.stormIntensity,
      activePower: this.activePower,
    };
  }
}
