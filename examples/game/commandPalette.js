/**
 * Command palette: SPC opens a fuzzy-search overlay. Enter runs the selected command.
 * Commands are registered from game.js (or elsewhere) via registerCommand().
 */

'use strict';

/** @type {{ id: string, label: string, keys: string|null, run: (arg?: string) => void }[]} */
const commands = [];
/** @type {{ label: string, run: (runArg?: string, isRepeat?: boolean) => void }|null} - last command run from the palette (for double-tap SPC repeat) */
let lastRunCommand = null;
let containerEl = null;
let inputEl = null;
let listEl = null;
let selectedIndex = 0;
let open = false;
/** When true, game should not open palette on this frame's Space (we closed via SPC rerun). */
let spaceConsumedForRerun = false;

/**
 * Register a command for the palette.
 * @param {string} id - Unique id used for fuzzy match (e.g. 'msg', 'clear-all-objects')
 * @param {string} label - Human-readable label (e.g. 'Message / type value')
 * @param {string|null} keys - Key hint (e.g. 'M', 'P')
 * @param {(arg?: string, isRepeat?: boolean) => void} run - Callback to run when command is chosen; isRepeat true when SPC SPC rerun
 */
export function registerCommand(id, label, keys, run) {
    commands.push({ id, label, keys, run });
}

/** Returns true if the palette is currently open. */
export function isOpen() {
    return open;
}

/**
 * If the palette just closed due to SPC rerun, returns true and clears the flag so game won't re-open on same Space.
 * @returns {boolean}
 */
export function consumeSpaceOpenIfRerun() {
    if (!spaceConsumedForRerun) return false;
    spaceConsumedForRerun = false;
    return true;
}

/**
 * Run the last command that was executed from the palette (e.g. for double-tap SPC repeat).
 * @param {boolean} [isRepeat=true] - pass true so commands can insert last value instead of re-picking
 * @returns {boolean} true if a command was run, false if there was no previous command
 */
export function runLastCommand(isRepeat = true) {
    if (!lastRunCommand) return false;
    lastRunCommand.run(undefined, isRepeat);
    return true;
}

/**
 * Run the last command, flash the "rerun" hint row, and close the palette (for double-tap SPC).
 * @returns {boolean} true if a command was run and palette was closed, false otherwise
 */
export function runLastCommandAndCloseWithFlash() {
    if (!lastRunCommand || !open || !listEl) return false;
    const rerunRow = listEl.querySelector('[data-rerun-hint="true"]');
    if (rerunRow) rerunRow.classList.add('command-palette-rerun-flash');
    lastRunCommand.run(undefined, true);
    close();
    return true;
}

/**
 * Fuzzy match: query chars must appear in order in text (case-insensitive).
 * @param {string} text
 * @param {string} query
 * @returns {boolean}
 */
function fuzzyMatch(text, query) {
    const t = text.toLowerCase();
    const q = query.toLowerCase();
    let j = 0;
    for (let i = 0; i < t.length && j < q.length; i++) {
        if (t[i] === q[j]) j++;
    }
    return j === q.length;
}

/**
 * Parse input into a command search query and (optional) argument string.
 * Arg mode is enabled only when the first token exactly matches a command id.
 * This preserves multi-word fuzzy search for normal usage (e.g. "save snapshot").
 * @param {string} raw
 * @returns {{ searchQuery: string, argCommandId: string|null, argString: string }}
 */
function parsePaletteInput(raw) {
    const full = (raw ?? '').trim();
    if (!full) return { searchQuery: '', argCommandId: null, argString: '' };
    const spaceIdx = full.search(/\s/);
    if (spaceIdx === -1) return { searchQuery: full, argCommandId: null, argString: '' };
    const first = full.slice(0, spaceIdx).trim();
    const rest = full.slice(spaceIdx).trim();
    const match = commands.find(c => c.id.toLowerCase() === first.toLowerCase());
    if (!match) return { searchQuery: full, argCommandId: null, argString: '' };
    return { searchQuery: match.id, argCommandId: match.id.toLowerCase(), argString: rest };
}

/**
 * Score for sort: higher = better match. Prefer exact id, then id prefix, then label prefix, then label order.
 * @param {{ id: string, label: string }} c
 * @param {string} q - trimmed lowercase query
 * @returns {number}
 */
function matchScore(c, q) {
    const idLower = c.id.toLowerCase();
    const labelLower = c.label.toLowerCase();
    if (idLower === q) return 3;
    if (idLower.startsWith(q)) return 2;
    if (labelLower.startsWith(q)) return 1;
    return 0;
}

/**
 * Filter and sort commands by query. Empty query returns all (sorted by label).
 * When query is non-empty, matches are ordered by match quality (exact/prefix id first) then label.
 * @param {string} query
 * @returns {{ id: string, label: string, keys: string|null, run: (arg?: string) => void }[]}
 */
function filterCommands(query) {
    const q = query.trim();
    if (!q) return [...commands].sort((a, b) => a.label.localeCompare(b.label));
    const qLower = q.toLowerCase();
    return commands
        .filter(c => fuzzyMatch(c.id + ' ' + c.label, q))
        .sort((a, b) => {
            const scoreA = matchScore(a, qLower);
            const scoreB = matchScore(b, qLower);
            if (scoreB !== scoreA) return scoreB - scoreA; // higher score first
            return a.label.localeCompare(b.label);
        });
}

/**
 * List shown in the palette: when eligible, first item is "Press SPC to rerun <last cmd>".
 * @param {string} rawQuery
 * @returns {{ id?: string, label: string, keys: string|null, run: (arg?: string) => void, isRerunHint?: boolean }[]}
 */
function getDisplayMatches(rawQuery) {
    const { searchQuery } = parsePaletteInput(rawQuery);
    const list = filterCommands(searchQuery);
    if (!lastRunCommand || rawQuery.trim() !== '') return list;
    const rerunEntry = {
        id: '__rerun__',
        label: `Press SPC to rerun: ${lastRunCommand.label}`,
        keys: 'SPC',
        run: () => { lastRunCommand.run(undefined, true); close(); },
        isRerunHint: true,
    };
    return [rerunEntry, ...list];
}

function ensureDOM() {
    if (containerEl) return;
    const wrap = document.createElement('div');
    wrap.setAttribute('aria-hidden', 'true');
    Object.assign(wrap.style, {
        position: 'fixed',
        inset: '0',
        zIndex: '20000',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: 'min(120px, 15vh)',
        boxSizing: 'border-box',
        background: 'rgba(0,0,0,0.5)',
        backdropFilter: 'blur(4px)',
        fontFamily: 'system-ui, "SF Pro Display", -apple-system, sans-serif',
        visibility: 'hidden',
        opacity: '0',
        transition: 'opacity 0.12s ease, visibility 0.12s ease',
    });
    const box = document.createElement('div');
    Object.assign(box.style, {
        width: 'min(420px, calc(100vw - 32px))',
        maxHeight: 'min(420px, 70vh)',
        background: 'linear-gradient(165deg, #1a1d24 0%, #13151a 100%)',
        borderRadius: '12px',
        boxShadow: '0 24px 48px rgba(0,0,0,0.4), 0 0 0 1px rgba(255,255,255,0.06)',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
    });
    const input = document.createElement('input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.placeholder = 'Type to search commands…';
    input.setAttribute('aria-label', 'Search commands');
    Object.assign(input.style, {
        width: '100%',
        padding: '14px 18px',
        fontSize: '16px',
        lineHeight: '1.4',
        border: 'none',
        outline: 'none',
        background: 'rgba(255,255,255,0.04)',
        color: '#e6e9ef',
        boxSizing: 'border-box',
        fontFamily: 'inherit',
        borderBottom: '1px solid rgba(255,255,255,0.08)',
    });
    const list = document.createElement('div');
    Object.assign(list.style, {
        overflowY: 'auto',
        flex: '1',
        padding: '6px 0',
        maxHeight: '320px',
    });
    const styleEl = document.createElement('style');
    styleEl.textContent = `
        .command-palette-rerun-flash {
            background: rgba(255, 220, 100, 0.5) !important;
            animation: command-palette-rerun-flash 0.12s ease-out;
        }
        @keyframes command-palette-rerun-flash {
            0% { background: rgba(255, 240, 160, 0.9) !important; }
            100% { background: rgba(255, 220, 100, 0.5) !important; }
        }
    `;
    document.head.appendChild(styleEl);
    wrap.appendChild(box);
    box.appendChild(input);
    box.appendChild(list);
    document.body.appendChild(wrap);
    containerEl = wrap;
    inputEl = input;
    listEl = list;

    wrap.addEventListener('click', (e) => {
        if (e.target === wrap) close();
    });
    box.addEventListener('click', (e) => e.stopPropagation());

    input.addEventListener('input', () => {
        selectedIndex = 0;
        renderList();
    });
    input.addEventListener('keydown', (e) => {
        const matches = getDisplayMatches(input.value);
        if (e.key === 'Escape') {
            e.preventDefault();
            close();
        } else if (e.key === ' ') {
            // SPC when rerun hint is first and selected: retrigger last command and close (SPC SPC)
            const first = matches[0];
            if (first?.isRerunHint && selectedIndex === 0 && lastRunCommand) {
                e.preventDefault();
                spaceConsumedForRerun = true; // so game update doesn't re-open palette on same Space
                const rerunRow = listEl.querySelector('[data-rerun-hint="true"]');
                if (rerunRow) rerunRow.classList.add('command-palette-rerun-flash');
                lastRunCommand.run(undefined, true);
                close();
            }
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (matches.length > 0) {
                const idx = Math.min(selectedIndex, matches.length - 1);
                const cmd = matches[idx];
                const parsed = parsePaletteInput(input.value);
                const useArg = !cmd.isRerunHint && !!parsed.argCommandId && (cmd.id?.toLowerCase?.() === parsed.argCommandId);
                const arg = useArg ? parsed.argString : '';
                if (!cmd.isRerunHint) {
                    const capturedArg = arg;
                    lastRunCommand = {
                        label: arg ? `${cmd.id} ${arg}` : cmd.label,
                        run: (runArg, isRepeat) => cmd.run(runArg ?? capturedArg, isRepeat)
                    };
                }
                close();
                if (cmd.isRerunHint) cmd.run(undefined, true);
                else cmd.run(arg);
            }
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            selectedIndex = (selectedIndex + 1) % Math.max(1, matches.length);
            renderList();
            scrollSelectedIntoView();
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            selectedIndex = matches.length ? (selectedIndex - 1 + matches.length) % matches.length : 0;
            renderList();
            scrollSelectedIntoView();
        }
    });
}

function renderList() {
    const query = inputEl.value.trim();
    const matches = getDisplayMatches(query);
    selectedIndex = Math.min(selectedIndex, Math.max(0, matches.length - 1));
    listEl.innerHTML = '';
    matches.forEach((cmd, i) => {
        const row = document.createElement('div');
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', i === selectedIndex ? 'true' : 'false');
        if (cmd.isRerunHint) row.setAttribute('data-rerun-hint', 'true');
        const isSelected = i === selectedIndex;
        const isRerun = !!cmd.isRerunHint;
        const bg = isRerun ? 'rgba(255, 200, 80, 0.18)' : (isSelected ? 'rgba(99, 179, 237, 0.2)' : 'transparent');
        const fg = isRerun ? '#f0e6b0' : (isSelected ? '#fff' : '#b4b9c4');
        Object.assign(row.style, {
            padding: '10px 18px',
            fontSize: '14px',
            lineHeight: '1.35',
            color: fg,
            background: bg,
            cursor: 'default',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
        });
        const labelSpan = document.createElement('span');
        labelSpan.textContent = cmd.label;
        const keysSpan = document.createElement('span');
        keysSpan.textContent = cmd.keys || '';
        Object.assign(keysSpan.style, {
            fontSize: '12px',
            color: isRerun ? 'rgba(255, 220, 140, 0.95)' : (isSelected ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.4)'),
            fontFamily: 'ui-monospace, monospace',
        });
        row.appendChild(labelSpan);
        row.appendChild(keysSpan);
        listEl.appendChild(row);
    });
}

function scrollSelectedIntoView() {
    const children = listEl.children;
    if (selectedIndex >= 0 && selectedIndex < children.length) {
        children[selectedIndex].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
}

export function openPalette() {
    ensureDOM();
    open = true;
    containerEl.style.visibility = 'visible';
    containerEl.style.opacity = '1';
    inputEl.value = '';
    selectedIndex = 0;
    renderList();
    // Defer focus so the overlay is painted first; otherwise focus can fail on reopen (e.g. after blur).
    requestAnimationFrame(() => {
        if (open && inputEl) inputEl.focus();
    });
}

export function close() {
    if (!containerEl) return;
    open = false;
    containerEl.style.visibility = 'hidden';
    containerEl.style.opacity = '0';
    inputEl.blur();
}
