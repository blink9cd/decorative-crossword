// The page shell in a real engine: projects, autosave, menu events, layout.
import { expect, test } from "@playwright/test";

import { calls, cell, openPage, openSample, settledSaves } from "./helpers.mjs";

test("nothing is editable until a project is open", async ({ page }) => {
  const errors = await openPage(page);
  await expect(page.locator("#project-name")).toHaveText("No project open");
  await expect(page.locator("#workspace")).toHaveAttribute("inert", "");
  await openSample(page);
  await expect(page.locator("#workspace")).not.toHaveAttribute("inert", "");
  expect(errors).toEqual([]);
});

test("a burst of changes saves once, with the last state", async ({ page }) => {
  await openSample(page);
  await cell(page, 1, 1).click();
  await cell(page, 1, 2).click();
  await cell(page, 1, 3).click();
  const saves = await settledSaves(page);
  expect(saves).toHaveLength(1);
  expect(saves[0].request.folder).toBe("/mock/Sample");
  expect(saves[0].request.session.mask[1]).toBe("XXXX......X");
  await cell(page, 1, 4).click();
  expect(await settledSaves(page, 2)).toHaveLength(2);
});

test("a new project starts empty and takes a size", async ({ page }) => {
  await openPage(page);
  await page.evaluate(() =>
    window.mockBridge.queue("choose-folder", { path: "/mock/Fresh Crossword" }),
  );
  await page.getByRole("button", { name: "New project" }).click();
  await expect(page.locator("#project-name")).toHaveText("Fresh Crossword");
  await expect(page.locator("#mask-grid button")).toHaveCount(0);
  await page.getByLabel("Rows").fill("5");
  await page.getByLabel("Rows").press("Enter");
  await page.getByLabel("Columns").fill("7");
  await page.getByLabel("Columns").press("Enter");
  await expect(page.locator("#mask-grid button")).toHaveCount(35);
  const [created] = await calls(page, "new-project");
  expect(created.request).toEqual({ folder: "/mock/Fresh Crossword" });
});

test("the Open menu item opens a project", async ({ page }) => {
  await openPage(page, "?mock-open=sample");
  await expect(page.locator("#project-name")).toHaveText("Sample");
});

test("the staged sample page opens the sample project at load", async ({
  page,
}) => {
  await page.goto(`http://127.0.0.1:${process.env.DCW_PORT}/sample.html`);
  await expect(page.locator("#project-name")).toHaveText("Sample");
});

test("a missing recent project is reported", async ({ page }) => {
  await openPage(page);
  await page.evaluate(() =>
    window.mockBridge.emit({
      event: "recent-missing",
      path: "/mock/Gone <b>x</b>",
    }),
  );
  await expect(page.locator("#status")).toHaveText(
    "The project /mock/Gone <b>x</b> is no longer there.",
  );
});

test("the editor and the side panels fit the window side by side", async ({
  page,
}) => {
  await openSample(page);
  const width = page.viewportSize().width;
  const scrollWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  );
  expect(scrollWidth).toBeLessThanOrEqual(width);
  const grid = await page.locator("#mask-grid").boundingBox();
  const side = await page.locator(".side").boundingBox();
  expect(grid.x + grid.width).toBeLessThanOrEqual(side.x);
  const box = await cell(page, 0, 0).boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(24);
});

// Stop must reach the shell while a run is in flight, or a run could never be
// stopped. The spec drives the controller's own `ask` rather than a run
// button, so it holds the shell's half alone:
// it starts a second controller from the page's served app.js, which takes
// over window.pageApp, exactly as main.js starts the first.
test("cancel is posted and answered while a fill is still running", async ({
  page,
}) => {
  await openPage(page);
  await page.evaluate(async () => {
    const { startApp } = await import("./js/app.js");
    window.mockBridge.hold("fill");
    const app = startApp(document, window);
    window.fillDone = app.ask("fill", {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    await app.ask("cancel", {});
  });
  const order = await page.evaluate(() => {
    const byId = Object.fromEntries(
      window.mockBridge.calls.map((call) => [call.id, call.action]),
    );
    return window.mockBridge.answered.map((id) => byId[id]);
  });
  expect(order).toEqual(["cancel"]);
  await page.evaluate(async () => {
    window.mockBridge.release("fill");
    await window.fillDone;
  });
  const after = await page.evaluate(() => window.mockBridge.answered.length);
  expect(after).toBe(2);
});
