// The banks panel in a real engine: native file choice, merged answers, text safety.
import { expect, test } from "@playwright/test";

import { actions, calls, openSample } from "./helpers.mjs";

const SAMPLE_BANK = "../../samples/heart_mask/bank.json";
const TRICKY_BANK = "/mock/banks/tricky.json";

test("adding a bank asks choose-file, then bank-answers for every bank", async ({
  page,
}) => {
  await openSample(page);
  const before = (await actions(page)).length;
  await page.getByRole("button", { name: "Add bank" }).click();
  await expect(page.locator("#bank-list li")).toHaveCount(2);
  await expect
    .poll(async () => (await calls(page, "bank-answers")).length)
    .toBe(2);
  const posted = (await actions(page)).slice(before);
  expect(posted.slice(0, 2)).toEqual(["choose-file", "bank-answers"]);
  const [chosen] = await calls(page, "choose-file");
  expect(chosen.request).toEqual({ extensions: ["json"] });
  const last = (await calls(page, "bank-answers")).at(-1);
  expect(last.request).toEqual({
    folder: "/mock/Sample",
    banks: [SAMPLE_BANK, TRICKY_BANK],
  });
  await expect(page.locator("#bank-list li").nth(1)).toContainText(TRICKY_BANK);
});

test("a canceled file choice adds nothing", async ({ page }) => {
  await openSample(page);
  await page.evaluate(() =>
    window.mockBridge.queue("choose-file", { path: null }),
  );
  await page.getByRole("button", { name: "Add bank" }).click();
  await expect
    .poll(async () => (await calls(page, "choose-file")).length)
    .toBe(1);
  await expect(page.locator("#bank-list li")).toHaveCount(1);
  expect(await calls(page, "bank-answers")).toHaveLength(1);
});

test("bank text holding markup renders as text, never as elements", async ({
  page,
}) => {
  await openSample(page);
  await page.getByRole("button", { name: "Add bank" }).click();
  await page.getByText("Answers and themes").click();
  const panel = page.locator(".bank-contents");
  await expect(panel).toContainText("Flowers <b>in bloom</b>");
  await expect(panel).toContainText(
    "A summary holding <b>markup</b> & <img src=x>",
  );
  await expect(panel).toContainText("SWEET <b>PEA</b>");
  await expect(panel.locator("b, img")).toHaveCount(0);
});

test("a bank can be moved up and removed", async ({ page }) => {
  await openSample(page);
  await page.getByRole("button", { name: "Add bank" }).click();
  await expect(page.locator("#bank-list li")).toHaveCount(2);
  await page.getByRole("button", { name: `Move ${TRICKY_BANK} up` }).click();
  await expect(page.locator("#bank-list li").first()).toContainText(
    TRICKY_BANK,
  );
  await page.getByRole("button", { name: `Remove ${SAMPLE_BANK}` }).click();
  await expect(page.locator("#bank-list li")).toHaveCount(1);
  await expect
    .poll(async () => (await calls(page, "bank-answers")).at(-1).request.banks)
    .toEqual([TRICKY_BANK]);
});

test("a bank the backend refuses shows its error", async ({ page }) => {
  await openSample(page);
  await page.evaluate(() =>
    window.mockBridge.queue("choose-file", { path: "/mock/banks/gone.json" }),
  );
  await page.getByRole("button", { name: "Add bank" }).click();
  await expect(page.locator("#bank-errors li")).toHaveText([
    "/mock/banks/gone.json: no such bank",
  ]);
});

test("a project-local bank can be edited and saved; external banks stay disabled", async ({
  page,
}) => {
  await openSample(page);
  await expect(
    page.getByRole("button", { name: `Edit ${SAMPLE_BANK}` }),
  ).toBeDisabled();

  const initial = JSON.stringify({
    themes: {},
    entries: [{ answer: "VEGA" }],
  });
  const updated = JSON.stringify({
    themes: {},
    entries: [{ answer: "RIGEL" }],
  });
  await page.evaluate(
    ([text]) => {
      window.mockBridge.setBank("/mock/Sample", "local.json", text);
      window.mockBridge.queue("choose-file", {
        path: "/mock/Sample/local.json",
      });
    },
    [initial],
  );
  await page.getByRole("button", { name: "Add bank" }).click();
  await page.getByRole("button", { name: "Edit local.json" }).click();
  const textarea = page.locator("#bank-editor-text");
  await expect(textarea).toBeVisible();
  await expect(textarea).toHaveValue(initial);
  await textarea.fill(updated);
  await page.getByRole("button", { name: "Save bank" }).click();
  await expect(page.locator("#status")).toHaveText("Saved local.json.");
  await page.getByText("Answers and themes").click();
  await expect(page.locator(".bank-contents")).toContainText("RIGEL");
});

test("pasted words can be imported into a new bank with summary feedback", async ({
  page,
}) => {
  await openSample(page);
  await page.getByRole("button", { name: "Import words" }).click();
  await page.locator("#import-filename").fill("pasted.json");
  await page.locator("#import-text").fill("alpha\nbeta\nalpha\n123\n");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.locator("#import-summary")).toContainText(
    "Imported 2 words into pasted.json (1 duplicate, 1 invalid; 2 total).",
  );
  await expect(page.locator("#import-invalid-list li")).toHaveCount(1);
  await expect(page.locator("#bank-list")).toContainText("pasted.json");
});
