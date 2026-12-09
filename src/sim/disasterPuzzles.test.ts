/**
 * Unit Tests — Disaster-Sculpting Puzzles (`src/sim/disasterPuzzles.test.ts`)
 * ---------------------------------------------------------------------------
 * Verifies physical solutions and failure states for all four 20-second
 * scenarios (Flash Flood trench diversion, Wildfire wind gust, Rolling Boulder
 * ramp deflection, Hungry Giant moat stalling) plus the flat-hand swipe gesture.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {IslandSimulation} from './islandSimulation';
import {DisasterPuzzleEngine} from './disasterPuzzles';
import {detectFlatSwipeHand} from './handGestures';

test('Flood puzzle: digging a trench diverts water away from cottages to win', () => {
  const sim = new IslandSimulation(101);
  const engine = new DisasterPuzzleEngine(sim);
  engine.startPuzzle('flood');

  // Player carves a diversion trench between the NW breach and the SE village to channel flood off-cliff
  for (let pass = 0; pass < 4; pass++) {
    sim.digTrenchSegment(-0.18, -0.04, 0.24, -0.22, 0.08, 0.045);
    sim.digTrenchSegment(-0.08, 0.04, -0.28, 0.16, 0.08, 0.045);
  }
  // Plus a protective ridge right in front of the village
  sim.sculptAt(0.0, 0.0, 0.09, 0.12);

  for (let i = 0; i < 420; i++) {
    engine.step(0.05);
    if (engine.outcome !== 'playing') break;
  }

  const snap = engine.getSnapshot();
  assert.equal(snap.outcome, 'victory');
  assert.ok(snap.cottagesSaved >= 2, `expected at least 2 cottages saved, got ${snap.cottagesSaved}`);
  assert.ok(snap.stars >= 2);
});

test('Wildfire puzzle: cupping hands (gust) extinguishes flames for an early victory', () => {
  const sim = new IslandSimulation(102);
  const engine = new DisasterPuzzleEngine(sim);
  engine.startPuzzle('wildfire');

  // Blow on the eastern wildfire front with cupped hands
  for (let i = 0; i < 120; i++) {
    engine.applyGustAt(0.2, 0.0, 0.05, 0.22);
    engine.step(0.05);
    if (engine.outcome !== 'playing') break;
  }

  const snap = engine.getSnapshot();
  assert.equal(snap.outcome, 'victory');
  assert.equal(snap.cottagesSaved, 3);
  assert.equal(snap.stars, 3);
  assert.ok(engine.gustExtinguishedCount > 0, 'gust should extinguish fire cells');
});

test('Rolling Boulder puzzle: raising a ramp deflects boulder off the island cliff', () => {
  const sim = new IslandSimulation(103);
  const engine = new DisasterPuzzleEngine(sim);
  engine.startPuzzle('boulder');

  // Sculpt an angled deflecting ridge on the left-center slope so the boulder veers off the eastern cliff
  sim.sculptAt(-0.05, -0.05, 0.14, 0.12);
  sim.sculptAt(-0.02, 0.03, 0.14, 0.12);

  for (let i = 0; i < 360; i++) {
    engine.step(0.05);
    if (engine.outcome !== 'playing') break;
  }

  const snap = engine.getSnapshot();
  assert.equal(snap.outcome, 'victory');
  assert.ok(snap.cottagesSaved >= 2);
});

test('Hungry Giant puzzle: digging a deep moat stalls giant so village survives 20 seconds', () => {
  const sim = new IslandSimulation(104);
  const engine = new DisasterPuzzleEngine(sim);
  engine.startPuzzle('giant');

  // Dig a wide deep moat directly across the giant's path from south shore to village
  for (let pass = 0; pass < 5; pass++) {
    sim.digTrenchSegment(-0.24, 0.06, 0.24, 0.06, 0.08, 0.05);
  }

  for (let i = 0; i < 420; i++) {
    engine.step(0.05);
    if (engine.outcome !== 'playing') break;
  }

  const snap = engine.getSnapshot();
  assert.equal(snap.outcome, 'victory');
  assert.equal(snap.cottagesSaved, 3);
  assert.ok(engine.giant.blockedTime > 2.0, 'giant should be physically blocked by the moat');
});

test('Hungry Giant puzzle: doing nothing allows giant to reach and damage cottages', () => {
  const sim = new IslandSimulation(105);
  const engine = new DisasterPuzzleEngine(sim);
  engine.startPuzzle('giant');

  const startZ = engine.giant.z;
  for (let i = 0; i < 260; i++) {
    engine.step(0.05);
  }

  assert.ok(engine.giant.z < startZ - 0.25, 'giant should march north toward village');
  const totalHp = engine.cottageHealth.reduce((a, b) => a + b, 0);
  assert.ok(totalHp < 300, 'unblocked giant should chomp cottages');
});

test('Flat-hand swipe classifier detects fast flat hand for trench digging', () => {
  assert.equal(
    detectFlatSwipeHand(
      {
        position: {x: 0, y: 1.2, z: -0.9},
        palmNormal: {x: 0.9, y: -0.2, z: 0},
        fingerCurlAverage: 0.1,
        fingerSpreadAverage: 0.15,
      },
      0.45,
    ),
    true,
  );
  assert.equal(
    detectFlatSwipeHand(
      {
        position: {x: 0, y: 1.2, z: -0.9},
        palmNormal: {x: 0, y: -1, z: 0},
        fingerCurlAverage: 0.1,
        fingerSpreadAverage: 0.72, // spread fingers -> rain, not flat swipe!
      },
      0.45,
    ),
    false,
  );
});
