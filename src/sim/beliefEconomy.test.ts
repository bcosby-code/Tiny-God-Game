/**
 * Unit Tests — Belief Economy (`src/sim/beliefEconomy.test.ts`)
 * -------------------------------------------------------------
 * Verifies answering rain, bridge, and wolf prayers, power-multiplier scaling,
 * expressive villager mood transitions, wolf scattering, and Doubt spawning a
 * Rival Obsidian Shrine when prayers are ignored.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {IslandSimulation} from './islandSimulation';
import {BeliefEconomy} from './beliefEconomy';

test('answering rain prayer increases belief, sets happy mood, and boosts power multiplier', () => {
  const sim = new IslandSimulation();
  const eco = new BeliefEconomy(sim);

  assert.equal(eco.activePrayers.length, 1);
  const prayer = eco.activePrayers[0];
  assert.equal(prayer.kind, 'rain');

  const beliefBefore = eco.belief;
  const multBefore = eco.getPowerMultiplier();

  // Pour rain over the praying villager for ~1.4 seconds
  for (let i = 0; i < 35; i++) {
    eco.onRainPoured(prayer.x, prayer.z, 0.16, 0.05);
    eco.step(0.05);
  }

  assert.equal(eco.prayersAnswered, 1);
  assert.ok(eco.belief > beliefBefore, 'Belief should rise after answering prayer');
  assert.ok(eco.getPowerMultiplier() > multBefore, 'Power multiplier should scale up with belief');
  assert.equal(eco.villagerExpressions.get(prayer.villagerId), 'happy');
});

test('answering bridge prayer via terrain raising earns belief', () => {
  const sim = new IslandSimulation();
  const eco = new BeliefEconomy(sim);
  eco.activePrayers = [];

  const req = eco.spawnPrayer('bridge', 10);
  assert.ok(req);
  const startBelief = eco.belief;

  // Raise terrain near the villager
  sim.sculptAt(req.x, req.z, 0.04, 0.12);
  eco.onTerrainRaised(req.x, req.z, 0.04);

  assert.equal(eco.prayersAnswered, 1);
  assert.ok(eco.belief > startBelief);
});

test('wolves prayer spawns prowling wolves and cupped hands scatters them to fulfill prayer', () => {
  const sim = new IslandSimulation();
  const eco = new BeliefEconomy(sim);
  eco.activePrayers = [];

  const req = eco.spawnPrayer('wolves', 10);
  assert.ok(req);
  assert.equal(eco.wolves.length, 2, 'Wolf prayer should spawn a 2-wolf pack');

  // Cup hands over the hut/villager
  for (let i = 0; i < 30; i++) {
    eco.onShieldOrGust(req.x, req.z, 0.18, 0.05);
    eco.step(0.05);
  }

  assert.equal(eco.prayersAnswered, 1);
  const remainingUnscared = eco.wolves.filter((w) => !w.scared).length;
  assert.equal(remainingUnscared, 0, 'All wolves should be scared off by cupped hands');
});

test('ignoring prayers builds doubt, makes faces doubtful, and spawns a Rival Shrine', () => {
  const sim = new IslandSimulation();
  const eco = new BeliefEconomy(sim);
  eco.activePrayers = [];

  // Spawn and ignore 2 prayers -> doubt crosses 55 and spawns Rival Shrine!
  const p1 = eco.spawnPrayer('rain', 0.2);
  const p2 = eco.spawnPrayer('bridge', 0.25);
  assert.ok(p1 && p2);

  for (let i = 0; i < 12; i++) {
    eco.step(0.05);
  }

  assert.equal(eco.prayersIgnored, 2);
  assert.ok(eco.doubt >= 55, `Expected doubt >= 55, got ${eco.doubt}`);
  assert.equal(eco.rivalShrine.active, true, 'Rival Shrine should rise when doubt >= 55');
  assert.equal(eco.villagerExpressions.get(p1.villagerId), 'doubtful');

  // Rival shrine penalizes power multiplier and can be physically destroyed by digging a trench under it
  const penalizedMult = eco.getPowerMultiplier();
  sim.digTrenchSegment(
    eco.rivalShrine.x - 0.06,
    eco.rivalShrine.z,
    eco.rivalShrine.x + 0.06,
    eco.rivalShrine.z,
    0.09,
    0.09,
  );
  eco.onTerrainCarved(eco.rivalShrine.x, eco.rivalShrine.z, 0.09);
  eco.step(0.05);

  assert.equal(eco.rivalShrine.active, false, 'Sinking the Rival Shrine ground should dispel it');
  assert.ok(
    eco.getPowerMultiplier() > penalizedMult,
    'Dispelling the Rival Shrine should restore power multiplier',
  );
});
