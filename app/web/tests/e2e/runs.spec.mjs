// Runs, results, rounds, settings, and the menu in a real engine, against the
// mock bridge's reply fixtures.
import { expect, test } from "@playwright/test";

import { calls, cell, openPage, openSample, settledSaves } from "./helpers.mjs";

/** Queue the next backend reply for `action` from a reply fixture. */
async function queueFixture(page, action, fixture) {
  await page.evaluate(
    ([name, file]) => window.mockBridge.queue(name, { fixture: file }),
    [action, fixture],
  );
}

const button = (page, name) => page.getByRole("button", { name, exact: true });

async function fill(page) {
  await button(page, "Fill").click();
  await expect(page.locator("#status")).toHaveText("Round 3 saved.");
}

// Stop, end to end, through the real buttons.
test("Stop cancels a long fill and the page returns to idle", async ({
  page,
}) => {
  const errors = await openSample(page);
  await page.evaluate(() =>
    window.mockBridge.hold("fill", { stoppable: true }),
  );
  await button(page, "Fill").click();
  await expect(button(page, "Stop")).toBeEnabled();
  await expect(button(page, "Fill")).toBeDisabled();
  await expect(button(page, "Gaps")).toBeDisabled();
  await expect(page.locator("#results")).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#run-elapsed")).toHaveText(/^Running \d:\d\d$/);
  await button(page, "Stop").click();
  await expect(page.locator("#status")).toHaveText("Stopped.");
  await expect(button(page, "Fill")).toBeEnabled();
  await expect(button(page, "Stop")).toBeDisabled();
  await expect(page.locator("#results")).not.toHaveAttribute(
    "aria-busy",
    "true",
  );
  const timeline = await page.evaluate(() => window.mockBridge.timeline);
  const [fillPost] = timeline.filter((entry) => entry.action === "fill");
  const cancelAt = timeline.findIndex((entry) => entry.action === "cancel");
  const replyAt = timeline.findIndex(
    (entry) => entry.kind === "reply" && entry.id === fillPost.id,
  );
  expect(cancelAt).toBeGreaterThan(-1);
  expect(cancelAt).toBeLessThan(replyAt);
  // The rounds are listed again after a stopped fill.
  await expect
    .poll(async () => (await calls(page, "open-project")).length)
    .toBe(2);
  expect(errors).toEqual([]);
});

test("every fill setting renders in its group and round-trips", async ({
  page,
}) => {
  await openSample(page);
  const common = page.locator("#settings-fill-common > .field");
  const more = page.locator("#settings-fill-more > .field");
  await expect(common).toHaveCount(8);
  await expect(more).toHaveCount(10);
  await page.locator("#setting-fill-seed").fill("12");
  await page.locator("#setting-fill-seed").press("Enter");
  await page.locator("#settings-gaps summary").click();
  await page.locator("#setting-gaps-empty_blocks").check();
  const saves = await settledSaves(page);
  const saved = saves.at(-1).request.session;
  expect(saved.fill.seed).toBe(12);
  expect(saved.gaps.empty_blocks).toBe(true);
  await page.locator("#setting-fill-seed").fill("");
  await page.locator("#setting-fill-seed").press("Enter");
  await expect(page.locator("#setting-fill-seed-error")).toHaveText(
    "Seed is required",
  );
});

test("Fill shows the SVG as a data: image, the report, and the new round", async ({
  page,
}) => {
  const errors = await openSample(page);
  await fill(page);
  const img = page.locator("#result-picture img");
  await expect(img).toBeVisible();
  await expect(img).toHaveAttribute(
    "src",
    /^data:image\/svg\+xml;charset=utf-8,/,
  );
  expect(await img.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator("#result-report")).toContainText("Placed 7 of 28");
  await expect(page.locator("#round-label")).toHaveText("Round 3 (3 of 3)");
  expect(errors).toEqual([]);
});

test("a near miss shows the report and outlines the missed cells", async ({
  page,
}) => {
  await openSample(page);
  await queueFixture(page, "fill", "fill-exit1.json");
  await button(page, "Fill").click();
  await expect(page.locator("#result-report")).toContainText("NOT CONFORMING");
  await expect(page.locator("#overlay-grid .mark-missed")).toHaveCount(1);
  await expect(page.locator("#result-warnings li")).toHaveCount(1);
});

test("a refusal shows next to what it names", async ({ page }) => {
  await openSample(page);
  await queueFixture(page, "fill", "refusal.json");
  await button(page, "Fill").click();
  await expect(page.locator("#pin-message")).toContainText("--feature PROMISE");
  await expect(page.locator("#status")).toHaveText(
    "Fill refused: see the pins.",
  );
});

test("Fill again sends the current round as source_round", async ({ page }) => {
  await openSample(page);
  await fill(page);
  await button(page, "Fill again from this round").click();
  await expect(page.locator("#status")).toHaveText("Round 4 saved.");
  const fills = await calls(page, "fill");
  expect(fills.at(-1).request.source_round).toBe(3);
  expect(fills[0].request.source_round).toBeUndefined();
});

test("Gaps and Shade draw their overlays", async ({ page }) => {
  await openSample(page);
  await fill(page);
  await button(page, "Gaps").click();
  await expect(page.locator("#status")).toHaveText(
    "Gaps on round 3: 18 groups listed.",
  );
  expect(await page.locator("#overlay-grid .mark-gap").count()).toBeGreaterThan(
    0,
  );
  await page.locator("#settings-shade summary").click();
  await page.locator("#setting-shade-word").fill("ROSE");
  await page.locator("#setting-shade-word").press("Enter");
  await button(page, "Shade").click();
  await expect(page.locator("#status")).toHaveText("Shade on round 3.");
  await expect(page.locator("#overlay-grid .mark-shade")).toHaveCount(4);
});

test("the rounds step back and forth, drawing each with preview", async ({
  page,
}) => {
  await openSample(page);
  await button(page, "Back").click();
  await expect(page.locator("#status")).toHaveText("Showing round 2.");
  await expect(page.locator("#round-label")).toHaveText("Round 2 (2 of 2)");
  await button(page, "Back").click();
  await expect(page.locator("#round-label")).toHaveText("Round 1 (1 of 2)");
  await expect(button(page, "Back")).toBeDisabled();
  await button(page, "Forward").click();
  await expect(page.locator("#round-label")).toHaveText("Round 2 (2 of 2)");
  const previews = await calls(page, "preview");
  expect(previews.map((call) => call.request.round)).toEqual([2, 1, 2]);
});

test("Copy command copies command-line's text", async ({ page }) => {
  await page.addInitScript(() => {
    window.copied = [];
    const clipboard = {
      writeText: async (text) => window.copied.push(`writeText ${text}`),
      // WebKit's promise form: the ClipboardItem's text arrives later.
      write: async (items) => {
        const blob = await items[0].getType("text/plain");
        window.copied.push(await blob.text());
      },
    };
    Object.defineProperty(navigator, "clipboard", { value: clipboard });
  });
  await openSample(page);
  await button(page, "Copy command").click();
  await expect(page.locator("#status")).toHaveText("Copied the command line.");
  expect(await page.evaluate(() => window.copied)).toEqual([
    "decorative_crossword fill",
  ]);
  await expect(page.locator("#command-text")).toHaveText(
    "decorative_crossword fill",
  );
});

test("the menu's new, open, open-recent, and export-svg items act", async ({
  page,
}) => {
  await openPage(page);
  await page.evaluate(() =>
    window.mockBridge.queue("choose-folder", { path: "/mock/Fresh" }),
  );
  await page.evaluate(() =>
    window.mockBridge.emit({ event: "menu", item: "new" }),
  );
  await expect(page.locator("#project-name")).toHaveText("Fresh");
  await page.evaluate(() =>
    window.mockBridge.emit({
      event: "menu",
      item: "open-recent",
      path: "/mock/Sample",
    }),
  );
  await expect(page.locator("#project-name")).toHaveText("Sample");
  await page.evaluate(() =>
    window.mockBridge.emit({ event: "menu", item: "open" }),
  );
  await expect(page.locator("#status")).toHaveText("Opened Sample.");
  await button(page, "Back").click();
  await expect(page.locator("#status")).toHaveText("Showing round 2.");
  await page.evaluate(() =>
    window.mockBridge.queue("save-file", { path: "/mock/out/heart.svg" }),
  );
  await page.evaluate(() =>
    window.mockBridge.emit({ event: "menu", item: "export-svg" }),
  );
  await expect(page.locator("#status")).toHaveText(
    "Saved a copy as heart.svg.",
  );
  const [saved] = await calls(page, "save-file");
  expect(saved.request).toEqual({
    source: "/mock/Sample/rounds/002/preview.svg",
    suggested_name: "Sample round 2.svg",
  });
  expect((await calls(page, "new-project"))[0].request).toEqual({
    folder: "/mock/Fresh",
  });
});

test("the results fit the window with a round shown", async ({ page }) => {
  await openSample(page);
  await fill(page);
  const width = page.viewportSize().width;
  const scrollWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  );
  expect(scrollWidth).toBeLessThanOrEqual(width);
  const img = await page.locator("#result-picture img").boundingBox();
  expect(img.width).toBeGreaterThan(200);
});

// One press of Stop stops a fill still waiting in the queue.
test("Stop withdraws a fill queued behind a slow save", async ({ page }) => {
  const errors = await openSample(page);
  // Select a round first, so Gaps is on for the ordering barrier below.
  await button(page, "Back").click();
  await expect(page.locator("#status")).toHaveText("Showing round 2.");
  await page.evaluate(() => window.mockBridge.hold("save-session"));
  await cell(page, 1, 1).click();
  await expect
    .poll(async () => (await calls(page, "save-session")).length)
    .toBe(1);
  await button(page, "Fill").click();
  await expect(button(page, "Stop")).toBeEnabled();
  await button(page, "Stop").click();
  await expect(page.locator("#status")).toHaveText("Stopped.");
  await expect(button(page, "Fill")).toBeEnabled();
  await expect(button(page, "Stop")).toBeDisabled();
  await expect(page.locator("#results")).not.toHaveAttribute(
    "aria-busy",
    "true",
  );
  await page.evaluate(() => window.mockBridge.release("save-session"));
  // An ordering barrier, not a sleep: the queue is first in, first out, so a
  // fill that was going to be posted would be posted before this gaps run.
  await button(page, "Gaps").click();
  await expect.poll(async () => (await calls(page, "gaps")).length).toBe(1);
  expect(await calls(page, "fill")).toEqual([]);
  expect(await calls(page, "cancel")).toEqual([]);
  expect(errors).toEqual([]);
});
