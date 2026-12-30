# Changelog

Notable changes to this project, newest first.

## 0.3.2 - 2026-12-29

### Fixed

- `app`: `reset-session` now preserves a valid `shape.txt` in the reset session (or backs
  up a malformed `shape.txt` to `shape.txt.bak` instead of deleting it).
- `app`: disarmed stale mask cell-pick mode when pin placement is overridden by Pin
  anywhere, Pin at cell, or Remove; added save busy guards and generation tokens to the
  list editor, grid editor, and report viewer; added unsaved-draft confirmation to the
  list editor; and fixed elapsed timer reset on failed cancel, UTF-16 surrogate pair
  handling in the grid editor, double-slash absolute path detection, out-of-range mask
  size feedback, distinct warning styling, and project-switching re-entrancy and epoch
  guards.
- `app`: hardened backend checks to use `os.path.lexists` for session/shape detection,
  enforce `_MAX_META_BYTES` before writing chunked bank staging data, block `.reports/`
  as a bank target, read draft SVGs through verified bounded open, refuse `command-line`
  in `fill-again` mode without a source, and align symlink and command-line documentation.

## 0.3.1 - 2026-12-26

### Fixed

- `app`: `editList` now loops `read-list` with `offset` and `expected_sha256` until `done`
  is true (checking the project epoch on every iteration), so plain-text lists larger than
  512 KiB are never silently truncated.
- `app`: bank removal now re-checks the project epoch after awaiting the unsaved-edits
  confirmation dialog, and list and bank target path checks verify containment inside the
  project folder before checking whether the target is a link.

## 0.3.0 - 2026-12-26

### Added

- `app`: in-app bank and project-file editing:
  - Paginated `bank-answers` (returning clues, ratings, and truncation warnings) and chunked
    `read-bank` / staged append-only `save-bank` I/O (`.bank-save-<id>.tmp` metadata and
    `.bank-save-<id>.data.tmp` data staging, swept after an hour) supporting project-local
    banks up to 32 MiB within the shell's 1 MiB stdout and 4 MiB request limits.
  - `import-words` to create or merge project-local `.json` banks from plain-text word lists
    (files on disk or pasted text), validating entries against bank spelling rules and
    preserving existing themes, clues, and ratings.
  - Cross-bank theme merging during `save-bank` and `import-words` validation (refusing
    conflicting definitions while skipping broken peer banks).
  - **Copy into project** (`copy-bank`) to make editable project-local copies of external
    `.json` banks, confirmed UTF-8/BOM repair (`repair-bank`) for project-local banks, and
    companion plain-text list editing/creation (`read-list` and `save-list` for `.txt`,
    `.lst`, `.dict`, `.words`, and `.csv`).
- `app`: mask, report, grid, and project-lifecycle parity:
  - **Clear mask** and **Import mask** (`read-mask`), removing `shape.txt` on unmasked save
    and skipping `shape.txt` with a warning on `gaps` when mask dimensions differ from the
    round.
  - Chunked full-report viewing (`read-report`) and `.reports/` persistence for `gaps`,
    `shade`, and `preview` reports and SVGs, plus plain-language suggested fixes on
    non-conforming fills.
  - Round source-grid editor (`read-grid` and `save-grid`) highlighting stray letters and
    publishing edits as a new round, optional external `--source` grid selection for `fill`,
    active **Export SVG** (Preview, Gaps, or Shade) and **Export grid JSON**, **Delete round**,
    unmasked `grid_source.json`-only folder adoption, and **Reset session** (`reset-session`)
    with `session.json.bak` backups for malformed `session.json`.
- Public README screenshot of the macOS app.

### Changed

- Hardened `WKWebView` CSP and injected environment / Homebrew `PATH` handling in
  `ProcessCommandRunner`, and aligned the standalone Python 3.12 and Swift test suites.

## 0.2.0 - 2026-12-17

### Added

- An optional Mac app, under `app/`: one window that edits a crossword project (its mask,
  banks, pinned answers, and settings) and runs `fill`, `gaps`, `shade`, and `preview` for
  it, showing each round's SVG. You build it from source, it is signed with a certificate
  from your own keychain, a self-signed one included, and it installs with the two
  commands the README gives, a check-manifest run and then install-app. It needs macOS 14 or
  later and Swift (a pre-rendered `AppIcon.icns` ships beside its SVGs, so Inkscape is only
  needed when regenerating the icon). It writes only inside the project folder you open, lets
  you edit `.json` word banks stored inside that folder in place (with Save/Revert, schema
  validation, and atomic writes) while keeping external/shared banks read-only, and makes no
  product but the SVG. The README's "Mac app (optional)" section has the details.
- The libraries the app is built with, each in its own folder at the repository root with
  its own tests: `page_app_kit` (the app kit and its Swift package), `menubar_kit` (the
  Swift process runner it uses), `signed_app`, `swift_gate`, and the smaller libraries
  those import, plus `loopback_site`, which serves the page to its browser checks.

## 0.1.6 - 2026-12-06

### Fixed

- `shade` now stops immediately when a candidate word is longer than the grid's lettered
  cells, instead of building a search table for a word the grid can never spell.
- Output path checks now refuse symlink loops, unsearchable parent directories, and
  overlong file names as exit-2 diagnostics on Python 3.12 as well as newer releases, and
  refuse two new output paths (such as `--out` and `--preview`) that differ only in case
  on a case-insensitive filesystem.
- `--help` and usage output now escape control characters, bidi controls, and lone
  surrogates in the program name, preventing raw terminal sequences and `UnicodeEncodeError`
  on strict UTF-8 stdout.
- Bank and grid JSON parsing now refuses non-standard `NaN`, `Infinity`, and `-Infinity`
  constants.
- The bundled `stdio_utf8` bootstrap test treats pure pathlib `.parents` walks as lexical
  rather than filesystem ancestor searches.

### Documentation

- `samples/README.md` points `absorbed_grid` at the `partial_grid` section above instead
  of an unshipped heading, and quotes the `gaps` pattern list in the order the tool prints
  it.

## 0.1.5 - 2026-11-17

### Changed

- The bundled `stdio_utf8` tests write the invisible format-control characters they
  check as escapes, so no test file holds a character a reader cannot see. Comments and
  docstrings gain serial commas. No tool behavior changed.

## 0.1.4 - 2026-11-11

### Fixed

- Checking how deeply a bank or grid file nests now uses memory in
  proportion to the nesting, not to the file's width. A file that is
  one long array of objects or arrays used to need about twice the
  memory of parsing it, and now needs about the same.

## 0.1.3 - 2026-11-10

### Changed

- The license is now two files. `LICENSE` holds the GNU AGPL v3 text exactly as the Free
  Software Foundation publishes it, so GitHub and other tools recognize it. `NOTICE` holds
  the copyright line and the "or any later version" grant. The terms are unchanged:
  AGPL-3.0-or-later.

## 0.1.2 - 2026-11-02

### Changed

- Report lines, refusal messages, and `--help` text use a colon, a comma, a period, or
  parentheses where they used a spaced double hyphen, and `--help` drops its all-caps
  emphasis. No figure, exit code, or line order changed, but a script matching a report's
  exact sentences may need updating:
  `Worst rating in the grid: 3 -- 12 unrated answer(s), which count as 3.` now reads
  `Worst rating in the grid: 3 (12 unrated answer(s), which count as 3).`, and the two
  island lines read `Islands: none, since ...` and `Islands: none laid, since ...`.
- `--help` no longer prints `(default: False)` beside the on/off flags
  (`--absorb-entries`, `--exclude-grid-answers`, `--include-absorbing`, and
  `--empty-blocks`). Each is still off unless given.
- `pyproject.toml` declares a build backend, so `pip install '.[test]'` works from a
  clone. It installs the project's metadata and the Hypothesis pin the tests need; the
  tool still runs from the clone with the standard library alone.
- The bundled `stdio_utf8` library gains `spell_unsafe`, which spells each control
  character, direction mark, embedding, override, isolate, and line or paragraph separator
  in a string as its escape. This tool does not call it yet, and nothing it prints changes.

### Documentation

- The README's Requirements section is now an Install section that sets up a virtual
  environment, and the README says what the `# fuzz-target` and
  `# reliability: ignore[...]` comments in the source are for.
- `samples/README.md` quotes the `rated_grid` report as the tool prints it: the best of
  80 conforming grids, not 50.

## 0.1.1 - 2026-10-12

### Fixed

- `--help` for `preview`, `shade`, and `gaps` now names both ways those commands refuse a
  grid file (exit 2): a grid wider or taller than 25 cells, and one whose theme label or
  summary holds a character a bank refuses. The commands always refused both; the help
  text left them out.

## 0.1.0 - 2026-09-30

- Initial release.
