/**
 * Slideshow UI Components
 * - Modal dialogs for hotspot creation
 * - Integration with PyretMinigame
 * - DataTables for table visualization
 * - Clean, polished interface
 */

import { HotspotActionType, HotspotAction } from './slideshowSystem.js';

// Lazy load PyretMinigame to avoid circular dependencies
let PyretMinigame, PyretPrograms;

async function loadPyretMinigame() {
    if (!PyretMinigame) {
        const module = await import('./pyretMinigame.js');
        PyretMinigame = module.PyretMinigame;
        PyretPrograms = module.PyretPrograms;
    }
}

const DATATABLES_CSS = new URL('./vendor/datatables/datatables.min.css', import.meta.url).href;
const DATATABLES_JS = new URL('./vendor/datatables/datatables.min.js', import.meta.url).href;

let _dataTablesPromise = null;

function loadDataTables() {
    if (typeof window !== 'undefined' && window.DataTable) return Promise.resolve(window.DataTable);
    if (_dataTablesPromise) return _dataTablesPromise;
    _dataTablesPromise = new Promise((resolve, reject) => {
        if (!document.querySelector(`link[href="${DATATABLES_CSS}"]`)) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = DATATABLES_CSS;
            document.head.appendChild(link);
        }
        const script = document.createElement('script');
        script.src = DATATABLES_JS;
        script.onload = () => {
            if (window.DataTable) resolve(window.DataTable);
            else reject(new Error('DataTables loaded but window.DataTable is missing'));
        };
        script.onerror = () => {
            _dataTablesPromise = null;
            reject(new Error('Failed to load local DataTables'));
        };
        document.head.appendChild(script);
    });
    return _dataTablesPromise;
}

// ============================================================================
// MODAL SYSTEM
// ============================================================================

export class Modal {
    constructor(title) {
        this.title = title;
        this.callbacks = {};

        // Create modal overlay
        this.overlay = document.createElement('div');
        this.overlay.className = 'modal-overlay';
        this.overlay.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.8);
            display: none;
            justify-content: center;
            align-items: center;
            z-index: 3000;
        `;

        // Create modal content
        this.modal = document.createElement('div');
        this.modal.className = 'modal-content';
        this.modal.style.cssText = `
            background: #2a2a2a;
            border-radius: 8px;
            padding: 20px;
            max-width: 600px;
            width: 90%;
            max-height: 80vh;
            overflow-y: auto;
            box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5);
        `;

        // Title
        this.titleElement = document.createElement('h2');
        this.titleElement.textContent = title;
        this.titleElement.style.cssText = `
            margin: 0 0 20px 0;
            color: #4a9eff;
            font-family: monospace;
        `;
        this.modal.appendChild(this.titleElement);

        // Content area
        this.content = document.createElement('div');
        this.content.className = 'modal-body';
        this.modal.appendChild(this.content);

        // Button container
        this.buttonContainer = document.createElement('div');
        this.buttonContainer.style.cssText = `
            margin-top: 20px;
            display: flex;
            justify-content: flex-end;
            gap: 10px;
        `;
        this.modal.appendChild(this.buttonContainer);

        this.overlay.appendChild(this.modal);
        document.body.appendChild(this.overlay);

        // Close on overlay click
        this.overlay.addEventListener('click', (e) => {
            if (e.target === this.overlay) {
                this.close();
            }
        });
    }

    setContent(html) {
        if (typeof html === 'string') {
            this.content.innerHTML = html;
        } else {
            this.content.innerHTML = '';
            this.content.appendChild(html);
        }
    }

    addButton(text, callback, primary = false) {
        const button = document.createElement('button');
        button.textContent = text;
        button.style.cssText = `
            padding: 10px 20px;
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-family: monospace;
            font-size: 14px;
            background: ${primary ? '#0e639c' : '#555'};
            color: white;
        `;
        button.onclick = () => {
            if (callback) callback();
            this.close();
        };
        this.buttonContainer.appendChild(button);
        return button;
    }

    show() {
        this.overlay.style.display = 'flex';
    }

    close() {
        this.overlay.style.display = 'none';
        if (this.callbacks.onClose) {
            this.callbacks.onClose();
        }
    }

    onClose(callback) {
        this.callbacks.onClose = callback;
    }
}

// ============================================================================
// HOTSPOT CREATION MODAL
// ============================================================================

export class HotspotCreationModal extends Modal {
    constructor(onComplete) {
        super('Create Hotspot');
        this.onComplete = onComplete;
        this.buildUI();
    }

    buildUI() {
        const container = document.createElement('div');
        container.style.cssText = `
            color: #fff;
            font-family: monospace;
        `;

        // Action type selector
        container.innerHTML = `
            <div style="margin-bottom: 20px;">
                <label style="display: block; margin-bottom: 8px; color: #aaa;">
                    What should this hotspot do?
                </label>
                <select id="action-type" style="
                    width: 100%;
                    padding: 10px;
                    background: #1a1a1a;
                    color: #fff;
                    border: 1px solid #555;
                    border-radius: 4px;
                    font-family: monospace;
                    font-size: 14px;
                ">
                    <option value="${HotspotActionType.CODE}">Show Pyret Code</option>
                    <option value="${HotspotActionType.TABLE}">Show Table</option>
                    <option value="${HotspotActionType.PROGRAM}">Run Pyret Program</option>
                    <option value="${HotspotActionType.SLIDE}">Go to Slide</option>
                    <option value="${HotspotActionType.AUDIO}">Play Audio</option>
                    <option value="${HotspotActionType.PLACE}">Link to Place</option>
                </select>
            </div>

            <div id="action-content" style="margin-bottom: 20px;">
                <!-- Dynamic content based on action type -->
            </div>
        `;

        this.setContent(container);

        // Add buttons
        this.addButton('Cancel', null);
        this.addButton('Create', () => this.create(), true);

        // Handle action type changes
        const typeSelect = container.querySelector('#action-type');
        const contentDiv = container.querySelector('#action-content');

        typeSelect.addEventListener('change', () => {
            this.updateContentArea(typeSelect.value, contentDiv);
        });

        // Initialize with first option
        this.updateContentArea(typeSelect.value, contentDiv);
    }

    updateContentArea(actionType, contentDiv) {
        switch(actionType) {
            case HotspotActionType.CODE:
                contentDiv.innerHTML = `
                    <label style="display: block; margin-bottom: 8px; color: #aaa;">
                        Pyret Code:
                    </label>
                    <textarea id="action-data" rows="6" style="
                        width: 100%;
                        padding: 10px;
                        background: #1a1a1a;
                        color: #0f0;
                        border: 1px solid #555;
                        border-radius: 4px;
                        font-family: monospace;
                        font-size: 14px;
                        resize: vertical;
                    " placeholder="print(&quot;Hello!&quot;)">print("Hello from Pyret!")</textarea>
                `;
                break;

            case HotspotActionType.TABLE:
                contentDiv.innerHTML = `
                    <label style="display: block; margin-bottom: 8px; color: #aaa;">
                        Table Code:
                    </label>
                    <textarea id="action-data" rows="6" style="
                        width: 100%;
                        padding: 10px;
                        background: #1a1a1a;
                        color: #0f0;
                        border: 1px solid #555;
                        border-radius: 4px;
                        font-family: monospace;
                        font-size: 14px;
                        resize: vertical;
                    " placeholder="table: name, value\n  row: &quot;A&quot;, 1\nend">table: name, value
  row: "Example", 42
end</textarea>
                `;
                break;

            case HotspotActionType.PROGRAM:
                contentDiv.innerHTML = `
                    <label style="display: block; margin-bottom: 8px; color: #aaa;">
                        Select Program:
                    </label>
                    <select id="action-data" style="
                        width: 100%;
                        padding: 10px;
                        background: #1a1a1a;
                        color: #fff;
                        border: 1px solid #555;
                        border-radius: 4px;
                        font-family: monospace;
                        font-size: 14px;
                    ">
                        <option value="counter">Counter (UP/DOWN keys)</option>
                        <option value="spinner">Spinning Circle</option>
                        <option value="clicker">Mouse Clicker</option>
                        <option value="pong">Pong Game</option>
                    </select>
                `;
                break;

            case HotspotActionType.SLIDE:
                contentDiv.innerHTML = `
                    <label style="display: block; margin-bottom: 8px; color: #aaa;">
                        Slide Number (1-based):
                    </label>
                    <input type="number" id="action-data" min="1" value="2" style="
                        width: 100%;
                        padding: 10px;
                        background: #1a1a1a;
                        color: #fff;
                        border: 1px solid #555;
                        border-radius: 4px;
                        font-family: monospace;
                        font-size: 14px;
                    ">
                `;
                break;

            case HotspotActionType.AUDIO:
                contentDiv.innerHTML = `
                    <label style="display: block; margin-bottom: 8px; color: #aaa;">
                        Audio URL:
                    </label>
                    <input type="text" id="action-data" placeholder="https://..." style="
                        width: 100%;
                        padding: 10px;
                        background: #1a1a1a;
                        color: #fff;
                        border: 1px solid #555;
                        border-radius: 4px;
                        font-family: monospace;
                        font-size: 14px;
                    ">
                `;
                break;

            case HotspotActionType.PLACE: {
                contentDiv.innerHTML = `
                    <label style="display: block; margin-bottom: 8px; color: #aaa;">
                        Which Place?
                    </label>
                    <select id="action-data" style="
                        width: 100%;
                        padding: 10px;
                        background: #1a1a1a;
                        color: #fff;
                        border: 1px solid #555;
                        border-radius: 4px;
                        font-family: monospace;
                        font-size: 14px;
                    ">
                        <option value="__new__">+ New Place</option>
                    </select>
                    <div id="place-new-name-row" style="margin-top: 10px;">
                        <label style="display: block; margin-bottom: 8px; color: #aaa;">
                            New Place name:
                        </label>
                        <input type="text" id="action-data-new-name" placeholder="e.g. CPU" style="
                            width: 100%;
                            padding: 10px;
                            background: #1a1a1a;
                            color: #fff;
                            border: 1px solid #555;
                            border-radius: 4px;
                            font-family: monospace;
                            font-size: 14px;
                        ">
                    </div>
                `;
                const placeSelect = contentDiv.querySelector('#action-data');
                const newNameRow = contentDiv.querySelector('#place-new-name-row');
                placeSelect.addEventListener('change', () => {
                    newNameRow.style.display = placeSelect.value === '__new__' ? 'block' : 'none';
                });
                // Existing places load async; the "+ New Place" option above already works meanwhile.
                import('./evalWorld.js').then(EvalWorld => {
                    for (const place of EvalWorld.listPlaces()) {
                        const opt = document.createElement('option');
                        opt.value = place.id;
                        opt.textContent = place.name;
                        placeSelect.appendChild(opt);
                    }
                }).catch(e => console.error('Failed to load places:', e));
                break;
            }
        }
    }

    async create() {
        const typeSelect = document.getElementById('action-type');
        const dataInput = document.getElementById('action-data');

        const actionType = typeSelect.value;
        const actionData = dataInput.value;

        let action;

        switch(actionType) {
            case HotspotActionType.CODE:
                action = HotspotAction.code(actionData);
                break;

            case HotspotActionType.TABLE:
                action = HotspotAction.table(actionData);
                break;

            case HotspotActionType.PROGRAM:
                action = HotspotAction.program(actionData);
                break;

            case HotspotActionType.SLIDE:
                action = HotspotAction.slide(parseInt(actionData) - 1);
                break;

            case HotspotActionType.AUDIO:
                action = HotspotAction.audio(actionData);
                break;

            case HotspotActionType.PLACE: {
                let levelId = actionData;
                if (levelId === '__new__') {
                    const EvalWorld = await import('./evalWorld.js');
                    const name = document.getElementById('action-data-new-name')?.value || '';
                    const created = EvalWorld.createPlace(name);
                    levelId = created.id;
                }
                action = HotspotAction.place(levelId);
                break;
            }
        }

        if (this.onComplete) {
            this.onComplete(action);
        }
    }
}

// ============================================================================
// ACTION EXECUTOR (Integrates with PyretMinigame, DataTables, etc.)
// ============================================================================

export class ActionExecutor {
    constructor(slideshowViewer) {
        this.viewer = slideshowViewer;
        this.activePyretMinigame = null;
        this.activeTableView = null;
        this.pyretMinigameCache = new Map(); // Cache minigames by code to avoid recreating
    }

    async execute(action) {
        console.log('ActionExecutor.execute called with:', action);

        try {
            switch(action.type) {
                case HotspotActionType.CODE:
                    await this.showCode(action.code);
                    break;

                case HotspotActionType.TABLE:
                    await this.showTable(action.code);
                    break;

                case HotspotActionType.PROGRAM:
                    await this.runProgram(action.program);
                    break;

                case HotspotActionType.SLIDE:
                    this.gotoSlide(action.slideIndex);
                    break;

                case HotspotActionType.AUDIO:
                    this.playAudio(action.audioUrl);
                    break;

                case HotspotActionType.PLACE:
                    await this.gotoPlace(action.levelId);
                    break;

                default:
                    console.error('Unknown action type:', action.type);
            }
        } catch (error) {
            console.error('Error executing action:', error);
            alert('Error: ' + error.message);
        }
    }

    async showCode(code) {
        console.log('showCode called with:', code);

        try {
            // Load PyretMinigame if not already loaded
            await loadPyretMinigame();

            if (!PyretMinigame) {
                console.error('Failed to load PyretMinigame');
                return;
            }

            // Reuse existing minigame if we have one for this code
            let minigame = this.pyretMinigameCache.get(code);

            if (!minigame) {
                console.log('Creating new PyretMinigame...');
                minigame = new PyretMinigame(code);

                // Wait for embed to be ready
                console.log('Waiting for embed to initialize...');
                await new Promise((resolve) => {
                    const checkReady = () => {
                        if (minigame.embedReady) {
                            console.log('Embed ready!');
                            resolve();
                        } else {
                            setTimeout(checkReady, 100);
                        }
                    };
                    checkReady();
                });

                this.pyretMinigameCache.set(code, minigame);

                // Setup custom exit handler that the minigame can call
                minigame.onExit = () => {
                    console.log('PyretMinigame exit requested, returning to slideshow');
                    minigame.deactivate();
                    this.viewer.container.style.display = 'block';
                    this.activePyretMinigame = null;
                };
            } else {
                console.log('Reusing cached PyretMinigame');
            }

            // Hide slideshow
            this.viewer.container.style.display = 'none';

            // Show Pyret
            console.log('Activating PyretMinigame...');
            minigame.activate();

            this.activePyretMinigame = minigame;

        } catch (error) {
            console.error('Error in showCode:', error);
            // Show slideshow again on error
            this.viewer.container.style.display = 'block';
        }
    }

    /** Hide the Map and drop into a live Place; evalWorld calls back in to redisplay this same viewer. */
    async gotoPlace(levelId) {
        try {
            const EvalWorld = await import('./evalWorld.js');
            this.viewer.leftForPlace = true;
            this.viewer.container.style.display = 'none';
            EvalWorld.enterPlaceFromMap(levelId, () => {
                this.viewer.container.style.display = 'block';
            });
        } catch (error) {
            console.error('Error in gotoPlace:', error);
            this.viewer.leftForPlace = false;
            this.viewer.container.style.display = 'block';
        }
    }

    async showTable(tableCode) {
        const tableData = this.parsePyretTable(tableCode);
        if (!tableData) {
            alert('Could not parse table');
            return;
        }

        try {
            await loadDataTables();
        } catch (err) {
            console.error('DataTables failed to load:', err);
            alert('Could not load DataTables');
            return;
        }

        if (this.activeTableView) this.activeTableView.close();

        const modal = new Modal('Table View');
        modal.modal.style.maxWidth = '960px';

        const tableContainer = document.createElement('div');
        tableContainer.className = 'slideshow-datatable-host';
        tableContainer.style.cssText = `
            background: #fff;
            padding: 16px 16px 8px;
            border-radius: 6px;
            color: #111;
            overflow-x: auto;
        `;

        const table = document.createElement('table');
        table.className = 'display stripe hover compact';
        table.style.width = '100%';
        tableContainer.appendChild(table);
        modal.setContent(tableContainer);
        modal.addButton('Close', null, true);
        modal.show();

        const many = tableData.rows.length > 10;
        let dt = null;
        const options = {
            columns: tableData.columns.map((title) => ({ title: String(title) })),
            data: tableData.rows.map((row) => row.map((cell) => cell)),
            pageLength: 10,
            paging: many,
            lengthChange: many,
            info: many,
            searching: true,
            ordering: true,
            order: [],
            autoWidth: true,
            responsive: false,
            autoFill: false,
            keys: false,
            select: false,
        };
        const withButtons = {
            ...options,
            layout: {
                topStart: { buttons: ['copy', 'csv', 'excel'] },
                topEnd: 'search',
                bottomStart: many ? 'info' : null,
                bottomEnd: many ? 'paging' : null,
            },
        };
        try {
            dt = new window.DataTable(table, withButtons);
        } catch (err) {
            console.warn('DataTables buttons init failed, retrying without export buttons', err);
            dt = new window.DataTable(table, options);
        }

        modal.onClose(() => {
            try { dt?.destroy(); } catch (_) {}
            modal.overlay.remove();
            if (this.activeTableView === modal) this.activeTableView = null;
        });
        this.activeTableView = modal;
    }

    parsePyretTable(code) {
        // Simple parser for Pyret table syntax
        // table: col1, col2, col3
        //   row: val1, val2, val3
        //   row: val1, val2, val3
        // end

        const lines = code.trim().split('\n');
        if (lines.length < 2) return null;

        // Parse columns from first line
        const headerMatch = lines[0].match(/table:\s*(.+)/);
        if (!headerMatch) return null;

        const columns = headerMatch[1].split(',').map(s => s.trim());

        // Parse rows
        const rows = [];
        for (let i = 1; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line === 'end') break;

            const rowMatch = line.match(/row:\s*(.+)/);
            if (rowMatch) {
                // Parse values (handle quoted strings)
                const values = [];
                const parts = rowMatch[1].split(',');

                for (let part of parts) {
                    part = part.trim();
                    // Remove quotes if present
                    if (part.startsWith('"') && part.endsWith('"')) {
                        values.push(part.slice(1, -1));
                    } else {
                        values.push(part);
                    }
                }

                rows.push(values);
            }
        }

        return { columns, rows };
    }

    async runProgram(programName) {
        console.log('runProgram called with:', programName);

        // Load PyretMinigame if not already loaded
        await loadPyretMinigame();

        if (!PyretPrograms) {
            console.error('PyretPrograms not loaded');
            alert('PyretPrograms not available');
            return;
        }

        // Get program from PyretPrograms
        let code;

        switch(programName) {
            case 'counter':
                code = PyretPrograms.counter;
                break;
            case 'spinner':
                code = PyretPrograms.spinner;
                break;
            case 'clicker':
                code = PyretPrograms.clicker;
                break;
            case 'pong':
                code = PyretPrograms.pong;
                break;
            default:
                console.error('Program not found:', programName);
                alert('Program not found: ' + programName);
                return;
        }

        console.log('Running program code:', code.substring(0, 100) + '...');

        // Run as code
        await this.showCode(code);
    }

    gotoSlide(slideIndex) {
        this.viewer.setCurrentSlide(slideIndex);
    }

    playAudio(url) {
        if (!url) return;
        const audio = new Audio(url);
        audio.play().catch(err => {
            console.error('Audio playback failed:', err);
        });
    }
}
