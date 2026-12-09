/**
 * Unit Tests — Core Island Simulation & Hand Gestures (`src/sim/islandSimulation.test.ts`)
 * ----------------------------------------------------------------------------------------
 * Verifies deterministic island setup, terrain sculpting bounds, rain & tree
 * growth, cupped-hand storm shielding, villager survival, biome classification,
 * and hand gesture classifiers using Node's built-in test runner.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IslandSimulation,
  SEA_LEVEL,
  MAX_HEIGHT,
  MIN_HEIGHT,
  classifyBiome,
} from './islandSimulation';
import {detectCuppedHands, detectSpreadRainHand} from './handGestures';

test('island initializes with valid terrain, villagers, cottages, and trees', () => {
  const sim = new IslandSimulation(42);
  const stats = sim.getStats();

  assert.equal(stats.villagerCount, 9);
  assert.equal(stats.cottageCount, 3);
  assert.ok(sim.trees.length >= 16, 'expected lush starter trees');
  assert.equal(stats.weatherPhase, 'sunny');
  assert.ok(sim.sampleHeight(0, 0) > SEA_LEVEL, 'island center should be above sea level');
});

test('sculptAt raises and lowers terrain within bounds and increments sculptCount', () => {
  const sim = new IslandSimulation(42);
  const before = sim.sampleHeight(0, 0);

  const raised = sim.sculptAt(0, 0, 0.06, 0.12);
  const afterRaise = sim.sampleHeight(0, 0);
  assert.ok(raised > 0);
  assert.ok(afterRaise > before + 0.02);
  assert.ok(afterRaise <= MAX_HEIGHT);
  assert.equal(sim.sculptCount, 1);

  sim.sculptAt(0, 0, -0.3, 0.14);
  const afterLower = sim.sampleHeight(0, 0);
  assert.ok(afterLower < afterRaise);
  assert.ok(afterLower >= MIN_HEIGHT);
});

test('pourRainAt increases moisture, lushness, and grows trees', () => {
  const sim = new IslandSimulation(42);
  const beforeLush = sim.computeLushPercent();
  const beforeMoisture = sim.sampleMoisture(0.05, 0.04);

  for (let i = 0; i < 40; i++) {
    sim.pourRainAt(0.05, 0.04, 0.05, 0.18);
    sim.step(0.05);
  }

  const afterLush = sim.computeLushPercent();
  const afterMoisture = sim.sampleMoisture(0.05, 0.04);
  assert.ok(afterMoisture > beforeMoisture + 0.15);
  assert.ok(afterLush >= beforeLush);
});

test('cupped shield protects villagers and deflects lightning during storm', () => {
  const sim = new IslandSimulation(7);
  sim.triggerStorm();

  // Advance past gathering phase into active storm
  for (let i = 0; i < 100; i++) {
    sim.step(0.05);
  }
  assert.equal(sim.weatherPhase, 'storm');

  // Place generous sanctuary shield over the village center
  const harmonyBefore = sim.harmonyScore;
  sim.setShield(true, 0, 0, 0.35);

  for (let i = 0; i < 120; i++) {
    sim.step(0.05);
  }

  const stats = sim.getStats();
  assert.ok(stats.shieldedCount > 0, 'villagers should shelter inside shield');
  assert.ok(stats.savedFromStorm > 0, 'shielding during storm should count saves');
  assert.ok(stats.harmonyScore > harmonyBefore, 'harmony should climb while shielding');
  assert.ok(stats.happyPercent > 65, 'shielded villagers should remain high morale');
});

test('villagers stay on dry land and survive first 15 seconds without input', () => {
  const sim = new IslandSimulation(123);
  for (let i = 0; i < 300; i++) {
    sim.step(0.05);
  }
  const stats = sim.getStats();
  assert.equal(stats.villagerCount, 9);
  assert.ok(stats.happyPercent >= 60);
  for (const v of sim.villagers) {
    assert.ok(sim.isInsideIsland(v.x, v.z), 'villager must stay inside island');
    assert.ok(v.y >= SEA_LEVEL, 'villager must stay above sea level');
  }
});

test('biome classifier distinguishes ocean, beach, lush meadow, rock, and snow', () => {
  assert.equal(classifyBiome(-0.02, 0.5), 'water');
  assert.equal(classifyBiome(0.025, 0.5), 'sand');
  assert.equal(classifyBiome(0.07, 0.8), 'lush');
  assert.equal(classifyBiome(0.14, 0.5), 'rock');
  assert.equal(classifyBiome(0.2, 0.5), 'snow');
});

test('hand gesture classifiers detect cupped hands and palm-down spread rain', () => {
  const cupped = detectCuppedHands(
    {
      position: {x: -0.1, y: 1.25, z: -0.8},
      palmNormal: {x: 0.7, y: -0.7, z: 0},
      fingerCurlAverage: 0.4,
      fingerSpreadAverage: 0.2,
    },
    {
      position: {x: 0.1, y: 1.25, z: -0.8},
      palmNormal: {x: -0.7, y: -0.7, z: 0},
      fingerCurlAverage: 0.4,
      fingerSpreadAverage: 0.2,
    },
  );
  assert.equal(cupped.active, true);
  assert.ok(Math.abs(cupped.center.x) < 1e-6);

  const farApart = detectCuppedHands(
    {
      position: {x: -0.4, y: 1.25, z: -0.8},
      palmNormal: {x: 1, y: 0, z: 0},
      fingerCurlAverage: 0.3,
      fingerSpreadAverage: 0.2,
    },
    {
      position: {x: 0.4, y: 1.25, z: -0.8},
      palmNormal: {x: -1, y: 0, z: 0},
      fingerCurlAverage: 0.3,
      fingerSpreadAverage: 0.2,
    },
  );
  assert.equal(farApart.active, false);

  assert.equal(
    detectSpreadRainHand({
      position: {x: 0, y: 1.35, z: -0.8},
      palmNormal: {x: 0, y: -0.95, z: 0.1},
      fingerCurlAverage: 0.12,
      fingerSpreadAverage: 0.65,
    }),
    true,
  );
  assert.equal(
    detectSpreadRainHand({
      position: {x: 0, y: 1.35, z: -0.8},
      palmNormal: {x: 0, y: 0.9, z: 0},
      fingerCurlAverage: 0.12,
      fingerSpreadAverage: 0.65,
    }),
    false,
  );
});
