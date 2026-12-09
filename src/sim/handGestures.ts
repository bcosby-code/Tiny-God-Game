/**
 * WebXR Hand Gesture Classifiers (`src/sim/handGestures.ts`)
 * ----------------------------------------------------------
 * Pure math classifiers that turn tracked hand-joint poses into god gestures:
 * - `detectCuppedHands`: two palms cupped inward/downward for shield & gust.
 * - `detectSpreadRainHand`: palm-down open hand with spread fingers for rain.
 * - `detectFlatSwipeHand`: fast flat-hand sweep for digging trenches & moats.
 */
export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface HandPoseSample {
  position: Vec3Like;
  palmNormal: Vec3Like;
  fingerCurlAverage: number; // 0 = open flat, 1 = tight fist
  fingerSpreadAverage: number; // 0 = together, 1 = wide spread
}

export interface CuppedHandsResult {
  active: boolean;
  center: Vec3Like;
  radius: number;
  confidence: number;
}

function dot3(a: Vec3Like, b: Vec3Like): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function dist3(a: Vec3Like, b: Vec3Like): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * Detects whether two hands are cupped together to form a protective dome
 * over the miniature island:
 * - Palms are close (0.06m - 0.42m apart)
 * - Palms face generally inward/downward toward each other or the table below
 * - Fingers are gently curved (cupped, not clenched fist)
 */
export function detectCuppedHands(
  left: HandPoseSample | null,
  right: HandPoseSample | null,
): CuppedHandsResult {
  if (!left || !right) {
    return {active: false, center: {x: 0, y: 0, z: 0}, radius: 0.16, confidence: 0};
  }

  const separation = dist3(left.position, right.position);
  if (separation < 0.05 || separation > 0.46) {
    return {active: false, center: {x: 0, y: 0, z: 0}, radius: 0.16, confidence: 0};
  }

  const invSep = 1 / Math.max(separation, 1e-4);
  const leftToRight: Vec3Like = {
    x: (right.position.x - left.position.x) * invSep,
    y: (right.position.y - left.position.y) * invSep,
    z: (right.position.z - left.position.z) * invSep,
  };
  const rightToLeft: Vec3Like = {
    x: -leftToRight.x,
    y: -leftToRight.y,
    z: -leftToRight.z,
  };

  // Check if palms face inward toward each other OR downward like a sheltering canopy
  const leftInward = dot3(left.palmNormal, leftToRight);
  const rightInward = dot3(right.palmNormal, rightToLeft);
  const leftDown = -left.palmNormal.y;
  const rightDown = -right.palmNormal.y;

  const inwardScore = Math.max(0, (leftInward + rightInward) * 0.5);
  const canopyScore = Math.max(0, (leftDown + rightDown) * 0.5);
  const orientationScore = Math.max(inwardScore, canopyScore * 0.9);

  // Cupped fingers have gentle curl (0.12..0.78), not fully clenched fist (>0.88)
  const curlOk = left.fingerCurlAverage < 0.85 && right.fingerCurlAverage < 0.85;
  const active = curlOk && orientationScore > 0.28;

  const center: Vec3Like = {
    x: (left.position.x + right.position.x) * 0.5,
    y: (left.position.y + right.position.y) * 0.5,
    z: (left.position.z + right.position.z) * 0.5,
  };
  const radius = Math.min(0.24, Math.max(0.13, separation * 0.72));

  return {
    active,
    center,
    radius,
    confidence: active ? Math.min(1, orientationScore) : 0,
  };
}

/**
 * Detects whether a single open hand is spreading its fingers palm-down to make rain.
 */
export function detectSpreadRainHand(hand: HandPoseSample | null): boolean {
  if (!hand) return false;
  const palmFacingDown = hand.palmNormal.y < -0.35;
  const fingersOpen = hand.fingerCurlAverage < 0.35;
  const fingersSpread = hand.fingerSpreadAverage > 0.32;
  return palmFacingDown && fingersOpen && fingersSpread;
}

/**
 * Detects a flat, fingers-together chopping/sweeping hand moving laterally
 * to dig a trench across the terrain.
 */
export function detectFlatSwipeHand(
  hand: HandPoseSample | null,
  lateralSpeedMetersPerSec: number,
): boolean {
  if (!hand) return false;
  const fingersFlat = hand.fingerCurlAverage < 0.28;
  const fingersTogether = hand.fingerSpreadAverage < 0.36;
  const movingFastEnough = lateralSpeedMetersPerSec > 0.24;
  return fingersFlat && fingersTogether && movingFastEnough;
}

