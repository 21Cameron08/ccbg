/**
 * Renders the Arenas screen's snapshots from the real game.
 *   npx vite build && npx vite preview --port 4173 --strictPort &
 *   node tools/arena_snapshots.cjs
 * Needs Playwright with Chromium and Pillow (python3) on the machine.
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path');

const OUT = path.join(__dirname, '..', 'public', 'assets', 'arenas');
// camera position, look-at point, field of view (game space: x along the court, y up, z toward the cameras)
const VIEWS = {
  launchpad: [
    [[25, 12.5, 21], [-5, 1.5, -5], 50],
    [[-9, 1.9, 4], [12.7, 3.6, 0], 52],
    [[-23, 7.5, 0], [8, 6.5, 0], 60],
  ],
  halley: [
    [[15.5, 5.6, 7.5], [-6, 2.5, -6], 62],
    [[-9, 1.9, 4], [12.7, 3.2, 0], 50],
    [[1.5, 1.7, 0], [-19, 6.3, 0], 62],
  ],
};

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const [id, views] of Object.entries(VIEWS)) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    await page.goto(`http://localhost:4173/?test&arena=${id}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__game, null, { timeout: 120000 });
    await page.addStyleTag({ content: '.hud, .keys, .menu, .meter, .turbo, .stick { display: none !important; }' });
    await page.evaluate(() => {
      const g = window.__game;
      g.advance(0.2);
      g.scene.traverse((o) => { if (o.isMesh && o.material && o.material.map && o.material.depthWrite === false && !o.material.name) o.visible = false; });   // contact shadows
      g.player.group.visible = false;
      g.ball.visible = false;
    });
    for (let i = 0; i < views.length; i++) {
      const [pos, look, fov] = views[i];
      await page.evaluate(([p, l, f]) => window.__game.view(p, l, f), [pos, look, fov]);
      const png = path.join(OUT, `${id}-${i + 1}.png`);
      await page.screenshot({ path: png });
      execFileSync('python3', ['-c', `
import sys
from PIL import Image
p = sys.argv[1]
Image.open(p).convert('RGB').resize((640, 360), Image.LANCZOS).save(p[:-4] + '.jpg', quality=82, optimize=True)
import os; os.remove(p)`, png]);
    }
    await page.close();
  }
  await browser.close();
})();
