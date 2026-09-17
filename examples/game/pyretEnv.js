/**
 * pyretEnv.js — one persistent, shared Pyret program for the whole EvalWorld session.
 *
 * PyretObjects in the game don't hold decoded JS values. pyret-embed's only "read a result
 * back" primitive (`runInteractionResult`) scrapes the REPL's *printed* DOM output as text —
 * there is no channel for getting a real structured value (e.g. a table's rows) out of the
 * iframe. So instead, every PyretObject holds a Pyret variable name bound in this one growing
 * program; "evaluating" a PyretCodeObject just appends more definitions and asks for a fresh
 * variable's printed form. Real data always stays inside the embed — physical game objects are
 * labeled references into it, not JS copies of it.
 */

// Local build of the real Pyret editor (same path examples/game/pyretMinigame.js already uses
// successfully) — not the remote CPO fallback pyret-embed defaults to, so this doesn't depend
// on an external hosted service.
const EMBED_SRC = '../../node_modules/pyret-embed/dist/build/web/editor.embed.html#footerStyle=hide&warnOnExit=false';
const RESULT_TIMEOUT_MS = 15000;

let _embedPromise = null;
let _definitions = `import gdrive-sheets as GS\nimport data-source as DS\n`;
let _varCounter = 0;

// Every call mutates the single shared `_definitions` string; serialize so two evaluations
// started close together (e.g. grabbing from two TableFactory objects in quick succession)
// can't interleave their appends.
let _queue = Promise.resolve();
function _enqueue(fn) {
    const result = _queue.then(fn, fn);
    _queue = result.then(() => {}, () => {}); // keep the chain alive past a rejection
    return result;
}

function _ensureEmbed() {
    if (!_embedPromise) {
        _embedPromise = (async () => {
            const { makeEmbed } = await import('../../node_modules/pyret-embed/dist/pyret.js');
            const container = document.createElement('div');
            // Off-screen but genuinely laid out (not display:none) — iframes are unreliable
            // when never given real layout dimensions.
            container.style.cssText = 'position:fixed; left:-9999px; top:0; width:640px; height:480px;';
            document.body.appendChild(container);
            const embed = await makeEmbed('evalworld-pyret-' + Math.random().toString(36).slice(2, 9), container, EMBED_SRC);
            embed.sendReset({
                definitionsAtLastRun: false,
                interactionsSinceLastRun: [],
                editorContents: _definitions,
                replContents: '',
            });
            return embed;
        })();
    }
    return _embedPromise;
}

/** A fresh, unique Pyret-identifier-safe variable name for binding a new result. */
export function freshVarName(prefix) {
    return `${(prefix || 'v').replace(/[^a-zA-Z0-9-]/g, '')}_${++_varCounter}`;
}

function _withTimeout(promise, ms, message) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
    ]);
}

// pyret-embed gives no structured success/failure signal for a definition — only printed
// HTML either way. Empirically (verified directly against the real embed): a successful
// result is always wrapped in a `.replOutput`/`.replTextOutput` span (tables additionally nest
// a real `table.pyret-table` with `<thead>`/`<tbody>` inside `.replOutput`); an error has
// neither — it's just plain message text. That structural marker is far more reliable than
// pattern-matching error message wording, which Pyret doesn't guarantee to keep stable.
function _extractResult(htmls) {
    const container = document.createElement('div');
    container.innerHTML = (htmls || []).join('');
    container.querySelectorAll('.trace').forEach(el => el.remove()); // stepper-link UI chrome, not the value

    if (!container.querySelector('.replOutput, .replTextOutput')) {
        return { ok: false, error: container.textContent.trim() };
    }

    const table = container.querySelector('table.pyret-table');
    if (table) {
        const rows = [...table.querySelectorAll('tr')].map(tr =>
            [...tr.children].map(c => c.textContent.trim()).join(' | ')
        );
        return { ok: true, display: rows.join('\n') };
    }
    return { ok: true, display: container.textContent.trim() };
}

/**
 * Append `${varName} = ${pyretSource}` to the shared program, run it, and return a printed
 * snapshot of the new variable's value for display. Real data stays inside the embed. On any
 * failure (embed load, timeout, Pyret error), the shared program is rolled back so a broken
 * definition doesn't poison later evaluations.
 * @param {string} varName
 * @param {string} pyretSource
 * @returns {Promise<{ok: true, display: string} | {ok: false, error: string}>}
 */
export function definePyretVariable(varName, pyretSource) {
    return _enqueue(async () => {
        const before = _definitions;
        try {
            const embed = await _withTimeout(_ensureEmbed(), RESULT_TIMEOUT_MS, 'Pyret embed failed to load');
            _definitions = before + `${varName} =\n${pyretSource}\n`;
            embed.sendReset({
                definitionsAtLastRun: false,
                interactionsSinceLastRun: [],
                editorContents: _definitions,
                replContents: '',
            });
            embed.runDefinitions();
            embed.setInteractions(varName);
            const raw = await _withTimeout(embed.runInteractionResult(), RESULT_TIMEOUT_MS, 'Pyret evaluation timed out');
            const { htmls } = JSON.parse(raw);
            const result = _extractResult(htmls);
            if (!result.ok) _definitions = before;
            return result;
        } catch (e) {
            _definitions = before;
            return { ok: false, error: e?.message ?? String(e) };
        }
    });
}

/** Shared Pyret program is Place world, not session chrome. */
export function serializePyretProgram() {
    return { definitions: _definitions, varCounter: _varCounter };
}

export function restorePyretProgram(state) {
    if (!state || typeof state.definitions !== 'string') return;
    _definitions = state.definitions;
    if (typeof state.varCounter === 'number') _varCounter = state.varCounter;
    if (_embedPromise) {
        _embedPromise.then((embed) => {
            embed.sendReset({
                definitionsAtLastRun: false,
                interactionsSinceLastRun: [],
                editorContents: _definitions,
                replContents: '',
            });
        }).catch(() => {
            _embedPromise = null;
        });
    }
}
