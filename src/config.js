// Shared geometry / timing contract for 瓶中沧海 (Sea in a Bottle)
// All interior coordinates are local to bottleRoot (axis = +X, origin = body axis center).
// World placement of bottleRoot: (BOTTLE_WORLD_X, BOTTLE_WORLD_Y, 0), tabletop at y = 0.
export const CONFIG = {
  // World placement
  bottleWorldX: -0.55,
  bottleWorldY: 2.56,
  tableTopY: 0,

  // Glass outer profile
  rOut: 1.68,
  rIn: 1.50,
  bodyX0: -3.78,
  bodyX1: 2.72,
  baseX0: -4.14,
  shoulderX1: 3.88,
  neckR: 0.44,
  neckInR: 0.33,
  neckX1: 4.94,
  lipX0: 4.88,
  lipX1: 5.20,
  lipR: 0.585,
  corkX0: 4.62,
  corkX1: 5.74,
  corkR: 0.345,
  corkCapR: 0.41,

  // Interior world
  waterY: -0.28,           // base waterline local y
  skyTopY: 1.44,
  safeR: 1.42,             // all interior scene elements stay inside this radius from axis
  islandC: [0.45, 0.0],    // island / orbit centre local x,z
  orbitRx: 1.84,
  orbitRz: 0.94,
  orbitPeriod: 31,         // seconds per revolution of the ship at normal speed

  // World-space footprint helpful for room / stand / props
  standCradlesWorldX: [-2.85, 1.05], // bottleRoot.x + local [-2.3, +1.6]
  bottleBodyWorldX: [-4.33, 2.17],
  bottleNeckWorldX: [3.33, 4.65],
  bottleCorkEndWorldX: 5.19,
};

// Inner cavity radius at local x (for sky lining / water volume clipping).
export function innerRadius(x) {
  const c = CONFIG;
  if (x < c.baseX0 + 0.01) return 0.0;
  if (x < c.bodyX0) {
    const t = (x - (c.baseX0 + 0.01)) / (c.bodyX0 - (c.baseX0 + 0.01));
    return c.rIn * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
  }
  if (x <= c.bodyX1) return c.rIn;
  if (x < c.shoulderX1) {
    const t = (x - c.bodyX1) / (c.shoulderX1 - c.bodyX1);
    const s = 0.5 + 0.5 * Math.cos(Math.PI * t);
    return c.neckInR + (c.rIn - c.neckInR) * s;
  }
  return c.neckInR;
}

// Outer glass radius at local x (body + base + shoulder + neck).
export function outerRadius(x) {
  const c = CONFIG;
  if (x < c.baseX0) return 0.0;
  if (x < c.bodyX0) {
    const t = (x - c.baseX0) / (c.bodyX0 - c.baseX0);
    return c.rOut * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
  }
  if (x <= c.bodyX1) return c.rOut;
  if (x < c.shoulderX1) {
    const t = (x - c.bodyX1) / (c.shoulderX1 - c.bodyX1);
    const s = 0.5 + 0.5 * Math.cos(Math.PI * t);
    return c.neckR + (c.rOut - c.neckR) * s;
  }
  return c.neckR;
}
