/**
 * Miniature Island 3D Renderer (`src/world/islandMeshes.ts`)
 * ----------------------------------------------------------
 * Builds and updates all procedural Three.js visuals for the floating island:
 * - Sculptable vertex-colored terrain + underside rock base, ocean skirt,
 *   waterfall, orbiting clouds, and floating island shards.
 * - Village cottages (with chimney smoke & scorch/damage tinting), trees,
 *   rain streaks, lightning bolts, sanctuary shield dome, and animated
 *   villagers with 5 expressive facial textures that tilt to look at your hand.
 */
import * as THREE from 'three';
import {
  IslandSimulation,
  SEA_LEVEL,
  clamp,
  type Cottage,
  type TreeSpot,
  type Villager,
} from '../sim/islandSimulation';
import {
  createContactShadowTexture,
  createShieldHexTexture,
  createTerrainBumpTexture,
  createWaterCausticTexture,
} from './proceduralMaterials';

import type {VillagerExpression} from '../sim/beliefEconomy';

interface VillagerVisual {
  group: THREE.Group;
  body: THREE.Mesh;
  headPivot: THREE.Group;
  faceMat: THREE.MeshBasicMaterial;
  currentExpr: VillagerExpression;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  hat: THREE.Object3D;
  umbrella: THREE.Group;
  shadow: THREE.Mesh;
}

interface CottageVisual {
  group: THREE.Group;
  wallMat: THREE.MeshStandardMaterial;
  roofMat: THREE.MeshStandardMaterial;
  windowMat: THREE.MeshStandardMaterial;
  baseRoofColor: number;
  smokePuffs: THREE.Mesh[];
}

export interface PuzzleVisualSync {
  isPuzzleMode: boolean;
  scorchGrid?: Float32Array;
  cottageHealth?: number[];
  villagerExpressions?: Map<number, VillagerExpression>;
  handFocus?: {x: number; y: number; z: number} | null;
}

interface CloudCluster {
  group: THREE.Group;
  orbitAngle: number;
  orbitRadius: number;
  orbitHeight: number;
  orbitSpeed: number;
  baseScale: number;
  material: THREE.MeshStandardMaterial;
}

interface FloatingShard {
  mesh: THREE.Mesh;
  basePos: THREE.Vector3;
  phase: number;
  rotSpeed: number;
}

const MAX_RAIN_DROPS = 180;
const MAX_STORM_DROPS = 220;
const MAX_SCULPT_MOTES = 24;

// Pre-allocated scratch helpers (zero GC inside update loop)
const _dummy = new THREE.Object3D();
const _colorA = new THREE.Color();
const _colorB = new THREE.Color();
const _colorWater = new THREE.Color(0x0f5f73);
const _colorSand = new THREE.Color(0xc9ab72);
const _colorDry = new THREE.Color(0x9a8248);
const _colorMeadow = new THREE.Color(0x3f8a36);
const _colorLush = new THREE.Color(0x1f6e38);
const _colorRock = new THREE.Color(0x555b63);
const _colorSnow = new THREE.Color(0xdbe8f2);
const _colorScorch = new THREE.Color(0x28211e);
const _cloudSunny = new THREE.Color(0xdce6f0);
const _cloudStorm = new THREE.Color(0x283044);

/**
 * Renders the complete floating miniature tabletop island, composite architectural
 * landmarks, villagers, foliage, weather clouds, rain, lightning, and sanctuary shield.
 */
export class IslandMeshes {
  readonly root = new THREE.Group();
  readonly islandFloatGroup = new THREE.Group();
  readonly terrainMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  readonly hitProxyMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

  private readonly sim: IslandSimulation;
  private readonly terrainBumpTex: THREE.CanvasTexture;
  private readonly shieldHexTex: THREE.CanvasTexture;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly waterTex: THREE.CanvasTexture;
  private readonly faceTextures: Record<VillagerExpression, THREE.CanvasTexture>;

  private readonly waterMesh: THREE.Mesh;
  private readonly waterfallMesh: THREE.Mesh;
  private readonly waterfallMist: THREE.Group;
  private readonly windmillSails: THREE.Group;
  private readonly windmillGroup: THREE.Group;
  private readonly floatingShards: FloatingShard[] = [];
  private readonly cloudClusters: CloudCluster[] = [];

  private readonly cottageVisuals = new Map<number, CottageVisual>();
  private readonly treeVisuals = new Map<number, THREE.Group>();
  private readonly villagerVisuals = new Map<number, VillagerVisual>();

  private readonly cottagesContainer = new THREE.Group();
  private readonly treesContainer = new THREE.Group();
  private readonly villagersContainer = new THREE.Group();

  // Interactive God-Power visualizers
  private readonly sculptRing: THREE.Mesh;
  private readonly sculptMotes: THREE.InstancedMesh;
  private readonly sculptMotePhases = new Float32Array(MAX_SCULPT_MOTES);

  private readonly rainCloudGroup = new THREE.Group();
  private readonly rainDrops: THREE.InstancedMesh;
  private readonly rainDropOffsets = new Float32Array(MAX_RAIN_DROPS * 4); // x, y, z, speed

  private readonly stormDrops: THREE.InstancedMesh;
  private readonly stormDropOffsets = new Float32Array(MAX_STORM_DROPS * 4);

  private readonly shieldGroup = new THREE.Group();
  private readonly shieldDome: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  private readonly shieldBaseRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly shieldDeflectRing: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private shieldFlash = 0;

  private readonly lightningGroup = new THREE.Group();
  private readonly lightningLine: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly lightningFlashLight: THREE.PointLight;
  private lastLightningId = 0;

  private readonly disposables: Array<{dispose(): void}> = [];
  private floatTime = 0;
  private scorchRefreshAccum = 0;

  constructor(sim: IslandSimulation, maxAnisotropy = 4, shadowsEnabled = true) {
    this.sim = sim;
    this.root.name = 'TinyWorldRoot';
    this.islandFloatGroup.name = 'FloatingIsland';
    this.root.add(this.islandFloatGroup);

    this.terrainBumpTex = createTerrainBumpTexture(maxAnisotropy);
    this.shieldHexTex = createShieldHexTexture(maxAnisotropy);
    this.shadowTex = createContactShadowTexture();
    this.waterTex = createWaterCausticTexture(maxAnisotropy);
    this.faceTextures = {
      calm: this.createFaceTexture('calm'),
      praying: this.createFaceTexture('praying'),
      happy: this.createFaceTexture('happy'),
      scared: this.createFaceTexture('scared'),
      doubtful: this.createFaceTexture('doubtful'),
    };
    this.disposables.push(
      this.terrainBumpTex,
      this.shieldHexTex,
      this.shadowTex,
      this.waterTex,
      ...Object.values(this.faceTextures),
    );

    // 1. Tabletop contact shadow + subtle brass compass halo beneath floating island
    this.buildTabletopGrounding();

    // 2. Sculptable top terrain mesh
    const terrainGeo = this.createTerrainGeometry();
    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
      bumpMap: this.terrainBumpTex,
      bumpScale: 0.006,
      flatShading: false,
    });
    this.terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    this.terrainMesh.name = 'IslandTerrain';
    this.terrainMesh.receiveShadow = shadowsEnabled;
    this.terrainMesh.castShadow = shadowsEnabled;
    this.islandFloatGroup.add(this.terrainMesh);
    this.disposables.push(terrainGeo, terrainMat);

    // Invisible forgiving disc proxy slightly above terrain for smooth rain/shield targeting
    const proxyGeo = new THREE.CylinderGeometry(sim.radius * 1.04, sim.radius * 1.04, 0.02, 32);
    const proxyMat = new THREE.MeshBasicMaterial({visible: false});
    this.hitProxyMesh = new THREE.Mesh(proxyGeo, proxyMat);
    this.hitProxyMesh.position.y = 0.03;
    this.hitProxyMesh.name = 'IslandTargetProxy';
    this.islandFloatGroup.add(this.hitProxyMesh);
    this.disposables.push(proxyGeo, proxyMat);

    // 3. Sculpted tapered jagged rock underside & floating mini shards
    this.buildUndersideRock(shadowsEnabled);

    // 4. Shimmering lagoon water + cascading miniature waterfall
    const waterParts = this.buildWaterAndWaterfall();
    this.waterMesh = waterParts.water;
    this.waterfallMesh = waterParts.waterfall;
    this.waterfallMist = waterParts.mist;

    // 5. Tall Hero Landmark: Composite Windmill on central hilltop
    const windmill = this.buildWindmill(shadowsEnabled);
    this.windmillGroup = windmill.group;
    this.windmillSails = windmill.sails;
    this.islandFloatGroup.add(this.windmillGroup);

    // 6. Dynamic containers for cottages, trees, and villagers
    this.islandFloatGroup.add(
      this.cottagesContainer,
      this.treesContainer,
      this.villagersContainer,
    );

    // 7. Orbiting sky clouds
    this.buildOrbitingClouds();

    // 8. God Power visuals: Sculpt Ring, Rain Cloud + Drops, Storm Drops, Sanctuary Shield, Lightning
    const sculptParts = this.buildSculptVisuals();
    this.sculptRing = sculptParts.ring;
    this.sculptMotes = sculptParts.motes;

    this.rainDrops = this.buildRainVisuals();
    this.stormDrops = this.buildStormRainVisuals();

    const shieldParts = this.buildShieldVisuals();
    this.shieldDome = shieldParts.dome;
    this.shieldBaseRing = shieldParts.baseRing;
    this.shieldDeflectRing = shieldParts.deflectRing;

    const boltParts = this.buildLightningVisuals();
    this.lightningLine = boltParts.line;
    this.lightningFlashLight = boltParts.light;

    // Initial geometry sync
    this.updateTerrainGeometry();
    this.syncDynamicEntities(0);
  }

  private buildTabletopGrounding(): void {
    const shadowGeo = new THREE.CircleGeometry(this.sim.radius * 1.08, 40);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.y = -0.27;
    shadowDisc.xb = {pointerEvents: 'none'};
    this.root.add(shadowDisc);
    this.disposables.push(shadowGeo, shadowMat);

    // Subtle enchanted brass compass ring resting on the tabletop
    const ringGeo = new THREE.RingGeometry(this.sim.radius * 0.96, this.sim.radius * 0.995, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xe7c67e,
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.265;
    ring.xb = {pointerEvents: 'none'};
    this.root.add(ring);
    this.disposables.push(ringGeo, ringMat);
  }

  private createTerrainGeometry(): THREE.BufferGeometry {
    const res = this.sim.gridRes;
    const vertexCount = res * res;
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);

    for (let gz = 0; gz < res; gz++) {
      for (let gx = 0; gx < res; gx++) {
        const idx = gz * res + gx;
        const {x, z} = this.sim.gridToLocal(gx, gz);
        positions[idx * 3] = x;
        positions[idx * 3 + 1] = this.sim.heights[idx];
        positions[idx * 3 + 2] = z;
        uvs[idx * 2] = gx / (res - 1);
        uvs[idx * 2 + 1] = gz / (res - 1);
      }
    }

    // Build triangle indices only where at least one vertex is inside the organic island mask
    const indices: number[] = [];
    for (let gz = 0; gz < res - 1; gz++) {
      for (let gx = 0; gx < res - 1; gx++) {
        const a = gz * res + gx;
        const b = a + 1;
        const c = a + res;
        const d = c + 1;
        if (
          this.sim.mask[a] > 0 ||
          this.sim.mask[b] > 0 ||
          this.sim.mask[c] > 0 ||
          this.sim.mask[d] > 0
        ) {
          indices.push(a, c, b);
          indices.push(b, c, d);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  updateTerrainGeometry(scorchGrid?: Float32Array): void {
    const geo = this.terrainMesh.geometry;
    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    const colAttr = geo.attributes.color as THREE.BufferAttribute;
    const res = this.sim.gridRes;

    for (let gz = 0; gz < res; gz++) {
      for (let gx = 0; gx < res; gx++) {
        const idx = gz * res + gx;
        const h = this.sim.heights[idx];
        const m = this.sim.moisture[idx];
        const mask = this.sim.mask[idx];

        // Tuck rim smoothly down into the rocky skirt
        const y = mask > 0.01 ? h : -0.025;
        posAttr.setY(idx, y);

        // Smooth multi-stop biome coloring
        if (h < SEA_LEVEL + 0.002) {
          _colorA.copy(_colorWater);
        } else if (h < SEA_LEVEL + 0.022) {
          const t = clamp((h - SEA_LEVEL) / 0.022, 0, 1);
          _colorA.copy(_colorSand).lerp(_colorDry, t * 0.35);
        } else if (h < 0.12) {
          const moistT = clamp((m - 0.18) / 0.65, 0, 1);
          _colorA.copy(_colorDry).lerp(_colorMeadow, clamp(moistT * 1.3, 0, 1));
          if (moistT > 0.45) {
            _colorA.lerp(_colorLush, clamp((moistT - 0.45) / 0.55, 0, 1));
          }
        } else if (h < 0.165) {
          const rockT = clamp((h - 0.12) / 0.045, 0, 1);
          _colorB.copy(_colorMeadow).lerp(_colorLush, clamp(m, 0, 1));
          _colorA.copy(_colorB).lerp(_colorRock, rockT);
        } else {
          const snowT = clamp((h - 0.165) / 0.045, 0, 1);
          _colorA.copy(_colorRock).lerp(_colorSnow, snowT);
        }

        // Wildfire charcoal ash scorch darkening
        if (scorchGrid && scorchGrid[idx] > 0.02 && h >= SEA_LEVEL + 0.005) {
          _colorA.lerp(_colorScorch, clamp(scorchGrid[idx] * 0.85, 0, 0.85));
        }

        // Subtle rim earthy brown darkening right along cliff edge
        if (mask < 0.16) {
          _colorA.lerp(_colorRock, clamp((0.16 - mask) / 0.16, 0, 0.85));
        }

        colAttr.setXYZ(idx, _colorA.r, _colorA.g, _colorA.b);
      }
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    // Keep central windmill grounded on hilltop
    const wmY = Math.max(SEA_LEVEL + 0.01, this.sim.sampleHeight(0.0, -0.01));
    this.windmillGroup.position.set(0.0, wmY - 0.004, -0.01);

    this.sim.terrainDirty = false;
    this.sim.moistureDirty = false;
  }

  private buildUndersideRock(shadowsEnabled: boolean): void {
    // Tapered craggy floating-island underside sculpted to match organic island rim
    const radialSegs = 36;
    const heightSegs = 8;
    const coneGeo = new THREE.ConeGeometry(
      this.sim.radius * 0.94,
      0.24,
      radialSegs,
      heightSegs,
      false,
    );
    // Flip cone so base is at top (y = -0.01) and point tapers down to y = -0.25
    coneGeo.rotateX(Math.PI);
    coneGeo.translate(0, -0.132, 0);

    const pos = coneGeo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const upperEarth = new THREE.Color(0x6d5642);
    const midSlate = new THREE.Color(0x4b515c);
    const deepCrystal = new THREE.Color(0x2c3c4b);

    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const dist = Math.hypot(x, z);
      const angle = Math.atan2(z, x);
      const depthRatio = clamp((-0.012 - y) / 0.24, 0, 1);

      if (dist > 0.001) {
        const targetRim = this.sim.getBoundaryRadius(angle) * 0.995;
        const rimRatio = targetRim / (this.sim.radius * 0.94);
        const cragNoise =
          1.0 +
          depthRatio *
            (0.18 * Math.sin(angle * 7 + y * 24) + 0.12 * Math.cos(angle * 11 - y * 19));
        x *= rimRatio * cragNoise;
        z *= rimRatio * cragNoise;
      }

      // Slight organic sag at bottom tip
      if (depthRatio > 0.85) {
        y -= 0.015 * Math.sin(angle * 5);
      }

      pos.setXYZ(i, x, y, z);

      if (depthRatio < 0.32) {
        _colorA.copy(upperEarth).lerp(midSlate, depthRatio / 0.32);
      } else {
        _colorA.copy(midSlate).lerp(deepCrystal, (depthRatio - 0.32) / 0.68);
      }
      colors[i * 3] = _colorA.r;
      colors[i * 3 + 1] = _colorA.g;
      colors[i * 3 + 2] = _colorA.b;
    }

    coneGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    coneGeo.computeVertexNormals();

    const rockMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.08,
      flatShading: true,
    });
    const underMesh = new THREE.Mesh(coneGeo, rockMat);
    underMesh.castShadow = shadowsEnabled;
    underMesh.receiveShadow = shadowsEnabled;
    underMesh.xb = {pointerEvents: 'none'};
    this.islandFloatGroup.add(underMesh);
    this.disposables.push(coneGeo, rockMat);

    // Glowing aether crystal core embedded in the bottom spire (magical levitation cue!)
    const crystalGeo = new THREE.OctahedronGeometry(0.032, 0);
    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0x62e3df,
      emissive: 0x26b5b8,
      emissiveIntensity: 0.95,
      roughness: 0.2,
      metalness: 0.15,
    });
    const crystal = new THREE.Mesh(crystalGeo, crystalMat);
    crystal.scale.set(0.7, 1.5, 0.7);
    crystal.position.set(0, -0.24, 0);
    crystal.xb = {pointerEvents: 'none'};
    this.islandFloatGroup.add(crystal);
    this.disposables.push(crystalGeo, crystalMat);

    // 6 miniature floating rock shards orbiting slowly beneath the rim
    const shardGeo = new THREE.DodecahedronGeometry(0.024, 0);
    const shardMat = new THREE.MeshStandardMaterial({
      color: 0x5c616a,
      roughness: 0.88,
      metalness: 0.08,
      flatShading: true,
    });
    this.disposables.push(shardGeo, shardMat);

    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.4;
      const r = this.sim.radius * (0.72 + (i % 3) * 0.13);
      const y = -0.14 - (i % 3) * 0.04;
      const mesh = new THREE.Mesh(shardGeo, shardMat);
      const s = 0.65 + (i % 3) * 0.35;
      mesh.scale.set(s, s * 1.35, s * 0.9);
      mesh.position.set(Math.cos(a) * r, y, Math.sin(a) * r);
      mesh.xb = {pointerEvents: 'none'};
      this.islandFloatGroup.add(mesh);
      this.floatingShards.push({
        mesh,
        basePos: mesh.position.clone(),
        phase: i * 1.15,
        rotSpeed: (i % 2 === 0 ? 1 : -1) * (0.25 + i * 0.05),
      });
    }
  }

  private buildWaterAndWaterfall(): {
    water: THREE.Mesh;
    waterfall: THREE.Mesh;
    mist: THREE.Group;
  } {
    // Organic lagoon water sheet matching scalloped coastline
    const waterGeo = new THREE.CircleGeometry(this.sim.radius * 0.9, 44);
    waterGeo.rotateX(-Math.PI / 2);
    const wPos = waterGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < wPos.count; i++) {
      const x = wPos.getX(i);
      const z = wPos.getZ(i);
      const dist = Math.hypot(x, z);
      if (dist > 0.001) {
        const ang = Math.atan2(z, x);
        const bound = this.sim.getBoundaryRadius(ang) * 0.975;
        const scale = bound / (this.sim.radius * 0.9);
        wPos.setX(i, x * scale);
        wPos.setZ(i, z * scale);
      }
    }
    waterGeo.computeVertexNormals();

    const waterMat = new THREE.MeshPhysicalMaterial({
      color: 0x3ba8b8,
      map: this.waterTex,
      roughness: 0.2,
      metalness: 0.06,
      clearcoat: 0.65,
      clearcoatRoughness: 0.16,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.position.y = SEA_LEVEL;
    water.renderOrder = 2;
    water.xb = {pointerEvents: 'none'};
    this.islandFloatGroup.add(water);
    this.disposables.push(waterGeo, waterMat);

    // Cascading miniature waterfall ribbon off the south-east cove rim
    const wfAngle = Math.PI * 0.25;
    const edgeR = this.sim.getBoundaryRadius(wfAngle) * 0.96;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.cos(wfAngle) * (edgeR - 0.04), SEA_LEVEL + 0.002, Math.sin(wfAngle) * (edgeR - 0.04)),
      new THREE.Vector3(Math.cos(wfAngle) * (edgeR + 0.012), SEA_LEVEL - 0.03, Math.sin(wfAngle) * (edgeR + 0.012)),
      new THREE.Vector3(Math.cos(wfAngle) * (edgeR + 0.028), -0.11, Math.sin(wfAngle) * (edgeR + 0.028)),
      new THREE.Vector3(Math.cos(wfAngle) * (edgeR + 0.032), -0.22, Math.sin(wfAngle) * (edgeR + 0.032)),
    ]);
    const wfGeo = new THREE.TubeGeometry(curve, 18, 0.018, 8, false);
    const wfMat = new THREE.MeshStandardMaterial({
      color: 0x9cecf5,
      emissive: 0x1e6b78,
      emissiveIntensity: 0.35,
      roughness: 0.18,
      metalness: 0.05,
      transparent: true,
      opacity: 0.82,
    });
    const waterfall = new THREE.Mesh(wfGeo, wfMat);
    waterfall.xb = {pointerEvents: 'none'};
    this.islandFloatGroup.add(waterfall);
    this.disposables.push(wfGeo, wfMat);

    // Soft mist puffs at bottom of waterfall
    const mist = new THREE.Group();
    const mistGeo = new THREE.SphereGeometry(0.024, 10, 8);
    const mistMat = new THREE.MeshBasicMaterial({
      color: 0xe6fbff,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    this.disposables.push(mistGeo, mistMat);
    const baseTip = curve.getPoint(1);
    for (let i = 0; i < 4; i++) {
      const puff = new THREE.Mesh(mistGeo, mistMat);
      puff.position.set(
        baseTip.x + Math.cos(i * 1.7) * 0.018,
        baseTip.y + (i % 2) * 0.014,
        baseTip.z + Math.sin(i * 1.7) * 0.018,
      );
      puff.xb = {pointerEvents: 'none'};
      mist.add(puff);
    }
    this.islandFloatGroup.add(mist);

    return {water, waterfall, mist};
  }

  /**
   * Builds a composite 9-part miniature Stone & Copper Windmill landmark.
   */
  private buildWindmill(shadowsEnabled: boolean): {group: THREE.Group; sails: THREE.Group} {
    const group = new THREE.Group();
    group.name = 'IslandWindmill';

    const stoneMat = new THREE.MeshStandardMaterial({color: 0x8f8a81, roughness: 0.88, metalness: 0.05});
    const plasterMat = new THREE.MeshStandardMaterial({color: 0xf0e6d2, roughness: 0.78, metalness: 0.02});
    const timberMat = new THREE.MeshStandardMaterial({color: 0x6f4a2e, roughness: 0.72, metalness: 0.04});
    const copperMat = new THREE.MeshStandardMaterial({color: 0x4b9485, roughness: 0.34, metalness: 0.58});
    const brassMat = new THREE.MeshStandardMaterial({color: 0xd9b366, roughness: 0.25, metalness: 0.82});
    const sailMat = new THREE.MeshStandardMaterial({
      color: 0xfbf5e6,
      roughness: 0.65,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const glowMat = new THREE.MeshStandardMaterial({
      color: 0xffdf94,
      emissive: 0xffa73b,
      emissiveIntensity: 0.8,
      roughness: 0.3,
    });
    this.disposables.push(stoneMat, plasterMat, timberMat, copperMat, brassMat, sailMat, glowMat);

    // 1. Octagonal stone plinth
    const plinthGeo = new THREE.CylinderGeometry(0.036, 0.042, 0.018, 8);
    const plinth = new THREE.Mesh(plinthGeo, stoneMat);
    plinth.position.y = 0.009;
    plinth.castShadow = shadowsEnabled;
    plinth.receiveShadow = shadowsEnabled;
    group.add(plinth);

    // 2. Tapered plaster tower body
    const towerGeo = new THREE.CylinderGeometry(0.022, 0.032, 0.088, 10);
    const tower = new THREE.Mesh(towerGeo, plasterMat);
    tower.position.y = 0.062;
    tower.castShadow = shadowsEnabled;
    tower.receiveShadow = shadowsEnabled;
    group.add(tower);

    // 3. Timber balcony ring
    const ringGeo = new THREE.CylinderGeometry(0.029, 0.029, 0.006, 10);
    const balcony = new THREE.Mesh(ringGeo, timberMat);
    balcony.position.y = 0.046;
    group.add(balcony);

    // 4. Conical verdigris copper dome roof
    const roofGeo = new THREE.ConeGeometry(0.027, 0.036, 10);
    const roof = new THREE.Mesh(roofGeo, copperMat);
    roof.position.y = 0.123;
    roof.castShadow = shadowsEnabled;
    group.add(roof);

    // 5. Brass spire finial
    const finialGeo = new THREE.SphereGeometry(0.0045, 8, 8);
    const finial = new THREE.Mesh(finialGeo, brassMat);
    finial.position.y = 0.143;
    group.add(finial);

    // 6. Warm glowing doorway + upper window
    const doorGeo = new THREE.BoxGeometry(0.012, 0.02, 0.008);
    const door = new THREE.Mesh(doorGeo, timberMat);
    door.position.set(0, 0.024, 0.029);
    group.add(door);

    const winGeo = new THREE.BoxGeometry(0.008, 0.01, 0.008);
    const win = new THREE.Mesh(winGeo, glowMat);
    win.position.set(0, 0.072, 0.024);
    group.add(win);

    // 7-9. Rotating windmill sails hub + 4 framed cloth blades
    const sails = new THREE.Group();
    sails.position.set(0, 0.095, 0.027);

    const hubGeo = new THREE.CylinderGeometry(0.0055, 0.0055, 0.014, 10);
    hubGeo.rotateX(Math.PI / 2);
    const hub = new THREE.Mesh(hubGeo, brassMat);
    sails.add(hub);

    const sparGeo = new THREE.BoxGeometry(0.0032, 0.062, 0.0032);
    const clothGeo = new THREE.PlaneGeometry(0.016, 0.046);
    for (let i = 0; i < 4; i++) {
      const arm = new THREE.Group();
      arm.rotation.z = (i * Math.PI) / 2;

      const spar = new THREE.Mesh(sparGeo, timberMat);
      spar.position.y = 0.031;
      arm.add(spar);

      const cloth = new THREE.Mesh(clothGeo, sailMat);
      cloth.position.set(0.009, 0.036, 0.001);
      cloth.rotation.y = 0.14;
      cloth.castShadow = shadowsEnabled;
      arm.add(cloth);

      sails.add(arm);
    }

    group.add(sails);
    group.traverse((obj) => {
      obj.xb = {pointerEvents: 'none'};
    });

    this.disposables.push(
      plinthGeo,
      towerGeo,
      ringGeo,
      roofGeo,
      finialGeo,
      doorGeo,
      winGeo,
      hubGeo,
      sparGeo,
      clothGeo,
    );

    return {group, sails};
  }

  /**
   * Builds a composite 8-part timber & terracotta miniature cottage.
   */
  private createCottageVisual(cottage: Cottage): CottageVisual {
    const group = new THREE.Group();

    const foundationMat = new THREE.MeshStandardMaterial({color: 0x7e7a72, roughness: 0.9});
    const wallMat = new THREE.MeshStandardMaterial({color: 0xf4ead5, roughness: 0.78});
    const roofMat = new THREE.MeshStandardMaterial({color: cottage.roofColor, roughness: 0.62});
    const woodMat = new THREE.MeshStandardMaterial({color: 0x6b472b, roughness: 0.74});
    const windowMat = new THREE.MeshStandardMaterial({
      color: 0xffe08a,
      emissive: 0xffa630,
      emissiveIntensity: 0.65,
      roughness: 0.28,
    });
    const smokeMat = new THREE.MeshBasicMaterial({
      color: 0xf2f4f7,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this.disposables.push(foundationMat, wallMat, roofMat, woodMat, windowMat, smokeMat);

    // 1. Stone foundation plinth
    const baseGeo = new THREE.BoxGeometry(0.048, 0.01, 0.04);
    const base = new THREE.Mesh(baseGeo, foundationMat);
    base.position.y = 0.005;
    group.add(base);

    // 2. Main plaster walls
    const wallGeo = new THREE.BoxGeometry(0.042, 0.028, 0.034);
    const walls = new THREE.Mesh(wallGeo, wallMat);
    walls.position.y = 0.022;
    group.add(walls);

    // 3. Pitched terracotta roof (4-sided pyramid prism rotated 45 deg)
    const roofGeo = new THREE.ConeGeometry(0.036, 0.026, 4);
    roofGeo.rotateY(Math.PI / 4);
    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.scale.set(1.12, 1, 0.95);
    roof.position.y = 0.047;
    group.add(roof);

    // 4. Timber roof ridge beam
    const ridgeGeo = new THREE.BoxGeometry(0.044, 0.004, 0.005);
    const ridge = new THREE.Mesh(ridgeGeo, woodMat);
    ridge.position.y = 0.058;
    group.add(ridge);

    // 5. Stone chimney
    const chimGeo = new THREE.BoxGeometry(0.009, 0.022, 0.009);
    const chimney = new THREE.Mesh(chimGeo, foundationMat);
    chimney.position.set(0.012, 0.052, -0.007);
    group.add(chimney);

    // 6. Wooden door + frame
    const doorGeo = new THREE.BoxGeometry(0.011, 0.017, 0.004);
    const door = new THREE.Mesh(doorGeo, woodMat);
    door.position.set(0, 0.017, 0.017);
    group.add(door);

    // 7. Two glowing cottage windows
    const winGeo = new THREE.BoxGeometry(0.008, 0.008, 0.004);
    const winL = new THREE.Mesh(winGeo, windowMat);
    winL.position.set(-0.012, 0.025, 0.017);
    const winR = new THREE.Mesh(winGeo, windowMat);
    winR.position.set(0.012, 0.025, 0.017);
    group.add(winL, winR);

    // 8. Drifting chimney smoke puffs
    const smokeGeo = new THREE.SphereGeometry(0.005, 6, 6);
    const smokePuffs: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i++) {
      const puff = new THREE.Mesh(smokeGeo, smokeMat);
      puff.position.set(0.012, 0.068 + i * 0.012, -0.007);
      group.add(puff);
      smokePuffs.push(puff);
    }

    group.traverse((o) => {
      o.xb = {pointerEvents: 'none'};
    });
    this.disposables.push(baseGeo, wallGeo, roofGeo, ridgeGeo, chimGeo, doorGeo, winGeo, smokeGeo);

    return {group, wallMat, roofMat, windowMat, baseRoofColor: cottage.roofColor, smokePuffs};
  }

  /**
   * Builds a composite multi-tier miniature tree (pine, oak, or blossom).
   */
  private createTreeVisual(tree: TreeSpot): THREE.Group {
    const group = new THREE.Group();

    const trunkGeo = new THREE.CylinderGeometry(0.0032, 0.0055, 0.024, 6);
    const trunkMat = new THREE.MeshStandardMaterial({color: 0x6b472d, roughness: 0.88});
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    trunk.position.y = 0.012;
    group.add(trunk);
    this.disposables.push(trunkGeo, trunkMat);

    if (tree.kind === 'pine') {
      const foliageMat = new THREE.MeshStandardMaterial({color: 0x2f7d4a, roughness: 0.78});
      const c1 = new THREE.ConeGeometry(0.019, 0.028, 7);
      const c2 = new THREE.ConeGeometry(0.014, 0.024, 7);
      const c3 = new THREE.ConeGeometry(0.009, 0.018, 7);
      const m1 = new THREE.Mesh(c1, foliageMat);
      m1.position.y = 0.028;
      const m2 = new THREE.Mesh(c2, foliageMat);
      m2.position.y = 0.044;
      const m3 = new THREE.Mesh(c3, foliageMat);
      m3.position.y = 0.058;
      group.add(m1, m2, m3);
      this.disposables.push(foliageMat, c1, c2, c3);
    } else if (tree.kind === 'blossom') {
      const petalMat = new THREE.MeshStandardMaterial({color: 0xf4a9c4, roughness: 0.72});
      const crownGeo = new THREE.DodecahedronGeometry(0.015, 0);
      const m1 = new THREE.Mesh(crownGeo, petalMat);
      m1.position.set(0, 0.032, 0);
      const m2 = new THREE.Mesh(crownGeo, petalMat);
      m2.scale.setScalar(0.75);
      m2.position.set(0.009, 0.027, 0.005);
      const m3 = new THREE.Mesh(crownGeo, petalMat);
      m3.scale.setScalar(0.72);
      m3.position.set(-0.008, 0.029, -0.005);
      group.add(m1, m2, m3);
      this.disposables.push(petalMat, crownGeo);
    } else {
      const leafMat = new THREE.MeshStandardMaterial({color: 0x4d9e48, roughness: 0.76});
      const crownGeo = new THREE.DodecahedronGeometry(0.016, 0);
      const m1 = new THREE.Mesh(crownGeo, leafMat);
      m1.position.set(0, 0.034, 0);
      const m2 = new THREE.Mesh(crownGeo, leafMat);
      m2.scale.setScalar(0.76);
      m2.position.set(-0.009, 0.028, 0.006);
      const m3 = new THREE.Mesh(crownGeo, leafMat);
      m3.scale.setScalar(0.72);
      m3.position.set(0.009, 0.027, -0.005);
      group.add(m1, m2, m3);
      this.disposables.push(leafMat, crownGeo);
    }

    group.rotation.y = tree.yaw;
    group.traverse((o) => {
      o.xb = {pointerEvents: 'none'};
    });
    return group;
  }

  private createFaceTexture(expr: VillagerExpression): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 128);

    // Rosy cheeks for lively personality
    if (expr === 'happy' || expr === 'praying' || expr === 'calm') {
      ctx.fillStyle = expr === 'happy' ? 'rgba(242, 118, 118, 0.55)' : 'rgba(242, 134, 134, 0.32)';
      ctx.beginPath();
      ctx.arc(32, 74, 12, 0, Math.PI * 2);
      ctx.arc(96, 74, 12, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = '#1c1816';
    ctx.fillStyle = '#1c1816';
    ctx.lineCap = 'round';

    if (expr === 'happy') {
      // Joyful curved ^ ^ eyes + beaming grin
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(42, 58, 10, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(86, 58, 10, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(64, 72, 16, 0.12 * Math.PI, 0.88 * Math.PI);
      ctx.stroke();
    } else if (expr === 'scared') {
      // Wide startled white-ringed eyes + open panic mouth
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(42, 54, 13, 0, Math.PI * 2);
      ctx.arc(86, 54, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1c1816';
      ctx.beginPath();
      ctx.arc(42, 54, 5.5, 0, Math.PI * 2);
      ctx.arc(86, 54, 5.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.ellipse(64, 86, 11, 14, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (expr === 'doubtful') {
      // Furrowed V-brows + skeptical eyes + grumpy frown
      ctx.beginPath();
      ctx.arc(42, 60, 7, 0, Math.PI * 2);
      ctx.arc(86, 60, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(28, 42);
      ctx.lineTo(54, 50);
      ctx.moveTo(100, 42);
      ctx.lineTo(74, 50);
      ctx.stroke();

      ctx.lineWidth = 6.5;
      ctx.beginPath();
      ctx.arc(64, 96, 14, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    } else if (expr === 'praying') {
      // Uplifted starry eyes + hopeful open 'o' smile
      ctx.beginPath();
      ctx.arc(42, 50, 8.5, 0, Math.PI * 2);
      ctx.arc(86, 50, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(44, 46, 3.2, 0, Math.PI * 2);
      ctx.arc(88, 46, 3.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#1c1816';
      ctx.beginPath();
      ctx.arc(64, 82, 7.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Calm friendly eyes + gentle smile
      ctx.beginPath();
      ctx.arc(42, 56, 8, 0, Math.PI * 2);
      ctx.arc(86, 56, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(44, 53, 2.8, 0, Math.PI * 2);
      ctx.arc(88, 53, 2.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(64, 72, 12, 0.18 * Math.PI, 0.82 * Math.PI);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Builds a composite 8-part miniature villager with tunic, articulated headPivot +
   * expressive face texture, hat, arms, contact shadow, and tiny leaf-umbrella!
   */
  private createVillagerVisual(v: Villager): VillagerVisual {
    const group = new THREE.Group();

    const tunicMat = new THREE.MeshStandardMaterial({color: v.tunicColor, roughness: 0.7});
    const skinMat = new THREE.MeshStandardMaterial({color: 0xf4cfa8, roughness: 0.65});
    const hatMat = new THREE.MeshStandardMaterial({
      color: v.hatType === 'straw' ? 0xe5c372 : v.hatType === 'hood' ? v.tunicColor : 0x5c4636,
      roughness: 0.82,
    });
    const faceMat = new THREE.MeshBasicMaterial({
      map: this.faceTextures.calm,
      transparent: true,
      depthWrite: false,
    });
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    this.disposables.push(tunicMat, skinMat, hatMat, faceMat, shadowMat);

    // 1. Contact shadow disc
    const shadowGeo = new THREE.CircleGeometry(0.011, 12);
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.002;
    group.add(shadow);

    // 2. Tunic body
    const bodyGeo = new THREE.CylinderGeometry(0.0048, 0.0078, 0.016, 8);
    const body = new THREE.Mesh(bodyGeo, tunicMat);
    body.position.y = 0.009;
    group.add(body);

    // 3-4. Head pivot (tilts up to react to player's hand!) + expressive face + hat
    const headPivot = new THREE.Group();
    headPivot.position.y = 0.022;
    group.add(headPivot);

    const headGeo = new THREE.SphereGeometry(0.0066, 12, 10);
    const head = new THREE.Mesh(headGeo, skinMat);
    headPivot.add(head);

    const faceGeo = new THREE.PlaneGeometry(0.0108, 0.0108);
    const face = new THREE.Mesh(faceGeo, faceMat);
    face.position.set(0, -0.0004, 0.0067);
    headPivot.add(face);

    let hat: THREE.Object3D;
    let hatGeo: THREE.BufferGeometry;
    if (v.hatType === 'straw') {
      hatGeo = new THREE.ConeGeometry(0.0105, 0.0058, 8);
      hat = new THREE.Mesh(hatGeo, hatMat);
      hat.position.y = 0.0066;
    } else {
      hatGeo = new THREE.SphereGeometry(0.007, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.56);
      hat = new THREE.Mesh(hatGeo, hatMat);
      hat.position.y = 0.002;
    }
    headPivot.add(hat);

    // 5-6. Expressive arms
    const armGeo = new THREE.CapsuleGeometry(0.0018, 0.006, 4, 6);
    const leftArm = new THREE.Mesh(armGeo, tunicMat);
    leftArm.position.set(-0.0072, 0.013, 0);
    const rightArm = new THREE.Mesh(armGeo, tunicMat);
    rightArm.position.set(0.0072, 0.013, 0);
    group.add(leftArm, rightArm);

    // 7. Tiny leaf umbrella (pops open in rain/storm!)
    const umbrella = new THREE.Group();
    const poleGeo = new THREE.CylinderGeometry(0.0008, 0.0008, 0.019, 5);
    const poleMat = new THREE.MeshStandardMaterial({color: 0x6b4b32, roughness: 0.8});
    const canopyGeo = new THREE.ConeGeometry(0.012, 0.006, 8);
    const canopyMat = new THREE.MeshStandardMaterial({color: 0x4ca862, roughness: 0.6});
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.y = 0.027;
    const canopy = new THREE.Mesh(canopyGeo, canopyMat);
    canopy.position.y = 0.036;
    umbrella.add(pole, canopy);
    umbrella.visible = false;
    group.add(umbrella);

    group.traverse((o) => {
      o.xb = {pointerEvents: 'none'};
    });
    this.disposables.push(
      shadowGeo,
      bodyGeo,
      headGeo,
      faceGeo,
      hatGeo,
      armGeo,
      poleGeo,
      poleMat,
      canopyGeo,
      canopyMat,
    );

    return {
      group,
      body,
      headPivot,
      faceMat,
      currentExpr: 'calm',
      leftArm,
      rightArm,
      hat,
      umbrella,
      shadow,
    };
  }

  private buildOrbitingClouds(): void {
    const puffGeo = new THREE.DodecahedronGeometry(0.036, 1);
    this.disposables.push(puffGeo);

    for (let i = 0; i < 5; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: _cloudSunny.clone(),
        roughness: 0.92,
        metalness: 0.0,
        transparent: true,
        opacity: 0.92,
      });
      this.disposables.push(mat);

      const cluster = new THREE.Group();
      const offsets: Array<[number, number, number, number]> = [
        [0, 0, 0, 1.0],
        [0.032, -0.006, 0.01, 0.78],
        [-0.03, -0.008, -0.008, 0.75],
        [0.012, 0.016, -0.012, 0.65],
      ];
      for (const [ox, oy, oz, sc] of offsets) {
        const puff = new THREE.Mesh(puffGeo, mat);
        puff.position.set(ox, oy, oz);
        puff.scale.set(sc * 1.15, sc * 0.75, sc);
        puff.xb = {pointerEvents: 'none'};
        cluster.add(puff);
      }

      const orbitAngle = (i / 5) * Math.PI * 2;
      const orbitRadius = 0.24 + (i % 2) * 0.14;
      const orbitHeight = 0.34 + (i % 3) * 0.045;
      const baseScale = 0.82 + (i % 3) * 0.2;
      cluster.scale.setScalar(baseScale);
      this.islandFloatGroup.add(cluster);

      this.cloudClusters.push({
        group: cluster,
        orbitAngle,
        orbitRadius,
        orbitHeight,
        orbitSpeed: 0.09 + (i % 3) * 0.03,
        baseScale,
        material: mat,
      });
    }
  }

  private buildSculptVisuals(): {ring: THREE.Mesh; motes: THREE.InstancedMesh} {
    const ringGeo = new THREE.TorusGeometry(0.11, 0.004, 8, 36);
    ringGeo.rotateX(Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xf7cf74,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.visible = false;
    ring.xb = {pointerEvents: 'none'};
    this.islandFloatGroup.add(ring);

    const moteGeo = new THREE.OctahedronGeometry(0.006, 0);
    const moteMat = new THREE.MeshBasicMaterial({
      color: 0xffe49e,
      transparent: true,
      opacity: 0.9,
    });
    const motes = new THREE.InstancedMesh(moteGeo, moteMat, MAX_SCULPT_MOTES);
    motes.frustumCulled = false;
    motes.visible = false;
    motes.xb = {pointerEvents: 'none'};
    for (let i = 0; i < MAX_SCULPT_MOTES; i++) {
      this.sculptMotePhases[i] = i / MAX_SCULPT_MOTES;
    }
    this.islandFloatGroup.add(motes);
    this.disposables.push(ringGeo, ringMat, moteGeo, moteMat);

    return {ring, motes};
  }

  private buildRainVisuals(): THREE.InstancedMesh {
    // Player-summoned luminous rain cloud hovering directly above rain target
    const puffGeo = new THREE.DodecahedronGeometry(0.042, 1);
    const puffMat = new THREE.MeshStandardMaterial({
      color: 0xaad4f5,
      emissive: 0x204d78,
      emissiveIntensity: 0.35,
      roughness: 0.85,
      transparent: true,
      opacity: 0.94,
    });
    const puffs: Array<[number, number, number, number]> = [
      [0, 0, 0, 1.15],
      [0.042, -0.008, 0.012, 0.82],
      [-0.042, -0.008, -0.01, 0.82],
      [0.015, 0.018, -0.018, 0.74],
      [-0.02, 0.015, 0.02, 0.72],
    ];
    for (const [x, y, z, s] of puffs) {
      const m = new THREE.Mesh(puffGeo, puffMat);
      m.position.set(x, y, z);
      m.scale.set(s * 1.2, s * 0.72, s);
      m.xb = {pointerEvents: 'none'};
      this.rainCloudGroup.add(m);
    }
    this.rainCloudGroup.visible = false;
    this.islandFloatGroup.add(this.rainCloudGroup);

    // Pooled instanced raindrops
    const dropGeo = new THREE.CylinderGeometry(0.0012, 0.0012, 0.024, 4);
    const dropMat = new THREE.MeshBasicMaterial({
      color: 0x8be0ff,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    });
    const drops = new THREE.InstancedMesh(dropGeo, dropMat, MAX_RAIN_DROPS);
    drops.frustumCulled = false;
    drops.visible = false;
    drops.xb = {pointerEvents: 'none'};

    for (let i = 0; i < MAX_RAIN_DROPS; i++) {
      const ang = (i * 2.39996) % (Math.PI * 2);
      const rad = Math.sqrt((i + 0.5) / MAX_RAIN_DROPS);
      this.rainDropOffsets[i * 4] = Math.cos(ang) * rad;
      this.rainDropOffsets[i * 4 + 1] = Math.random();
      this.rainDropOffsets[i * 4 + 2] = Math.sin(ang) * rad;
      this.rainDropOffsets[i * 4 + 3] = 0.85 + (i % 5) * 0.14;
    }

    this.islandFloatGroup.add(drops);
    this.disposables.push(puffGeo, puffMat, dropGeo, dropMat);
    return drops;
  }

  private buildStormRainVisuals(): THREE.InstancedMesh {
    const dropGeo = new THREE.CylinderGeometry(0.001, 0.001, 0.032, 4);
    const dropMat = new THREE.MeshBasicMaterial({
      color: 0xa9c3e8,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const drops = new THREE.InstancedMesh(dropGeo, dropMat, MAX_STORM_DROPS);
    drops.frustumCulled = false;
    drops.visible = false;
    drops.xb = {pointerEvents: 'none'};

    for (let i = 0; i < MAX_STORM_DROPS; i++) {
      const ang = (i * 2.39996) % (Math.PI * 2);
      const rad = Math.sqrt((i + 0.5) / MAX_STORM_DROPS) * this.sim.radius * 0.98;
      this.stormDropOffsets[i * 4] = Math.cos(ang) * rad;
      this.stormDropOffsets[i * 4 + 1] = Math.random();
      this.stormDropOffsets[i * 4 + 2] = Math.sin(ang) * rad;
      this.stormDropOffsets[i * 4 + 3] = 1.2 + (i % 7) * 0.16;
    }

    this.islandFloatGroup.add(drops);
    this.disposables.push(dropGeo, dropMat);
    return drops;
  }

  private buildShieldVisuals(): {
    dome: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
    baseRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
    deflectRing: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  } {
    const domeGeo = new THREE.SphereGeometry(1, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.52);
    const domeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.shieldHexTex,
      emissive: 0x3ad6cf,
      emissiveIntensity: 0.72,
      roughness: 0.15,
      metalness: 0.1,
      transparent: true,
      opacity: 0.62,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const dome = new THREE.Mesh(domeGeo, domeMat);
    dome.renderOrder = 6;
    dome.xb = {pointerEvents: 'none'};

    const baseGeo = new THREE.RingGeometry(0.94, 1.03, 48);
    baseGeo.rotateX(-Math.PI / 2);
    const baseMat = new THREE.MeshBasicMaterial({
      color: 0xf6dc9c,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const baseRing = new THREE.Mesh(baseGeo, baseMat);
    baseRing.position.y = 0.008;
    baseRing.renderOrder = 7;
    baseRing.xb = {pointerEvents: 'none'};

    const deflectGeo = new THREE.TorusGeometry(0.75, 0.025, 8, 32);
    deflectGeo.rotateX(Math.PI / 2);
    const deflectMat = new THREE.MeshBasicMaterial({
      color: 0xfff3c4,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const deflectRing = new THREE.Mesh(deflectGeo, deflectMat);
    deflectRing.position.y = 0.55;
    deflectRing.xb = {pointerEvents: 'none'};

    this.shieldGroup.add(dome, baseRing, deflectRing);
    this.shieldGroup.visible = false;
    this.islandFloatGroup.add(this.shieldGroup);
    this.disposables.push(domeGeo, domeMat, baseGeo, baseMat, deflectGeo, deflectMat);

    return {dome, baseRing, deflectRing};
  }

  private buildLightningVisuals(): {
    line: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
    light: THREE.PointLight;
  } {
    const positions = new Float32Array(9 * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xdff6ff,
      transparent: true,
      opacity: 0,
    });
    const line = new THREE.Line(geo, mat);
    line.visible = false;
    line.xb = {pointerEvents: 'none'};

    const light = new THREE.PointLight(0xbce8ff, 0, 1.4, 2);
    light.position.set(0, 0.3, 0);

    this.lightningGroup.add(line, light);
    this.islandFloatGroup.add(this.lightningGroup);
    this.disposables.push(geo, mat);
    return {line, light};
  }

  update(dt: number, puzzleSync?: PuzzleVisualSync): void {
    this.floatTime += dt;

    // Gentle magical floating bob for the miniature sky island
    this.islandFloatGroup.position.y = Math.sin(this.floatTime * 1.15) * 0.009;

    // Show central decorative windmill in Sandbox; hide in Puzzles so paths stay clear
    this.windmillGroup.visible = !puzzleSync?.isPuzzleMode;

    // Refresh terrain vertices/colors whenever sculpted, hydrated, or scorched by wildfire
    this.scorchRefreshAccum += dt;
    const needsScorchRefresh = Boolean(puzzleSync?.scorchGrid && this.scorchRefreshAccum >= 0.11);
    if (this.sim.terrainDirty || this.sim.moistureDirty || needsScorchRefresh) {
      if (needsScorchRefresh) this.scorchRefreshAccum = 0;
      this.updateTerrainGeometry(puzzleSync?.scorchGrid);
    }

    // Animate shimmering lagoon water + waterfall mist
    this.waterTex.offset.x = (this.floatTime * 0.04) % 1;
    this.waterTex.offset.y = (this.floatTime * 0.03) % 1;
    this.waterMesh.position.y = SEA_LEVEL + Math.sin(this.floatTime * 2.4) * 0.0012;
    this.waterfallMesh.scale.x = 0.94 + Math.sin(this.floatTime * 9) * 0.06;
    this.waterfallMist.children.forEach((p, idx) => {
      const s = 0.8 + 0.35 * Math.sin(this.floatTime * 3.2 + idx * 1.4);
      p.scale.setScalar(s);
    });

    // Spin windmill sails faster during storms
    const windSpeed = 1.45 + this.sim.stormIntensity * 4.5;
    this.windmillSails.rotation.z -= dt * windSpeed;

    // Bob floating rock shards
    for (const shard of this.floatingShards) {
      shard.mesh.position.y =
        shard.basePos.y + Math.sin(this.floatTime * 1.6 + shard.phase) * 0.012;
      shard.mesh.rotation.y += dt * shard.rotSpeed;
    }

    this.syncDynamicEntities(
      dt,
      puzzleSync?.cottageHealth,
      puzzleSync?.villagerExpressions,
      puzzleSync?.handFocus,
    );
    this.updateOrbitingClouds(dt);
    this.updateSculptVisuals(dt);
    this.updateRainVisuals(dt);
    this.updateStormRainVisuals(dt);
    this.updateShieldVisuals(dt);
    this.updateLightningVisuals(dt);
  }

  private syncDynamicEntities(
    dt: number,
    cottageHealth?: number[],
    villagerExpressions?: Map<number, VillagerExpression>,
    handFocus?: {x: number; y: number; z: number} | null,
  ): void {
    // 1. Cottages
    const activeCottageIds = new Set<number>();
    this.sim.cottages.forEach((c, index) => {
      activeCottageIds.add(c.id);
      let vis = this.cottageVisuals.get(c.id);
      if (!vis) {
        vis = this.createCottageVisual(c);
        this.cottageVisuals.set(c.id, vis);
        this.cottagesContainer.add(vis.group);
      }

      const hp = cottageHealth && index < cottageHealth.length ? cottageHealth[index] : 100;
      const collapsed = hp <= 0;
      const damaged = hp > 0 && hp < 96;

      vis.group.position.set(c.x, c.y - 0.002, c.z);
      vis.group.rotation.y = c.rotation;
      vis.group.rotation.z = collapsed
        ? 0.42
        : damaged
          ? Math.sin(this.floatTime * 18 + c.id) * 0.09
          : 0;

      const s = c.scale * clamp(c.builtProgress, 0.1, 1);
      vis.group.scale.set(s, collapsed ? s * 0.28 : s, s);

      // Tint damaged/destroyed cottages clearly
      if (collapsed) {
        vis.wallMat.color.setHex(0x3a322d);
        vis.roofMat.color.setHex(0x2b2421);
        vis.windowMat.emissiveIntensity = 0;
      } else if (damaged) {
        const pulse = 0.5 + 0.5 * Math.sin(this.floatTime * 12);
        vis.wallMat.color.setHex(0xf4ead5).lerp(_colorScorch, (1 - hp / 100) * 0.45);
        vis.roofMat.color.setHex(vis.baseRoofColor).lerp(_colorScorch, (1 - hp / 100) * 0.3);
        vis.windowMat.emissiveIntensity = 0.8 + pulse * 1.4;
      } else {
        vis.wallMat.color.setHex(0xf4ead5);
        vis.roofMat.color.setHex(vis.baseRoofColor);
        vis.windowMat.emissiveIntensity = 0.55 + this.sim.stormIntensity * 1.3;
      }

      // Animate tiny rising smoke puffs (hidden when collapsed)
      vis.smokePuffs.forEach((puff, idx) => {
        puff.visible = !collapsed;
        if (collapsed) return;
        const phase = (this.floatTime * 0.55 + idx * 0.33 + c.id * 0.2) % 1;
        puff.position.set(
          0.012 + Math.sin(phase * 4 + c.id) * 0.006,
          0.064 + phase * 0.042,
          -0.007 + phase * 0.008,
        );
        puff.scale.setScalar(0.55 + phase * 0.9);
      });
    });
    for (const [id, vis] of this.cottageVisuals) {
      if (!activeCottageIds.has(id)) {
        vis.group.removeFromParent();
        this.cottageVisuals.delete(id);
      }
    }

    // 2. Trees
    const activeTreeIds = new Set<number>();
    for (const t of this.sim.trees) {
      activeTreeIds.add(t.id);
      let vis = this.treeVisuals.get(t.id);
      if (!vis) {
        vis = this.createTreeVisual(t);
        this.treeVisuals.set(t.id, vis);
        this.treesContainer.add(vis);
      }
      const submerged = t.y < SEA_LEVEL + 0.006;
      vis.visible = !submerged;
      if (!submerged) {
        vis.position.set(t.x, t.y - 0.002, t.z);
        vis.scale.setScalar(t.maxScale * t.growth);
        // Gentle wind sway (stronger in storm)
        const swayAmp = 0.035 + this.sim.stormIntensity * 0.14;
        vis.rotation.z = Math.sin(this.floatTime * (2.2 + this.sim.stormIntensity * 3) + t.id) * swayAmp;
      }
    }
    for (const [id, vis] of this.treeVisuals) {
      if (!activeTreeIds.has(id)) {
        vis.removeFromParent();
        this.treeVisuals.delete(id);
      }
    }

    // 3. Villagers
    const activeVillagerIds = new Set<number>();
    const isWetWeather = this.sim.weatherPhase === 'storm' || this.sim.rain.active;
    for (const v of this.sim.villagers) {
      activeVillagerIds.add(v.id);
      let vis = this.villagerVisuals.get(v.id);
      if (!vis) {
        vis = this.createVillagerVisual(v);
        this.villagerVisuals.set(v.id, vis);
        this.villagersContainer.add(vis.group);
      }
      vis.group.position.set(v.x, v.y + v.bounce, v.z);
      vis.shadow.position.y = -v.bounce + 0.002;

      // Update expressive tiny face texture based on belief economy mood
      const expr: VillagerExpression = villagerExpressions?.get(v.id) ?? 'calm';
      if (vis.currentExpr !== expr) {
        vis.currentExpr = expr;
        vis.faceMat.map = this.faceTextures[expr];
        vis.faceMat.needsUpdate = true;
      }

      // Little faces physically turn and tilt up to react to the player's hovering hand!
      let targetYaw = v.facing;
      let targetHeadPitch = 0;
      if (expr === 'praying') {
        targetHeadPitch = -0.38;
        // Turn gently toward camera/player (+Z) while praying so their face reads clearly
        targetYaw = Math.atan2(-v.x * 0.25, 0.8);
      } else if (handFocus) {
        const dx = handFocus.x - v.x;
        const dz = handFocus.z - v.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.28) {
          targetYaw = Math.atan2(dx, dz);
          targetHeadPitch = -clamp((0.28 - dist) * 1.9, 0.14, 0.48);
        }
      }
      vis.group.rotation.y = targetYaw;
      vis.headPivot.rotation.x += (targetHeadPitch - vis.headPivot.rotation.x) * Math.min(1, dt * 10);
      // Subtle head shake if doubtful!
      vis.headPivot.rotation.y = expr === 'doubtful' ? Math.sin(this.floatTime * 6 + v.id) * 0.28 : 0;

      // Expressive arm pose: praying upward, celebrating, panicking, or walking
      if (expr === 'praying') {
        const plea = Math.sin(this.floatTime * 6 + v.id) * 0.18;
        vis.leftArm.rotation.x = -1.6 + plea;
        vis.rightArm.rotation.x = -1.6 + plea;
        vis.leftArm.rotation.z = 0.55;
        vis.rightArm.rotation.z = -0.55;
      } else if (expr === 'happy' || v.state === 'celebrating' || (v.shielded && this.sim.weatherPhase === 'storm')) {
        const wave = Math.sin(this.floatTime * 11 + v.id) * 0.4;
        vis.leftArm.rotation.x = 0;
        vis.rightArm.rotation.x = 0;
        vis.leftArm.rotation.z = 2.4 + wave;
        vis.rightArm.rotation.z = -2.4 - wave;
      } else if (expr === 'scared') {
        const flail = Math.sin(this.floatTime * 18 + v.id) * 0.6;
        vis.leftArm.rotation.x = flail;
        vis.rightArm.rotation.x = -flail;
        vis.leftArm.rotation.z = 2.1;
        vis.rightArm.rotation.z = -2.1;
      } else {
        const swing = Math.sin(v.gaitPhase) * 0.5;
        vis.leftArm.rotation.x = swing;
        vis.rightArm.rotation.x = -swing;
        vis.leftArm.rotation.z = 0.22;
        vis.rightArm.rotation.z = -0.22;
      }

      // Open leaf umbrella if caught in unshielded rain/storm
      const underLocalRain =
        this.sim.rain.active && Math.hypot(v.x - this.sim.rain.x, v.z - this.sim.rain.z) <= this.sim.rain.radius;
      vis.umbrella.visible = !v.shielded && (this.sim.weatherPhase === 'storm' || (isWetWeather && underLocalRain));
    }
    for (const [id, vis] of this.villagerVisuals) {
      if (!activeVillagerIds.has(id)) {
        vis.group.removeFromParent();
        this.villagerVisuals.delete(id);
      }
    }

    void dt;
  }

  private updateOrbitingClouds(dt: number): void {
    const storm = this.sim.stormIntensity;
    for (const c of this.cloudClusters) {
      c.orbitAngle += dt * c.orbitSpeed * (1 + storm * 2.1);
      // Clouds draw closer inward over the island during a storm
      const rad = THREE.MathUtils.lerp(c.orbitRadius, c.orbitRadius * 0.62, storm);
      const height = THREE.MathUtils.lerp(c.orbitHeight, c.orbitHeight - 0.055, storm);
      c.group.position.set(Math.cos(c.orbitAngle) * rad, height, Math.sin(c.orbitAngle) * rad);
      c.group.rotation.y = -c.orbitAngle;
      c.group.scale.setScalar(c.baseScale * (1 + storm * 0.35));
      c.material.color.copy(_cloudSunny).lerp(_cloudStorm, storm);
    }
  }

  private updateSculptVisuals(dt: number): void {
    const active = this.sim.sculpt.active;
    this.sculptRing.visible = active;
    this.sculptMotes.visible = active;
    if (!active) return;

    const h = Math.max(SEA_LEVEL, this.sim.sampleHeight(this.sim.sculpt.x, this.sim.sculpt.z));
    this.sculptRing.position.set(this.sim.sculpt.x, h + 0.008, this.sim.sculpt.z);
    const scaleR = this.sim.sculpt.radius / 0.11;
    const pulse = 1 + Math.sin(this.floatTime * 8) * 0.05;
    this.sculptRing.scale.setScalar(scaleR * pulse);
    const ringMat = this.sculptRing.material as THREE.MeshBasicMaterial;
    const moteMat = this.sculptMotes.material as THREE.MeshBasicMaterial;
    const isTrench = this.sim.activePower === 'trench' || this.sim.sculpt.direction < 0;
    ringMat.color.setHex(isTrench ? 0x62e3df : 0xf7cf74);
    moteMat.color.setHex(isTrench ? 0x9cf7f2 : 0xffe49e);

    const dir = this.sim.sculpt.direction >= 0 ? 1 : -1;
    for (let i = 0; i < MAX_SCULPT_MOTES; i++) {
      this.sculptMotePhases[i] = (this.sculptMotePhases[i] + dt * 1.4) % 1;
      const p = this.sculptMotePhases[i];
      const ang = i * 1.73 + this.floatTime * 2.2;
      const rad = (0.2 + (i % 5) * 0.16) * this.sim.sculpt.radius;
      const mx = this.sim.sculpt.x + Math.cos(ang) * rad;
      const mz = this.sim.sculpt.z + Math.sin(ang) * rad;
      const my = h + (dir > 0 ? p * 0.14 : (1 - p) * 0.12);
      _dummy.position.set(mx, my, mz);
      _dummy.rotation.set(this.floatTime * 3, ang, 0);
      _dummy.scale.setScalar(Math.sin(p * Math.PI) * 1.15);
      _dummy.updateMatrix();
      this.sculptMotes.setMatrixAt(i, _dummy.matrix);
    }
    this.sculptMotes.instanceMatrix.needsUpdate = true;
  }

  private updateRainVisuals(dt: number): void {
    const intensity = this.sim.rain.intensity;
    const visible = intensity > 0.03;
    this.rainCloudGroup.visible = visible;
    this.rainDrops.visible = visible;
    if (!visible) return;

    const cx = this.sim.rain.x;
    const cz = this.sim.rain.z;
    const cloudY = 0.29;
    this.rainCloudGroup.position.set(cx, cloudY + Math.sin(this.floatTime * 3) * 0.008, cz);
    this.rainCloudGroup.scale.setScalar(0.55 + intensity * 0.65);

    const r = this.sim.rain.radius;
    for (let i = 0; i < MAX_RAIN_DROPS; i++) {
      let progress = this.rainDropOffsets[i * 4 + 1] + dt * this.rainDropOffsets[i * 4 + 3] * 1.65;
      if (progress > 1) progress -= 1;
      this.rainDropOffsets[i * 4 + 1] = progress;

      const dx = cx + this.rainDropOffsets[i * 4] * r;
      const dz = cz + this.rainDropOffsets[i * 4 + 2] * r;
      const groundY = Math.max(SEA_LEVEL, this.sim.sampleHeight(dx, dz));
      const y = THREE.MathUtils.lerp(cloudY - 0.02, groundY, progress);

      _dummy.position.set(dx, y, dz);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(1, intensity, 1);
      _dummy.updateMatrix();
      this.rainDrops.setMatrixAt(i, _dummy.matrix);
    }
    this.rainDrops.instanceMatrix.needsUpdate = true;
  }

  private updateStormRainVisuals(dt: number): void {
    const storm = this.sim.stormIntensity;
    this.stormDrops.visible = storm > 0.15;
    if (storm <= 0.15) return;

    const windX = Math.cos(this.sim.windAngle) * 0.045 * storm;
    const windZ = Math.sin(this.sim.windAngle) * 0.045 * storm;
    const shieldActive = this.sim.shield.active && this.sim.shield.strength > 0.2;
    const sx = this.sim.shield.x;
    const sz = this.sim.shield.z;
    const sr = this.sim.shield.radius;

    for (let i = 0; i < MAX_STORM_DROPS; i++) {
      let p = this.stormDropOffsets[i * 4 + 1] + dt * this.stormDropOffsets[i * 4 + 3] * (1.4 + storm);
      if (p > 1) p -= 1;
      this.stormDropOffsets[i * 4 + 1] = p;

      const bx = this.stormDropOffsets[i * 4] + windX * p;
      const bz = this.stormDropOffsets[i * 4 + 2] + windZ * p;
      let y = THREE.MathUtils.lerp(0.38, SEA_LEVEL, p);

      // Deflect raindrops visibly around the Sanctuary Shield Dome!
      if (shieldActive) {
        const dist = Math.hypot(bx - sx, bz - sz);
        if (dist < sr) {
          const domeBaseY = Math.max(SEA_LEVEL, this.sim.sampleHeight(sx, sz));
          const domeTopY = domeBaseY + Math.sqrt(Math.max(0, sr * sr - dist * dist));
          if (y < domeTopY) {
            // Hide deflected drop inside dome (creates crystal-clear dry sanctuary!)
            _dummy.scale.setScalar(0.0001);
            _dummy.position.set(bx, domeTopY, bz);
            _dummy.updateMatrix();
            this.stormDrops.setMatrixAt(i, _dummy.matrix);
            continue;
          }
        }
      }

      _dummy.position.set(bx, y, bz);
      _dummy.rotation.set(windZ * 3, 0, -windX * 3);
      _dummy.scale.set(1, storm, 1);
      _dummy.updateMatrix();
      this.stormDrops.setMatrixAt(i, _dummy.matrix);
    }
    this.stormDrops.instanceMatrix.needsUpdate = true;
  }

  private updateShieldVisuals(dt: number): void {
    const strength = this.sim.shield.strength;
    this.shieldGroup.visible = strength > 0.02;
    if (strength <= 0.02) return;

    const sx = this.sim.shield.x;
    const sz = this.sim.shield.z;
    const sr = this.sim.shield.radius;
    const groundY = Math.max(SEA_LEVEL, this.sim.sampleHeight(sx, sz));

    this.shieldGroup.position.set(sx, groundY - 0.004, sz);
    const scale = sr * (0.7 + strength * 0.3);
    this.shieldGroup.scale.setScalar(scale);

    // Animate scrolling hex lattice & deflection flash
    this.shieldHexTex.offset.y = (this.floatTime * 0.22) % 1;
    this.shieldHexTex.offset.x = (this.floatTime * 0.08) % 1;
    this.shieldDome.material.opacity = (0.56 + this.shieldFlash * 0.35) * strength;
    this.shieldDome.material.emissiveIntensity = 0.65 + this.shieldFlash * 2.0;
    this.shieldBaseRing.material.opacity = 0.85 * strength;

    if (this.shieldFlash > 0) {
      this.shieldFlash = Math.max(0, this.shieldFlash - dt * 2.8);
      this.shieldDeflectRing.material.opacity = this.shieldFlash * 0.9;
      this.shieldDeflectRing.scale.setScalar(1.3 - this.shieldFlash * 0.55);
    } else {
      this.shieldDeflectRing.material.opacity = 0;
    }
  }

  private updateLightningVisuals(dt: number): void {
    const latest = this.sim.lightningEvents[this.sim.lightningEvents.length - 1];
    if (!latest || latest.age > 0.35) {
      this.lightningLine.visible = false;
      this.lightningFlashLight.intensity = Math.max(0, this.lightningFlashLight.intensity - dt * 18);
      return;
    }

    if (latest.id !== this.lastLightningId) {
      this.lastLightningId = latest.id;
      if (latest.deflected) {
        this.shieldFlash = 1.0;
      }

      // Build jagged bolt from storm cloud down to target (or deflecting off shield top!)
      const pos = this.lightningLine.geometry.attributes.position as THREE.BufferAttribute;
      const startX = latest.x + (Math.random() - 0.5) * 0.09;
      const startY = 0.4;
      const startZ = latest.z + (Math.random() - 0.5) * 0.09;

      let endX = latest.x;
      let endY = latest.y;
      let endZ = latest.z;
      if (latest.deflected) {
        const dist = Math.hypot(latest.x - latest.shieldX, latest.z - latest.shieldZ);
        const r = latest.shieldRadius;
        const baseY = Math.max(SEA_LEVEL, this.sim.sampleHeight(latest.shieldX, latest.shieldZ));
        endY = baseY + Math.sqrt(Math.max(0.01, r * r - Math.min(dist, r * 0.92) ** 2));
      }

      const steps = pos.count;
      for (let i = 0; i < steps; i++) {
        const t = i / (steps - 1);
        const jitter = i === 0 || i === steps - 1 ? 0 : 0.028 * Math.sin(t * Math.PI);
        const px = THREE.MathUtils.lerp(startX, endX, t) + (Math.random() - 0.5) * jitter;
        const py = THREE.MathUtils.lerp(startY, endY, t);
        const pz = THREE.MathUtils.lerp(startZ, endZ, t) + (Math.random() - 0.5) * jitter;
        pos.setXYZ(i, px, py, pz);
      }
      pos.needsUpdate = true;

      this.lightningLine.material.color.setHex(latest.deflected ? 0xffeaa6 : 0xd6f3ff);
      this.lightningFlashLight.position.set(endX, endY + 0.14, endZ);
      this.lightningFlashLight.color.setHex(latest.deflected ? 0x9ef7ed : 0xd0eaff);
      this.lightningFlashLight.intensity = 3.2;
    }

    this.lightningLine.visible = true;
    this.lightningLine.material.opacity = clamp(1 - latest.age / 0.35, 0, 1);
    this.lightningFlashLight.intensity = Math.max(0, 3.2 * (1 - latest.age / 0.35));
  }

  dispose(): void {
    for (const item of this.disposables) {
      item.dispose();
    }
    this.disposables.length = 0;
  }
}
