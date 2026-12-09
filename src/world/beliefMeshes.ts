/**
 * Belief Economy 3D Visuals (`src/world/beliefMeshes.ts`)
 * -----------------------------------------------------
 * Renders all 3D visual feedback for villager faith and doubt:
 * - Billboarding prayer thought-bubbles with patience & completion rings.
 * - Composite miniature Timber Wolves with galloping leg & tail animations.
 * - Rival Obsidian Shrine with spinning violet crystal, rune ring, and glow.
 * - Instanced rising golden Belief orbs and purple Doubt wisps.
 */
import * as THREE from 'three';
import {IslandSimulation, SEA_LEVEL, clamp} from '../sim/islandSimulation';
import {BeliefEconomy, type PrayerKind, type PrayerRequest, type WolfEntity} from '../sim/beliefEconomy';
import {createContactShadowTexture} from './proceduralMaterials';

interface WolfVisual {
  group: THREE.Group;
  bodyGroup: THREE.Group;
  fl: THREE.Mesh;
  fr: THREE.Mesh;
  bl: THREE.Mesh;
  br: THREE.Mesh;
  tail: THREE.Mesh;
}

interface PrayerBubbleVisual {
  sprite: THREE.Sprite;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  lastKey: string;
}

const MAX_PRAYER_BUBBLES = 3;
const MAX_ORB_VISUALS = 16;

const _dummy = new THREE.Object3D();

/**
 * Procedural 3D visuals for the Belief Economy:
 * - Floating prayer thought-bubbles with patience/progress rings above praying villagers
 * - Composite 9-part miniature prowling Timber Wolves
 * - Dramatic 8-part Rival Obsidian Shrine with floating violet crystal & rune ring
 * - Rising golden Belief orbs / violet Doubt wisps
 */
export class BeliefMeshes {
  readonly group = new THREE.Group();

  private readonly eco: BeliefEconomy;
  private readonly sim: IslandSimulation;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly shadowsEnabled: boolean;
  private readonly disposables: Array<{dispose(): void}> = [];
  private time = 0;

  // Prayer thought-bubbles
  private readonly bubbles: PrayerBubbleVisual[] = [];

  // Wolves pool map
  private readonly wolvesContainer = new THREE.Group();
  private readonly wolfVisuals = new Map<number, WolfVisual>();

  // Rival Obsidian Shrine
  private readonly shrineRoot = new THREE.Group();
  private readonly shrineBody = new THREE.Group();
  private readonly shrineCrystal: THREE.Mesh;
  private readonly shrineRuneRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly shrineLight: THREE.PointLight;

  // Rising Belief / Doubt orbs
  private readonly goldOrbs: THREE.InstancedMesh;
  private readonly doubtOrbs: THREE.InstancedMesh;

  constructor(eco: BeliefEconomy, sim: IslandSimulation, shadowsEnabled = true) {
    this.eco = eco;
    this.sim = sim;
    this.shadowsEnabled = shadowsEnabled;
    this.group.name = 'BeliefMeshesRoot';

    this.shadowTex = createContactShadowTexture();
    this.disposables.push(this.shadowTex);

    // 1. Pooled Prayer Thought-Bubbles
    for (let i = 0; i < MAX_PRAYER_BUBBLES; i++) {
      const bubble = this.createPrayerBubble();
      this.bubbles.push(bubble);
      this.group.add(bubble.sprite);
    }

    // 2. Wolves container
    this.group.add(this.wolvesContainer);

    // 3. Rival Obsidian Shrine
    const shrineParts = this.buildRivalShrine();
    this.shrineCrystal = shrineParts.crystal;
    this.shrineRuneRing = shrineParts.runeRing;
    this.shrineLight = shrineParts.light;

    // 4. Golden Belief & Violet Doubt orbs
    const orbGeo = new THREE.OctahedronGeometry(0.0085, 0);
    const goldMat = new THREE.MeshBasicMaterial({
      color: 0xffe484,
      transparent: true,
      opacity: 0.92,
    });
    const doubtMat = new THREE.MeshBasicMaterial({
      color: 0xb96bff,
      transparent: true,
      opacity: 0.88,
    });
    this.goldOrbs = new THREE.InstancedMesh(orbGeo, goldMat, MAX_ORB_VISUALS);
    this.doubtOrbs = new THREE.InstancedMesh(orbGeo, doubtMat, MAX_ORB_VISUALS);
    this.goldOrbs.frustumCulled = false;
    this.doubtOrbs.frustumCulled = false;
    this.goldOrbs.xb = {pointerEvents: 'none'};
    this.doubtOrbs.xb = {pointerEvents: 'none'};
    this.group.add(this.goldOrbs, this.doubtOrbs);
    this.disposables.push(orbGeo, goldMat, doubtMat);
  }

  private createPrayerBubble(): PrayerBubbleVisual {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 160;
    const ctx = canvas.getContext('2d')!;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(0.072, 0.072, 1);
    sprite.renderOrder = 20;
    sprite.visible = false;
    sprite.xb = {pointerEvents: 'none'};
    this.disposables.push(texture, mat);
    return {sprite, canvas, ctx, texture, lastKey: ''};
  }

  private drawPrayerBubble(bubble: PrayerBubbleVisual, req: PrayerRequest): void {
    const patienceFrac = clamp(req.patience / req.maxPatience, 0, 1);
    const progFrac = clamp(req.progress, 0, 1);
    const key = `${req.kind}:${Math.round(patienceFrac * 24)}:${Math.round(progFrac * 24)}`;
    if (bubble.lastKey === key) return;
    bubble.lastKey = key;

    const {ctx, canvas} = bubble;
    const cx = canvas.width / 2;
    const cy = canvas.height / 2 - 4;
    const r = 56;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Speech pointer tail at bottom
    ctx.beginPath();
    ctx.moveTo(cx - 12, cy + r - 8);
    ctx.lineTo(cx, cy + r + 14);
    ctx.lineTo(cx + 12, cy + r - 8);
    ctx.closePath();
    ctx.fillStyle = 'rgba(13, 22, 30, 0.94)';
    ctx.fill();

    // Main circular parchment-slate disc
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(13, 22, 30, 0.94)';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.stroke();

    // Outer patience ring (gold -> orange -> purple-red when urgent)
    const ringColor =
      patienceFrac > 0.45 ? '#f6dc9c' : patienceFrac > 0.22 ? '#ff9f45' : '#e05882';
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * patienceFrac);
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.strokeStyle = ringColor;
    ctx.stroke();

    // Inner green-gold completion ring as player answers with gesture!
    if (progFrac > 0.02) {
      ctx.beginPath();
      ctx.arc(cx, cy, r - 9, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progFrac);
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#6ee8a8';
      ctx.stroke();
    }

    // Draw bold icon glyph for the specific prayer kind
    this.drawPrayerIcon(ctx, cx, cy, req.kind);
    bubble.texture.needsUpdate = true;
  }

  private drawPrayerIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, kind: PrayerKind): void {
    ctx.save();
    if (kind === 'rain') {
      // Fluffy sky cloud + 3 bright blue rain droplets
      ctx.fillStyle = '#dceeff';
      ctx.beginPath();
      ctx.arc(cx - 14, cy - 8, 13, 0, Math.PI * 2);
      ctx.arc(cx, cy - 14, 16, 0, Math.PI * 2);
      ctx.arc(cx + 15, cy - 7, 12, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#62d4ff';
      const drops: Array<[number, number]> = [
        [cx - 14, cy + 16],
        [cx, cy + 21],
        [cx + 14, cy + 16],
      ];
      for (const [dx, dy] of drops) {
        ctx.beginPath();
        ctx.moveTo(dx, dy - 10);
        ctx.quadraticCurveTo(dx + 7, dy + 2, dx, dy + 7);
        ctx.quadraticCurveTo(dx - 7, dy + 2, dx, dy - 10);
        ctx.fill();
      }
    } else if (kind === 'bridge') {
      // Golden stone arch bridge over a turquoise stream
      ctx.fillStyle = '#4dc4db';
      ctx.beginPath();
      ctx.roundRect(cx - 32, cy + 14, 64, 12, 6);
      ctx.fill();

      ctx.strokeStyle = '#f6dc9c';
      ctx.lineWidth = 9;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy + 18, 24, Math.PI, 0);
      ctx.stroke();

      // Bridge deck & keystone posts
      ctx.fillStyle = '#e5b865';
      ctx.fillRect(cx - 30, cy - 10, 60, 7);
      ctx.fillRect(cx - 26, cy - 18, 6, 10);
      ctx.fillRect(cx + 20, cy - 18, 6, 10);
    } else {
      // Wolves warning: fierce pointed wolf silhouette + glowing amber eyes
      ctx.fillStyle = '#e3644b';
      ctx.beginPath();
      ctx.moveTo(cx - 22, cy - 26); // left ear
      ctx.lineTo(cx - 8, cy - 10);
      ctx.lineTo(cx + 8, cy - 10);
      ctx.lineTo(cx + 22, cy - 26); // right ear
      ctx.lineTo(cx + 24, cy + 4);
      ctx.lineTo(cx, cy + 26); // snout tip
      ctx.lineTo(cx - 24, cy + 4);
      ctx.closePath();
      ctx.fill();

      // Glowing yellow wolf eyes
      ctx.fillStyle = '#ffe26a';
      ctx.beginPath();
      ctx.arc(cx - 9, cy - 1, 4.5, 0, Math.PI * 2);
      ctx.arc(cx + 9, cy - 1, 4.5, 0, Math.PI * 2);
      ctx.fill();

      // Dark nose
      ctx.fillStyle = '#1b1d22';
      ctx.beginPath();
      ctx.arc(cx, cy + 17, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /**
   * Builds a composite 9-part miniature Timber Wolf.
   */
  private createWolfVisual(): WolfVisual {
    const group = new THREE.Group();
    const bodyGroup = new THREE.Group();
    group.add(bodyGroup);

    const furMat = new THREE.MeshStandardMaterial({color: 0x4b4f58, roughness: 0.88});
    const ruffMat = new THREE.MeshStandardMaterial({color: 0x767c87, roughness: 0.85});
    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0xffe066,
      emissive: 0xff9d1a,
      emissiveIntensity: 1.4,
    });
    const shMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    });
    this.disposables.push(furMat, ruffMat, eyeMat, shMat);

    // Contact shadow
    const shGeo = new THREE.CircleGeometry(0.017, 12);
    shGeo.rotateX(-Math.PI / 2);
    const sh = new THREE.Mesh(shGeo, shMat);
    sh.position.y = 0.002;
    group.add(sh);

    // Torso
    const torsoGeo = new THREE.BoxGeometry(0.014, 0.012, 0.028);
    const torso = new THREE.Mesh(torsoGeo, furMat);
    torso.position.set(0, 0.015, 0);
    torso.castShadow = this.shadowsEnabled;
    bodyGroup.add(torso);

    // Shoulder ruff
    const ruffGeo = new THREE.DodecahedronGeometry(0.009, 0);
    const ruff = new THREE.Mesh(ruffGeo, ruffMat);
    ruff.position.set(0, 0.018, 0.011);
    bodyGroup.add(ruff);

    // Head + snout
    const headGeo = new THREE.BoxGeometry(0.012, 0.011, 0.013);
    const head = new THREE.Mesh(headGeo, furMat);
    head.position.set(0, 0.022, 0.018);
    bodyGroup.add(head);

    const snoutGeo = new THREE.BoxGeometry(0.007, 0.006, 0.01);
    const snout = new THREE.Mesh(snoutGeo, ruffMat);
    snout.position.set(0, 0.02, 0.026);
    bodyGroup.add(snout);

    // Pointed ears
    const earGeo = new THREE.ConeGeometry(0.0032, 0.008, 4);
    const earL = new THREE.Mesh(earGeo, furMat);
    earL.position.set(-0.0045, 0.029, 0.016);
    const earR = new THREE.Mesh(earGeo, furMat);
    earR.position.set(0.0045, 0.029, 0.016);
    bodyGroup.add(earL, earR);

    // Glowing amber eyes
    const eyeGeo = new THREE.SphereGeometry(0.0018, 6, 6);
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(-0.004, 0.024, 0.0245);
    const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(0.004, 0.024, 0.0245);
    bodyGroup.add(eyeL, eyeR);

    // 4 articulated legs
    const legGeo = new THREE.BoxGeometry(0.004, 0.012, 0.0045);
    legGeo.translate(0, -0.006, 0);
    const fl = new THREE.Mesh(legGeo, furMat);
    fl.position.set(-0.005, 0.012, 0.009);
    const fr = new THREE.Mesh(legGeo, furMat);
    fr.position.set(0.005, 0.012, 0.009);
    const bl = new THREE.Mesh(legGeo, furMat);
    bl.position.set(-0.005, 0.012, -0.009);
    const br = new THREE.Mesh(legGeo, furMat);
    br.position.set(0.005, 0.012, -0.009);
    bodyGroup.add(fl, fr, bl, br);

    // Bushy tail
    const tailGeo = new THREE.ConeGeometry(0.0042, 0.018, 5);
    tailGeo.rotateX(-Math.PI * 0.65);
    const tail = new THREE.Mesh(tailGeo, ruffMat);
    tail.position.set(0, 0.017, -0.018);
    bodyGroup.add(tail);

    group.traverse((o) => {
      o.xb = {pointerEvents: 'none'};
    });
    this.disposables.push(shGeo, torsoGeo, ruffGeo, headGeo, snoutGeo, earGeo, eyeGeo, legGeo, tailGeo);

    return {group, bodyGroup, fl, fr, bl, br, tail};
  }

  /**
   * Builds the dramatic 8-part Rival Obsidian Shrine erected when villagers' Doubt grows.
   */
  private buildRivalShrine(): {
    crystal: THREE.Mesh;
    runeRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
    light: THREE.PointLight;
  } {
    const obsidianMat = new THREE.MeshStandardMaterial({
      color: 0x262230,
      roughness: 0.42,
      metalness: 0.35,
      flatShading: true,
    });
    const runeStoneMat = new THREE.MeshStandardMaterial({
      color: 0x3b334c,
      emissive: 0x5c2399,
      emissiveIntensity: 0.55,
      roughness: 0.55,
      flatShading: true,
    });
    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0xd58eff,
      emissive: 0x9b30ff,
      emissiveIntensity: 1.5,
      roughness: 0.16,
      metalness: 0.2,
    });
    this.disposables.push(obsidianMat, runeStoneMat, crystalMat);

    this.shrineRoot.add(this.shrineBody);

    // 1. Stepped octagonal dark basalt altar plinth
    const base1Geo = new THREE.CylinderGeometry(0.04, 0.048, 0.012, 8);
    const base1 = new THREE.Mesh(base1Geo, obsidianMat);
    base1.position.y = 0.006;
    base1.castShadow = this.shadowsEnabled;
    this.shrineBody.add(base1);

    const base2Geo = new THREE.CylinderGeometry(0.028, 0.036, 0.01, 8);
    const base2 = new THREE.Mesh(base2Geo, runeStoneMat);
    base2.position.y = 0.017;
    this.shrineBody.add(base2);

    // 2. Twin tapered obsidian obelisk horns framing the crystal
    const pillarGeo = new THREE.ConeGeometry(0.013, 0.078, 5);
    const pL = new THREE.Mesh(pillarGeo, obsidianMat);
    pL.position.set(-0.015, 0.056, 0);
    pL.rotation.z = 0.14;
    pL.castShadow = this.shadowsEnabled;

    const pR = new THREE.Mesh(pillarGeo, obsidianMat);
    pR.position.set(0.015, 0.056, 0);
    pR.rotation.z = -0.14;
    pR.castShadow = this.shadowsEnabled;
    this.shrineBody.add(pL, pR);

    // 3. Flanking mini rune totems
    const sideGeo = new THREE.BoxGeometry(0.01, 0.028, 0.01);
    const sF = new THREE.Mesh(sideGeo, runeStoneMat);
    sF.position.set(0, 0.026, 0.026);
    const sB = new THREE.Mesh(sideGeo, runeStoneMat);
    sB.position.set(0, 0.026, -0.026);
    this.shrineBody.add(sF, sB);

    // 4. Floating spinning violet idol crystal
    const crysGeo = new THREE.OctahedronGeometry(0.016, 0);
    const crystal = new THREE.Mesh(crysGeo, crystalMat);
    crystal.scale.set(0.85, 1.45, 0.85);
    crystal.position.set(0, 0.088, 0);
    this.shrineBody.add(crystal);

    // 5. Glowing purple ground rune ring
    const ringGeo = new THREE.RingGeometry(0.052, 0.068, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xc26eff,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const runeRing = new THREE.Mesh(ringGeo, ringMat);
    runeRing.position.y = 0.005;
    this.shrineRoot.add(runeRing);

    const light = new THREE.PointLight(0xb254ff, 1.35, 0.45, 2);
    light.position.set(0, 0.095, 0);
    this.shrineRoot.add(light);

    this.shrineRoot.visible = false;
    this.shrineRoot.traverse((o) => {
      o.xb = {pointerEvents: 'none'};
    });
    this.group.add(this.shrineRoot);
    this.disposables.push(base1Geo, base2Geo, pillarGeo, sideGeo, crysGeo, ringGeo, ringMat);

    return {crystal, runeRing, light};
  }

  update(dt: number): void {
    this.time += dt;

    // 1. Update Prayer Thought-Bubbles
    const prayers = this.eco.activePrayers;
    for (let i = 0; i < this.bubbles.length; i++) {
      const bubble = this.bubbles[i];
      if (i < prayers.length) {
        const req = prayers[i];
        const groundY = Math.max(SEA_LEVEL, this.sim.sampleHeight(req.x, req.z));
        const bob = Math.sin(this.time * 4.2 + req.id) * 0.007;
        const pulse = 1 + (req.progress > 0 ? Math.sin(this.time * 12) * 0.08 : 0);
        bubble.sprite.visible = true;
        bubble.sprite.position.set(req.x, groundY + 0.088 + bob, req.z);
        bubble.sprite.scale.set(0.076 * pulse, 0.076 * pulse, 1);
        this.drawPrayerBubble(bubble, req);
      } else {
        bubble.sprite.visible = false;
      }
    }

    // 2. Sync Prowling Timber Wolves
    const activeWolfIds = new Set<number>();
    for (const w of this.eco.wolves) {
      activeWolfIds.add(w.id);
      let vis = this.wolfVisuals.get(w.id);
      if (!vis) {
        vis = this.createWolfVisual();
        this.wolfVisuals.set(w.id, vis);
        this.wolvesContainer.add(vis.group);
      }
      this.updateWolfVisual(vis, w);
    }
    for (const [id, vis] of this.wolfVisuals) {
      if (!activeWolfIds.has(id)) {
        vis.group.removeFromParent();
        this.wolfVisuals.delete(id);
      }
    }

    // 3. Update Rival Obsidian Shrine
    const sh = this.eco.rivalShrine;
    this.shrineRoot.visible = sh.active;
    if (sh.active) {
      this.shrineRoot.position.set(sh.x, sh.y - 0.003, sh.z);
      const emerge = clamp(sh.buildProgress, 0.05, 1);
      const damageShake = sh.integrity < 95 ? Math.sin(this.time * 28) * 0.08 : 0;
      this.shrineBody.scale.set(emerge, emerge, emerge);
      this.shrineBody.rotation.z = damageShake;
      this.shrineCrystal.rotation.y = this.time * 2.1;
      this.shrineCrystal.position.y = 0.088 + Math.sin(this.time * 3.5) * 0.008;
      this.shrineRuneRing.rotation.z = -this.time * 0.8;
      this.shrineRuneRing.material.opacity = 0.45 + 0.35 * Math.sin(sh.pulsePhase);
      this.shrineLight.intensity = 1.15 + 0.45 * Math.sin(sh.pulsePhase);
    }

    // 4. Update Rising Belief & Doubt Orbs
    let goldCount = 0;
    let doubtCount = 0;
    for (const orb of this.eco.orbEvents) {
      const t = clamp(orb.age / 1.6, 0, 1);
      const y = orb.y + t * 0.2;
      const swirlX = orb.x + Math.cos(this.time * 5 + orb.id) * 0.02 * t;
      const swirlZ = orb.z + Math.sin(this.time * 5 + orb.id) * 0.02 * t;
      const scale = Math.sin(t * Math.PI) * 1.4;
      _dummy.position.set(swirlX, y, swirlZ);
      _dummy.rotation.set(this.time * 4, orb.id, this.time * 3);
      _dummy.scale.setScalar(Math.max(0.001, scale));
      _dummy.updateMatrix();
      if (orb.positive && goldCount < MAX_ORB_VISUALS) {
        this.goldOrbs.setMatrixAt(goldCount++, _dummy.matrix);
      } else if (!orb.positive && doubtCount < MAX_ORB_VISUALS) {
        this.doubtOrbs.setMatrixAt(doubtCount++, _dummy.matrix);
      }
    }

    _dummy.position.set(0, -10, 0);
    _dummy.scale.setScalar(0.0001);
    _dummy.updateMatrix();
    for (let i = goldCount; i < MAX_ORB_VISUALS; i++) {
      this.goldOrbs.setMatrixAt(i, _dummy.matrix);
    }
    for (let i = doubtCount; i < MAX_ORB_VISUALS; i++) {
      this.doubtOrbs.setMatrixAt(i, _dummy.matrix);
    }
    this.goldOrbs.instanceMatrix.needsUpdate = true;
    this.doubtOrbs.instanceMatrix.needsUpdate = true;
  }

  private updateWolfVisual(vis: WolfVisual, w: WolfEntity): void {
    vis.group.position.set(w.x, w.y - 0.001, w.z);
    vis.group.rotation.y = w.facing;
    const stride = Math.sin(w.gaitPhase) * (w.scared ? 0.7 : 0.45);
    vis.bodyGroup.position.y = Math.abs(stride) * 0.005;
    vis.fl.rotation.x = stride;
    vis.br.rotation.x = stride;
    vis.fr.rotation.x = -stride;
    vis.bl.rotation.x = -stride;
    vis.tail.rotation.z = Math.sin(this.time * 10 + w.id) * 0.25;
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
