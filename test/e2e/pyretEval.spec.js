// pyretEnv.js runs real Pyret code inside a hidden pyret-embed iframe — genuinely needs a real
// browser (cross-frame postMessage, the actual pyret-embed build). This is the one piece of the
// game that can't be tested any faster than "real browser, real iframe."
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
    // Dynamic import('/examples/game/...') needs a real origin; about:blank treats it as a bare specifier.
    await page.goto('/examples/game/index.html');
});

test('definePyretVariable evaluates real Pyret arithmetic through the embed', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { definePyretVariable, freshVarName } = await import('/examples/game/pyretEnv.js');
        return definePyretVariable(freshVarName('t'), '5 + 3');
    });
    expect(result.ok).toBe(true);
    expect(result.display).toBe('8');
});

test('a broken Pyret snippet reports an error instead of hanging', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { definePyretVariable, freshVarName } = await import('/examples/game/pyretEnv.js');
        return definePyretVariable(freshVarName('t'), 'this-is-not-valid-pyret +++ ***');
    });
    expect(result.ok).toBe(false);
    expect(typeof result.error).toBe('string');
    expect(result.error.length).toBeGreaterThan(0);
});

test('sieve over a table matches the documented worked example', async ({ page }) => {
    test.setTimeout(30000); // real Pyret round trip through the embed, slower than pure logic
    const result = await page.evaluate(async () => {
        const { definePyretVariable, freshVarName } = await import('/examples/game/pyretEnv.js');
        const tableVar = freshVarName('table');
        const tableSrc = `table: name, age, favorite-color
  row: "Bob", 12, "blue"
  row: "Alice", 17, "green"
  row: "Eve", 13, "red"
end`;
        const tableResult = await definePyretVariable(tableVar, tableSrc);
        if (!tableResult.ok) return { stage: 'table', ...tableResult };

        const sieveVar = freshVarName('r');
        const sieveSrc = `block:\n  my-table = ${tableVar}\n  sieve my-table using age:\n    age >= 16\n  end\nend`;
        const sieveResult = await definePyretVariable(sieveVar, sieveSrc);
        return { stage: 'sieve', ...sieveResult };
    });

    expect(result.stage).toBe('sieve');
    expect(result.ok).toBe(true);
    expect(result.display).toContain('Alice');
    expect(result.display).not.toContain('Bob');
    expect(result.display).not.toContain('Eve');
});
