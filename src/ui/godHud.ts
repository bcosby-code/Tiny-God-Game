/**
 * Spatial & Desktop HUD (`src/ui/godHud.ts`)
 * ------------------------------------------
 * Builds and updates two synchronized interfaces:
 * 1. The floating XR world-space `xb.UICard` beside the island for headset play.
 * 2. The 2D desktop HUD overlay: scenario/puzzle switcher, 20-second disaster
 *    timer, Belief/Doubt & active prayer bar, collapsible power dock (`1`–`4`),
 *    and end-of-puzzle outcome modal.
 */
import * as xb from 'xrblocks';
import type {GodPower, IslandStats, WeatherPhase} from '../sim/islandSimulation';
import {PUZZLE_DEFINITIONS, type PuzzleId, type PuzzleSnapshot} from '../sim/disasterPuzzles';
import type {BeliefSnapshot} from '../sim/beliefEconomy';

export interface GodHudCallbacks {
  onSelectPower: (power: GodPower) => void;
  onToggleStorm: () => void;
  onReset: () => void;
  onToggleMute: () => boolean;
  onSelectSandbox: () => void;
  onStartPuzzle: (id: PuzzleId) => void;
  onNextPuzzle: () => void;
}

function formatWeatherLabel(phase: WeatherPhase): string {
  switch (phase) {
    case 'sunny':
      return 'Clear Skies';
    case 'gathering':
      return 'Storm Gathering';
    case 'storm':
      return 'Tempest Active';
    case 'clearing':
      return 'Skies Clearing';
  }
}

/**
 * Manages both:
 * 1. The XR world-space Spatial UI card (`xb.UICard`) beside the floating island.
 * 2. The minimal collapsible desktop HUD dock + Disaster Puzzle selector, 20s timer, and outcome card.
 */
export class GodHud {
  readonly spatialCard: xb.UICard;

  private readonly callbacks: GodHudCallbacks;

  // Spatial UI live text & buttons
  private readonly xrStatusText: xb.UIText;
  private readonly xrStatsText: xb.UIText;
  private readonly xrGuidanceText: xb.UIText;
  private readonly xrSculptBtn: xb.UIButton;
  private readonly xrTrenchBtn: xb.UIButton;
  private readonly xrRainBtn: xb.UIButton;
  private readonly xrShieldBtn: xb.UIButton;
  private readonly xrModeBtn: xb.UIButton;
  private readonly xrActionBtn: xb.UIButton;

  // Desktop 2D DOM overlay elements
  private readonly domRoot: HTMLDivElement;
  private readonly domSandboxStats: HTMLDivElement;
  private readonly domPuzzleStatus: HTMLDivElement;
  private readonly domVillagers: HTMLSpanElement;
  private readonly domLush: HTMLSpanElement;
  private readonly domHarmony: HTMLSpanElement;
  private readonly domWeather: HTMLSpanElement;

  private readonly domThreatLabel: HTMLSpanElement;
  private readonly domTimerValue: HTMLSpanElement;
  private readonly domTimerFill: HTMLDivElement;
  private readonly domCottagePips: HTMLDivElement;
  private readonly domCottageCount: HTMLSpanElement;

  // Belief Economy live strip elements
  private readonly domBeliefValue: HTMLSpanElement;
  private readonly domBeliefFill: HTMLDivElement;
  private readonly domPowerBoost: HTMLSpanElement;
  private readonly domDoubtValue: HTMLSpanElement;
  private readonly domPrayerCallout: HTMLSpanElement;

  private readonly domSandboxBtn: HTMLButtonElement;
  private readonly domPuzzleBtns = new Map<PuzzleId, HTMLButtonElement>();

  private readonly domSculptBtn: HTMLButtonElement;
  private readonly domTrenchBtn: HTMLButtonElement;
  private readonly domRainBtn: HTMLButtonElement;
  private readonly domShieldBtn: HTMLButtonElement;
  private readonly domDivider: HTMLSpanElement;
  private readonly domStormBtn: HTMLButtonElement;
  private readonly domMuteBtn: HTMLButtonElement;
  private readonly domResetBtn: HTMLButtonElement;
  private readonly domDockWrapper: HTMLDivElement;
  private readonly domCollapseBtn: HTMLButtonElement;
  private readonly domHint: HTMLDivElement;

  // Victory / Defeat focused outcome card
  private readonly domOutcomeBackdrop: HTMLDivElement;
  private readonly domOutcomeTitle: HTMLHeadingElement;
  private readonly domOutcomeStars: HTMLDivElement;
  private readonly domOutcomeSummary: HTMLParagraphElement;
  private readonly domOutcomeNextBtn: HTMLButtonElement;

  private dockCollapsed = false;
  private currentMode: 'sandbox' | 'puzzle' = 'sandbox';

  constructor(callbacks: GodHudCallbacks) {
    this.callbacks = callbacks;

    // --- 1. Build XR World-Space UICard ---
    this.xrStatusText = new xb.UIText({
      text: 'Clear Skies',
      style: {fontSize: 16, fontWeight: 'bold', color: '#f6dc9c', textAlign: 'center'},
    });
    this.xrStatsText = new xb.UIText({
      text: '9 Villagers  |  46% Lush  |  24 Harmony',
      style: {fontSize: 15, color: '#dce6ea', textAlign: 'center'},
    });
    this.xrGuidanceText = new xb.UIText({
      text: 'Pinch-pull ridges, flat-swipe trenches, spread fingers for rain, or cup hands to blow & shield.',
      style: {fontSize: 13, lineHeight: 1.32, color: '#b4c2c7', textAlign: 'center'},
    });

    const btnBaseStyle = {
      flexGrow: 1,
      backgroundColor: '#223340',
      color: '#f3f1e9',
      borderRadius: 12,
      ':hover': {backgroundColor: '#2f4759'},
    };

    this.xrSculptBtn = new xb.UIButton({
      label: 'Ridge',
      icon: 'landscape',
      style: {...btnBaseStyle},
      onClick: () => this.callbacks.onSelectPower('sculpt'),
    });
    this.xrTrenchBtn = new xb.UIButton({
      label: 'Trench',
      icon: 'gesture',
      style: {...btnBaseStyle},
      onClick: () => this.callbacks.onSelectPower('trench'),
    });
    this.xrRainBtn = new xb.UIButton({
      label: 'Rain',
      icon: 'water_drop',
      style: {...btnBaseStyle},
      onClick: () => this.callbacks.onSelectPower('rain'),
    });
    this.xrShieldBtn = new xb.UIButton({
      label: 'Blow/Shield',
      icon: 'air',
      style: {...btnBaseStyle},
      onClick: () => this.callbacks.onSelectPower('shield'),
    });
    this.xrModeBtn = new xb.UIButton({
      label: 'Puzzles',
      icon: 'bolt',
      style: {
        ...btnBaseStyle,
        backgroundColor: '#5c3c22',
        ':hover': {backgroundColor: '#754d2c'},
      },
      onClick: () => {
        if (this.currentMode === 'sandbox') {
          this.callbacks.onStartPuzzle('flood');
        } else {
          this.callbacks.onNextPuzzle();
        }
      },
    });
    this.xrActionBtn = new xb.UIButton({
      label: 'Storm',
      icon: 'thunderstorm',
      style: {
        ...btnBaseStyle,
        backgroundColor: '#3b2d5c',
        ':hover': {backgroundColor: '#4e3b7a'},
      },
      onClick: () => {
        if (this.currentMode === 'puzzle') {
          this.callbacks.onReset();
        } else {
          this.callbacks.onToggleStorm();
        }
      },
    });

    this.spatialCard = new xb.UICard({
      size: {width: 0.52, height: 'auto'},
      manipulation: true,
      edge: true,
      style: {
        flexDirection: 'column',
        gap: 10,
        padding: 16,
        backgroundColor: 'rgba(13, 22, 28, 0.92)',
        borderRadius: 20,
      },
      children: [
        new xb.UIText({
          text: 'TINY WORLD',
          style: {fontSize: 21, fontWeight: 'bold', color: '#f6dc9c', textAlign: 'center'},
        }),
        this.xrStatusText,
        this.xrStatsText,
        new xb.UIPanel({
          style: {width: '100%', flexDirection: 'row', gap: 8},
          children: [this.xrSculptBtn, this.xrTrenchBtn],
        }),
        new xb.UIPanel({
          style: {width: '100%', flexDirection: 'row', gap: 8},
          children: [this.xrRainBtn, this.xrShieldBtn],
        }),
        new xb.UIPanel({
          style: {width: '100%', flexDirection: 'row', gap: 8},
          children: [this.xrModeBtn, this.xrActionBtn],
        }),
        this.xrGuidanceText,
        new xb.UIExitButton(),
      ],
    });
    this.spatialCard.name = 'Tiny World Controls';
    this.spatialCard.position.set(-0.78, 1.38, -1.12);
    this.spatialCard.rotation.y = 0.44;

    // --- 2. Build Desktop Collapsible HUD Overlay ---
    this.domRoot = document.createElement('div');
    this.domRoot.className = 'tw-hud';
    this.domRoot.setAttribute('role', 'region');
    this.domRoot.setAttribute('aria-label', 'Tiny World Controls');

    // Top bar
    const topBar = document.createElement('div');
    topBar.className = 'tw-top-bar';

    const leftCluster = document.createElement('div');
    leftCluster.className = 'tw-left-cluster';

    const badge = document.createElement('div');
    badge.className = 'tw-badge';

    const title = document.createElement('div');
    title.className = 'tw-badge-title';
    title.textContent = 'TINY WORLD';

    // Sandbox stats group
    this.domSandboxStats = document.createElement('div');
    this.domSandboxStats.className = 'tw-stats';

    const vStat = this.makeStat('Villagers', '9');
    const lStat = this.makeStat('Lush', '46%');
    const hStat = this.makeStat('Harmony', '24');
    this.domVillagers = vStat.valueEl;
    this.domLush = lStat.valueEl;
    this.domHarmony = hStat.valueEl;

    this.domWeather = document.createElement('span');
    this.domWeather.className = 'tw-weather-tag';
    this.domWeather.textContent = 'Clear Skies';

    this.domSandboxStats.append(vStat.wrap, lStat.wrap, hStat.wrap, this.domWeather);

    // Disaster puzzle live status group (shown in puzzle mode)
    this.domPuzzleStatus = document.createElement('div');
    this.domPuzzleStatus.className = 'tw-puzzle-status';
    this.domPuzzleStatus.style.display = 'none';

    this.domThreatLabel = document.createElement('span');
    this.domThreatLabel.className = 'tw-threat-badge';
    this.domThreatLabel.textContent = 'FLASH FLOOD';

    const timerBlock = document.createElement('div');
    timerBlock.className = 'tw-timer-block';

    this.domTimerValue = document.createElement('span');
    this.domTimerValue.className = 'tw-timer-value';
    this.domTimerValue.textContent = '20.0s';

    const timerTrack = document.createElement('div');
    timerTrack.className = 'tw-timer-track';
    this.domTimerFill = document.createElement('div');
    this.domTimerFill.className = 'tw-timer-fill';
    timerTrack.appendChild(this.domTimerFill);
    timerBlock.append(this.domTimerValue, timerTrack);

    const villageBlock = document.createElement('div');
    villageBlock.className = 'tw-village-block';
    this.domCottagePips = document.createElement('div');
    this.domCottagePips.className = 'tw-cottage-pips';
    this.domCottageCount = document.createElement('span');
    this.domCottageCount.className = 'tw-cottage-count';
    this.domCottageCount.textContent = '3/3 Safe';
    villageBlock.append(this.domCottagePips, this.domCottageCount);

    this.domPuzzleStatus.append(this.domThreatLabel, timerBlock, villageBlock);

    badge.append(title, this.domSandboxStats, this.domPuzzleStatus);

    // Quick Scenario Bar: Sandbox | 1 Flood | 2 Wildfire | 3 Boulder | 4 Giant
    const scenarioBar = document.createElement('div');
    scenarioBar.className = 'tw-scenario-bar';
    scenarioBar.setAttribute('role', 'tablist');
    scenarioBar.setAttribute('aria-label', 'Game Mode and Disaster Puzzles');

    this.domSandboxBtn = document.createElement('button');
    this.domSandboxBtn.type = 'button';
    this.domSandboxBtn.className = 'tw-scenario-btn';
    this.domSandboxBtn.textContent = 'Sandbox';
    this.domSandboxBtn.setAttribute('aria-selected', 'true');
    this.domSandboxBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onSelectSandbox();
    });
    scenarioBar.appendChild(this.domSandboxBtn);

    const sep = document.createElement('span');
    sep.className = 'tw-scenario-sep';
    sep.textContent = '20s Puzzles:';
    scenarioBar.appendChild(sep);

    for (const def of PUZZLE_DEFINITIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tw-scenario-btn puzzle-${def.id}`;
      btn.textContent = def.threatLabel;
      btn.dataset.puzzleId = def.id;
      btn.setAttribute('aria-selected', 'false');
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.callbacks.onStartPuzzle(def.id);
      });
      this.domPuzzleBtns.set(def.id, btn);
      scenarioBar.appendChild(btn);
    }

    // Compact Belief Economy & Active Prayer Bar
    const beliefBar = document.createElement('div');
    beliefBar.className = 'tw-belief-bar';

    const beliefGroup = document.createElement('div');
    beliefGroup.className = 'tw-belief-metric';
    const beliefLbl = document.createElement('span');
    beliefLbl.className = 'tw-belief-label';
    beliefLbl.textContent = 'Belief';
    this.domBeliefValue = document.createElement('span');
    this.domBeliefValue.className = 'tw-belief-val';
    this.domBeliefValue.textContent = '45';
    const beliefTrack = document.createElement('div');
    beliefTrack.className = 'tw-belief-track';
    this.domBeliefFill = document.createElement('div');
    this.domBeliefFill.className = 'tw-belief-fill';
    beliefTrack.appendChild(this.domBeliefFill);
    this.domPowerBoost = document.createElement('span');
    this.domPowerBoost.className = 'tw-power-boost';
    this.domPowerBoost.textContent = '1.1x';
    beliefGroup.append(beliefLbl, this.domBeliefValue, beliefTrack, this.domPowerBoost);

    this.domDoubtValue = document.createElement('span');
    this.domDoubtValue.className = 'tw-doubt-tag';
    this.domDoubtValue.textContent = 'Doubt 0%';

    this.domPrayerCallout = document.createElement('span');
    this.domPrayerCallout.className = 'tw-prayer-callout';
    this.domPrayerCallout.textContent = 'Listening to villagers…';

    beliefBar.append(beliefGroup, this.domDoubtValue, this.domPrayerCallout);

    leftCluster.append(badge, scenarioBar, beliefBar);

    const utilityGroup = document.createElement('div');
    utilityGroup.className = 'tw-utility-group';

    this.domMuteBtn = document.createElement('button');
    this.domMuteBtn.type = 'button';
    this.domMuteBtn.className = 'tw-icon-btn';
    this.domMuteBtn.setAttribute('aria-label', 'Toggle audio mute');
    this.domMuteBtn.textContent = 'Sound On [M]';
    this.domMuteBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      const muted = this.callbacks.onToggleMute();
      this.domMuteBtn.textContent = muted ? 'Muted [M]' : 'Sound On [M]';
    });

    this.domResetBtn = document.createElement('button');
    this.domResetBtn.type = 'button';
    this.domResetBtn.className = 'tw-icon-btn';
    this.domResetBtn.setAttribute('aria-label', 'Reset island or retry puzzle');
    this.domResetBtn.textContent = 'Reset [R]';
    this.domResetBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onReset();
    });

    utilityGroup.append(this.domMuteBtn, this.domResetBtn);
    topBar.append(leftCluster, utilityGroup);

    // Collapsible bottom dock (4 physical hand-sculpting powers)
    this.domDockWrapper = document.createElement('div');
    this.domDockWrapper.className = 'tw-dock-wrapper';

    this.domCollapseBtn = document.createElement('button');
    this.domCollapseBtn.type = 'button';
    this.domCollapseBtn.className = 'tw-collapse-btn';
    this.domCollapseBtn.setAttribute('aria-label', 'Toggle control dock visibility');
    this.domCollapseBtn.textContent = 'Hide Controls [H]';
    this.domCollapseBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleDockCollapsed();
    });

    const dock = document.createElement('div');
    dock.className = 'tw-dock';

    this.domSculptBtn = this.makePowerBtn('Raise Ridge', '1', 'sculpt', () =>
      this.callbacks.onSelectPower('sculpt'),
    );
    this.domTrenchBtn = this.makePowerBtn('Swipe Trench', '2', 'trench', () =>
      this.callbacks.onSelectPower('trench'),
    );
    this.domRainBtn = this.makePowerBtn('Spread Rain', '3', 'rain', () =>
      this.callbacks.onSelectPower('rain'),
    );
    this.domShieldBtn = this.makePowerBtn('Cup Blow / Shield', '4', 'shield', () =>
      this.callbacks.onSelectPower('shield'),
    );

    this.domDivider = document.createElement('span');
    this.domDivider.className = 'tw-divider';

    this.domStormBtn = document.createElement('button');
    this.domStormBtn.type = 'button';
    this.domStormBtn.className = 'tw-power-btn storm-trigger';
    this.domStormBtn.setAttribute('aria-label', 'Summon or clear island storm');
    this.domStormBtn.innerHTML = `<span class="tw-key">T</span> Summon Storm`;
    this.domStormBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onToggleStorm();
    });

    dock.append(
      this.domSculptBtn,
      this.domTrenchBtn,
      this.domRainBtn,
      this.domShieldBtn,
      this.domDivider,
      this.domStormBtn,
    );

    this.domHint = document.createElement('div');
    this.domHint.className = 'tw-hint';
    this.domHint.textContent =
      'Pinch-pull ridges [1] · Flat-swipe trenches [2] · Spread fingers for rain [3] · Cup hands to blow flames or shield [4]';

    this.domDockWrapper.append(this.domCollapseBtn, dock, this.domHint);

    // Focused Victory / Defeat outcome modal card
    this.domOutcomeBackdrop = document.createElement('div');
    this.domOutcomeBackdrop.className = 'tw-outcome-wrap';
    this.domOutcomeBackdrop.style.display = 'none';

    const card = document.createElement('div');
    card.className = 'tw-outcome-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'false');

    this.domOutcomeTitle = document.createElement('h2');
    this.domOutcomeTitle.className = 'tw-outcome-title';
    this.domOutcomeTitle.textContent = 'VILLAGE SAVED!';

    this.domOutcomeStars = document.createElement('div');
    this.domOutcomeStars.className = 'tw-outcome-stars';

    this.domOutcomeSummary = document.createElement('p');
    this.domOutcomeSummary.className = 'tw-outcome-summary';

    const actions = document.createElement('div');
    actions.className = 'tw-outcome-actions';

    this.domOutcomeNextBtn = document.createElement('button');
    this.domOutcomeNextBtn.type = 'button';
    this.domOutcomeNextBtn.className = 'tw-cta-primary';
    this.domOutcomeNextBtn.textContent = 'Next Disaster';
    this.domOutcomeNextBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onNextPuzzle();
    });

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'tw-cta-secondary';
    retryBtn.textContent = 'Replay';
    retryBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onReset();
    });

    const sandboxBtn = document.createElement('button');
    sandboxBtn.type = 'button';
    sandboxBtn.className = 'tw-cta-ghost';
    sandboxBtn.textContent = 'Sandbox';
    sandboxBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onSelectSandbox();
    });

    actions.append(this.domOutcomeNextBtn, retryBtn, sandboxBtn);
    card.append(this.domOutcomeTitle, this.domOutcomeStars, this.domOutcomeSummary, actions);
    this.domOutcomeBackdrop.appendChild(card);

    this.domRoot.append(topBar, this.domOutcomeBackdrop, this.domDockWrapper);
    document.body.appendChild(this.domRoot);
  }

  private makeStat(label: string, initial: string): {wrap: HTMLDivElement; valueEl: HTMLSpanElement} {
    const wrap = document.createElement('div');
    wrap.className = 'tw-stat';
    const lbl = document.createElement('span');
    lbl.className = 'tw-stat-label';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = 'tw-stat-value';
    val.textContent = initial;
    wrap.append(lbl, val);
    return {wrap, valueEl: val};
  }

  private makePowerBtn(
    label: string,
    key: string,
    extraClass: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tw-power-btn ${extraClass}`;
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = `<span class="tw-key">${key}</span> ${label}`;
    btn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      onClick();
    });
    return btn;
  }

  toggleDockCollapsed(): void {
    this.dockCollapsed = !this.dockCollapsed;
    this.domDockWrapper.classList.toggle('collapsed', this.dockCollapsed);
    this.domCollapseBtn.textContent = this.dockCollapsed ? 'Show Controls [H]' : 'Hide Controls [H]';
  }

  setMuteLabel(muted: boolean): void {
    this.domMuteBtn.textContent = muted ? 'Muted [M]' : 'Sound On [M]';
  }

  update(
    stats: IslandStats,
    puzzle: PuzzleSnapshot,
    belief: BeliefSnapshot,
    xrGestureNote?: string,
  ): void {
    const isPuzzle = puzzle.mode === 'puzzle' && puzzle.puzzleDef !== null;
    this.currentMode = puzzle.mode;

    const weatherLabel = formatWeatherLabel(stats.weatherPhase);
    const isStorm = stats.weatherPhase === 'storm' || stats.weatherPhase === 'gathering';

    // Mode tabs active highlight
    this.domSandboxBtn.setAttribute('aria-selected', String(!isPuzzle));
    for (const [id, btn] of this.domPuzzleBtns) {
      btn.setAttribute('aria-selected', String(isPuzzle && puzzle.puzzleId === id));
    }

    // Swap top status strip cleanly between Sandbox and Puzzle mode
    this.domSandboxStats.style.display = isPuzzle ? 'none' : 'flex';
    this.domPuzzleStatus.style.display = isPuzzle ? 'flex' : 'none';
    this.domResetBtn.textContent = isPuzzle ? 'Retry [R]' : 'Reset [R]';
    this.domDivider.style.display = isPuzzle ? 'none' : 'inline-block';
    this.domStormBtn.style.display = isPuzzle ? 'none' : 'inline-flex';

    // Update Sandbox stats
    this.domVillagers.textContent = String(stats.villagerCount);
    this.domLush.textContent = `${stats.lushPercent}%`;
    this.domHarmony.textContent = String(stats.harmonyScore);
    this.domWeather.textContent = weatherLabel;
    this.domWeather.classList.toggle('storm', isStorm);

    // Update Belief Economy bar (always active in both Sandbox & Puzzles!)
    this.domBeliefValue.textContent = String(belief.belief);
    this.domBeliefFill.style.width = `${Math.max(0, Math.min(100, belief.belief))}%`;
    this.domPowerBoost.textContent = `${belief.powerMultiplier.toFixed(1)}x`;
    this.domPowerBoost.classList.toggle('penalized', belief.rivalShrineActive);

    this.domDoubtValue.textContent = belief.rivalShrineActive
      ? 'RIVAL SHRINE!'
      : `Doubt ${belief.doubt}%`;
    this.domDoubtValue.classList.toggle('warning', belief.doubt >= 35 || belief.rivalShrineActive);
    this.domDoubtValue.classList.toggle('shrine', belief.rivalShrineActive);

    const leadPrayer = belief.activePrayers[0];
    if (belief.rivalShrineActive) {
      this.domPrayerCallout.textContent =
        leadPrayer
          ? `Shrine drains Belief! Answer "${leadPrayer.label}" or swipe trench [2] under it`
          : 'Rival Shrine drains Belief! Swipe a trench [2] under it or answer prayers';
      this.domPrayerCallout.className = 'tw-prayer-callout shrine';
    } else if (leadPrayer) {
      const keyTag =
        leadPrayer.kind === 'bridge' ? '[1]' : leadPrayer.kind === 'rain' ? '[3]' : '[4]';
      this.domPrayerCallout.textContent = `Prayer: "${leadPrayer.label}" ${keyTag} (${Math.ceil(leadPrayer.patience)}s)`;
      this.domPrayerCallout.className = `tw-prayer-callout active kind-${leadPrayer.kind}`;
    } else if (belief.lastEventMessage) {
      this.domPrayerCallout.textContent = belief.lastEventMessage;
      this.domPrayerCallout.className = 'tw-prayer-callout';
    } else {
      this.domPrayerCallout.textContent = `${belief.prayersAnswered} Prayers Answered · Faithful Village`;
      this.domPrayerCallout.className = 'tw-prayer-callout';
    }

    // Update Puzzle status strip + outcome modal
    if (isPuzzle && puzzle.puzzleDef) {
      const def = puzzle.puzzleDef;
      const urgent = puzzle.timeRemaining <= 5 && puzzle.outcome === 'playing';
      const telegraphing = puzzle.telegraphRemaining > 0 && puzzle.outcome === 'playing';
      this.domThreatLabel.textContent = telegraphing
        ? `INCOMING: ${def.threatLabel.toUpperCase()}`
        : def.threatLabel.toUpperCase();
      this.domThreatLabel.classList.toggle('urgent', urgent || telegraphing);

      this.domTimerValue.textContent = `${puzzle.timeRemaining.toFixed(1)}s`;
      this.domTimerValue.classList.toggle('urgent', urgent);
      const pct = Math.max(0, Math.min(100, (puzzle.timeRemaining / puzzle.durationSec) * 100));
      this.domTimerFill.style.width = `${pct}%`;
      this.domTimerFill.classList.toggle('urgent', urgent);

      this.domCottageCount.textContent = `${puzzle.cottagesSaved}/${puzzle.cottagesTotal} Safe`;
      // Sync cottage health pips cleanly
      if (this.domCottagePips.childElementCount !== puzzle.cottageHealth.length) {
        this.domCottagePips.innerHTML = '';
        for (let i = 0; i < puzzle.cottageHealth.length; i++) {
          const pip = document.createElement('span');
          pip.className = 'tw-cottage-pip';
          this.domCottagePips.appendChild(pip);
        }
      }
      puzzle.cottageHealth.forEach((hp, i) => {
        const pip = this.domCottagePips.children[i] as HTMLElement | undefined;
        if (!pip) return;
        pip.classList.toggle('damaged', hp > 0 && hp < 95);
        pip.classList.toggle('destroyed', hp <= 0);
      });

      // Outcome modal card
      const showOutcome = puzzle.outcome === 'victory' || puzzle.outcome === 'defeat';
      this.domOutcomeBackdrop.style.display = showOutcome ? 'flex' : 'none';
      if (showOutcome) {
        const isWin = puzzle.outcome === 'victory';
        this.domOutcomeTitle.textContent = isWin ? 'VILLAGE SAVED!' : 'VILLAGE OVERWHELMED';
        this.domOutcomeTitle.classList.toggle('defeat', !isWin);
        this.domOutcomeStars.textContent = isWin
          ? '★'.repeat(puzzle.stars) + '☆'.repeat(3 - puzzle.stars)
          : '✕';
        this.domOutcomeStars.classList.toggle('defeat', !isWin);
        this.domOutcomeSummary.textContent = `${puzzle.summaryText} (Belief ${belief.belief} · ${belief.prayersAnswered} prayers answered)`;
        this.domOutcomeNextBtn.textContent = isWin ? 'Next Disaster' : 'Try Next Puzzle';
      }
    } else {
      this.domOutcomeBackdrop.style.display = 'none';
    }

    // Power button active states
    this.domSculptBtn.setAttribute('aria-pressed', String(stats.activePower === 'sculpt'));
    this.domTrenchBtn.setAttribute('aria-pressed', String(stats.activePower === 'trench'));
    this.domRainBtn.setAttribute('aria-pressed', String(stats.activePower === 'rain'));
    this.domShieldBtn.setAttribute('aria-pressed', String(stats.activePower === 'shield'));
    this.domStormBtn.innerHTML = isStorm
      ? `<span class="tw-key">T</span> Clear Storm`
      : `<span class="tw-key">T</span> Summon Storm`;

    // Contextual hint
    if (xrGestureNote) {
      this.domHint.textContent = xrGestureNote;
    } else if (isPuzzle && puzzle.puzzleDef) {
      this.domHint.textContent = puzzle.puzzleDef.tip;
    } else if (leadPrayer) {
      this.domHint.textContent = `Villager Prayer: "${leadPrayer.label}" — ${leadPrayer.gestureHint}`;
    } else if (isStorm) {
      this.domHint.textContent =
        stats.shieldedCount > 0
          ? `Sanctuary Shield protecting ${stats.shieldedCount} villagers! Hold steady as lightning strikes.`
          : 'A tempest is rolling in! Cup your hands (or select Cup Blow / Shield [4]) over the village!';
    } else if (stats.activePower === 'sculpt') {
      this.domHint.textContent =
        'Raise Ridge [1]: Drag upward on the island to raise mountains & bridges, or Shift-drag to lower.';
    } else if (stats.activePower === 'trench') {
      this.domHint.textContent =
        'Swipe Trench [2]: Sweep across the island (or flat-hand swipe in XR) to carve moats, canals & sink Rival Shrines.';
    } else if (stats.activePower === 'rain') {
      this.domHint.textContent =
        'Spread Rain [3]: Hold over the island (or spread fingers palm-down in XR) to water crops & douse fires.';
    } else {
      this.domHint.textContent =
        'Cup Blow / Shield [4]: Hold over huts (or cup hands in XR) to scatter wolves, blow out flames, or shield villagers.';
    }

    // --- Update XR Spatial UICard ---
    if (isPuzzle && puzzle.puzzleDef) {
      this.xrStatusText.text = `${puzzle.puzzleDef.threatLabel.toUpperCase()}  ·  ${puzzle.timeRemaining.toFixed(1)}s`;
      this.xrStatusText.style.color = puzzle.timeRemaining <= 5 ? '#ff8b7b' : '#ffd384';
      this.xrStatsText.text =
        puzzle.outcome === 'victory'
          ? `SAVED! ${'★'.repeat(puzzle.stars)} · Belief ${belief.belief}`
          : puzzle.outcome === 'defeat'
            ? 'VILLAGE LOST — Tap Retry or Next'
            : `${puzzle.cottagesSaved}/${puzzle.cottagesTotal} Safe  |  Belief ${belief.belief} (${belief.powerMultiplier.toFixed(1)}x)`;
      this.xrModeBtn.label = 'Next Puzzle';
      this.xrActionBtn.label = 'Retry 20s';
    } else {
      this.xrStatusText.text = belief.rivalShrineActive
        ? `RIVAL SHRINE · Doubt ${belief.doubt}%`
        : leadPrayer
          ? `PRAYER: ${leadPrayer.label.toUpperCase()}`
          : isStorm
            ? `${weatherLabel} · ${stats.shieldedCount} Shielded`
            : weatherLabel;
      this.xrStatusText.style.color = belief.rivalShrineActive
        ? '#d99bff'
        : isStorm
          ? '#ffd384'
          : '#f6dc9c';
      this.xrStatsText.text = `Belief ${belief.belief} (${belief.powerMultiplier.toFixed(1)}x)  |  Doubt ${belief.doubt}%`;
      this.xrModeBtn.label = '20s Puzzles';
      this.xrActionBtn.label = isStorm ? 'Clear Storm' : 'Storm';
    }

    this.xrSculptBtn.style.backgroundColor = stats.activePower === 'sculpt' ? '#c99d4e' : '#223340';
    this.xrSculptBtn.style.color = stats.activePower === 'sculpt' ? '#11181d' : '#f3f1e9';
    this.xrTrenchBtn.style.backgroundColor = stats.activePower === 'trench' ? '#46a8a0' : '#223340';
    this.xrTrenchBtn.style.color = stats.activePower === 'trench' ? '#101b1e' : '#f3f1e9';
    this.xrRainBtn.style.backgroundColor = stats.activePower === 'rain' ? '#3d8bc2' : '#223340';
    this.xrRainBtn.style.color = '#f3f1e9';
    this.xrShieldBtn.style.backgroundColor = stats.activePower === 'shield' ? '#2c9c92' : '#223340';
    this.xrShieldBtn.style.color = '#f3f1e9';

    this.xrGuidanceText.text =
      xrGestureNote ||
      (belief.rivalShrineActive
        ? 'Rival Shrine drains Belief! Answer prayers or dig a trench under it.'
        : leadPrayer
          ? `${leadPrayer.label} — ${leadPrayer.gestureHint}`
          : isPuzzle && puzzle.puzzleDef
            ? puzzle.puzzleDef.tip
            : `Answer villager prayers to boost Belief & power up your sculpting!`);

    // Sync body dataset attributes for observability & automated checks
    document.body.dataset.mode = puzzle.mode;
    document.body.dataset.puzzle = puzzle.puzzleId ?? 'none';
    document.body.dataset.outcome = puzzle.outcome;
    document.body.dataset.time = puzzle.timeRemaining.toFixed(1);
    document.body.dataset.cottagesSaved = String(puzzle.cottagesSaved);
    document.body.dataset.belief = String(belief.belief);
    document.body.dataset.doubt = String(belief.doubt);
    document.body.dataset.prayersAnswered = String(belief.prayersAnswered);
    document.body.dataset.prayersIgnored = String(belief.prayersIgnored);
    document.body.dataset.rivalShrine = belief.rivalShrineActive ? 'active' : 'none';
    document.body.dataset.activePrayer = leadPrayer ? leadPrayer.kind : 'none';
    document.body.dataset.wolves = String(belief.wolvesCount);
    document.body.dataset.power = stats.activePower;
    document.body.dataset.weather = stats.weatherPhase;
    document.body.dataset.lush = String(stats.lushPercent);
    document.body.dataset.harmony = String(stats.harmonyScore);
    document.body.dataset.villagers = String(stats.villagerCount);
    document.body.dataset.shielded = String(stats.shieldedCount);
    document.body.dataset.sculpts = String(stats.sculptCount);
  }

  dispose(): void {
    this.domRoot.remove();
  }
}
