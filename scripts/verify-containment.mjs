import { chromium } from 'playwright-core';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal','--enable-gpu','--ignore-gpu-blocklist','--enable-webgl','--disable-gpu-sandbox','--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0,300)));
await page.goto(pathToFileURL(resolve('index.html')).href + '?capture=1', { waitUntil: 'load', timeout: 60000 });
await page.waitForFunction(() => window.__SEA__?.ready === true, null, { timeout: 30000 });
const res = await page.evaluate(() => {
  const d = window.__SEA__._debug; const S = window.__SEA__;
  const cfg = { rIn: 1.50, bodyX0: -3.78, bodyX1: 2.72, shoulderX1: 3.88, neckInR: 0.33, baseX0: -4.14 };
  function innerR(x) {
    if (x < cfg.baseX0) return 0;
    if (x < cfg.bodyX0) { const t = (x - (cfg.baseX0 + 0.01)) / (cfg.bodyX0 - (cfg.baseX0 + 0.01)); return cfg.rIn * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t))); }
    if (x <= cfg.bodyX1) return cfg.rIn;
    if (x < cfg.shoulderX1) { const t = (x - cfg.bodyX1) / (cfg.shoulderX1 - cfg.bodyX1); const s = 0.5 + 0.5 * Math.cos(Math.PI * t); return cfg.neckInR + (cfg.rIn - cfg.neckInR) * s; }
    return cfg.neckInR;
  }
  const rootPos = d.scene.getObjectByName('interior').position;
  const V = new (d.camera.position.constructor)();
  const M = new (d.camera.matrixWorld.constructor)();
  const scaleV = new (d.camera.position.constructor)();
  const e = d.camera.matrixWorld.elements;
  const CORNERS = [];
  for (const sx of [-0.5, 0.5]) for (const sy of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) CORNERS.push([sx, sy, sz]);
  function cornerTest(M, label, idx, stats) {
    const el = M.elements;
    for (const [cx, cy, cz] of CORNERS) {
      const wx = el[0]*cx + el[4]*cy + el[8]*cz + el[12] - rootPos.x;
      const wy = el[1]*cx + el[5]*cy + el[9]*cz + el[13] - rootPos.y;
      const wz = el[2]*cx + el[6]*cy + el[10]*cz + el[14] - rootPos.z;
      const r = Math.hypot(wy, wz), lim = innerR(wx);
      const over = r - lim;
      if (over > stats.over) { stats.over = over; stats.worst = `${label}[${idx}] x=${wx.toFixed(2)} y=${wy.toFixed(2)} z=${wz.toFixed(2)} r=${r.toFixed(2)} lim=${lim.toFixed(2)}`; }
      if (wx < -4.12) stats.xover = Math.max(stats.xover, -4.12 - wx);
      if (wx > 3.66) stats.xover = Math.max(stats.xover, wx - 3.66);
    }
  }
  const MB = new (d.camera.matrixWorld.constructor)();
  function checkMesh(mesh, label, stats) {
    if (!mesh.visible) return;
    if (mesh.isInstancedMesh) {
      const n = mesh.count;
      for (let i = 0; i < n; i++) {
        mesh.getMatrixAt(i, M);
        M.premultiply(mesh.matrixWorld);
        cornerTest(M, label, i, stats);
      }
    } else if (mesh.isMesh) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const bb = mesh.geometry.boundingBox;
      MB.copy(mesh.matrixWorld).multiply(new (d.camera.matrixWorld.constructor)().makeTranslation((bb.min.x+bb.max.x)/2, (bb.min.y+bb.max.y)/2, (bb.min.z+bb.max.z)/2));
      // approximate non-box geometry by its oriented bounding box center with half-size corners in local axes
      const c = MB.elements; const hx = (bb.max.x-bb.min.x)/2, hy = (bb.max.y-bb.min.y)/2, hz = (bb.max.z-bb.min.z)/2;
      for (const [sx, sy, sz] of CORNERS) {
        const wx0 = sx*hx*2, wy0 = sy*hy*2, wz0 = sz*hz*2;
        const wx = c[0]*wx0 + c[4]*wy0 + c[8]*wz0 + c[12] - rootPos.x;
        const wy = c[1]*wx0 + c[5]*wy0 + c[9]*wz0 + c[13] - rootPos.y;
        const wz = c[2]*wx0 + c[6]*wy0 + c[10]*wz0 + c[14] - rootPos.z;
        const r = Math.hypot(wy, wz), lim = innerR(wx);
        const over = r - lim;
        if (over > stats.over) { stats.over = over; stats.worst = `${label} x=${wx.toFixed(2)} y=${wy.toFixed(2)} z=${wz.toFixed(2)} r=${r.toFixed(2)} lim=${lim.toFixed(2)}`; }
      }
    }
  }
  const stats = { over: -9, worst: '', xover: -9 };
  const skipNames = new Set(['sky-lining', 'water-volume', 'water-surface', 'voxel-wave-columns']);
  const names = [];
  S.setCamera({ az: 21, el: 18.5, dist: 12.4, fov: 33.5 }); S.setTimeOfDay(0.735); S.setSpeed(0);
  const perLabel = {};
  let maxPerName = {};
  for (let f = 0; f < 420; f++) {
    const t = f / 30;
    S.setWeather(t > 8 ? Math.min(1, (t - 8) / 1.5) : 0);
    S.setTimeOfDay((0.735 + t * 0.01) % 1);
    d.updateFrame(1 / 30);
    d.scene.updateMatrixWorld(true);
    const frameStats = { over: -9, worst: '', xover: -9 };
    d.island.group.traverse(o => { if ((o.isMesh || o.isPoints) && !skipNames.has(o.name)) checkMesh(o, o.name || o.parent?.name || 'island', frameStats); });
    d.ship.root.traverse(o => { if (o.isMesh && o.name !== 'rigging') checkMesh(o, o.name || 'ship', frameStats); });
    // exact rigging vertex containment
    if (!window.__ropeCache) { const rm = d.ship.root.children.find(c => c.name === 'rigging'); window.__ropeCache = { rm, pos: rm.geometry.attributes.position }; }
    {
      const rc = window.__ropeCache; const pos = rc.pos; const me = rc.rm.matrixWorld.elements;
      let worstRope = -9;
      for (let vi = 0; vi < pos.count; vi++) {
        const lx = pos.getX(vi), ly = pos.getY(vi), lz = pos.getZ(vi);
        const wx = me[0]*lx + me[4]*ly + me[8]*lz + me[12] - rootPos.x;
        const wy = me[1]*lx + me[5]*ly + me[9]*lz + me[13] - rootPos.y;
        const wz = me[2]*lx + me[6]*ly + me[10]*lz + me[14] - rootPos.z;
        const over = Math.hypot(wy, wz) - innerR(wx);
        if (over > worstRope) worstRope = over;
      }
      if (worstRope > frameStats.over) { frameStats.over = worstRope; frameStats.worst = `rigging r-over=${worstRope.toFixed(3)}`; }
    }
    d.life.gulls.mesh && checkMesh(d.life.gulls.mesh, 'gulls', frameStats);
    checkMesh(d.scene.getObjectByName('whale').children[0], 'whale', frameStats);
    checkMesh(d.life.fish.mesh, 'fish', frameStats);
    checkMesh(d.life.crabs.mesh, 'crabs', frameStats);
    checkMesh(d.life.spray.mesh, 'spray', frameStats);
    for (const b of d.life.buoys.buoys) checkMesh(b.group.children[0], 'buoy', frameStats);
    d.sky.cloudGroup.traverse(o => { if (o.isMesh) checkMesh(o, 'clouds', frameStats); });
    if (d.sky.sunPivot.visible) d.sky.sunPivot.traverse(o => { if (o.isMesh) { const wp = o.getWorldPosition(V); const x=wp.x-rootPos.x,y=wp.y-rootPos.y,z=wp.z-rootPos.z; const over=Math.hypot(y,z)+0.12-innerR(x); if (over>frameStats.over){frameStats.over=over;frameStats.worst=`sun x=${x.toFixed(2)} y=${y.toFixed(2)} z=${z.toFixed(2)}`;} } });
    if (d.sky.moonPivot.visible) d.sky.moonPivot.traverse(o => { if (o.isMesh) { const wp = o.getWorldPosition(V); const x=wp.x-rootPos.x,y=wp.y-rootPos.y,z=wp.z-rootPos.z; const over=Math.hypot(y,z)+0.1-innerR(x); if (over>frameStats.over){frameStats.over=over;frameStats.worst=`moon x=${x.toFixed(2)} y=${y.toFixed(2)} z=${z.toFixed(2)}`;} } });
    // fireflies
    const fp = d.life.fireflies.pts.geometry.attributes.position;
    for (let i = 0; i < fp.count; i++) { const x=fp.getX(i),y=fp.getY(i),z=fp.getZ(i); const over=Math.hypot(y,z)+0.03-innerR(x); if(over>frameStats.over){frameStats.over=over;frameStats.worst=`firefly x=${x.toFixed(2)} y=${y.toFixed(2)} z=${z.toFixed(2)}`;} }
    if (frameStats.over > stats.over) { stats.over = frameStats.over; stats.worst = `f=${f} t=${t.toFixed(2)} ${frameStats.worst}`; }
    const wl = frameStats.worst.split('[')[0].split(' ')[0];
    if (!perLabel[wl] || frameStats.over > perLabel[wl].over) perLabel[wl] = { over: +frameStats.over.toFixed(3), worst: frameStats.worst, f };
  }
  return { stats, perLabel, finalTime: S.getState().time };
});
console.log(JSON.stringify(res, null, 1));
await browser.close();
