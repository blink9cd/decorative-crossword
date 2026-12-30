# app

The decorative crossword's Dock app: the manifest, the entry script, and the icons that
`page_app_kit` builds into a regular Mac app showing the crossword's editor page (`web/`)
and running its backend (`cw_app/`) for each action the page asks for.

Everything but the manifest, the page, the icons, and the backend is `page_app_kit`'s:
building, signing, installing, and removing the app, and the app itself. `app.py` only
locates the kit, in the `page_app_kit/` folder directly under the repository root, and
names the manifest beside it,
`decorative-crossword.page-app.json`. The kit's own doc, `page_app_kit.md` in the kit's
folder, covers the manifest's keys and the install steps in full.

## Usage

```bash
python3.12 app.py --mode check-manifest
python3.12 app.py --mode install-app
python3.12 app.py --mode uninstall-app
```

Any Python 3.12 or later interpreter runs it; `python3.12` stands for one.

| Option | Default | Meaning |
| --- | --- | --- |
| `--mode` | (required) | `check-manifest`, `install-app`, or `uninstall-app` |
| `--python` | this interpreter | `install-app`: the interpreter the app runs the backend with |
| `--signing-config` | `~/.config/swift_gate/signing.toml` | `install-app`: the signing setting naming the codesign identity |
| `--dry-bundle` | none | `install-app`: build, sign, and verify the app into this folder, and install nothing |

`--help` prints the same, with each mode's meaning and the prerequisites.

**Exit codes.** `0` done; `1` a build, sign, install, or removal step failed; `2` the
manifest or the install was refused, a usage error, or the entry could not run: no
`page_app_kit` at the root, or another module of that name earlier on `sys.path`.

## Installing

1. Check the manifest with the `check-manifest` mode, the first command under Usage. It
   prints what the manifest declares, as in `samples/check-manifest.txt`, and exits `0`.
2. Install with the `install-app` mode. The app is built, signed, and installed as
   `~/Applications/Decorative Crossword.app`, with the bundle id
   `local.pageappkit.decorative-crossword`. Run it from the repository's main checkout, not
   a linked worktree: the app runs the backend from where it was installed, and a removed
   worktree would take the backend with it.
3. Open **Decorative Crossword** from `~/Applications` and keep it in the Dock.

The interpreter that runs `install-app` is the one the app runs the backend with, unless
`--python` names another; it must be Python 3.12 or later. Install again after moving the
project, since the app records the backend's absolute path. `uninstall-app` removes the app,
only if the kit made it.

## Using it

The window holds one project at a time: a folder with the session (`session.json`), the
mask as the CLI reads it (`shape.txt`), and one folder per round under `rounds/`. Project
session and mask edits save themselves half a second after the last one; in-app word-bank
edits are saved explicitly with **Save bank**.

**Check a project folder before sharing it.** Each round folder's `command.txt` holds the exact
CLI line that made it, and that line starts with the absolute paths of the interpreter and of
the crossword's entry point on this machine, which usually name the account's home folder.
**Copy command** puts that line, behind a `mkdir`, on the clipboard. Remove or edit those files, or share only
the files that need to travel (`session.json`, `shape.txt`, a round's `grid_source.json`, and
`preview.svg`). A bank, word list, phrase list, or term list picked from outside the project
folder is recorded by its absolute path in `session.json`, and the same path appears in
`command.txt` and, when a fill merges two or more banks, in that round's `report.txt`, which
names each bank file: check those files too before sharing.

A mask past 25 cells a side, or one whose rows are not all one width (a `session.json` or
`shape.txt` edited by hand, say), opens undrawn, with the reason listed under it. Setting
**Rows** and **Columns** cuts it to a size the editor draws. **Columns** shows the widest
row, and pressing Return in it squares a ragged mask at that width.

1. **Open a project.** **New project** asks for an empty folder and starts a blank
   crossword there; **Open project** asks for a project folder, or for a folder holding only
   the CLI's `shape.txt` and `grid_source.json`, or `grid_source.json` alone (unmasked),
   which it adopts: the grid becomes round 1, with its picture. If `session.json` exists
   but cannot be read or parsed, the app offers **Reset session**, backing up the broken
   file (`session.json.bak` or numbered suffix) before replacing it with defaults while
   keeping `rounds/` and preserving a valid `shape.txt` (or backing up a malformed
   `shape.txt` to `shape.txt.bak` or a numbered suffix). The File menu has the same two
   items, plus **Open Recent** and **Close**.
2. **Shape the mask.** Set **Rows** and **Columns**, then click or drag cells to switch them
   between free and forbidden; the arrow keys move and Space switches. **Clear mask** drops
   the mask (`shape.txt` is removed on save), and **Import mask** loads a mask file into
   the editor (dropping `#` comments and reporting problems). Undo and Redo (or
   Command-Z and Shift-Command-Z) step through the changes. Problems with the mask are
   listed under it.
3. **Choose banks.** **Add bank** picks a bank file (rejecting duplicate normalized paths);
   **Up** and **Down** set the merge order, and **Answers and themes** lists what the banks
   hold, including clues and ratings rendered as plain text, with any lookup warnings (such
   as theme truncation) shown above the list and in the status line. **Import words** opens an
   in-app word-list and dictionary importer that reads a chosen plain-text file on disk or
   pasted words (one per line, ignoring blank lines and `#` comments), validates each line
   against the bank answer rules, reports imported, duplicate, and skipped invalid counts,
   and writes a new or merged project-local `.json` bank atomically. A `.json` bank file
   inside the open project folder can be edited in place with **Edit**, **Save bank**, and
   **Revert**; the backend merges theme declarations from the rest of the session's banks
   before validating (refusing conflicting definitions), writes atomically, and refreshes the
   answer list and pin picker on save. Banks outside the project folder stay read-only
   (**Edit** is disabled, and the backend refuses them), and show **Copy into project** to
   make an editable project-local copy. If a project-local bank starts with a UTF-8 BOM or
   holds invalid UTF-8 bytes, **Edit** offers a confirmed **Repair** step before opening it.
   Large banks transfer in bounded chunks across the bridge (staying under the app shell's
   1 MiB stdout cap and 4 MiB message cap), so project-local banks up to the crossword's
   32 MiB input limit can be opened and saved in the inline editor.
4. **Pin answers.** Type an answer, pick a direction, and either **Place on grid** then click
   its start cell, enter 1-based **Row** and **Col** and click **Pin at cell** (useful when
   no mask grid is drawn), or **Pin anywhere** to let the fill choose where it goes.
5. **Settings.** **Fill** lists the common fill settings, with the rest under **More fill
   settings**; **Gaps**, **Shade**, and **Preview** fold out with their own. Emptying a
   field that may be empty leaves the crossword's own default; emptying one that needs a
   value is marked beside it, as is any value the crossword would refuse, and neither is
   kept. A run does not start while a field is marked (including `absorb_entries` on a plain
   fill without a source grid, cell sizes above 1000, shade minimum run lengths below 2, or
   duplicate normalized preferred answers). **Choose** and **Add file** pick a word, phrase,
   or term list (`.json`, `.txt`, `.lst`, `.dict`, `.words`, `.csv`); **Edit list** and
   **New list** edit or create project-local plain-text lists inside the app. **Time budget**
   takes at most 840 seconds: the app stops a fill at 900, and the last minute is kept for
   writing the round.
6. **Run.** The toolbar's **Fill** makes a new round from the session (and can take an
   optional external grid JSON picked with **Choose source file**); **Fill again from
   this round** finishes the current round's grid as the starting point of a new one; **Gaps** lists
   where the current round could take more entries (skipping a valid `shape.txt` with a
   warning when its dimensions differ from the round); **Shade** finds a hidden word (set
   **Word**) or ranks a word list (set **Word list**) in the current round. While a run is
   going the other run buttons are off and the elapsed time counts up. One press of
   **Stop** ends it: a run still waiting its turn is withdrawn before it starts, and a
   started one is stopped, its rounds listed again in case one was finished just before the
   stop. A fill still running after about 900 seconds is stopped by the app's timeout, and
   makes no round, so a longer time budget would be cut short. Closing the project, or
   opening another, stops its run the same way.
7. **Read the results.** The picture is the active view's SVG (Preview, Gaps, or Shade).
   **Marked cells** draws the run's findings over the round's letters when this window made
   the round, else over the mask: missed cells after a fill that did not conform, stray cells
   after any fill (a conforming one can leave strays too), gaps, shaded words, and the pinned
   cells. The report is the CLI's own text, and its warnings are listed under it; **View full
   report** opens a chunked reader for the complete saved report (including persisted
   `gaps`, `shade`, and `preview` reports under `.reports/`), and **Reveal report** shows it
   in Finder. Non-conforming fills list plain-language **Suggested fixes** with no raw CLI
   flags. A refused run shows the crossword's reason beside the setting, pin, or mask it
   names.
8. **Step through rounds.** **Back** and **Forward** select a round and draw it with the
   Preview settings; **Show round** draws the current one again. **Export SVG** (also in
   the File menu) saves the active Preview, Gaps, or Shade picture; **Export grid JSON**
   saves the round's `grid_source.json`; **Reveal round** opens the round folder; **Edit
   source grid** opens an inline cell editor (highlighting stray letters) that publishes
   edits as a new round; **Delete round** removes a round after confirmation.
9. **Copy command** copies the CLI line for the selected mode (`fill`, `fill-again`, `gaps`,
   `shade`, or `preview`, including any active `source_round` or external source file) and
   shows it, so the same run can be repeated from a terminal opened in the project folder.
   For `fill` and `fill-again`, the line first makes the next round's folder (`mkdir -p
   rounds/NNN &&`), which the CLI needs before it writes there. If the CLI then refuses the
   line, it leaves that round folder empty: delete it. Where the system does not allow the
   copy, the line stays on the page to select by hand.

## What the manifest sets

The manifest fixes what the page may ask of the app; the page itself (`web/`) decides how the
operator asks.

- **Documents.** A document is a project folder (`document.kind` `folder`), and a new one
  is titled "New Crossword".
- **Actions.** Only the 23 actions below may run, each through the backend. Each has a time
  limit, past which the app kills the run; only the four marked below may be stopped early
  with the `cancel` native action.
- **What ships.** Only the web root's entries `web_include` names are copied into the app,
  so the page's development files, tests, and tool configs never ship.

## What each action runs

Every action runs the backend `cw_app/cw_app.py` with no shell, as
`<python> cw_app/cw_app.py --action <name> --request <request file>`; `cw_app/cw_app.md`
documents each request and reply.

| Action | Time limit | May be stopped with `cancel` |
| --- | --- | --- |
| `new-project`, `open-project`, `save-session`, `check-mask`, `bank-answers`, `read-bank`, `save-bank`, `copy-bank`, `repair-bank`, `import-words`, `read-report`, `read-list`, `save-list`, `read-mask`, `read-grid`, `delete-round`, `reset-session`, `command-line` | 30 s | no |
| `save-grid`, `preview` | 60 s | `preview` only |
| `fill` | 900 s | yes |
| `gaps`, `shade` | 300 s | yes |

## Files

| Path | What it holds |
| --- | --- |
| `app.py` | The entry: finds the kit and calls it with the manifest |
| `decorative-crossword.page-app.json` | The manifest: name, icons, web root, what ships, actions |
| `cw_app/` | The backend each action runs |
| `web/` | The editor page; only the entries the manifest's `web_include` names ship |
| `icon/app-icon.svg` | The full icon: a crossword hung as a picture on a cream wall |
| `icon/app-icon-small.svg` | The 16 and 32 pixel icon: the frame thicker, no wire, nail, or letters |
| `icon/AppIcon.icns` | The pre-rendered macOS app icon shipped beside the SVGs |
| `samples/` | A sample project folder, reply fixtures, and the `check-manifest` report |
| `test_app.py` | The suite (below); it also loads the grouped suites under `tests/` |
| `tests/test_app_live.py` | The live boundary smoke (below) |
| `tests/_app_live_guard.py` | The smoke's guards on its real-home build: dry only, into its scratch folder, and no real install path changed |

**The icon.** An oak frame with a white mat, hung by a wire from a nail, on a cream wall
tile. Inside, a 5 by 5 grid with four black blocks: DRAWS runs down the first column and ART
across the middle row, both real words crossing at the A. Both drawings are hand-written
SVG; install copies the pre-rendered `icon/AppIcon.icns` beside them by default. Because
`build_icns` reuses `icon/AppIcon.icns` while it exists, regenerate it after editing the
SVGs by deleting `icon/AppIcon.icns` before running `install-app` (then copy the new
`AppIcon.icns` back into `icon/`), or by calling `signed_app`'s `app_icon.build_icns` with
`use_prebuilt=False` (see `signed_app`'s `signed_app.md`).

## Prerequisites

macOS and Python 3.12 or later, with this folder and `page_app_kit/` both directly under the
repository root, where a clone puts them. Install
also needs Xcode's `swift` and a codesign identity in the signing setting; Inkscape is only
needed when no prebuilt `AppIcon.icns` sits beside the icon SVG, or when regenerating it.

## Testing

`test_app.py` loads the manifest through the kit and checks that its actions are exactly the
backend's, each with its command, timeout, and cancel flag; that no development file ships;
that `--help` and `--mode check-manifest` run in a fresh interpreter under a temporary home;
that a missing or shadowed kit stops the entry with exit `2`;
that both icons parse, the small one without letters; and that the page's copies of the
grid's largest side, the symmetry kinds, and the island letters equal the crossword's own.

**The live boundary smoke**, `tests/test_app_live.py`, fakes nothing. It builds and signs the
app into a temporary folder with `--mode install-app --dry-bundle` (which installs nothing and
writes nothing under the home), checks it with `codesign --verify --strict`, and checks that
the bundle's `web/` holds only `index.html`, `css`, and `js`, and that its `page-app.json` names
this interpreter and an absolute `cw_app/cw_app.py`. Then it runs the kit's three live Swift
tests. Two run that backend through the real bridge: a `fill` of `samples/session.json`, with
some fill settings taken from `samples/replies/fill-exit0.json`'s command (its seed, blocked
range, entries per theme, zero budget, step cap, and empty blocks) laid over the session's own
pins and theme floor, which must reply exit `0`
and publish `rounds/001`; and a `fill` of the session as it stands, stopped with `cancel` as
soon as its draft appears in `rounds/`, which must reply `canceled` and publish no round. The
third loads the bundle's own `web/` page through the app's window, as the installed app loads
it, and requires its scripts to have set up `pageApp.receive` and a rule of `web/css/app.css`
to have applied. It takes about a minute, and is skipped, with the reason, off macOS, without
`swift` or `codesign`, without Inkscape when `icon/AppIcon.icns` is absent, or without the
signing setting.

**The page's own suites** run from `web/`, after `npm ci` there. The unit suites, at
100% coverage of `js/`:

```bash
npm test
```

The browser suites serve the page over loopback and drive it in Playwright, against a mock
bridge rather than the app:

```bash
DCW_STAGE="$SCRATCH/stage" GATE_PYTHON="$PYTHON" npm run e2e
```

Here `$SCRATCH` stands for a scratch folder of the operator's choosing and `$PYTHON` for an
interpreter at Python 3.11 or later. `DCW_STAGE` is the folder the page is staged into (a
fresh temporary folder when unset), and `GATE_PYTHON` the interpreter that runs the loopback
server (`python3` when unset).
