/**
 * Main Scene Controller (`src/TinyWorldScene.ts`)
 * -----------------------------------------------
 * Orchestrates the entire Tiny World experience inside an `xb.Script`:
 * - Connects the pure simulations (`IslandSimulation`, `DisasterPuzzleEngine`,
 *   `BeliefEconomy`) to their Three.js 3D renderers (`IslandMeshes`,
 *   `DisasterMeshes`, `BeliefMeshes`), procedural audio (`SoundEngine`), and
 *   both the 3D spatial `xb.UICard` + 2D desktop HUD (`GodHud`).
 * - Translates WebXR hand gestures, XR controller pinches, and desktop mouse +
 *   keyboard inputs (`1`–`4`, `P`, `T`, `R`, `M`, `H`) into physical world actions.
 */
import * as THREE from 'three';
import * as xb from 'xrblocks';
import {
  IslandSimulation,
  MAX_HEIGHT,
  MIN_HEIGHT,
  clamp,
  type GodPower,
} from './sim/islandSimulation';
import {
  DisasterPuzzleEngine,
  type PuzzleId,
  type PuzzleOutcome,
} from './sim/disasterPuzzles';
import {
  BeliefEconomy,
  type HazardThreatPoint,
  type PrayerKind,
} from './sim/beliefEconomy';
import {
  detectCuppedHands,
  detectFlatSwipeHand,
  detectSpreadRainHand,
  type HandPoseSample,
} from './sim/handGestures';
import {IslandMeshes} from './world/islandMeshes';
import {DisasterMeshes} from './world/disasterMeshes';
import {BeliefMeshes} from './world/beliefMeshes';
import {detectSoftwareGl, setupStudioEnvironment} from './world/proceduralMaterials';
import {SoundEngine} from './audio/soundEngine';
import {GodHud} from './ui/godHud';

const ISLAND_TABLE_POS = new THREE.Vector3(0, 1.32, -1.12);
const VALID_PUZZLE_IDS: readonly PuzzleId[] = ['flood', 'wildfire', 'boulder', 'giant'];
const VALID_PRAYER_KINDS: readonly PrayerKind[] = ['bridge', 'rain', 'wolves'];

// Reusable scratch math objects (zero per-frame GC)
const _raycaster = new THREE.Raycaster();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _localHit = new THREE.Vector3();
const _prevLocalHit = new THREE.Vector3();
const _ndc = new THREE.Vector2();
const _sunColorClear = new THREE.Color(0xfff1d2);
const _sunColorStorm = new THREE.Color(0x7c93ba);
const _hemiSkyClear = new THREE.Color(0xbce6ff);
const _hemiSkyStorm = new THREE.Color(0x3a4a68);
const _hemiGroundClear = new THREE.Color(0x526348);
const _hemiGroundStorm = new THREE.Color(0x1f2630);
const _palmPos = new THREE.Vector3();
const _wristPos = new THREE.Vector3();
const _midMcpPos = new THREE.Vector3();
const _idxMcpPos = new THREE.Vector3();
const _pinkyMcpPos = new THREE.Vector3();
const _tipPos = new THREE.Vector3();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _palmNormal = new THREE.Vector3();

/**
 * Main XR Blocks Script for Tiny World — combining:
 * 1. Belief Economy (villagers with opinions, prayers for bridge/rain/wolves, expressive faces reacting to your hand, Doubt -> Rival Obsidian Shrine)
 * 2. Disaster-Sculpting Puzzles (20s physical scenarios: Flash Flood, Wildfire, Rolling Boulder, Hungry Giant)
 */
export class TinyWorldScene extends xb.Script {
  private readonly sim = new IslandSimulation();
  private readonly puzzleEngine = new DisasterPuzzleEngine(this.sim);
  private readonly beliefEco = new BeliefEconomy(this.sim);
  private readonly sound = new SoundEngine();

  private meshes?: IslandMeshes;
  private disasterMeshes?: DisasterMeshes;
  private beliefMeshes?: BeliefMeshes;
  private hud?: GodHud;

  private hemiLight?: THREE.HemisphereLight;
  private sunLight?: THREE.DirectionalLight;
  private rimLight?: THREE.DirectionalLight;
  private envTexture?: THREE.Texture;

  // Active interaction tracking (XR controller / hand pinch)
  private xrSelecting = false;
  private xrSculptOrigin = new THREE.Vector3();
  private xrSculptAnchor = new THREE.Vector2();
  private xrPrevTrenchLocal = new THREE.Vector2();
  private xrLastControllerY = 0;

  // Direct desktop pointer tracking (hover look-at + ridge sculpt / trench swipe / rain / gust-shield)
  private pointerActive = false;
  private pointerSculptAnchor = new THREE.Vector2();
  private pointerPrevLocal = new THREE.Vector2();
  private pointerLastClientY = 0;
  private pointerCurrentLocal = new THREE.Vector2();
  private pointerHoverLocal: {x: number; y: number; z: number} | null = null;
  private xrHandFocusLocal: {x: number; y: number; z: number} | null = null;
  private pointerShiftHeld = false;

  // XR Hand Gesture tracking & lateral swipe velocity tracking
  private spreadHandsActive = new Set<'left' | 'right'>();
  private prevLeftPalmWorld: THREE.Vector3 | null = null;
  private prevRightPalmWorld: THREE.Vector3 | null = null;
  private xrGestureStatus = '';
  private lastHudSyncAt = 0;
  private lastPlayedLightningId = 0;
  private lastImpactFlashCount = 0;
  private lastAnsweredCount = 0;
  private lastIgnoredCount = 0;
  private lastShrineCount = 0;
  private lastWolfCount = 0;
  private lastPuzzleOutcome: PuzzleOutcome = 'idle';

  private pendingUrlPuzzle: PuzzleId | null = null;
  private pendingUrlShrine = false;
  private pendingUrlPrayer: PrayerKind | null = null;

  private boundKeyDown?: (e: KeyboardEvent) => void;
  private boundKeyUp?: (e: KeyboardEvent) => void;
  private boundPointerDown?: (e: PointerEvent) => void;
  private boundPointerMove?: (e: PointerEvent) => void;
  private boundPointerUp?: () => void;
  private boundBlur?: () => void;
  private boundGestureStart?: (e: {detail: {name: string; hand: string}}) => void;
  private boundGestureEnd?: (e: {detail: {name: string; hand: string}}) => void;

  init(): void {
    const isSoftwareGl = detectSoftwareGl();
    const renderer = xb.core.renderer as THREE.WebGLRenderer | undefined;
    const scene = xb.core.scene;

    if (renderer && 'toneMapping' in renderer) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.92;
      if (isSoftwareGl) {
        renderer.setPixelRatio(1);
        renderer.shadowMap.enabled = false;
      } else {
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      }
      if (scene) {
        this.envTexture = setupStudioEnvironment(renderer, scene);
      }
    }

    // Calibrated 3-point warm/cool outdoor studio lighting rig (balanced with XR room lighting)
    this.hemiLight = new THREE.HemisphereLight(_hemiSkyClear.clone(), _hemiGroundClear.clone(), 0.62);
    this.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(_sunColorClear.clone(), 1.25);
    this.sunLight.position.set(1.4, 2.8, 1.2);
    this.sunLight.target.position.copy(ISLAND_TABLE_POS);
    if (!isSoftwareGl) {
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(1024, 1024);
      this.sunLight.shadow.camera.near = 0.5;
      this.sunLight.shadow.camera.far = 6.5;
      this.sunLight.shadow.camera.left = -0.85;
      this.sunLight.shadow.camera.right = 0.85;
      this.sunLight.shadow.camera.top = 0.85;
      this.sunLight.shadow.camera.bottom = -0.85;
      this.sunLight.shadow.bias = -0.0005;
      this.sunLight.shadow.normalBias = 0.015;
    }
    this.add(this.sunLight, this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight(0x88d4ff, 0.38);
    this.rimLight.position.set(-1.5, 1.6, -1.8);
    this.add(this.rimLight);

    // Build floating tabletop island meshes + disaster puzzle meshes + belief economy meshes
    const maxAniso =
      renderer && 'capabilities' in renderer
        ? Math.min(4, renderer.capabilities.getMaxAnisotropy())
        : 1;
    this.meshes = new IslandMeshes(this.sim, maxAniso, !isSoftwareGl);
    this.meshes.root.position.copy(ISLAND_TABLE_POS);
    this.meshes.islandFloatGroup.rotation.x = 0.14;
    this.add(this.meshes.root);

    this.disasterMeshes = new DisasterMeshes(this.puzzleEngine, this.sim, !isSoftwareGl);
    this.beliefMeshes = new BeliefMeshes(this.beliefEco, this.sim, !isSoftwareGl);
    this.meshes.islandFloatGroup.add(this.disasterMeshes.group, this.beliefMeshes.group);

    // Optional URL demo params: ?puzzle=flood|wildfire|boulder|giant, ?shrine=1, ?prayer=wolves|bridge|rain
    const params = new URLSearchParams(window.location.search);
    const urlPuzzle = params.get('puzzle');
    if (urlPuzzle && VALID_PUZZLE_IDS.includes(urlPuzzle as PuzzleId)) {
      this.pendingUrlPuzzle = urlPuzzle as PuzzleId;
    }
    this.pendingUrlShrine = params.get('shrine') === '1';
    const urlPrayer = params.get('prayer');
    if (urlPrayer && VALID_PRAYER_KINDS.includes(urlPrayer as PrayerKind)) {
      this.pendingUrlPrayer = urlPrayer as PrayerKind;
    }

    // Build XR spatial UICard + collapsible desktop HUD
    this.hud = new GodHud({
      onSelectPower: (power) => this.selectPower(power),
      onToggleStorm: () => this.toggleStorm(),
      onReset: () => this.resetOrRetry(),
      onToggleMute: () => this.sound.toggleMute(),
      onSelectSandbox: () => this.enterSandbox(),
      onStartPuzzle: (id) => this.startPuzzle(id),
      onNextPuzzle: () => this.startPuzzle(this.puzzleEngine.nextPuzzleId()),
    });
    this.add(this.hud.spatialCard);
    this.syncHudNow();

    this.attachGestureListeners();
    this.attachDesktopListeners();
  }

  private applyPendingUrlDemoParams(): void {
    if (this.pendingUrlPuzzle) {
      const id = this.pendingUrlPuzzle;
      this.pendingUrlPuzzle = null;
      this.startPuzzle(id);
    }
    if (this.pendingUrlPrayer) {
      const kind = this.pendingUrlPrayer;
      this.pendingUrlPrayer = null;
      this.beliefEco.activePrayers = [];
      this.beliefEco.wolves = [];
      this.beliefEco.spawnPrayer(kind);
    }
    if (this.pendingUrlShrine) {
      this.pendingUrlShrine = false;
      this.beliefEco.doubt = 62;
      this.beliefEco.spawnRivalShrine();
    }
    this.syncHudNow();
  }

  onSimulatorStarted(): void {
    document.body.dataset.state = 'playing';
    this.sound.unlock();
    this.applyPendingUrlDemoParams();
  }

  onXRSessionStarted(): void {
    document.body.dataset.state = 'playing';
    this.sound.unlock();
    this.applyPendingUrlDemoParams();
  }

  onXRSessionEnded(): void {
    document.body.dataset.state = 'title';
    this.clearActiveInputs();
  }

  private syncHudNow(): void {
    this.hud?.update(
      this.sim.getStats(),
      this.puzzleEngine.getSnapshot(),
      this.beliefEco.getSnapshot(),
      this.xrGestureStatus || undefined,
    );
  }

  private selectPower(power: GodPower): void {
    this.sim.setPower(power);
    this.sound.playPowerSelect(power);
    this.syncHudNow();
  }

  private enterSandbox(): void {
    this.sound.unlock();
    this.clearActiveInputs();
    this.puzzleEngine.exitToSandbox();
    this.beliefEco.resetForSandbox();
    this.lastPuzzleOutcome = 'idle';
    this.meshes?.updateTerrainGeometry();
    this.syncHudNow();
  }

  private startPuzzle(id: PuzzleId): void {
    this.sound.unlock();
    this.clearActiveInputs();
    this.puzzleEngine.startPuzzle(id);
    this.beliefEco.startForPuzzle(id);
    this.lastPuzzleOutcome = 'playing';
    this.lastImpactFlashCount = this.puzzleEngine.impactFlashCount;
    this.meshes?.updateTerrainGeometry(this.puzzleEngine.scorchGrid);
    this.sound.playPowerSelect(this.sim.activePower);
    this.syncHudNow();
  }

  private toggleStorm(): void {
    if (this.puzzleEngine.mode === 'puzzle') return;
    this.sound.unlock();
    if (this.sim.weatherPhase === 'storm' || this.sim.weatherPhase === 'gathering') {
      this.sim.clearStorm();
    } else {
      this.sim.triggerStorm();
    }
    this.syncHudNow();
  }

  private resetOrRetry(): void {
    this.sound.unlock();
    this.clearActiveInputs();
    if (this.puzzleEngine.mode === 'puzzle' && this.puzzleEngine.activePuzzleId) {
      this.startPuzzle(this.puzzleEngine.activePuzzleId);
    } else {
      this.sim.reset();
      this.beliefEco.resetForSandbox();
      this.meshes?.updateTerrainGeometry();
      this.syncHudNow();
    }
  }

  private attachGestureListeners(): void {
    const gestures = xb.core.gestureRecognition;
    if (!gestures) return;

    this.boundGestureStart = (event) => {
      const {name, hand} = event.detail;
      if (name === 'spread' && (hand === 'left' || hand === 'right')) {
        this.spreadHandsActive.add(hand);
      }
    };
    this.boundGestureEnd = (event) => {
      const {name, hand} = event.detail;
      if (name === 'spread' && (hand === 'left' || hand === 'right')) {
        this.spreadHandsActive.delete(hand);
      }
    };
    gestures.addEventListener('gesturestart', this.boundGestureStart as never);
    gestures.addEventListener('gestureend', this.boundGestureEnd as never);
  }

  private attachDesktopListeners(): void {
    this.boundKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') this.pointerShiftHeld = true;

      // Allow Enter or Space on title screen to launch simulator / XR button
      if (document.body.dataset.state === 'title' && (e.key === 'Enter' || e.key === ' ')) {
        const startBtn = document.querySelector<HTMLButtonElement>('.XRButton');
        if (startBtn) {
          e.preventDefault();
          startBtn.click();
        }
        return;
      }

      if (document.body.dataset.state !== 'playing') return;

      if (e.key === '1') this.selectPower('sculpt');
      else if (e.key === '2') this.selectPower('trench');
      else if (e.key === '3') this.selectPower('rain');
      else if (e.key === '4') this.selectPower('shield');
      else if (e.key === 'p' || e.key === 'P') {
        if (this.puzzleEngine.mode === 'sandbox') {
          this.startPuzzle('flood');
        } else {
          this.startPuzzle(this.puzzleEngine.nextPuzzleId());
        }
      } else if (e.key === 't' || e.key === 'T') this.toggleStorm();
      else if (e.key === 'r' || e.key === 'R') this.resetOrRetry();
      else if (e.key === 'm' || e.key === 'M') {
        const muted = this.sound.toggleMute();
        this.hud?.setMuteLabel(muted);
      } else if (e.key === 'h' || e.key === 'H') {
        this.hud?.toggleDockCollapsed();
      }
    };

    this.boundKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') this.pointerShiftHeld = false;
    };

    this.boundPointerDown = (e: PointerEvent) => {
      if (document.body.dataset.state !== 'playing') return;
      if (e.button !== 0) return;
      const targetEl = e.target as HTMLElement | null;
      if (targetEl && targetEl.closest('.tw-hud, button')) return;

      this.sound.unlock();
      const hit = this.raycastIslandFromScreen(e.clientX, e.clientY);
      if (!hit) return;

      const mult = this.beliefEco.getPowerMultiplier();
      this.pointerActive = true;
      this.pointerLastClientY = e.clientY;
      this.pointerSculptAnchor.set(hit.x, hit.z);
      this.pointerPrevLocal.set(hit.x, hit.z);
      this.pointerCurrentLocal.set(hit.x, hit.z);
      this.pointerHoverLocal = {x: hit.x, y: 0.14, z: hit.z};

      if (this.sim.activePower === 'sculpt') {
        const dir = this.pointerShiftHeld ? -1 : 1;
        const deltaH = dir * 0.016 * mult;
        this.sim.sculptAt(hit.x, hit.z, deltaH, 0.125);
        if (deltaH > 0) this.beliefEco.onTerrainRaised(hit.x, hit.z, deltaH);
        else this.beliefEco.onTerrainCarved(hit.x, hit.z, -deltaH);
        this.playSculptSoundAt(hit.x, hit.z, dir > 0);
      } else if (this.sim.activePower === 'trench') {
        const depth = 0.036 * mult;
        this.sim.digTrenchSegment(hit.x, hit.z, hit.x, hit.z, 0.072, depth);
        this.beliefEco.onTerrainCarved(hit.x, hit.z, depth);
        this.sound.playTrenchScrape();
      } else if (this.sim.activePower === 'rain') {
        this.sim.pourRainAt(hit.x, hit.z, 0.04 * mult, 0.16);
        this.beliefEco.onRainPoured(hit.x, hit.z, 0.16, 0.04 * mult);
      } else if (this.sim.activePower === 'shield') {
        const r = 0.18 * clamp(0.85 + mult * 0.15, 0.9, 1.15);
        this.sim.setShield(true, hit.x, hit.z, r);
        this.beliefEco.onShieldOrGust(hit.x, hit.z, r, 0.04 * mult);
        if (this.puzzleEngine.mode === 'puzzle') {
          this.puzzleEngine.applyGustAt(hit.x, hit.z, 0.04 * mult, r);
        }
      }
    };

    this.boundPointerMove = (e: PointerEvent) => {
      const hit = this.raycastIslandFromScreen(e.clientX, e.clientY);
      this.pointerHoverLocal = hit ? {x: hit.x, y: 0.14, z: hit.z} : null;

      if (!this.pointerActive) return;
      const dyPx = this.pointerLastClientY - e.clientY; // positive when dragging UP
      this.pointerLastClientY = e.clientY;
      const mult = this.beliefEco.getPowerMultiplier();

      if (hit) {
        this.pointerCurrentLocal.set(hit.x, hit.z);
      }

      if (this.sim.activePower === 'sculpt') {
        if (Math.abs(dyPx) > 0.5) {
          const deltaH = clamp(dyPx * 0.00095 * mult, -0.028, 0.028);
          this.sim.sculptAt(
            this.pointerSculptAnchor.x,
            this.pointerSculptAnchor.y,
            deltaH,
            0.125,
          );
          if (deltaH > 0) {
            this.beliefEco.onTerrainRaised(
              this.pointerSculptAnchor.x,
              this.pointerSculptAnchor.y,
              deltaH,
            );
          } else {
            this.beliefEco.onTerrainCarved(
              this.pointerSculptAnchor.x,
              this.pointerSculptAnchor.y,
              -deltaH,
            );
          }
          this.playSculptSoundAt(
            this.pointerSculptAnchor.x,
            this.pointerSculptAnchor.y,
            deltaH >= 0,
          );
        }
      } else if (this.sim.activePower === 'trench' && hit) {
        const depth = 0.034 * mult;
        this.sim.digTrenchSegment(
          this.pointerPrevLocal.x,
          this.pointerPrevLocal.y,
          hit.x,
          hit.z,
          0.072,
          depth,
        );
        this.beliefEco.onTerrainCarved(hit.x, hit.z, depth);
        this.pointerPrevLocal.set(hit.x, hit.z);
        this.sound.playTrenchScrape();
      } else if (this.sim.activePower === 'shield' && hit) {
        this.sim.setShield(true, hit.x, hit.z, 0.185);
      }
    };

    this.boundPointerUp = () => {
      this.pointerActive = false;
      this.sim.sculpt.active = false;
      if (!this.xrSelecting) {
        this.sim.rain.active = false;
        this.sim.setShield(false);
        this.puzzleEngine.stopGust();
      }
    };

    this.boundBlur = () => {
      this.clearActiveInputs();
    };

    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('pointerdown', this.boundPointerDown);
    window.addEventListener('pointermove', this.boundPointerMove);
    window.addEventListener('pointerup', this.boundPointerUp);
    window.addEventListener('pointercancel', this.boundPointerUp);
    window.addEventListener('blur', this.boundBlur);
  }

  private clearActiveInputs(): void {
    this.pointerActive = false;
    this.xrSelecting = false;
    this.pointerShiftHeld = false;
    this.sim.sculpt.active = false;
    this.sim.rain.active = false;
    this.sim.setShield(false);
    this.puzzleEngine.stopGust();
  }

  // --- XR Blocks Native Controller & Hand Pinch Events ---
  onSelectStart(event: xb.SelectEvent): void {
    if (this.hud && event.target && xb.objectIsDescendantOf(event.target, this.hud.spatialCard)) {
      return;
    }

    this.sound.unlock();
    const hit = this.resolveIslandHitFromSelect(event);
    if (!hit) return;

    const mult = this.beliefEco.getPowerMultiplier();
    this.xrSelecting = true;
    this.xrSculptAnchor.set(hit.x, hit.z);
    this.xrPrevTrenchLocal.set(hit.x, hit.z);
    event.source.controller.getWorldPosition(this.xrSculptOrigin);
    this.xrLastControllerY = this.xrSculptOrigin.y;

    if (this.sim.activePower === 'sculpt') {
      const dh = 0.015 * mult;
      this.sim.sculptAt(hit.x, hit.z, dh, 0.125);
      this.beliefEco.onTerrainRaised(hit.x, hit.z, dh);
      this.playSculptSoundAt(hit.x, hit.z, true);
    } else if (this.sim.activePower === 'trench') {
      const depth = 0.036 * mult;
      this.sim.digTrenchSegment(hit.x, hit.z, hit.x, hit.z, 0.072, depth);
      this.beliefEco.onTerrainCarved(hit.x, hit.z, depth);
      this.sound.playTrenchScrape();
    } else if (this.sim.activePower === 'rain') {
      this.sim.pourRainAt(hit.x, hit.z, 0.03 * mult, 0.16);
      this.beliefEco.onRainPoured(hit.x, hit.z, 0.16, 0.03 * mult);
    } else if (this.sim.activePower === 'shield') {
      this.sim.setShield(true, hit.x, hit.z, 0.185);
      this.beliefEco.onShieldOrGust(hit.x, hit.z, 0.185, 0.04 * mult);
      if (this.puzzleEngine.mode === 'puzzle') {
        this.puzzleEngine.applyGustAt(hit.x, hit.z, 0.04 * mult, 0.185);
      }
    }
  }

  onSelecting(event: xb.SelectEvent): void {
    if (!this.xrSelecting) return;

    const hit = this.resolveIslandHitFromSelect(event);
    event.source.controller.getWorldPosition(_rayOrigin);
    const dy = _rayOrigin.y - this.xrLastControllerY;
    this.xrLastControllerY = _rayOrigin.y;

    const dt = clamp(xb.getDeltaTime(), 0.004, 0.05);
    const mult = this.beliefEco.getPowerMultiplier();

    if (this.sim.activePower === 'sculpt') {
      const deltaH = Math.abs(dy) > 0.0006 ? clamp(dy * 0.78 * mult, -0.028, 0.028) : 0;
      if (deltaH !== 0) {
        this.sim.sculptAt(this.xrSculptAnchor.x, this.xrSculptAnchor.y, deltaH, 0.125);
        if (deltaH > 0) {
          this.beliefEco.onTerrainRaised(this.xrSculptAnchor.x, this.xrSculptAnchor.y, deltaH);
        } else {
          this.beliefEco.onTerrainCarved(this.xrSculptAnchor.x, this.xrSculptAnchor.y, -deltaH);
        }
        this.playSculptSoundAt(this.xrSculptAnchor.x, this.xrSculptAnchor.y, deltaH > 0);
      }
    } else if (this.sim.activePower === 'trench' && hit) {
      const depth = 0.034 * mult;
      this.sim.digTrenchSegment(
        this.xrPrevTrenchLocal.x,
        this.xrPrevTrenchLocal.y,
        hit.x,
        hit.z,
        0.072,
        depth,
      );
      this.beliefEco.onTerrainCarved(hit.x, hit.z, depth);
      this.xrPrevTrenchLocal.set(hit.x, hit.z);
      this.sound.playTrenchScrape();
    } else if (this.sim.activePower === 'rain') {
      const rx = hit ? hit.x : this.xrSculptAnchor.x;
      const rz = hit ? hit.z : this.xrSculptAnchor.y;
      this.sim.pourRainAt(rx, rz, dt * mult, 0.165);
      this.beliefEco.onRainPoured(rx, rz, 0.165, dt * mult);
    } else if (this.sim.activePower === 'shield') {
      const sx = hit ? hit.x : this.xrSculptAnchor.x;
      const sz = hit ? hit.z : this.xrSculptAnchor.y;
      this.sim.setShield(true, sx, sz, 0.185);
      this.beliefEco.onShieldOrGust(sx, sz, 0.185, dt * mult);
      if (this.puzzleEngine.mode === 'puzzle') {
        this.puzzleEngine.applyGustAt(sx, sz, dt * mult, 0.185);
      }
    }
  }

  onSelectEnd(): void {
    if (!this.xrSelecting) return;
    this.xrSelecting = false;
    this.sim.sculpt.active = false;
    if (!this.pointerActive) {
      this.sim.rain.active = false;
      this.sim.setShield(false);
      this.puzzleEngine.stopGust();
    }
  }

  private resolveIslandHitFromSelect(event: xb.SelectEvent): {x: number; z: number} | null {
    if (!this.meshes) return null;

    if (
      event.intersection &&
      (event.surface === this.meshes.terrainMesh || event.surface === this.meshes.hitProxyMesh)
    ) {
      _localHit.copy(event.intersection.point);
      this.meshes.islandFloatGroup.worldToLocal(_localHit);
      return {x: _localHit.x, z: _localHit.z};
    }

    event.source.controller.getWorldPosition(_rayOrigin);
    _rayDir.set(0, 0, -1).applyQuaternion(event.source.controller.quaternion).normalize();
    _raycaster.set(_rayOrigin, _rayDir);
    const hits = _raycaster.intersectObjects(
      [this.meshes.terrainMesh, this.meshes.hitProxyMesh],
      false,
    );
    if (hits.length === 0) return null;
    _localHit.copy(hits[0].point);
    this.meshes.islandFloatGroup.worldToLocal(_localHit);
    return {x: _localHit.x, z: _localHit.z};
  }

  private raycastIslandFromScreen(clientX: number, clientY: number): {x: number; z: number} | null {
    if (!this.meshes) return null;
    const camera = xb.core.camera;
    const canvas = xb.core.renderer?.domElement;
    if (!camera || !canvas) return null;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    _raycaster.setFromCamera(_ndc, camera);
    const hits = _raycaster.intersectObjects(
      [this.meshes.terrainMesh, this.meshes.hitProxyMesh],
      false,
    );
    if (hits.length === 0) return null;

    _localHit.copy(hits[0].point);
    this.meshes.islandFloatGroup.worldToLocal(_localHit);
    return {x: _localHit.x, z: _localHit.z};
  }

  private evaluateXrHandGestures(dt: number): void {
    this.xrGestureStatus = '';
    this.xrHandFocusLocal = null;
    const hands = xb.core.user?.hands;
    if (!hands || !this.meshes) return;

    const leftSample = this.sampleHandPose(xb.Handedness.LEFT);
    const rightSample = this.sampleHandPose(xb.Handedness.RIGHT);

    // Track nearest XR hand in island-local space so villagers turn their faces up toward your hand!
    const focusHand = rightSample ?? leftSample;
    if (focusHand) {
      _localHit.set(focusHand.position.x, focusHand.position.y, focusHand.position.z);
      this.meshes.islandFloatGroup.worldToLocal(_localHit);
      if (Math.hypot(_localHit.x, _localHit.z) <= this.sim.radius * 1.6) {
        this.xrHandFocusLocal = {x: _localHit.x, y: _localHit.y, z: _localHit.z};
      }
    }

    const mult = this.beliefEco.getPowerMultiplier();
    const safeDt = Math.max(dt, 0.008);
    const leftSpeed = this.computeHandLateralSpeed(leftSample, this.prevLeftPalmWorld, safeDt);
    const rightSpeed = this.computeHandLateralSpeed(rightSample, this.prevRightPalmWorld, safeDt);

    // 1. Two-hand Cupping -> Sanctuary Shield Dome + Gust Blow + Wolf Scatter
    const cupped = detectCuppedHands(leftSample, rightSample);
    if (cupped.active) {
      _localHit.set(cupped.center.x, cupped.center.y, cupped.center.z);
      this.meshes.islandFloatGroup.worldToLocal(_localHit);
      const radialDist = Math.hypot(_localHit.x, _localHit.z);
      if (radialDist <= this.sim.radius * 1.45 && _localHit.y > -0.05 && _localHit.y < 0.72) {
        this.sim.setShield(true, _localHit.x, _localHit.z, cupped.radius);
        this.beliefEco.onShieldOrGust(_localHit.x, _localHit.z, cupped.radius, dt * mult);
        if (this.puzzleEngine.mode === 'puzzle') {
          this.puzzleEngine.applyGustAt(_localHit.x, _localHit.z, dt * mult, cupped.radius);
          this.xrGestureStatus = 'Cupped Hands — Blowing Wind Gust & Shielding Village!';
        } else {
          this.xrGestureStatus = 'Cupped Hands — Protecting Villagers & Scattering Wolves!';
        }
        this.updatePrevPalmPositions(leftSample, rightSample);
        return;
      }
    }

    // 2. Flat-Hand Lateral Swipe -> Carve a Trench / Moat directly below hand
    const swipingRight = detectFlatSwipeHand(rightSample, rightSpeed) ? rightSample : null;
    const swipingLeft = detectFlatSwipeHand(leftSample, leftSpeed) ? leftSample : null;
    const swipeHand = swipingRight ?? swipingLeft;
    const prevSwipeWorld = swipingRight ? this.prevRightPalmWorld : this.prevLeftPalmWorld;

    if (swipeHand && prevSwipeWorld) {
      _localHit.set(swipeHand.position.x, swipeHand.position.y, swipeHand.position.z);
      this.meshes.islandFloatGroup.worldToLocal(_localHit);
      _prevLocalHit.copy(prevSwipeWorld);
      this.meshes.islandFloatGroup.worldToLocal(_prevLocalHit);

      const radialDist = Math.hypot(_localHit.x, _localHit.z);
      if (radialDist <= this.sim.radius * 1.2 && _localHit.y > -0.02 && _localHit.y < 0.45) {
        const depth = 0.032 * mult;
        this.sim.digTrenchSegment(
          _prevLocalHit.x,
          _prevLocalHit.z,
          _localHit.x,
          _localHit.z,
          0.072,
          depth,
        );
        this.beliefEco.onTerrainCarved(_localHit.x, _localHit.z, depth);
        this.sound.playTrenchScrape();
        this.xrGestureStatus = 'Flat Swipe Detected — Carving Trench!';
        this.updatePrevPalmPositions(leftSample, rightSample);
        return;
      }
    }

    // 3. Spread-Fingers Hand -> Summon Rain Cloud beneath hand
    let rainHand: HandPoseSample | null = null;
    if (this.spreadHandsActive.has('right') || detectSpreadRainHand(rightSample)) {
      rainHand = rightSample;
    } else if (this.spreadHandsActive.has('left') || detectSpreadRainHand(leftSample)) {
      rainHand = leftSample;
    }

    if (rainHand) {
      _localHit.set(rainHand.position.x, rainHand.position.y, rainHand.position.z);
      this.meshes.islandFloatGroup.worldToLocal(_localHit);
      const radialDist = Math.hypot(_localHit.x, _localHit.z);
      if (radialDist <= this.sim.radius * 1.35 && _localHit.y > 0.04 && _localHit.y < 0.75) {
        this.sim.pourRainAt(_localHit.x, _localHit.z, dt * mult, 0.165);
        this.beliefEco.onRainPoured(_localHit.x, _localHit.z, 0.165, dt * mult);
        this.xrGestureStatus = 'Spread Fingers Detected — Summoning Rain Cloud!';
      }
    }

    this.updatePrevPalmPositions(leftSample, rightSample);
  }

  private computeHandLateralSpeed(
    sample: HandPoseSample | null,
    prevWorld: THREE.Vector3 | null,
    dt: number,
  ): number {
    if (!sample || !prevWorld) return 0;
    const dx = sample.position.x - prevWorld.x;
    const dz = sample.position.z - prevWorld.z;
    return Math.hypot(dx, dz) / dt;
  }

  private updatePrevPalmPositions(
    leftSample: HandPoseSample | null,
    rightSample: HandPoseSample | null,
  ): void {
    if (leftSample) {
      this.prevLeftPalmWorld ??= new THREE.Vector3();
      this.prevLeftPalmWorld.set(leftSample.position.x, leftSample.position.y, leftSample.position.z);
    } else {
      this.prevLeftPalmWorld = null;
    }
    if (rightSample) {
      this.prevRightPalmWorld ??= new THREE.Vector3();
      this.prevRightPalmWorld.set(
        rightSample.position.x,
        rightSample.position.y,
        rightSample.position.z,
      );
    } else {
      this.prevRightPalmWorld = null;
    }
  }

  private sampleHandPose(handedness: xb.Handedness): HandPoseSample | null {
    const hands = xb.core.user?.hands;
    if (!hands) return null;
    const handIndex = handedness === xb.Handedness.LEFT ? 0 : 1;
    if (!hands.isValid(handIndex)) return null;

    const wrist = hands.getWrist(handedness);
    const idxMcp = hands.getJoint('index-finger-metacarpal', handedness);
    const midMcp = hands.getJoint('middle-finger-metacarpal', handedness);
    const pinkyMcp = hands.getJoint('pinky-finger-metacarpal', handedness);
    const idxTip = hands.getIndexTip(handedness);
    const midTip = hands.getMiddleTip(handedness);
    const ringTip = hands.getRingTip(handedness);
    const pinkyTip = hands.getPinkyTip(handedness);

    if (!wrist || !idxMcp || !midMcp || !pinkyMcp || !idxTip || !midTip || !pinkyTip) {
      return null;
    }

    wrist.getWorldPosition(_wristPos);
    idxMcp.getWorldPosition(_idxMcpPos);
    midMcp.getWorldPosition(_midMcpPos);
    pinkyMcp.getWorldPosition(_pinkyMcpPos);

    if (_wristPos.lengthSq() < 0.001 && _midMcpPos.lengthSq() < 0.001) {
      return null;
    }

    _palmPos.copy(_wristPos).lerp(_midMcpPos, 0.55);

    _vA.subVectors(_pinkyMcpPos, _idxMcpPos);
    _vB.subVectors(_midMcpPos, _wristPos);
    if (handedness === xb.Handedness.LEFT) {
      _palmNormal.crossVectors(_vB, _vA).normalize();
    } else {
      _palmNormal.crossVectors(_vA, _vB).normalize();
    }

    const handLen = Math.max(0.05, _wristPos.distanceTo(_midMcpPos) * 1.9);
    const tips = [idxTip, midTip, ringTip ?? midTip, pinkyTip];
    let distSum = 0;
    for (const tip of tips) {
      tip.getWorldPosition(_tipPos);
      distSum += _tipPos.distanceTo(_wristPos) / handLen;
    }
    const openness = clamp(distSum / tips.length, 0, 1);
    const fingerCurlAverage = clamp(1 - (openness - 0.35) / 0.65, 0, 1);

    idxTip.getWorldPosition(_vA);
    pinkyTip.getWorldPosition(_vB);
    const spreadRatio = _vA.distanceTo(_vB) / Math.max(0.04, handLen);
    const fingerSpreadAverage = clamp((spreadRatio - 0.28) / 0.52, 0, 1);

    return {
      position: {x: _palmPos.x, y: _palmPos.y, z: _palmPos.z},
      palmNormal: {x: _palmNormal.x, y: _palmNormal.y, z: _palmNormal.z},
      fingerCurlAverage,
      fingerSpreadAverage,
    };
  }

  private playSculptSoundAt(lx: number, lz: number, raising: boolean): void {
    const h = this.sim.sampleHeight(lx, lz);
    const ratio = (h - MIN_HEIGHT) / (MAX_HEIGHT - MIN_HEIGHT);
    this.sound.playSculptPulse(ratio, raising);
  }

  private collectActiveDisasterThreats(): HazardThreatPoint[] {
    const threats: HazardThreatPoint[] = [];
    if (this.puzzleEngine.mode !== 'puzzle') return threats;
    const pid = this.puzzleEngine.activePuzzleId;
    if (pid === 'boulder' && this.puzzleEngine.boulder.active && !this.puzzleEngine.boulder.fallenOff) {
      threats.push({x: this.puzzleEngine.boulder.x, z: this.puzzleEngine.boulder.z, radius: 0.16});
    } else if (pid === 'giant' && this.puzzleEngine.giant.active && !this.puzzleEngine.giant.fallenOff) {
      threats.push({x: this.puzzleEngine.giant.x, z: this.puzzleEngine.giant.z, radius: 0.18});
    } else if (pid === 'flood') {
      threats.push({x: this.puzzleEngine.floodSource.x, z: this.puzzleEngine.floodSource.z, radius: 0.15});
    } else if (pid === 'wildfire') {
      threats.push({x: 0.18, z: 0.0, radius: 0.18});
    }
    return threats;
  }

  update(): void {
    const dt = clamp(xb.getDeltaTime() || 0.016, 0.001, 0.05);
    const mult = this.beliefEco.getPowerMultiplier();

    // Continuous desktop hold effects for Rain & Cup Blow/Shield
    if (this.pointerActive) {
      if (this.sim.activePower === 'rain') {
        this.sim.pourRainAt(this.pointerCurrentLocal.x, this.pointerCurrentLocal.y, dt * mult, 0.165);
        this.beliefEco.onRainPoured(
          this.pointerCurrentLocal.x,
          this.pointerCurrentLocal.y,
          0.165,
          dt * mult,
        );
      } else if (this.sim.activePower === 'shield') {
        this.sim.setShield(true, this.pointerCurrentLocal.x, this.pointerCurrentLocal.y, 0.185);
        this.beliefEco.onShieldOrGust(
          this.pointerCurrentLocal.x,
          this.pointerCurrentLocal.y,
          0.185,
          dt * mult,
        );
        if (this.puzzleEngine.mode === 'puzzle') {
          this.puzzleEngine.applyGustAt(
            this.pointerCurrentLocal.x,
            this.pointerCurrentLocal.y,
            dt * mult,
            0.185,
          );
        }
      }
    }

    // Live XR hand-tracking gestures (cupped hands gust/shield, flat swipe trench, spread rain)
    this.evaluateXrHandGestures(dt);

    // Advance core island simulation, disaster puzzle engine, and belief economy!
    this.sim.step(dt);
    this.puzzleEngine.step(dt);
    this.beliefEco.step(dt, this.collectActiveDisasterThreats());

    // Audio triggers for belief economy & puzzle events
    if (this.beliefEco.answeredFlashCount !== this.lastAnsweredCount) {
      this.lastAnsweredCount = this.beliefEco.answeredFlashCount;
      this.sound.playPrayerChime();
    }
    if (this.beliefEco.ignoredFlashCount !== this.lastIgnoredCount) {
      this.lastIgnoredCount = this.beliefEco.ignoredFlashCount;
      this.sound.playDoubtBell();
    }
    if (this.beliefEco.shrineSpawnFlashCount !== this.lastShrineCount) {
      this.lastShrineCount = this.beliefEco.shrineSpawnFlashCount;
      this.sound.playShrineOmen();
    }
    if (this.beliefEco.wolfSpawnFlashCount !== this.lastWolfCount) {
      this.lastWolfCount = this.beliefEco.wolfSpawnFlashCount;
      this.sound.playWolfGrowl();
    }

    if (this.puzzleEngine.impactFlashCount !== this.lastImpactFlashCount) {
      this.lastImpactFlashCount = this.puzzleEngine.impactFlashCount;
      this.sound.playImpactCrash();
    }
    if (this.puzzleEngine.outcome !== this.lastPuzzleOutcome) {
      this.lastPuzzleOutcome = this.puzzleEngine.outcome;
      if (this.puzzleEngine.outcome === 'victory') {
        this.sound.playVictoryFanfare();
        this.syncHudNow();
      } else if (this.puzzleEngine.outcome === 'defeat') {
        this.sound.playDefeatSting();
        this.syncHudNow();
      }
    }

    // Update 3D island meshes (with expressive villager faces + hand look-at), disaster meshes & belief meshes
    const isPuzzle = this.puzzleEngine.mode === 'puzzle';
    const handFocus = this.xrHandFocusLocal ?? this.pointerHoverLocal;
    this.meshes?.update(dt, {
      isPuzzleMode: isPuzzle,
      scorchGrid:
        isPuzzle && this.puzzleEngine.activePuzzleId === 'wildfire'
          ? this.puzzleEngine.scorchGrid
          : undefined,
      cottageHealth: isPuzzle ? this.puzzleEngine.cottageHealth : undefined,
      villagerExpressions: this.beliefEco.villagerExpressions,
      handFocus,
    });
    this.disasterMeshes?.update(dt);
    this.beliefMeshes?.update(dt);
    this.updateAtmosphereLighting();

    // Update procedural audio loops & lightning strikes
    const rainAudioLevel = Math.max(this.sim.rain.intensity, this.sim.stormIntensity * 0.85);
    this.sound.updateAmbient(
      rainAudioLevel,
      this.sim.shield.strength,
      this.puzzleEngine.gust.strength,
    );

    const latestBolt = this.sim.lightningEvents[this.sim.lightningEvents.length - 1];
    if (latestBolt && latestBolt.id !== this.lastPlayedLightningId) {
      this.lastPlayedLightningId = latestBolt.id;
      this.sound.playLightningStrike(latestBolt.deflected);
    }

    // Throttle HUD DOM & Spatial UI updates to ~10 Hz
    const now = performance.now();
    if (now - this.lastHudSyncAt >= 100) {
      this.lastHudSyncAt = now;
      this.syncHudNow();
    }
  }

  private updateAtmosphereLighting(): void {
    const s = this.sim.stormIntensity;
    if (this.sunLight) {
      this.sunLight.color.copy(_sunColorClear).lerp(_sunColorStorm, s);
      this.sunLight.intensity = THREE.MathUtils.lerp(1.25, 0.38, s);
    }
    if (this.hemiLight) {
      this.hemiLight.color.copy(_hemiSkyClear).lerp(_hemiSkyStorm, s);
      this.hemiLight.groundColor.copy(_hemiGroundClear).lerp(_hemiGroundStorm, s);
      this.hemiLight.intensity = THREE.MathUtils.lerp(0.62, 0.35, s);
    }
    if (this.rimLight) {
      this.rimLight.intensity = THREE.MathUtils.lerp(0.38, 0.85, s);
    }
  }

  dispose(): void {
    if (this.boundKeyDown) window.removeEventListener('keydown', this.boundKeyDown);
    if (this.boundKeyUp) window.removeEventListener('keyup', this.boundKeyUp);
    if (this.boundPointerDown) window.removeEventListener('pointerdown', this.boundPointerDown);
    if (this.boundPointerMove) window.removeEventListener('pointermove', this.boundPointerMove);
    if (this.boundPointerUp) {
      window.removeEventListener('pointerup', this.boundPointerUp);
      window.removeEventListener('pointercancel', this.boundPointerUp);
    }
    if (this.boundBlur) window.removeEventListener('blur', this.boundBlur);

    const gestures = xb.core.gestureRecognition;
    if (gestures && this.boundGestureStart && this.boundGestureEnd) {
      gestures.removeEventListener('gesturestart', this.boundGestureStart as never);
      gestures.removeEventListener('gestureend', this.boundGestureEnd as never);
    }

    this.beliefMeshes?.dispose();
    this.disasterMeshes?.dispose();
    this.meshes?.dispose();
    this.hud?.dispose();
    this.sound.dispose();
    this.envTexture?.dispose();
  }
}
