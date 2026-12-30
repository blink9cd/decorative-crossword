// Shared steps for the browser specs. Not a spec itself (no `.spec.mjs`), so
// Playwright does not collect it.
import { expect } from "@playwright/test";

/** Open the staged page, failing the test on any console error. */
export async function openPage(page, query = "") {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(
    `http://127.0.0.1:${process.env.DCW_PORT}/index.html${query}`,
  );
  return errors;
}

/** Open the page with the mock's sample project loaded. */
export async function openSample(page) {
  const errors = await openPage(page);
  await page.getByRole("button", { name: "Open project" }).click();
  await expect(page.locator("#project-name")).toHaveText("Sample");
  await expect(cell(page, 0, 0)).toBeVisible();
  return errors;
}

/** The mask cell at 0-based (row, col). */
export function cell(page, row, col) {
  return page.locator(
    `#mask-grid button[data-row="${row}"][data-col="${col}"]`,
  );
}

/** Every message the page posted for `action`, oldest first. */
export async function calls(page, action) {
  const all = await page.evaluate(() => window.mockBridge.calls);
  return all.filter((call) => call.action === action);
}

/** The action names the page posted, oldest first. */
export async function actions(page) {
  return page.evaluate(() =>
    window.mockBridge.calls.map((call) => call.action),
  );
}

/** Drag the mouse from one cell's center to another's through the cells between. */
export async function drag(page, cells) {
  const centers = [];
  for (const [row, col] of cells) {
    const box = await cell(page, row, col).boundingBox();
    centers.push([box.x + box.width / 2, box.y + box.height / 2]);
  }
  await page.mouse.move(...centers[0]);
  await page.mouse.down();
  for (const center of centers.slice(1)) {
    await page.mouse.move(...center, { steps: 3 });
  }
  await page.mouse.up();
}

/** Wait until at least `expectedCount` save-session calls land, then return them. */
export async function settledSaves(page, expectedCount = 1) {
  await expect
    .poll(async () => (await calls(page, "save-session")).length, {
      timeout: 3000,
    })
    .toBeGreaterThanOrEqual(expectedCount);
  return calls(page, "save-session");
}
