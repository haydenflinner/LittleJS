/**
 * Whole-world backup helpers (file + local sqlite via the dev server).
 * No LittleJS imports — keep this loadable in Node tests.
 */

export function isWorldDocument(data) {
    return data != null && typeof data === 'object' && Array.isArray(data.levels);
}

export function isSnapshotDocument(data) {
    return data != null && typeof data === 'object' && Array.isArray(data.objects) && !Array.isArray(data.levels);
}

/** Drop Place thumbnails (data-URL screenshots) — they dominate bytes and are not the work. */
export function cloneWorldStrippingThumbnails(world) {
    const copy = JSON.parse(JSON.stringify(world));
    for (const level of copy.levels || []) level.thumbnail = null;
    return copy;
}

export async function sha256Hex(bytes) {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function gzipUtf8(str) {
    if (typeof CompressionStream === 'undefined') {
        return new TextEncoder().encode(str);
    }
    const stream = new Blob([new TextEncoder().encode(str)]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzipUtf8(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof DecompressionStream === 'undefined' || u8.length < 2 || u8[0] !== 0x1f || u8[1] !== 0x8b) {
        return new TextDecoder().decode(u8);
    }
    const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

export function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
}

export function pickJsonFile() {
    return new Promise((resolve, reject) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'application/json,.json';
        input.onchange = () => {
            const file = input.files?.[0];
            if (!file) { resolve(null); return; }
            const reader = new FileReader();
            reader.onload = () => {
                try { resolve(JSON.parse(reader.result)); }
                catch (e) { reject(e); }
            };
            reader.onerror = () => reject(reader.error);
            reader.readAsText(file);
        };
        input.click();
    });
}

export async function fetchBackupStatus() {
    const res = await fetch('/api/world/sqlite/status');
    if (!res.ok) return { configured: false };
    return res.json();
}

/** @deprecated use fetchBackupStatus */
export const fetchS2Status = fetchBackupStatus;

export async function pushWorldGzip(gzipBytes, kind = 'auto') {
    const res = await fetch(`/api/world/sqlite?kind=${encodeURIComponent(kind)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: gzipBytes,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.error || `sqlite push failed (${res.status})`);
        err.status = res.status;
        err.payload = data;
        throw err;
    }
    return data;
}

export async function pullWorldGzip(kind = 'auto') {
    const res = await fetch(`/api/world/sqlite?kind=${encodeURIComponent(kind)}`);
    if (res.status === 404) return null;
    if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const err = new Error(data.error || `sqlite pull failed (${res.status})`);
        err.status = res.status;
        throw err;
    }
    return new Uint8Array(await res.arrayBuffer());
}

export async function deleteBackupKind(kind) {
    const res = await fetch(`/api/world/sqlite?kind=${encodeURIComponent(kind)}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.error || `sqlite delete failed (${res.status})`);
        err.status = res.status;
        throw err;
    }
    return data;
}
