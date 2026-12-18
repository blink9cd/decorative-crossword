# Changelog

Notable changes to this project, newest first.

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
  product but the SVG. The README's
  "Mac app (optional)" section has the details.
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
