// The mask editor in a real engine: pointer painting, keyboard editing, undo.
import { expect, test } from "@playwright/test";

import { cell, drag, openPage, openSample, settledSaves } from "./helpers.mjs";

const FREE = /, free/;
const FORBIDDEN = /, forbidden/;

test("a click switches one cell between free and forbidden", async ({
  page,
}) => {
  const errors = await openSample(page);
  const target = cell(page, 0, 2);
  await expect(target).toHaveAttribute("aria-label", "row 1, column 3, free");
  await target.click();
  await expect(target).toHaveAttribute(
    "aria-label",
    "row 1, column 3, forbidden",
  );
  await target.click();
  await expect(target).toHaveAttribute("aria-label", FREE);
  expect(errors).toEqual([]);
});

test("a drag paints every cell it crosses", async ({ page }) => {
  await openSample(page);
  await drag(page, [
    [1, 1],
    [1, 2],
    [1, 3],
    [1, 4],
  ]);
  for (const col of [1, 2, 3, 4]) {
    await expect(cell(page, 1, col)).toHaveAttribute("aria-label", FORBIDDEN);
  }
  await expect(cell(page, 1, 5)).toHaveAttribute("aria-label", FREE);
});

test("Cmd-Z takes back a whole drag and Shift-Cmd-Z puts it back", async ({
  page,
}) => {
  await openSample(page);
  await drag(page, [
    [2, 1],
    [2, 2],
    [2, 3],
  ]);
  await expect(cell(page, 2, 3)).toHaveAttribute("aria-label", FORBIDDEN);
  await page.keyboard.press("Meta+z");
  for (const col of [1, 2, 3]) {
    await expect(cell(page, 2, col)).toHaveAttribute("aria-label", FREE);
  }
  await page.keyboard.press("Shift+Meta+z");
  for (const col of [1, 2, 3]) {
    await expect(cell(page, 2, col)).toHaveAttribute("aria-label", FORBIDDEN);
  }
});

test("arrow keys move focus and Space switches the focused cell", async ({
  page,
}) => {
  await openSample(page);
  await cell(page, 1, 1).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 2, 2)).toBeFocused();
  await expect(cell(page, 2, 2)).toHaveAttribute("tabindex", "0");
  await expect(cell(page, 1, 1)).toHaveAttribute("tabindex", "-1");
  await page.keyboard.press("Space");
  await expect(cell(page, 2, 2)).toHaveAttribute("aria-label", FORBIDDEN);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowUp");
  await expect(cell(page, 1, 1)).toBeFocused();
});

test("the size fields resize the mask", async ({ page }) => {
  await openSample(page);
  await page.getByLabel("Rows").fill("9");
  await page.getByLabel("Rows").press("Enter");
  await expect(page.locator("#mask-grid button")).toHaveCount(9 * 11);
  await expect(cell(page, 8, 0)).toHaveAttribute("aria-label", FREE);
});

test("the mask's problems from save-session are listed", async ({ page }) => {
  await openSample(page);
  await page.getByLabel("Rows").fill("1");
  await page.getByLabel("Rows").press("Enter");
  await page.getByLabel("Columns").fill("1");
  await page.getByLabel("Columns").press("Enter");
  // The sample's top-left cell is forbidden, so a 1 by 1 cut has no free cell.
  await expect(cell(page, 0, 0)).toHaveAttribute("aria-label", FORBIDDEN);
  await settledSaves(page);
  await expect(page.locator("#mask-errors li")).toHaveText([
    "every cell is forbidden",
  ]);
  await cell(page, 0, 0).click();
  await settledSaves(page, 2);
  await expect(page.locator("#mask-errors li")).toHaveCount(0);
});

test("a session mask past 25 rows opens undrawn, and cutting it draws it", async ({
  page,
}) => {
  const errors = await openPage(page);
  await page.evaluate(async () => {
    const session = await (await fetch("dev/fixtures/session.json")).json();
    const mask = Array.from({ length: 26 }, () => "...");
    window.mockBridge.queue("open-project", {
      reply: {
        schema: 1,
        action: "open-project",
        exit: 0,
        report: "",
        warnings: [],
        result: { session: { ...session, mask }, rounds: [], adopted: false },
      },
    });
  });
  await page.getByRole("button", { name: "Open project" }).click();
  await expect(page.locator("#project-name")).toHaveText("Sample");
  await expect(page.locator("#mask-errors li")).toHaveText([
    "the picture has 26 rows; at most 25",
  ]);
  await expect(page.locator("#mask-grid button")).toHaveCount(0);
  await page.getByLabel("Rows").fill("25");
  await page.getByLabel("Rows").press("Enter");
  await expect(page.locator("#mask-grid button")).toHaveCount(25 * 3);
  await expect(page.locator("#mask-errors li")).toHaveCount(0);
  expect(errors).toEqual([]);
});
