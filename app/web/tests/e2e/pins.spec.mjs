// The pins panel in a real engine: a pin placed by answer, cell, and direction.
import { expect, test } from "@playwright/test";

import { cell, openSample, settledSaves } from "./helpers.mjs";

test("a pin is placed by answer, start cell, and direction", async ({
  page,
}) => {
  await openSample(page);
  await page.getByLabel("Answer", { exact: true }).fill("verse");
  await page.getByLabel("Direction").selectOption("across");
  await page.getByRole("button", { name: "Place on grid" }).click();
  await expect(page.locator("#pin-message")).toHaveText(
    "Choose the start cell for VERSE, across. Escape cancels.",
  );
  await cell(page, 2, 1).click();
  await expect(page.locator("#pin-list li").last()).toContainText(
    "VERSE, row 3, column 2, across",
  );
  // Placing a pin is not a mask edit: the start cell stays free.
  await expect(cell(page, 2, 1)).toHaveAttribute(
    "aria-label",
    "row 3, column 2, free, pinned V",
  );
  await expect(cell(page, 2, 4)).toHaveText("S");
  // Where VERSE crosses the placed PROMISE, the first pin listed shows.
  await expect(cell(page, 2, 5)).toHaveText("R");
  const saves = await settledSaves(page);
  expect(saves).toHaveLength(1);
  expect(saves[0].request.session.pins.at(-1)).toEqual({
    answer: "VERSE",
    row: 2,
    col: 1,
    dir: "across",
  });
});

test("a pin can be placed from the keyboard", async ({ page }) => {
  await openSample(page);
  await page.getByLabel("Answer", { exact: true }).fill("NOTE");
  await page.getByLabel("Direction").selectOption("down");
  await page.getByRole("button", { name: "Place on grid" }).click();
  // Arming the pick moves the keyboard to the grid's tabbable cell.
  await expect(cell(page, 0, 0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(cell(page, 1, 2)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.locator("#pin-list li").last()).toContainText(
    "NOTE, row 2, column 3, down",
  );
});

test("a bare pin lets the search choose its place", async ({ page }) => {
  await openSample(page);
  await page.getByLabel("Answer", { exact: true }).fill("SONNET");
  await page.getByRole("button", { name: "Pin anywhere" }).click();
  await expect(page.locator("#pin-list li").last()).toContainText(
    "SONNET, anywhere",
  );
});

test("an answer outside the chosen banks is refused", async ({ page }) => {
  await openSample(page);
  await page.getByLabel("Answer", { exact: true }).fill("ZEBRA");
  await page.getByRole("button", { name: "Pin anywhere" }).click();
  await expect(page.locator("#pin-message")).toHaveText(
    "ZEBRA is not an answer in the chosen banks.",
  );
  await expect(page.locator("#pin-list li")).toHaveCount(2);
});

test("a pin can be removed", async ({ page }) => {
  await openSample(page);
  await page.getByRole("button", { name: "Remove PROMISE" }).click();
  await expect(page.locator("#pin-list li")).toHaveCount(1);
  await expect(cell(page, 1, 5)).toHaveText("");
});
