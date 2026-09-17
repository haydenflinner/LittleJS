/**
 * PresentationPC - A PC that hosts a slideshow
 *
 * Place these in the game world like any other PC.
 * Double-click to open the slideshow fullscreen.
 */

import * as LJS from '../../dist/littlejs.esm.js';
import { PCObject } from './minigameSystem.js';
import { SlideshowMinigame } from './slideshowMinigame.js';
import { Slideshow, Slide, Hotspot, HotspotAction, openSlideshow } from './slideshowSystem.js';
import { CHIP_SPECS, CHIP_TRUTH } from './nand2tetris.js';
import { MIMAS_TRUTH, MIMAS_DEMO_PLACE, mimasFnSpecs } from './mimasChips.js';

const { vec2, rgb } = LJS;

export class PresentationPC extends PCObject {
    constructor(pos, slideshow, tileInfo) {
        const minigame = new SlideshowMinigame(slideshow);
        super(pos, minigame, tileInfo);

        this.presentationTitle = slideshow.title;
    }
}

// Helper: Create example presentation PCs
export function createExamplePresentationPC(pos, type = 'intro') {
    let slideshow;

    switch(type) {
        case 'intro':
            slideshow = createIntroPresentation();
            break;
        case 'nand':
            slideshow = createNandPresentation();
            break;
        case 'data':
            slideshow = createDataPresentation();
            break;
        default:
            slideshow = createIntroPresentation();
    }

    return new PresentationPC(pos, slideshow);
}

// Example presentations

function createIntroPresentation() {
    const slideshow = new Slideshow("Welcome to the System");

    // Slide 1: Title
    const slide1 = new Slide("Welcome");
    const canvas1 = createCanvas('#2a3f5f', (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 96px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('Welcome!', 960, 400);

        ctx.font = '48px monospace';
        ctx.fillStyle = '#aaa';
        ctx.fillText('Interactive Programming Environment', 960, 500);

        ctx.font = '32px monospace';
        ctx.fillText('Click anywhere to continue →', 960, 900);
    });
    slide1.setBackground(canvas1.toDataURL());
    slideshow.addSlide(slide1);

    // Slide 2: Features
    const slide2 = new Slide("Features");
    const canvas2 = createCanvas('#2f4f4f', (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 72px monospace';
        ctx.textAlign = 'left';
        ctx.fillText('What You Can Do:', 100, 150);

        ctx.font = '48px monospace';
        ctx.fillText('• Create interactive slides', 150, 300);
        ctx.fillText('• Run Pyret programs', 150, 400);
        ctx.fillText('• Visualize data with tables', 150, 500);
        ctx.fillText('• Link everything together', 150, 600);

        // Add hotspot indicator
        ctx.strokeStyle = '#ffcc00';
        ctx.lineWidth = 3;
        ctx.strokeRect(100, 700, 600, 200);
        ctx.fillStyle = '#ffcc00';
        ctx.fillText('← Click here for example', 150, 820);
    });
    slide2.setBackground(canvas2.toDataURL());

    // Add example code hotspot
    slide2.addHotspot(new Hotspot(
        100, 700, 600, 200,
        HotspotAction.code('print("Hello from inside a slideshow!")')
    ));

    slideshow.addSlide(slide2);

    return slideshow;
}

function createNandPresentation(findPlaceId = () => null) {
    const slideshow = new Slideshow('NAND to Tetris — Places');
    const mimasSpecs = mimasFnSpecs();

    const title = new Slide('Places');
    title.group = 'cover';
    title.groupTitle = 'Places';
    title.setBackground(createCanvas('#1a1a2e', (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 64px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('NAND to Tetris', 960, 140);
        ctx.font = '32px monospace';
        ctx.fillStyle = '#8ad';
        ctx.fillText('Every chip is a Place. Loopers are the wires.', 960, 210);
        ctx.fillStyle = '#00ff88';
        ctx.font = '26px monospace';
        ctx.fillText('←/→ chip    ↓ live Place clip (records on first view)    G outline', 960, 270);
        ctx.fillStyle = '#ccc';
        ctx.font = '24px monospace';
        ctx.textAlign = 'left';
        ctx.fillText('Project 01 — HDL PARTS', 80, 360);
        CHIP_SPECS.forEach((s, i) => {
            const col = i % 4, row = Math.floor(i / 4);
            ctx.fillText(s.name, 80 + col * 280, 420 + row * 48);
        });
        ctx.fillText('Mimas — chips.mim (Project 01 + 02)', 80, 660);
        mimasSpecs.forEach((s, i) => {
            const col = i % 4, row = Math.floor(i / 4);
            ctx.fillText(s.name, 80 + col * 280, 720 + row * 48);
        });
        ctx.fillStyle = '#888';
        ctx.font = '22px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('Click a name to enter that Place. Truth tables live on each chip slide.', 960, 1020);
    }).toDataURL());
    CHIP_SPECS.forEach((spec, i) => {
        const col = i % 4, row = Math.floor(i / 4);
        const id = findPlaceId(spec.name);
        if (id) title.addHotspot(new Hotspot(70 + col * 280, 390 + row * 48, 260, 44, HotspotAction.place(id)));
    });
    mimasSpecs.forEach((spec, i) => {
        const col = i % 4, row = Math.floor(i / 4);
        const id = findPlaceId(spec.name);
        if (id) title.addHotspot(new Hotspot(70 + col * 280, 690 + row * 48, 260, 44, HotspotAction.place(id)));
    });
    slideshow.addSlide(title);

    const how = new Slide('Loopers');
    how.group = 'how';
    how.groupTitle = 'Loopers';
    how.setBackground(createCanvas('#12141c', (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 56px monospace';
        ctx.textAlign = 'left';
        ctx.fillText('Row-wise hands', 80, 120);
        ctx.fillStyle = '#8ad';
        ctx.font = '28px monospace';
        const lines = [
            'One looper per first-column move — not one rec per later column.',
            'Shared in-port grabs serialize; travel stays parallel.',
            'Last arriver at a gate carries the result onward.',
            'Idle hands skip ahead instead of sitting on the next column.',
            'Fan-out is copy-grab (〃) with an around-path, not a second poke.',
            'TALA keeps unrelated nets off the same corridor as chips grow.',
            'The empty pedal is the spare record slot, not an idle worker.',
            'Mimas: match on Bit is a mux of transistors; calls are nested Places; no loops yet.',
        ];
        lines.forEach((line, i) => ctx.fillText(line, 80, 200 + i * 70));
        ctx.fillStyle = '#888';
        ctx.font = '22px monospace';
        ctx.fillText('↓ on a chip slide records that Place’s loop the first time, then caches it.', 80, 980);
    }).toDataURL());
    slideshow.addSlide(how);

    function chipSlide(name, blurb, tableCode, ports) {
        const spec = ports || CHIP_SPECS.find((s) => s.name === name);
        const slide = new Slide(name);
        slide.group = name;
        slide.groupTitle = name;
        slide.setBackground(createCanvas('#12141c', (ctx) => {
            ctx.fillStyle = '#fff';
            ctx.font = 'bold 64px monospace';
            ctx.textAlign = 'left';
            ctx.fillText(name, 80, 120);
            ctx.fillStyle = '#8ad';
            ctx.font = '28px monospace';
            ctx.fillText(blurb, 80, 180);
            ctx.fillStyle = '#00ff88';
            ctx.font = '24px monospace';
            ctx.fillText(`IN  ${(spec?.inPorts || []).join(', ')}`, 80, 250);
            ctx.fillText(`OUT ${(spec?.outPorts || []).join(', ')}`, 80, 290);
            ctx.fillStyle = '#ffcc00';
            ctx.strokeStyle = '#ffcc00';
            ctx.lineWidth = 2;
            ctx.strokeRect(80, 360, 520, 280);
            ctx.fillText('Truth table (click)', 100, 410);
            ctx.strokeRect(680, 360, 520, 280);
            ctx.fillText('Enter Place (click)', 700, 410);
            ctx.fillStyle = '#888';
            ctx.font = '22px monospace';
            ctx.fillText('↓ live tracking clip from this Place (first view records, then instant).  ←/→ next Place.', 80, 980);
        }).toDataURL());
        if (tableCode) {
            slide.addHotspot(new Hotspot(80, 360, 520, 280, HotspotAction.table(tableCode)));
        }
        const id = findPlaceId(name);
        if (id) slide.addHotspot(new Hotspot(680, 360, 520, 280, HotspotAction.place(id)));
        slideshow.addSlide(slide);
    }

    function tableFromRows(rows) {
        if (!rows?.length) return null;
        const keys = Object.keys(rows[0]);
        const header = `table: ${keys.join(', ')}`;
        const body = rows.map((r) => `  row: ${keys.map((k) => r[k]).join(', ')}`).join('\n');
        return `${header}\n${body}\nend`;
    }

    function tableFromTruth(name) {
        return tableFromRows(CHIP_TRUTH[name]);
    }

    chipSlide('Nand', 'Two series transistors. Default out=1; a 0 overwrites iff a and b are both 1. Wall pockets catch the keep-path.', tableFromTruth('Nand'));
    chipSlide('Not', 'Nand(in, in). Second pin dittos with copy-grab.', tableFromTruth('Not'));
    chipSlide('And', 'Not(Nand(a, b)). Last arriver carries into Not.', tableFromTruth('And'));
    chipSlide('Or', 'Two first-column hands; last arriver carries nand→out.', tableFromTruth('Or'));
    chipSlide('Xor', 'Four first-column hands: a/b to Not and to And.', tableFromTruth('Xor'));
    chipSlide('Mux', 'sel latches a transistor and an inverted one. a/b fall into keep-left pockets; empty pokes no-op.', tableFromTruth('Mux'));
    chipSlide('DMux', 'One transistor routes in into wall pockets; both outs are preloaded with 0 so the silent side still emits.', tableFromTruth('DMux'));
    chipSlide('Not16', '16 independent Nots. Bus is an int 0..65535 (LSB = bit 0).', null);
    chipSlide('And16', 'Bitwise And on two 16-bit buses. Last arriver carries out.', null);
    chipSlide('Or16', 'Bitwise Or on two 16-bit buses.', null);
    chipSlide('Mux16', '16-bit Mux; sel is still 1 bit.', null);
    chipSlide('Or8Way', 'Eight row-wise hands. Last arriver at each Or carries; idle skip ahead.', null);
    chipSlide('Mux4Way16', 'sel is 2 bits. Four data hands + three sel copies, then merge.', null);
    chipSlide('Mux8Way16', 'sel is 3 bits. First-column width workers, not later-column waiters.', null);
    chipSlide('DMux4Way', 'sel is 2 bits. Idle hands take the extra DMux outs.', null);
    chipSlide('DMux8Way', 'sel is 3 bits. Eight 1-bit outputs.', null);

    const demo = new Slide('Demo floor');
    demo.group = 'demo';
    demo.groupTitle = 'Demo floor';
    demo.setBackground(createCanvas('#0e1018', (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 64px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('Project 01 demo Place', 960, 280);
        ctx.fillStyle = '#8ad';
        ctx.font = '32px monospace';
        ctx.fillText('All 16 HDL chips on one floor. Drop the sample values onto a module.', 960, 380);
        ctx.strokeStyle = '#00ff88';
        ctx.lineWidth = 3;
        ctx.strokeRect(660, 520, 600, 200);
        ctx.fillStyle = '#00ff88';
        ctx.fillText('Click to enter the demo floor', 960, 630);
    }).toDataURL());
    const demoId = findPlaceId('Project 01');
    if (demoId) demo.addHotspot(new Hotspot(660, 520, 600, 200, HotspotAction.place(demoId)));
    slideshow.addSlide(demo);

    const mimasCover = new Slide('Mimas');
    mimasCover.group = 'mimas';
    mimasCover.groupTitle = 'Mimas';
    mimasCover.setBackground(createCanvas('#14101c', (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 64px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('Mimas chips.mim', 960, 200);
        ctx.fillStyle = '#c8a0ff';
        ctx.font = '30px monospace';
        ctx.fillText('Combinational Project 01 + 02, compiled to Places', 960, 280);
        ctx.fillStyle = '#ccc';
        ctx.font = '26px monospace';
        ctx.textAlign = 'left';
        const notes = [
            'enum Bit { Lo, Hi }. match on Bit lowers to a mux.',
            'Calls become nested Places (nand/mux are leaf operators).',
            'let names a wire; tuples .0/.1 are out-ports (sum, carry).',
            'Same row-wise loopers and TALA routing as the HDL Places.',
            'Clocked chips (ch. 3 DFF/RAM) are next — not in this subset.',
        ];
        notes.forEach((line, i) => ctx.fillText(line, 120, 400 + i * 70));
    }).toDataURL());
    slideshow.addSlide(mimasCover);

    const mimasBlurb = {
        nand: 'Series transistors. Default 1, overwrite 0 iff both inputs are 1. Wall pockets catch the keep-path.',
        not: 'nand(in, in). Second pin is copy-grab.',
        and: 'not(nand(a, b)).',
        or: 'nand(not(a), not(b)).',
        xor: 'or(and(a, not(b)), and(not(a), b)).',
        mux: 'sel latches a transistor and an inverted one. Keep-left pockets join.',
        dmux: 'One transistor routes in into wall pockets. Silent out is preloaded with 0.',
        mux4: 'Three mux calls. sel0 fan-out uses copy-grab around.',
        half_adder: '(xor(a, b), and(a, b)) → (sum, carry).',
        full_adder: 'Two half_adders and an or. Field .0/.1 select outs.',
        add4: 'Ripple-carry of four bits.',
        inc4: 'add4 with 0001.',
        alu1: '1-bit ALU slice: zx/nx/zy/ny/f/no.',
    };
    for (const spec of mimasSpecs) {
        chipSlide(spec.name, mimasBlurb[spec.name] || 'Compiled from chips.mim.', tableFromRows(MIMAS_TRUTH[spec.name]), spec);
    }

    const mimasDemo = new Slide('Mimas floor');
    mimasDemo.group = 'mimas-demo';
    mimasDemo.groupTitle = 'Mimas floor';
    mimasDemo.setBackground(createCanvas('#0e1018', (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 64px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('Mimas chips demo Place', 960, 280);
        ctx.fillStyle = '#c8a0ff';
        ctx.font = '32px monospace';
        ctx.fillText('All compiled fns as modules on one floor.', 960, 380);
        ctx.strokeStyle = '#00ff88';
        ctx.lineWidth = 3;
        ctx.strokeRect(660, 520, 600, 200);
        ctx.fillStyle = '#00ff88';
        ctx.fillText('Click to enter the Mimas floor', 960, 630);
    }).toDataURL());
    const mimasDemoId = findPlaceId(MIMAS_DEMO_PLACE);
    if (mimasDemoId) mimasDemo.addHotspot(new Hotspot(660, 520, 600, 200, HotspotAction.place(mimasDemoId)));
    slideshow.addSlide(mimasDemo);

    return slideshow;
}

export async function openNand2TetrisSlideshow(opts = {}) {
    const EW = await import('./evalWorld.js');
    await EW.whenWorldReady();
    const findId = (name) => EW.findPlaceIdByName(name);
    const slideshow = createNandPresentation(findId);
    slideshow.ephemeral = true;
    slideshow.editMode = false;
    const {
        addPendingScanSlides, attachLazyPlaceClips, fillPlaceScanSlide, mimasScanSpecs,
    } = await import('./nandPlaceScan.js');
    const only = opts.only;
    const nandSpecs = only?.length ? CHIP_SPECS.filter((s) => only.includes(s.name)) : CHIP_SPECS;
    const mimasSpecs = only?.length
        ? mimasScanSpecs().filter((s) => only.includes(s.name))
        : mimasScanSpecs();
    addPendingScanSlides(slideshow, [...nandSpecs, ...mimasSpecs], findId);
    const viewer = await openSlideshow(slideshow);
    attachLazyPlaceClips(viewer);
    if (opts.preload) {
        for (const slide of slideshow.slides) {
            if (slide.scanSpec && !slide.scanReady) await fillPlaceScanSlide(slide, viewer, slide.scanSpec);
        }
    }
    return viewer;
}

function createDataPresentation() {
    const slideshow = new Slideshow("Data Tables");

    const slide = new Slide("Example Table");
    const canvas = createCanvas('#2a4a4a', (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 72px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('Interactive Data', 960, 200);

        // Table indicator
        ctx.strokeStyle = '#ffcc00';
        ctx.lineWidth = 5;
        ctx.strokeRect(300, 400, 1320, 400);

        ctx.fillStyle = '#ffcc00';
        ctx.font = '48px monospace';
        ctx.fillText('Click here to see data table →', 960, 620);
    });
    slide.setBackground(canvas.toDataURL());

    // Add table hotspot
    slide.addHotspot(new Hotspot(
        300, 400, 1320, 400,
        HotspotAction.table(`table: name, age, language
  row: "Alice", 25, "Pyret"
  row: "Bob", 30, "JavaScript"
  row: "Charlie", 22, "Python"
  row: "Diana", 28, "Rust"
  row: "Eve", 26, "Go"
end`)
    ));

    slideshow.addSlide(slide);

    return slideshow;
}

// Helper to create canvas
function createCanvas(bgColor, drawFn) {
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');

    // Background
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Custom drawing
    if (drawFn) {
        drawFn(ctx);
    }

    return canvas;
}
