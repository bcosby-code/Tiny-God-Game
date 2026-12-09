/**
 * Disaster Puzzle 3D Visuals (`src/world/disasterMeshes.ts`)
 * ----------------------------------------------------------
 * Renders the 3D hazard effects inside the floating island group so they move
 * in lockstep with the tabletop island:
 * - Flash Flood water sheet + glacier breach geyser.
 * - Wildfire instanced flames, rising embers, and flickering point light.
 * - Rolling Boulder, telegraph path line, and dust puffs.
 * - Composite articulated Hungry Giant + Cupped-Hands wind gust vortex.
 */
import * as THREE from 'three';
import {GRID_RES, IslandSimulation, SEA_LEVEL, clamp} from '../sim/islandSimulation';
import {DisasterPuzzleEngine} from '../sim/disasterPuzzles';
import {createContactShadowTexture} from './proceduralMaterials';

const MAX_FLAMES = 150;
const MAX_EMBERS = 80;
const MAX_GEYSER_DROPS = 28;
const MAX_DUST_PUFFS = 18;

const _dummy = new THREE.Object3D();
const _flameColor = new THREE.Color();
const _cDeepWater = new THREE.Color(0x1b8db5);
const _cFoamWater = new THREE.Color(0xcff6ff);
const _cFlameCore = new THREE.Color(0xffe169);
const _cFlameMid = new THREE.Color(0xff7b24);
const _cFlameTip = new THREE.Color(0xe03219);

/**
 * Procedural 3D visuals for all 4 Disaster-Sculpting Puzzles plus the Cupped-Hands Gust vortex.
 * Attached inside IslandMeshes.islandFloatGroup so every disaster moves & tilts in exact lockstep
 * with the floating miniature tabletop island.
 */
export class DisasterMeshes {
  readonly group = new THREE.Group();

  private readonly engine: DisasterPuzzleEngine;
  private readonly sim: IslandSimulation;
  private readonly disposables: Array<{dispose(): void}> = [];
  private time = 0;

  // 1. Flood surge sheet + breach geyser
  private readonly floodMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>;
  private readonly geyserGroup = new THREE.Group();
  private readonly geyserRing: THREE.Mesh;
  private readonly geyserDrops: THREE.InstancedMesh;

  // 2. Wildfire instanced flames + rising embers + warm firelight
  private readonly flamesMesh: THREE.InstancedMesh;
  private readonly embersMesh: THREE.InstancedMesh;
  private readonly fireLight: THREE.PointLight;

  // 3. Rolling Boulder + contact shadow + telegraph path + dust trail
  private readonly boulderRoot = new THREE.Group();
  private readonly boulderSpinGroup = new THREE.Group();
  private readonly boulderShadow: THREE.Mesh;
  private readonly boulderTelegraphLine: THREE.Line;
  private readonly dustPuffs: THREE.InstancedMesh;
  private readonly dustData = new Float32Array(MAX_DUST_PUFFS * 4); // x, y, z, age
  private dustCursor = 0;
  private dustSpawnAccum = 0;

  // 4. Composite 12-part Hungry Giant
  private readonly giantRoot = new THREE.Group();
  private readonly giantBodyPivot = new THREE.Group();
  private readonly giantLeftLeg: THREE.Group;
  private readonly giantRightLeg: THREE.Group;
  private readonly giantLeftArm: THREE.Group;
  private readonly giantRightArm: THREE.Group;
  private readonly giantJaw: THREE.Mesh;
  private readonly giantShadow: THREE.Mesh;

  // 5. Cupped-Hands Gust swirling wind vortex
  private readonly gustGroup = new THREE.Group();
  private readonly gustRings: THREE.Mesh[] = [];

  // 6. Cottage impact shockwave ring
  private readonly impactRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private impactAge = 1;
  private lastImpactCount = 0;

  constructor(engine: DisasterPuzzleEngine, sim: IslandSimulation, shadowsEnabled = true) {
    this.engine = engine;
    this.sim = sim;
    this.group.name = 'DisasterMeshesRoot';

    const shadowTex = createContactShadowTexture();
    this.disposables.push(shadowTex);

    // 1. Flood visuals
    this.floodMesh = this.buildFloodMesh();
    const geyserParts = this.buildGeyserVisuals();
    this.geyserRing = geyserParts.ring;
    this.geyserDrops = geyserParts.drops;

    // 2. Wildfire visuals
    const fireParts = this.buildWildfireVisuals();
    this.flamesMesh = fireParts.flames;
    this.embersMesh = fireParts.embers;
    this.fireLight = fireParts.light;

    // 3. Boulder visuals
    const boulderParts = this.buildBoulderVisuals(shadowTex, shadowsEnabled);
    this.boulderShadow = boulderParts.shadow;
    this.boulderTelegraphLine = boulderParts.telegraphLine;
    this.dustPuffs = boulderParts.dustPuffs;

    // 4. Hungry Giant composite visuals
    const giantParts = this.buildGiantVisuals(shadowTex, shadowsEnabled);
    this.giantLeftLeg = giantParts.leftLeg;
    this.giantRightLeg = giantParts.rightLeg;
    this.giantLeftArm = giantParts.leftArm;
    this.giantRightArm = giantParts.rightArm;
    this.giantJaw = giantParts.jaw;
    this.giantShadow = giantParts.shadow;

    // 5. Gust Vortex
    this.buildGustVisuals();

    // 6. Impact shockwave ring
    const impGeo = new THREE.RingGeometry(0.015, 0.042, 28);
    impGeo.rotateX(-Math.PI / 2);
    const impMat = new THREE.MeshBasicMaterial({
      color: 0xff6b4a,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.impactRing = new THREE.Mesh(impGeo, impMat);
    this.impactRing.visible = false;
    this.impactRing.xb = {pointerEvents: 'none'};
    this.group.add(this.impactRing);
    this.disposables.push(impGeo, impMat);
  }

  private buildFloodMesh(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial> {
    const res = GRID_RES;
    const count = res * res;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);

    for (let gz = 0; gz < res; gz++) {
      for (let gx = 0; gx < res; gx++) {
        const idx = gz * res + gx;
        const {x, z} = this.sim.gridToLocal(gx, gz);
        positions[idx * 3] = x;
        positions[idx * 3 + 1] = -0.05;
        positions[idx * 3 + 2] = z;
      }
    }

    const maxIndices = (res - 1) * (res - 1) * 6;
    const indices = new Uint16Array(maxIndices);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.setDrawRange(0, 0);

    const mat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      roughness: 0.16,
      metalness: 0.05,
      clearcoat: 0.7,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.visible = false;
    mesh.renderOrder = 3;
    mesh.xb = {pointerEvents: 'none'};
    this.group.add(mesh);
    this.disposables.push(geo, mat);
    return mesh;
  }

  private buildGeyserVisuals(): {ring: THREE.Mesh; drops: THREE.InstancedMesh} {
    const ringGeo = new THREE.RingGeometry(0.025, 0.058, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x9ef4ff,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.xb = {pointerEvents: 'none'};
    this.geyserGroup.add(ring);

    const dropGeo = new THREE.SphereGeometry(0.0085, 7, 6);
    const dropMat = new THREE.MeshBasicMaterial({
      color: 0xdffbff,
      transparent: true,
      opacity: 0.9,
    });
    const drops = new THREE.InstancedMesh(dropGeo, dropMat, MAX_GEYSER_DROPS);
    drops.frustumCulled = false;
    drops.xb = {pointerEvents: 'none'};
    this.geyserGroup.add(drops);

    this.geyserGroup.visible = false;
    this.group.add(this.geyserGroup);
    this.disposables.push(ringGeo, ringMat, dropGeo, dropMat);
    return {ring, drops};
  }

  private buildWildfireVisuals(): {
    flames: THREE.InstancedMesh;
    embers: THREE.InstancedMesh;
    light: THREE.PointLight;
  } {
    const flameGeo = new THREE.ConeGeometry(0.015, 0.052, 5);
    flameGeo.translate(0, 0.024, 0);
    const flameMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const flames = new THREE.InstancedMesh(flameGeo, flameMat, MAX_FLAMES);
    flames.frustumCulled = false;
    flames.visible = false;
    flames.renderOrder = 5;
    flames.xb = {pointerEvents: 'none'};
    // Initialize instance colors buffer
    for (let i = 0; i < MAX_FLAMES; i++) {
      flames.setColorAt(i, _cFlameMid);
    }

    const emberGeo = new THREE.OctahedronGeometry(0.0042, 0);
    const emberMat = new THREE.MeshBasicMaterial({
      color: 0xffd66b,
      transparent: true,
      opacity: 0.9,
    });
    const embers = new THREE.InstancedMesh(emberGeo, emberMat, MAX_EMBERS);
    embers.frustumCulled = false;
    embers.visible = false;
    embers.xb = {pointerEvents: 'none'};

    const light = new THREE.PointLight(0xff7d29, 0, 0.65, 2);
    light.position.set(0.18, 0.14, 0);

    this.group.add(flames, embers, light);
    this.disposables.push(flameGeo, flameMat, emberGeo, emberMat);
    return {flames, embers, light};
  }

  private buildBoulderVisuals(
    shadowTex: THREE.CanvasTexture,
    shadowsEnabled: boolean,
  ): {
    shadow: THREE.Mesh;
    telegraphLine: THREE.Line;
    dustPuffs: THREE.InstancedMesh;
  } {
    // Composite craggy granite boulder with mossy bands & dark rock ridges
    const r = 0.044;
    const coreGeo = new THREE.DodecahedronGeometry(r, 1);
    const pos = coreGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const bump = 1 + 0.14 * Math.sin(vx * 75 + vy * 62) * Math.cos(vz * 71);
      pos.setXYZ(i, vx * bump, vy * bump, vz * bump);
    }
    coreGeo.computeVertexNormals();

    const rockMat = new THREE.MeshStandardMaterial({
      color: 0x625d58,
      roughness: 0.88,
      metalness: 0.08,
      flatShading: true,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0x413d39,
      roughness: 0.92,
      flatShading: true,
    });
    const mossMat = new THREE.MeshStandardMaterial({
      color: 0x4b7740,
      roughness: 0.84,
      flatShading: true,
    });
    const emberCrackMat = new THREE.MeshStandardMaterial({
      color: 0xff8a3d,
      emissive: 0xd94816,
      emissiveIntensity: 0.55,
      roughness: 0.4,
    });
    this.disposables.push(coreGeo, rockMat, accentMat, mossMat, emberCrackMat);

    const core = new THREE.Mesh(coreGeo, rockMat);
    core.castShadow = shadowsEnabled;
    core.receiveShadow = shadowsEnabled;
    this.boulderSpinGroup.add(core);

    const ribGeo = new THREE.DodecahedronGeometry(r * 0.52, 0);
    const rib1 = new THREE.Mesh(ribGeo, accentMat);
    rib1.position.set(r * 0.48, r * 0.25, 0);
    const rib2 = new THREE.Mesh(ribGeo, mossMat);
    rib2.position.set(-r * 0.42, -r * 0.28, r * 0.32);
    rib2.scale.setScalar(0.85);
    const rib3 = new THREE.Mesh(ribGeo, emberCrackMat);
    rib3.position.set(0, r * 0.55, -r * 0.25);
    rib3.scale.setScalar(0.5);
    this.boulderSpinGroup.add(rib1, rib2, rib3);
    this.disposables.push(ribGeo);

    // Contact shadow right under the boulder
    const shGeo = new THREE.CircleGeometry(r * 1.35, 18);
    shGeo.rotateX(-Math.PI / 2);
    const shMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
    });
    const shadow = new THREE.Mesh(shGeo, shMat);
    shadow.xb = {pointerEvents: 'none'};

    this.boulderRoot.add(this.boulderSpinGroup, shadow);
    this.boulderRoot.visible = false;
    this.boulderRoot.traverse((o) => {
      o.xb = {pointerEvents: 'none'};
    });
    this.group.add(this.boulderRoot);
    this.disposables.push(shGeo, shMat);

    // Telegraph trajectory danger line shown during initial 2.6s countdown
    const linePts = [
      new THREE.Vector3(0, 0.17, -0.21),
      new THREE.Vector3(0, 0.11, -0.04),
      new THREE.Vector3(0.01, 0.08, 0.16),
    ];
    const lineGeo = new THREE.BufferGeometry().setFromPoints(linePts);
    const lineMat = new THREE.LineBasicMaterial({
      color: 0xffa74d,
      transparent: true,
      opacity: 0.85,
    });
    const telegraphLine = new THREE.Line(lineGeo, lineMat);
    telegraphLine.visible = false;
    telegraphLine.xb = {pointerEvents: 'none'};
    this.group.add(telegraphLine);
    this.disposables.push(lineGeo, lineMat);

    // Rolling dust puffs
    const dustGeo = new THREE.DodecahedronGeometry(0.016, 0);
    const dustMat = new THREE.MeshBasicMaterial({
      color: 0xd9ccb2,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const dustPuffs = new THREE.InstancedMesh(dustGeo, dustMat, MAX_DUST_PUFFS);
    dustPuffs.frustumCulled = false;
    dustPuffs.visible = false;
    dustPuffs.xb = {pointerEvents: 'none'};
    for (let i = 0; i < MAX_DUST_PUFFS; i++) {
      this.dustData[i * 4 + 3] = 99;
    }
    this.group.add(dustPuffs);
    this.disposables.push(dustGeo, dustMat);

    return {shadow, telegraphLine, dustPuffs};
  }

  /**
   * Builds a composite 12-part Hungry Moss-Stone Giant with articulated legs, arms,
   * glowing amber hungry eyes, horned brow, and chomping lower jaw.
   */
  private buildGiantVisuals(
    shadowTex: THREE.CanvasTexture,
    shadowsEnabled: boolean,
  ): {
    leftLeg: THREE.Group;
    rightLeg: THREE.Group;
    leftArm: THREE.Group;
    rightArm: THREE.Group;
    jaw: THREE.Mesh;
    shadow: THREE.Mesh;
  } {
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0x676b63,
      roughness: 0.88,
      metalness: 0.06,
      flatShading: true,
    });
    const mossMat = new THREE.MeshStandardMaterial({
      color: 0x3b7a3c,
      roughness: 0.82,
      flatShading: true,
    });
    const darkRockMat = new THREE.MeshStandardMaterial({
      color: 0x3f433d,
      roughness: 0.9,
      flatShading: true,
    });
    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0xffd24c,
      emissive: 0xff7b1a,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    });
    const toothMat = new THREE.MeshStandardMaterial({
      color: 0xf5eedb,
      roughness: 0.5,
    });
    this.disposables.push(stoneMat, mossMat, darkRockMat, eyeMat, toothMat);

    // 1. Contact shadow
    const shGeo = new THREE.CircleGeometry(0.065, 20);
    shGeo.rotateX(-Math.PI / 2);
    const shMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    const shadow = new THREE.Mesh(shGeo, shMat);
    shadow.position.y = 0.003;
    this.giantRoot.add(shadow);
    this.disposables.push(shGeo, shMat);

    this.giantRoot.add(this.giantBodyPivot);

    // 2-3. Articulated Legs (pivot at hip y = 0.048)
    const legGeo = new THREE.BoxGeometry(0.026, 0.048, 0.028);
    const footGeo = new THREE.BoxGeometry(0.032, 0.014, 0.042);
    const buildLeg = (xOff: number): THREE.Group => {
      const hip = new THREE.Group();
      hip.position.set(xOff, 0.048, 0);
      const shin = new THREE.Mesh(legGeo, darkRockMat);
      shin.position.y = -0.022;
      shin.castShadow = shadowsEnabled;
      const foot = new THREE.Mesh(footGeo, stoneMat);
      foot.position.set(0, -0.041, 0.008);
      hip.add(shin, foot);
      return hip;
    };
    const leftLeg = buildLeg(-0.024);
    const rightLeg = buildLeg(0.024);
    this.giantBodyPivot.add(leftLeg, rightLeg);

    // 4. Broad boulder torso + mossy belly cap
    const torsoGeo = new THREE.DodecahedronGeometry(0.046, 0);
    const torso = new THREE.Mesh(torsoGeo, stoneMat);
    torso.scale.set(1.18, 1.05, 0.92);
    torso.position.set(0, 0.088, 0);
    torso.castShadow = shadowsEnabled;
    this.giantBodyPivot.add(torso);

    const bellyGeo = new THREE.SphereGeometry(0.036, 10, 8);
    const belly = new THREE.Mesh(bellyGeo, mossMat);
    belly.scale.set(1.1, 0.9, 0.72);
    belly.position.set(0, 0.078, 0.022);
    this.giantBodyPivot.add(belly);

    // 5-6. Broad mossy shoulders
    const shoulderGeo = new THREE.DodecahedronGeometry(0.026, 0);
    const shL = new THREE.Mesh(shoulderGeo, mossMat);
    shL.position.set(-0.052, 0.115, 0);
    const shR = new THREE.Mesh(shoulderGeo, mossMat);
    shR.position.set(0.052, 0.115, 0);
    this.giantBodyPivot.add(shL, shR);

    // 7-8. Articulated heavy swinging arms + fists
    const armGeo = new THREE.BoxGeometry(0.024, 0.062, 0.024);
    const fistGeo = new THREE.DodecahedronGeometry(0.019, 0);
    const buildArm = (xOff: number): THREE.Group => {
      const shoulder = new THREE.Group();
      shoulder.position.set(xOff, 0.112, 0);
      const limb = new THREE.Mesh(armGeo, stoneMat);
      limb.position.y = -0.03;
      limb.castShadow = shadowsEnabled;
      const fist = new THREE.Mesh(fistGeo, darkRockMat);
      fist.position.set(0, -0.062, 0.008);
      shoulder.add(limb, fist);
      return shoulder;
    };
    const leftArm = buildArm(-0.062);
    const rightArm = buildArm(0.062);
    this.giantBodyPivot.add(leftArm, rightArm);

    // 9. Craggy horned head
    const headGeo = new THREE.DodecahedronGeometry(0.032, 0);
    const head = new THREE.Mesh(headGeo, stoneMat);
    head.scale.set(1.05, 0.92, 1.0);
    head.position.set(0, 0.146, 0.01);
    head.castShadow = shadowsEnabled;
    this.giantBodyPivot.add(head);

    const hornGeo = new THREE.ConeGeometry(0.009, 0.026, 5);
    const hornL = new THREE.Mesh(hornGeo, darkRockMat);
    hornL.position.set(-0.022, 0.172, 0.006);
    hornL.rotation.z = 0.35;
    const hornR = new THREE.Mesh(hornGeo, darkRockMat);
    hornR.position.set(0.022, 0.172, 0.006);
    hornR.rotation.z = -0.35;
    this.giantBodyPivot.add(hornL, hornR);

    // 10. Glowing amber hungry eyes
    const eyeGeo = new THREE.SphereGeometry(0.0062, 8, 6);
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(-0.012, 0.153, 0.036);
    const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(0.012, 0.153, 0.036);
    this.giantBodyPivot.add(eyeL, eyeR);

    // 11-12. Hinged chomping lower jaw + teeth
    const jawGeo = new THREE.BoxGeometry(0.036, 0.014, 0.024);
    const jaw = new THREE.Mesh(jawGeo, darkRockMat);
    jaw.position.set(0, 0.128, 0.028);

    const toothGeo = new THREE.ConeGeometry(0.004, 0.009, 4);
    for (let i = -1; i <= 1; i++) {
      const tooth = new THREE.Mesh(toothGeo, toothMat);
      tooth.position.set(i * 0.01, 0.009, 0.008);
      jaw.add(tooth);
    }
    this.giantBodyPivot.add(jaw);

    this.giantRoot.visible = false;
    this.giantRoot.traverse((o) => {
      o.xb = {pointerEvents: 'none'};
    });
    this.group.add(this.giantRoot);

    this.disposables.push(
      legGeo,
      footGeo,
      torsoGeo,
      bellyGeo,
      shoulderGeo,
      armGeo,
      fistGeo,
      headGeo,
      hornGeo,
      eyeGeo,
      jawGeo,
      toothGeo,
    );

    return {leftLeg, rightLeg, leftArm, rightArm, jaw, shadow};
  }

  private buildGustVisuals(): void {
    // 3 concentric swirling translucent wind vortex rings for Cupped-Hands Blow/Gust
    for (let i = 0; i < 3; i++) {
      const r = 0.055 + i * 0.045;
      const geo = new THREE.TorusGeometry(r, 0.0045 - i * 0.0008, 6, 32, Math.PI * 1.45);
      geo.rotateX(Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: i === 0 ? 0xe0fffc : 0x7ef2e6,
        transparent: true,
        opacity: 0.78 - i * 0.16,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(geo, mat);
      ring.position.y = 0.02 + i * 0.022;
      ring.xb = {pointerEvents: 'none'};
      this.gustGroup.add(ring);
      this.gustRings.push(ring);
      this.disposables.push(geo, mat);
    }
    this.gustGroup.visible = false;
    this.group.add(this.gustGroup);
  }

  update(dt: number): void {
    this.time += dt;
    const isPuzzle = this.engine.mode === 'puzzle';
    const pid = this.engine.activePuzzleId;

    // 1. Flood visuals
    const showFlood = isPuzzle && pid === 'flood';
    this.floodMesh.visible = showFlood;
    this.geyserGroup.visible = showFlood;
    if (showFlood) {
      this.updateFloodVisuals();
    }

    // 2. Wildfire visuals
    const showFire = isPuzzle && pid === 'wildfire';
    this.flamesMesh.visible = showFire;
    this.embersMesh.visible = showFire;
    if (showFire) {
      this.updateWildfireVisuals();
    } else {
      this.fireLight.intensity = 0;
    }

    // 3. Rolling Boulder visuals
    const showBoulder = isPuzzle && pid === 'boulder' && this.engine.boulder.active;
    this.boulderRoot.visible = showBoulder;
    this.dustPuffs.visible = showBoulder;
    if (showBoulder) {
      this.updateBoulderVisuals(dt);
    } else {
      this.boulderTelegraphLine.visible = false;
    }

    // 4. Hungry Giant visuals
    const showGiant = isPuzzle && pid === 'giant' && this.engine.giant.active;
    this.giantRoot.visible = showGiant;
    if (showGiant) {
      this.updateGiantVisuals();
    }

    // 5. Cupped-Hands Gust Vortex
    this.updateGustVisuals(dt);

    // 6. Cottage Impact Burst Ring
    this.updateImpactVisuals(dt);
  }

  private updateFloodVisuals(): void {
    const geo = this.floodMesh.geometry;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const col = geo.attributes.color as THREE.BufferAttribute;
    const idxAttr = geo.index as THREE.BufferAttribute;
    const idxArray = idxAttr.array as Uint16Array;

    for (let gz = 0; gz < GRID_RES; gz++) {
      for (let gx = 0; gx < GRID_RES; gx++) {
        const idx = gz * GRID_RES + gx;
        const wd = this.engine.waterDepth[idx];
        const h = this.sim.heights[idx];

        if (wd > 0.0018 && this.sim.mask[idx] > 0.06) {
          const wave = Math.sin(this.time * 6.5 + gx * 0.55 + gz * 0.45) * 0.0018;
          pos.setY(idx, h + wd + 0.003 + wave);
          // Shallow surging edge foams bright white-cyan, deeper body is glacial turquoise
          const foamT = clamp(1 - (wd - 0.002) / 0.024, 0, 1);
          _flameColor.copy(_cDeepWater).lerp(_cFoamWater, foamT * 0.78);
          col.setXYZ(idx, _flameColor.r, _flameColor.g, _flameColor.b);
        } else {
          // Sit flush on ground for boundary vertices of active flood quads
          pos.setY(idx, h + 0.0005);
          col.setXYZ(idx, _cFoamWater.r, _cFoamWater.g, _cFoamWater.b);
        }
      }
    }

    // Emit ONLY quads that are inside the island mask and actually contain floodwater!
    let writePtr = 0;
    for (let gz = 0; gz < GRID_RES - 1; gz++) {
      for (let gx = 0; gx < GRID_RES - 1; gx++) {
        const a = gz * GRID_RES + gx;
        const b = a + 1;
        const c = a + GRID_RES;
        const d = c + 1;
        if (
          this.sim.mask[a] <= 0.06 ||
          this.sim.mask[b] <= 0.06 ||
          this.sim.mask[c] <= 0.06 ||
          this.sim.mask[d] <= 0.06
        ) {
          continue;
        }
        const maxWd = Math.max(
          this.engine.waterDepth[a],
          this.engine.waterDepth[b],
          this.engine.waterDepth[c],
          this.engine.waterDepth[d],
        );
        if (maxWd <= 0.0024) continue;
        idxArray[writePtr++] = a;
        idxArray[writePtr++] = c;
        idxArray[writePtr++] = b;
        idxArray[writePtr++] = b;
        idxArray[writePtr++] = c;
        idxArray[writePtr++] = d;
      }
    }

    pos.needsUpdate = true;
    col.needsUpdate = true;
    idxAttr.needsUpdate = true;
    geo.setDrawRange(0, writePtr);
    if (writePtr > 0) {
      geo.computeVertexNormals();
    }

    // Update pulsing breach geyser at flood source
    const sx = this.engine.floodSource.x;
    const sz = this.engine.floodSource.z;
    const sy = Math.max(SEA_LEVEL, this.sim.sampleHeight(sx, sz));
    this.geyserGroup.position.set(sx, sy + 0.008, sz);
    const pulse = 0.85 + Math.sin(this.time * 7.5) * 0.2;
    this.geyserRing.scale.setScalar(pulse);

    for (let i = 0; i < MAX_GEYSER_DROPS; i++) {
      const p = (this.time * 1.45 + i / MAX_GEYSER_DROPS) % 1;
      const ang = i * 2.39996 + this.time * 0.7;
      const spread = 0.012 + p * 0.048;
      const y = Math.sin(p * Math.PI) * 0.075;
      _dummy.position.set(Math.cos(ang) * spread, y, Math.sin(ang) * spread);
      _dummy.scale.setScalar(Math.sin(p * Math.PI) * 1.15);
      _dummy.rotation.set(0, 0, 0);
      _dummy.updateMatrix();
      this.geyserDrops.setMatrixAt(i, _dummy.matrix);
    }
    this.geyserDrops.instanceMatrix.needsUpdate = true;
  }

  private updateWildfireVisuals(): void {
    let flameCount = 0;
    let emberCount = 0;
    let sumX = 0;
    let sumZ = 0;

    // Stride across burning grid cells to populate flickering instanced flames + embers
    for (let gz = 1; gz < GRID_RES - 1; gz++) {
      for (let gx = 1; gx < GRID_RES - 1; gx++) {
        const idx = gz * GRID_RES + gx;
        const f = this.engine.fireGrid[idx];
        if (f <= 0.14) continue;

        const pt = this.sim.gridToLocal(gx, gz);
        const h = this.sim.heights[idx];
        sumX += pt.x;
        sumZ += pt.z;

        if (flameCount < MAX_FLAMES) {
          const jitter = Math.sin(this.time * 14 + idx * 1.7) * 0.22;
          const heightScale = clamp(f * (0.85 + jitter), 0.3, 1.55);
          const widthScale = clamp(0.65 + f * 0.55, 0.5, 1.3);
          _dummy.position.set(pt.x, h - 0.002, pt.z);
          // Lean flames slightly westward with the wildfire breeze!
          _dummy.rotation.set(
            Math.cos(this.time * 9 + idx) * 0.12,
            idx * 0.9,
            0.22 + Math.sin(this.time * 11 + idx) * 0.14,
          );
          _dummy.scale.set(widthScale, heightScale, widthScale);
          _dummy.updateMatrix();
          this.flamesMesh.setMatrixAt(flameCount, _dummy.matrix);

          // Flicker color between bright gold core, vibrant orange, and deep red tips
          const colT = 0.5 + 0.5 * Math.sin(this.time * 13 + idx * 2.1);
          if (colT > 0.55) {
            _flameColor.copy(_cFlameMid).lerp(_cFlameCore, (colT - 0.55) / 0.45);
          } else {
            _flameColor.copy(_cFlameTip).lerp(_cFlameMid, colT / 0.55);
          }
          this.flamesMesh.setColorAt(flameCount, _flameColor);
          flameCount++;
        }

        if (emberCount < MAX_EMBERS && (gx + gz) % 2 === 0) {
          const ep = (this.time * 0.85 + idx * 0.13) % 1;
          const ex = pt.x - ep * 0.065 + Math.sin(this.time * 5 + idx) * 0.012;
          const ey = h + 0.02 + ep * 0.14;
          const ez = pt.z + Math.cos(this.time * 4 + idx) * 0.012;
          _dummy.position.set(ex, ey, ez);
          _dummy.rotation.set(this.time * 4, idx, 0);
          _dummy.scale.setScalar(Math.sin(ep * Math.PI) * (0.7 + f * 0.6));
          _dummy.updateMatrix();
          this.embersMesh.setMatrixAt(emberCount, _dummy.matrix);
          emberCount++;
        }
      }
    }

    // Hide unused pooled instances
    _dummy.scale.setScalar(0.0001);
    _dummy.position.set(0, -10, 0);
    _dummy.updateMatrix();
    for (let i = flameCount; i < MAX_FLAMES; i++) {
      this.flamesMesh.setMatrixAt(i, _dummy.matrix);
    }
    for (let i = emberCount; i < MAX_EMBERS; i++) {
      this.embersMesh.setMatrixAt(i, _dummy.matrix);
    }

    this.flamesMesh.instanceMatrix.needsUpdate = true;
    if (this.flamesMesh.instanceColor) this.flamesMesh.instanceColor.needsUpdate = true;
    this.embersMesh.instanceMatrix.needsUpdate = true;

    if (flameCount > 0) {
      this.fireLight.position.set(sumX / flameCount, 0.14, sumZ / flameCount);
      this.fireLight.intensity = 1.6 + Math.sin(this.time * 16) * 0.35;
    } else {
      this.fireLight.intensity = 0;
    }
  }

  private updateBoulderVisuals(dt: number): void {
    const b = this.engine.boulder;
    const telegraph = this.engine.elapsed < 2.6 && this.engine.outcome === 'playing';
    const tremble = telegraph ? Math.sin(this.time * 38) * 0.0035 : 0;

    this.boulderRoot.position.set(b.x + tremble, b.y, b.z);
    this.boulderSpinGroup.rotation.set(b.rollAngleX, 0, b.rollAngleZ);
    this.boulderShadow.position.set(0, -b.radius + 0.003, 0);
    this.boulderShadow.visible = !b.fallenOff;

    // Show danger telegraph trajectory line before release
    this.boulderTelegraphLine.visible = telegraph;
    if (telegraph) {
      const mat = this.boulderTelegraphLine.material as THREE.LineBasicMaterial;
      mat.opacity = 0.45 + 0.45 * Math.abs(Math.sin(this.time * 8));
    }

    // Spawn dust puffs while rolling fast on land
    const speed = Math.hypot(b.vx, b.vz);
    if (!telegraph && !b.fallenOff && speed > 0.04) {
      this.dustSpawnAccum += dt * (4 + speed * 26);
      if (this.dustSpawnAccum >= 1) {
        this.dustSpawnAccum = 0;
        const idx = this.dustCursor * 4;
        this.dustData[idx] = b.x + (Math.random() - 0.5) * 0.025;
        this.dustData[idx + 1] = b.y - b.radius + 0.012;
        this.dustData[idx + 2] = b.z + (Math.random() - 0.5) * 0.025;
        this.dustData[idx + 3] = 0;
        this.dustCursor = (this.dustCursor + 1) % MAX_DUST_PUFFS;
      }
    }

    for (let i = 0; i < MAX_DUST_PUFFS; i++) {
      const idx = i * 4;
      const age = this.dustData[idx + 3];
      if (age < 0.75) {
        this.dustData[idx + 3] = age + dt;
        const t = age / 0.75;
        _dummy.position.set(this.dustData[idx], this.dustData[idx + 1] + t * 0.032, this.dustData[idx + 2]);
        _dummy.rotation.set(t * 2, i, 0);
        _dummy.scale.setScalar((1 - t) * (0.65 + t * 0.9));
      } else {
        _dummy.position.set(0, -10, 0);
        _dummy.scale.setScalar(0.0001);
      }
      _dummy.updateMatrix();
      this.dustPuffs.setMatrixAt(i, _dummy.matrix);
    }
    this.dustPuffs.instanceMatrix.needsUpdate = true;
  }

  private updateGiantVisuals(): void {
    const g = this.engine.giant;
    this.giantRoot.position.set(g.x, g.y - 0.003, g.z);
    this.giantRoot.rotation.y = g.facing;
    this.giantShadow.visible = !g.fallenOff;

    const stride = Math.sin(g.stridePhase);
    const stompBounce = Math.abs(stride) * 0.009;
    this.giantBodyPivot.position.y = stompBounce;

    // Stagger backward when pushed by Cupped-Hands Gust!
    if (g.staggerTimer > 0) {
      this.giantBodyPivot.rotation.x = -0.32 * Math.min(1, g.staggerTimer * 3);
      this.giantBodyPivot.rotation.z = Math.sin(this.time * 24) * 0.14;
      this.giantLeftArm.rotation.x = -1.1;
      this.giantRightArm.rotation.x = -1.1;
    } else {
      this.giantBodyPivot.rotation.x = 0.08;
      this.giantBodyPivot.rotation.z = stride * 0.07;
      this.giantLeftLeg.rotation.x = stride * 0.55;
      this.giantRightLeg.rotation.x = -stride * 0.55;
      this.giantLeftArm.rotation.x = -stride * 0.65 - 0.25;
      this.giantRightArm.rotation.x = stride * 0.65 - 0.25;
    }

    // Hungry chomping jaw animation (faster when near/eating a cottage!)
    const chompFreq = g.chompTimer > 0 ? 18 : 5;
    const chompAmp = g.chompTimer > 0 ? 0.009 : 0.0035;
    this.giantJaw.position.y = 0.128 - Math.abs(Math.sin(this.time * chompFreq)) * chompAmp;
  }

  private updateGustVisuals(dt: number): void {
    const strength = this.engine.gust.strength;
    this.gustGroup.visible = strength > 0.04;
    if (strength <= 0.04) return;

    const gx = this.engine.gust.x;
    const gz = this.engine.gust.z;
    const gy = Math.max(SEA_LEVEL, this.sim.sampleHeight(gx, gz));
    this.gustGroup.position.set(gx, gy + 0.015, gz);

    this.gustRings.forEach((ring, idx) => {
      ring.rotation.y += dt * (7.5 + idx * 3.2) * (idx % 2 === 0 ? 1 : -1);
      const pulse = 0.85 + Math.sin(this.time * 10 + idx * 1.4) * 0.14;
      ring.scale.setScalar(strength * pulse * (this.engine.gust.radius / 0.165));
      const mat = ring.material as THREE.MeshBasicMaterial;
      mat.opacity = clamp((0.78 - idx * 0.16) * strength, 0, 0.85);
    });
  }

  private updateImpactVisuals(dt: number): void {
    if (this.engine.impactFlashCount !== this.lastImpactCount) {
      this.lastImpactCount = this.engine.impactFlashCount;
      this.impactAge = 0;
      const px = this.engine.lastImpactPoint.x;
      const pz = this.engine.lastImpactPoint.z;
      const py = Math.max(SEA_LEVEL, this.sim.sampleHeight(px, pz));
      this.impactRing.position.set(px, py + 0.015, pz);
    }

    if (this.impactAge < 0.65) {
      this.impactAge += dt;
      const t = clamp(this.impactAge / 0.65, 0, 1);
      this.impactRing.visible = true;
      this.impactRing.scale.setScalar(0.5 + t * 2.6);
      this.impactRing.material.opacity = (1 - t) * 0.9;
    } else {
      this.impactRing.visible = false;
    }
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
