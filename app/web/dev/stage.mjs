// stage.mjs: copy the page into a folder that runs it against the mock bridge.
//
// The shipped index.html names no dev file, because the app copies `web/`
// minus `dev/` and a reference to a missing script would fail in its window.
// A browser check (Playwright, Lighthouse, a look by hand) needs the mock
// installed BEFORE the page's module runs, so this writes a staged copy whose
// index.html loads `dev/mock_bridge.js` as a classic script just ahead of the
// module, plus the fixtures the mock answers from. The repository is only
// read; everything is written under --out.
//
// Usage: node dev/stage.mjs --out <folder>
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = join(web, "..");
const project = join(app, "..");

/** The module tag the mock's tag is inserted ahead of. */
const MODULE_TAG = '<script type="module" src="js/main.js"></script>';
const MOCK_TAG = '<script src="dev/mock_bridge.js"></script>';
// The same page with the sample project opened at load, for a tool that
// cannot add a query to the address (lighthouse_run).
const SAMPLE_TAG =
  '<script src="dev/mock_bridge.js" data-open="sample"></script>';

/** What is copied, as [from, to-relative-to-out]. */
const COPIES = [
  [join(web, "css"), "css"],
  [join(web, "js"), "js"],
  [join(web, "dev", "mock_bridge.js"), join("dev", "mock_bridge.js")],
  [join(web, "dev", "banks"), join("dev", "banks")],
  [join(app, "samples", "replies"), join("dev", "fixtures", "replies")],
  [
    join(app, "samples", "session.json"),
    join("dev", "fixtures", "session.json"),
  ],
  [
    join(project, "samples", "heart_mask", "bank.json"),
    join("dev", "banks", "heart.json"),
  ],
];

const USAGE = `usage: node dev/stage.mjs --out <folder>

Writes a copy of the page into <folder> whose index.html loads the dev mock
bridge, with the reply fixtures and sample banks the mock answers from.
Serve <folder> with loopback_site (at the repository root) and open /index.html; add
?mock-open=sample, or open /sample.html, to open the sample project at load.`;

/** Write the staged page into `out`. */
function stage(out) {
  mkdirSync(out, { recursive: true });
  for (const [from, to] of COPIES) {
    cpSync(from, join(out, to), { recursive: true });
  }
  const html = readFileSync(join(web, "index.html"), "utf8");
  if (!html.includes(MODULE_TAG)) {
    throw new Error(`index.html no longer holds ${MODULE_TAG}`);
  }
  for (const [page, tag] of [
    ["index.html", MOCK_TAG],
    ["sample.html", SAMPLE_TAG],
  ]) {
    writeFileSync(
      join(out, page),
      html.replace(MODULE_TAG, `${tag}\n    ${MODULE_TAG}`),
    );
  }
}

const { values } = parseArgs({
  options: { out: { type: "string" }, help: { type: "boolean" } },
});
if (values.help) {
  console.log(USAGE);
} else if (!values.out) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  stage(values.out);
}
