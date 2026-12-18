// The page's text-safety lint rule, probed: it still bans the DOM's markup
// sinks while it lets the clipboard's own `write` through.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The text-safety messages ESLint gives `code`, linted as a page module. */
async function sinkFindings(code) {
  const eslint = new ESLint({ cwd: web });
  const [result] = await eslint.lintText(code, {
    filePath: join(web, "js", "probe.js"),
  });
  return result.messages.filter(
    (message) => message.ruleId === "no-restricted-syntax",
  );
}

test("document.write and writeln are still refused", async () => {
  assert.equal((await sinkFindings("document.write('x');\n")).length, 1);
  assert.equal((await sinkFindings("document.writeln('x');\n")).length, 1);
  assert.equal((await sinkFindings("el.innerHTML = 'x';\n")).length, 1);
});

test("the clipboard's own write is allowed", async () => {
  const code = "navigator.clipboard.write([]);\nnav.clipboard.write([]);\n";
  assert.deepEqual(await sinkFindings(code), []);
});
