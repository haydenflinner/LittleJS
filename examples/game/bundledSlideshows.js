/**
 * Bundled /assets decks: the Guide button mounts the on-disk tree as an in-game
 * slideshow (PDF pages + PNGs), instead of window.open a hotlink.
 */
import {
    Slideshow,
    Slide,
    Hotspot,
    HotspotAction,
    appendPdfPages,
    openSlideshow,
} from './slideshowSystem.js';

const SLIDE_W = 1920;
const SLIDE_H = 1080;
const INDEX_JSON = '/assets/slides/index.json';

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`Failed to load ${src}`));
        img.src = src;
    });
}

function composeChromeSlide(img, { path, caption }) {
    const c = document.createElement('canvas');
    c.width = SLIDE_W;
    c.height = SLIDE_H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0e1018';
    ctx.fillRect(0, 0, SLIDE_W, SLIDE_H);
    ctx.fillStyle = '#6b7aa8';
    ctx.font = '20px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(path, 48, 36);
    if (caption) {
        ctx.fillStyle = '#c8d4f0';
        ctx.font = '26px sans-serif';
        ctx.fillText(caption, 48, 72);
    }
    const top = 120;
    const bot = 48;
    const maxW = SLIDE_W - 96;
    const maxH = SLIDE_H - top - bot;
    const s = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
    const dw = img.naturalWidth * s;
    const dh = img.naturalHeight * s;
    ctx.drawImage(img, (SLIDE_W - dw) / 2, top + (maxH - dh) / 2, dw, dh);
    return c.toDataURL('image/png');
}

function composeIndexSlide(rows) {
    const c = document.createElement('canvas');
    c.width = SLIDE_W;
    c.height = SLIDE_H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0e1018';
    ctx.fillRect(0, 0, SLIDE_W, SLIDE_H);
    ctx.fillStyle = '#8aa0d8';
    ctx.font = 'bold 36px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('assets/', 64, 48);
    ctx.fillStyle = '#5a6a90';
    ctx.font = '20px sans-serif';
    ctx.fillText('virtual filesystem — click a path, or click empty space to step through', 64, 100);

    const hotspots = [];
    const rowH = 52;
    const rowX = 64;
    const rowW = SLIDE_W - 128;
    let y = 168;
    for (const row of rows) {
        ctx.fillStyle = 'rgba(255,255,255,0.04)';
        ctx.fillRect(rowX, y, rowW, rowH - 8);
        ctx.fillStyle = '#a8b8e8';
        ctx.font = '22px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textBaseline = 'middle';
        ctx.fillText(row.label, rowX + 16, y + (rowH - 8) / 2);
        ctx.fillStyle = '#5a6a90';
        ctx.textAlign = 'right';
        ctx.font = '18px sans-serif';
        ctx.fillText(`slide ${row.slideIndex + 1}`, rowX + rowW - 16, y + (rowH - 8) / 2);
        ctx.textAlign = 'left';
        hotspots.push(new Hotspot(rowX, y, rowW, rowH - 8, HotspotAction.slide(row.slideIndex)));
        y += rowH;
    }
    return { dataUrl: c.toDataURL('image/png'), hotspots };
}

async function fetchManifest() {
    const res = await fetch(INDEX_JSON);
    if (!res.ok) throw new Error(`Could not read ${INDEX_JSON}`);
    return res.json();
}

/**
 * Build a live deck from /assets/slides/index.json (PDF pages + PNGs).
 * Not written to IndexedDB — it is the on-disk tree, remounted each open.
 */
export async function buildAssetSlideshow() {
    const manifest = await fetchManifest();
    const slideshow = new Slideshow(manifest.title || 'assets');
    slideshow.ephemeral = true;
    slideshow.editMode = false;

    const cover = new Slide('assets/');
    slideshow.addSlide(cover);

    const catalog = [];
    for (const item of manifest.items || []) {
        const slideIndex = slideshow.slides.length;
        if (item.kind === 'pdf') {
            try {
                const res = await fetch(item.path);
                if (!res.ok) throw new Error(res.statusText);
                const buf = await res.arrayBuffer();
                const { firstIndex, pageCount } = await appendPdfPages(
                    slideshow, buf, item.path, SLIDE_W, SLIDE_H
                );
                catalog.push({
                    label: item.label || item.path,
                    slideIndex: pageCount ? firstIndex : slideIndex,
                });
            } catch (err) {
                console.warn('[assets] PDF skipped:', item.path, err?.message || err);
            }
            continue;
        }
        if (item.kind === 'image') {
            try {
                const img = await loadImage(item.path);
                const slide = new Slide(item.path);
                slide.setBackground(composeChromeSlide(img, {
                    path: item.path,
                    caption: item.caption || '',
                }));
                slideshow.addSlide(slide);
                catalog.push({ label: item.label || item.path, slideIndex });
            } catch (err) {
                console.warn('[assets] image skipped:', item.path, err?.message || err);
            }
        }
    }

    const { dataUrl, hotspots } = composeIndexSlide(catalog);
    cover.setBackground(dataUrl);
    for (const h of hotspots) cover.addHotspot(h);
    slideshow.currentSlideIndex = 0;
    await waitForSlideMedia(slideshow);
    return slideshow;
}

function waitForSlideMedia(slideshow) {
    const waits = [];
    const arm = (im, setLoaded) => {
        if (!im) return;
        if (im.complete && im.naturalWidth) { setLoaded(); return; }
        waits.push(new Promise((resolve) => {
            im.onload = () => { setLoaded(); resolve(); };
            im.onerror = () => resolve();
        }));
    };
    for (const s of slideshow.slides) {
        arm(s.backgroundImage, () => { s.backgroundImageLoaded = true; });
        for (const entry of s.images) {
            arm(entry.image, () => { entry.imageLoaded = true; });
        }
    }
    return Promise.all(waits);
}

export async function openAssetSlideshow() {
    const slideshow = await buildAssetSlideshow();
    return openSlideshow(slideshow);
}
