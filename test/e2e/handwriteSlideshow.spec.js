// Visual slides for px word-gap handwriting. Writes PNGs under test-results/handwrite-slideshow/.
import { mkdirSync } from 'node:fs';
import { test } from '@playwright/test';
import { hideFpsWatermark } from './hideFpsWatermark.js';

const OUT = 'test-results/handwrite-slideshow';

function box(x, y, w = 28, h = 42) {
    return [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
        { x, y },
    ];
}

test('handwrite word-gap slideshow shots', async ({ page }) => {
    mkdirSync(OUT, { recursive: true });
    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto('/examples/game/calibrate.html');
    await page.locator('#tab-test').click();
    await page.waitForFunction(() => {
        const c = document.getElementById('test-canvas');
        return c && c.clientWidth > 100 && c.clientHeight > 40;
    });

    async function paint(label, strokes) {
        await page.evaluate(async ({ label, strokes }) => {
            const { segmentStrokes, segmentWords, clusterBBox } = await import('/examples/game/segmentation.js');
            const canvas = document.getElementById('test-canvas');
            const wrap = document.getElementById('test-canvas-wrap');
            const ctx = canvas.getContext('2d');
            const cssW = Math.floor(wrap.clientWidth);
            const cssH = Math.max(100, Math.round(cssW * 220 / 600));
            canvas.width = cssW;
            canvas.height = cssH;
            canvas.style.width = cssW + 'px';
            canvas.style.height = cssH + 'px';
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, cssW, cssH);

            const strokeObjs = strokes.map((pts) => ({ pts }));
            const clusters = segmentStrokes(strokeObjs);
            const words = segmentWords(clusters);
            const PAD = 5;

            if (words.length > 1) {
                ctx.strokeStyle = 'rgba(200,140,20,0.65)';
                ctx.fillStyle = 'rgba(200,140,20,0.08)';
                ctx.lineWidth = 1.5;
                for (const word of words) {
                    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                    for (const c of word) {
                        const b = clusterBBox(c);
                        minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
                        maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
                    }
                    ctx.fillRect(minX - PAD * 2, minY - PAD * 2, (maxX - minX) + PAD * 4, (maxY - minY) + PAD * 4);
                    ctx.strokeRect(minX - PAD * 2, minY - PAD * 2, (maxX - minX) + PAD * 4, (maxY - minY) + PAD * 4);
                }
            }

            ctx.strokeStyle = 'rgba(60,100,230,0.7)';
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            for (const c of clusters) {
                const b = clusterBBox(c);
                ctx.strokeRect(b.minX - PAD, b.minY - PAD, (b.maxX - b.minX) + PAD * 2, (b.maxY - b.minY) + PAD * 2);
            }
            ctx.setLineDash([]);

            ctx.strokeStyle = '#1a2040';
            ctx.lineWidth = 3;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            for (const pts of strokes) {
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y);
                for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
                ctx.stroke();
            }

            document.getElementById('test-result-text').className = '';
            document.getElementById('test-result-text').textContent = label;
            document.getElementById('test-matches').textContent =
                `${clusters.length} chars · ${words.length} word${words.length === 1 ? '' : 's'} · dashed = glyph · amber = word (60px space)`;
        }, { label, strokes });
        const wrap = page.locator('#section-test');
        await wrap.screenshot({ path: `${OUT}/${label.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}.png` });
    }

    const y = 90;
    await paint('1-word `gate', [
        box(40, y),
        box(84, y),
        box(128, y),
        box(172, y),
    ]);
    await paint('2-words `gate then +', [
        box(40, y),
        box(84, y),
        box(128, y),
        box(172, y),
        box(172 + 28 + 60, y, 36, 36),
    ]);
    await paint('closed triangle → prism', [[
        { x: 220, y: 50 },
        { x: 310, y: 200 },
        { x: 130, y: 200 },
        { x: 220, y: 50 },
    ]]);

    await page.goto('/examples/game/index.html');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
    await hideFpsWatermark(page);
    await page.evaluate(async () => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        await EW.whenWorldReady();
        const gw = EW.getEvalWorldContext().gameWorld;
        EW.setCursorTool('handwrite');
        LJS.setCameraPos(LJS.vec2(0, 0));
        const cx = LJS.mainCanvasSize.x / 2;
        const cy = LJS.mainCanvasSize.y / 2;
        const pts = [
            { x: cx, y: cy - 80 },
            { x: cx + 90, y: cy + 70 },
            { x: cx - 90, y: cy + 70 },
            { x: cx, y: cy - 80 },
        ];
        EW.hwBeginStroke(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) EW.hwExtendStroke(pts[i].x, pts[i].y);
        EW.hwEndStroke(pts[pts.length - 1].x, pts[pts.length - 1].y);
        EW.hwRecognizeAndSpawn(LJS.screenToWorld(LJS.vec2(cx, cy)), gw);
    });
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${OUT}/eval-world-triangle-prism.png` });
});

test('Guide mounts /assets as an in-game slideshow', async ({ page }) => {
    test.setTimeout(60_000);
    mkdirSync(OUT, { recursive: true });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/examples/game/index.html');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
    await hideFpsWatermark(page);
    await page.evaluate(async () => {
        const EW = await import('/examples/game/evalWorld.js');
        await EW.whenWorldReady();
        const bundled = await import('/examples/game/bundledSlideshows.js');
        await bundled.openAssetSlideshow();
    });
    await page.waitForSelector('#slideshow-viewer', { state: 'visible', timeout: 30000 });
    await page.screenshot({ path: `${OUT}/assets-vfs-index.png` });
});
