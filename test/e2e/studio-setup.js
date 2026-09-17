// CAD workspace for the fast-feedback-loop skill.
// Loaded by the page as /test/e2e/studio-setup.js (not Node). Only import() /examples/game/... URLs.
// Replace studioSetup() body; keep the helpers. Harness checkpoints, unmutes, plays one bar, screenshots.

export async function studioSetup() {
    const LJS = window.__LJS;
    if (typeof LJS.setDebugWatermark === 'function') LJS.setDebugWatermark(false);
    const EW = await import('/examples/game/evalWorld.js');
    const { mouseRecorderSystem } = await import('/examples/game/mouseRecorderSystem.js');
    const { LOOPER_HUES } = await import('/examples/game/looperSystem.js');
    const { musicTiming } = await import('/examples/game/musicTiming.js');
    const { LogicalFunctionObject, LogicalListObject } = await import('/examples/game/logicalObjects.js');
    const { objectRegistry } = await import('/examples/game/objectRegistry.js');
    const { busInValue } = await import('/examples/game/nand2tetris.js');

    await EW.whenWorldReady();
    EW.clearAllEvalWorldObjects();
    const gw = EW.getEvalWorldContext().gameWorld;
    EW.setReplayGrabNearby(false);
    EW.setArrangementPanelOpen(false);
    EW.setEvalWorldChromeHidden(true);

    const place = EW.createPlace('studio');
    if (!EW.enterPlace(place.id)) return { ok: false, error: 'enterPlace failed' };

    const LOOP = 12;
    const pin = (o) => { if (o && typeof o.setPinned === 'function') o.setPinned(true); return o; };

    function pinList(pos, size) {
        const list = new LogicalListObject(LJS.vec2(pos.x, pos.y), LJS.vec2(size, size));
        objectRegistry.addObjectToAppropriateCollection(list, gw);
        list.setPinned(true);
        return list;
    }

    function bitOp(n, pos) {
        const fn = new LogicalFunctionObject(LJS.vec2(pos.x, pos.y), LJS.vec2(2.7, 1.4), ['in'], `__evalWorldBit${n}`, `bit${n}`);
        objectRegistry.addObjectToAppropriateCollection(fn, gw);
        fn.setPinned(true);
        return fn;
    }

    function inSlot(obj, name) {
        return obj._portLayout().inSlots.find((s) => s.name === name).pos;
    }
    function outSlot(obj, name = 'out') {
        const slots = obj._portLayout().outSlots;
        return (slots.find((s) => s.name === name) || slots[0]).pos;
    }
    function destHold(dest, destPort) {
        if (dest.type === 'out' || dest.type === 'in' || dest.type === 'list') return { x: dest.pos.x, y: dest.pos.y };
        const to = inSlot(dest, destPort);
        return { x: to.x + 0.95, y: to.y };
    }
    function approachX(dest) {
        return dest.pos.x - dest.size.x / 2 - 1.2;
    }
    function approachPts(from, dest, destPort, railX) {
        const to = destHold(dest, destPort);
        if (dest.type === 'out' || dest.type === 'in' || dest.type === 'list') {
            const ax = to.x - 1.4;
            return [from, { x: ax, y: from.y }, { x: ax, y: to.y }, to];
        }
        const ax = approachX(dest);
        const fx = railX ?? (ax - 2.4);
        return [from, { x: fx, y: from.y }, { x: fx, y: to.y }, { x: ax, y: to.y }, to];
    }
    function pathLen(pts) {
        let d = 0;
        for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        return Math.max(0.5, d / 12);
    }
    function bucket(t = 0.2) { return { events: [], spawns: [], t }; }
    function aroundPts(src, dest, destPort) {
        const from = src.pos;
        const to = destHold(dest, destPort);
        const marginX = Math.max(1.2, from.x - 2.4);
        const hw = dest.size.x / 2;
        const hh = dest.size.y / 2;
        const ax = dest.pos.x - hw - 1.2;
        const fx = ax - 2.4;
        const railY = Math.max(1.5, dest.pos.y - hh - 2.2);
        return [
            from,
            { x: marginX, y: from.y },
            { x: marginX, y: railY },
            { x: fx, y: railY },
            { x: fx, y: to.y },
            { x: ax, y: to.y },
            to,
        ];
    }
    function feed(b, src, dest, destPort, tool = 'poke', via = null) {
        const from = src.pos;
        const pts = via === 'around' ? aroundPts(src, dest, destPort) : approachPts(from, dest, destPort);
        appendStroke(b, pts, tool, pathLen(pts), 0.45);
    }
    function popOut(b, src, srcPort, gap = 0.7) {
        const from = outSlot(src, srcPort);
        const t0 = appendStroke(b, [from, from], 'poke', 0.12, 0.18, gap);
        b.spawns.push({ x: from.x, y: from.y, kind: 'module-out', payload: srcPort, timestamp: t0 });
        return t0;
    }
    function rec(b, schedule) {
        addRec(mouseRecorderSystem, {
            mouseEvents: b.events,
            spawnEvents: b.spawns,
            loop: LOOP,
            schedule,
            hue: LOOPER_HUES[mouseRecorderSystem.getState().allRecordings.length % LOOPER_HUES.length],
        });
    }

    function carry(b, src, srcPort, dest, destPort, gap = 0.7, railX) {
        const from = outSlot(src, srcPort);
        const pts = [from, from, ...approachPts(from, dest, destPort, railX).slice(1)];
        const hold = dest.type === 'out' ? 0.85 : 0.45;
        const t0 = appendStroke(b, pts, 'poke', pathLen(pts), hold, gap);
        b.spawns.push({ x: from.x, y: from.y, kind: 'module-out', payload: srcPort, timestamp: t0 });
        return t0;
    }

    // Mux4 PARTS: three Mux16 + bit0/bit1. This bar: data + one delayed sel last-mile on the top leaf.
    const ins = {
        a: pin(EW.spawnInPortAtCursor(LJS.vec2(5.5, 20.0), gw, 'a')),
        b: pin(EW.spawnInPortAtCursor(LJS.vec2(5.5, 17.4), gw, 'b')),
        c: pin(EW.spawnInPortAtCursor(LJS.vec2(5.5, 14.0), gw, 'c')),
        d: pin(EW.spawnInPortAtCursor(LJS.vec2(5.5, 11.4), gw, 'd')),
        sel: pin(EW.spawnInPortAtCursor(LJS.vec2(5.5, 8.2), gw, 'sel')),
    };
    ins.a.inValue = busInValue('Mux4Way16', 'a', 1);
    ins.b.inValue = busInValue('Mux4Way16', 'b', 2);
    ins.c.inValue = busInValue('Mux4Way16', 'c', 4);
    ins.d.inValue = busInValue('Mux4Way16', 'd', 8);
    ins.sel.inValue = 2; // bit0=0, bit1=1 → pick c → 4

    const mAB = pin(EW.spawnModuleAtCursor(LJS.vec2(20, 18.7), 'Mux16', gw));
    const mCD = pin(EW.spawnModuleAtCursor(LJS.vec2(20, 12.7), 'Mux16', gw));
    const mOut = pin(EW.spawnModuleAtCursor(LJS.vec2(32, 15.7), 'Mux16', gw));
    const outPort = pin(EW.spawnOutPortAtCursor(LJS.vec2(38, 15.7), gw, 'out'));

    // Vertical bit0 column *below* sel. Same y as sel (8.2 vs 8.4) made the
    // sel→bit1 stroke run through the top bit0; out-of-bit0 then looked like
    // it was feeding bit1.
    const BIT_DY = 2.2;
    const b0 = bitOp(0, { x: 10.5, y: 6.0 });
    const b0cd = bitOp(0, { x: 10.5, y: 6.0 - BIT_DY });
    const b1 = bitOp(1, { x: 24, y: 2.2 });
    const b0Rail = b0.pos.x + b0.size.x / 2 + 0.4;

    musicTiming.setBarDuration(LOOP);
    LJS.setCameraPos(LJS.vec2(18, 11));
    if (typeof LJS.setCameraScale === 'function') LJS.setCameraScale(18);

    const once = { startBar: 0, endBar: 1 };
    for (const [src, dest, port] of [
        [ins.a, mAB, 'a'], [ins.b, mAB, 'b'],
        [ins.c, mCD, 'a'], [ins.d, mCD, 'b'],
    ]) {
        const b = bucket(0.2);
        feed(b, src, dest, port);
        rec(b, once);
    }

    const sel0 = bucket(0.2);
    feed(sel0, ins.sel, b0, 'in');
    rec(sel0, once);
    const sel0b = bucket(1.6);
    feed(sel0b, ins.sel, b0cd, 'in', 'copy-grab');
    rec(sel0b, once);

    const seatAB = bucket(4.6);
    carry(seatAB, b0, 'out', mAB, 'sel', 0.15, b0Rail);
    rec(seatAB, once);
    const seatCD = bucket(5.8);
    carry(seatCD, b0cd, 'out', mCD, 'sel', 0.15, b0Rail);
    rec(seatCD, once);

    const sel1 = bucket(4.2);
    feed(sel1, ins.sel, b1, 'in', 'copy-grab', 'around');
    rec(sel1, once);

    const joinA = bucket(6.8);
    carry(joinA, mAB, 'out', mOut, 'a', 0.15, 26.2);
    rec(joinA, once);
    const joinSel = bucket(7.6);
    carry(joinSel, b1, 'out', mOut, 'sel', 0.15, 28.4);
    rec(joinSel, once);
    const joinB = bucket(8.6);
    carry(joinB, mCD, 'out', mOut, 'b', 0.15, 27.0);
    rec(joinB, once);
    const toOut = bucket(10.2);
    carry(toOut, mOut, 'out', outPort, 'out', 0.15);
    rec(toOut, once);

    return {
        ok: true,
        barDuration: LOOP,
        camera: { x: 18, y: 11 },
        note: 'Mux4Way16: vertical bit0 column, out-face pad. demo sel=2 → out=4',
        expect: 4,
    };
}

export function stroke(points, t0, tool, travel, hold) {
    const events = [];
    const segs = points.length - 1;
    const per = travel / segs;
    events.push({
        x: points[0].x, y: points[0].y, dt: 0,
        isPressed: true, isReleased: false, timestamp: t0, mouseHeld: true, tool,
    });
    let t = t0;
    for (let s = 0; s < segs; s++) {
        const a = points[s], b = points[s + 1];
        const steps = Math.max(6, Math.round(per * 60));
        for (let i = 1; i <= steps; i++) {
            const u = i / steps;
            t = t0 + s * per + u * per;
            events.push({
                x: a.x + (b.x - a.x) * u,
                y: a.y + (b.y - a.y) * u,
                dt: per / steps,
                isPressed: false, isReleased: false, timestamp: t, mouseHeld: true,
            });
        }
    }
    const holdSteps = Math.max(4, Math.round(hold * 60));
    const last = points[points.length - 1];
    for (let i = 1; i <= holdSteps; i++) {
        t += hold / holdSteps;
        events.push({
            x: last.x, y: last.y, dt: hold / holdSteps,
            isPressed: false, isReleased: false, timestamp: t, mouseHeld: true,
        });
    }
    events.push({
        x: last.x, y: last.y, dt: 0,
        isPressed: false, isReleased: true, timestamp: t + 0.02, mouseHeld: false,
    });
    return events;
}

// One recording = one cursor: a new press is ignored while still held.
export function appendStroke(bucket, points, tool, travel, hold, gap = 0.15) {
    const t0 = bucket.t + gap;
    bucket.events.push(...stroke(points, t0, tool, travel, hold));
    bucket.t = t0 + travel + hold + 0.05;
    return t0;
}

export function addRec(mouseRecorderSystem, { mouseEvents, spawnEvents = [], loop, schedule, hue }) {
    for (const r of mouseRecorderSystem.getState().allRecordings) r.muted = true;
    const idx = mouseRecorderSystem.getState().allRecordings.length;
    mouseRecorderSystem.insertRecordingAtIndex(idx, { mouseEvents, spawnEvents });
    const rec = mouseRecorderSystem.getState().allRecordings[idx];
    rec.loopDuration = loop;
    rec.sourceDuration = loop;
    rec.startTotalTime = 0;
    rec.trailHue = hue;
    rec.muted = true; // don't play while authoring; muted is not snapshotted
    if (schedule) rec.schedule = schedule;
    return rec;
}

export const leftOf = (p) => ({ x: p.x - 1.4, y: p.y });
