// @ts-check
import { defineConfig } from '@playwright/test';

const port = process.env.GAME_PORT || '8004';

export default defineConfig({
    testDir: './test/e2e',
    timeout: 30_000,
    fullyParallel: true,
    reporter: [['list']],
    use: {
        baseURL: `http://localhost:${port}`,
        headless: true,
    },
    webServer: {
        command: `python3 dev_server.py ${port}`,
        url: `http://localhost:${port}/examples/game/index.html`,
        reuseExistingServer: !process.env.PW_FRESH,
        timeout: 15_000,
    },
});
