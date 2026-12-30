# cw_app

The decorative crossword's JSON backend for its Dock app. The app's shell runs it once per
action; it reads one JSON request file, prints exactly one JSON envelope to stdout, and exits.
The crossword's command line is unchanged: this tool imports the crossword's own modules from
the project's `src/` and calls them, so a reply's report and a terminal run's are the same text.

## Usage

```bash
python3.12 cw_app.py --action check-mask --request request.json
```

Any Python 3.12 or later interpreter runs it; `python3.12` stands for one.

| Option | Required | Description |
| --- | --- | --- |
| `--action` | yes | One of the actions in the table below. |
| `--request` | yes | The JSON request file to read, at most 4 MiB. |

Prerequisites: Python 3.12 or later, and this folder at `app/cw_app/` in the repository: the
tool takes the crossword from the root, two folders above this file's folder, where
`decorative_crossword.py` must be, so the repository can be moved or renamed freely.

## Exit codes

| Exit | Meaning |
| --- | --- |
| `0` | Answered: one envelope on stdout. The crossword's own verdict is the envelope's `exit`. |
| `2` | Not answered: the request file was unreadable or malformed. One line on stderr, nothing on stdout. |

A refusal met while handling a well-formed request (a project folder that is gone, a path that
resolves outside the folder, an unreadable `session.json`) is answered, not failed: exit 0, with
envelope `exit` 2 and the reason as `report`, so the page can show it beside the action.

## The envelope

```json
{"schema": 1, "action": "check-mask", "exit": 0, "report": "the mask is good\n",
 "warnings": [], "result": {"mask_errors": []}}
```

It is printed as one line of ASCII JSON, so the bytes do not depend on the stream's encoding.
The app shell caps backend stdout at 1 MiB (1,048,576 bytes, including the trailing newline),
and `cwa_envelope` enforces `MAX_REPLY_BYTES` centrally so no action silently exceeds the limit
(an oversize reply becomes a compact exit-2 refusal instead).

## Actions

| Action | Request fields | Result fields |
| --- | --- | --- |
| `new-project` | `folder` | `session` |
| `open-project` | `folder` | `session`, `rounds`, `adopted`, `mask_errors`, `mask_omitted` (or `session_malformed` on exit 2) |
| `save-session` | `folder`, `session`, optional `preserve_mask` | `mask_errors` |
| `check-mask` | `mask` | `mask_errors` |
| `bank-answers` | `folder`, `banks`, optional `offset`, `limit` | `answers` (with `clue`, `rating`), `themes`, `bank_errors`, `offset`, `total_answers`, `next_offset`, `has_more` |
| `read-bank` | `folder`, `bank`, optional `offset`, `expected_sha256` | `text`, `next_offset`, `total_chars`, `done`, `sha256` (or `repairable` on exit 2) |
| `save-bank` | `folder`, `bank`, `text`, optional `banks`, `chunk_id`, `chunk_index`, `done` | (empty, or `staged_bytes` while staging) |
| `copy-bank` | `folder`, `bank`, optional `target` | `bank` |
| `repair-bank` | `folder`, `bank`, `mode` | `repaired`, `stripped_bom`, `replacements` (or `repairable` on exit 2) |
| `import-words` | `folder`, `bank`, one of `source_path` or `words_text`, optional `create`, `banks` | `bank`, `created`, `imported`, `duplicates`, `invalid`, `invalid_samples`, `total_entries` |
| `read-report` | `folder`, one of `round` or `kind`, optional `offset`, `expected_sha256` | `text`, `next_offset`, `total_chars`, `done`, `sha256`, `path` |
| `read-list` | `folder`, `path`, optional `offset`, `expected_sha256` | `text`, `next_offset`, `total_chars`, `done`, `sha256`, `path` |
| `save-list` | `folder`, `path`, `text`, optional `create` | `path` |
| `read-mask` | `folder`, `path` | `rows`, `mask_errors` |
| `read-grid` | `folder`, `round` | `round`, `rows`, `strays`, `sha256` |
| `save-grid` | `folder`, `round`, `rows`, optional `expected_sha256` | `round`, `rows`, `strays`, `svg`, `svg_path`, `report_path` |
| `delete-round` | `folder`, `round` | `rounds`, `current_round` |
| `reset-session` | `folder` | `session`, `rounds`, `backup`, `shape_backup`, `mask_errors` |
| `command-line` | `folder`, `session`, optional `mode`, `source_round`, `source_path`, `round` | `argv`, `text` |
| `fill` | `folder`, `session`, optional `source_round`, `source_path` | `round`, `svg`, `svg_path`, `report_path`, `report_truncated`, `rows`, `conforming`, `missed`, `strays`, `featured`, `remedies` |
| `gaps` | `folder`, `session`, `round` | `svg`, `svg_path`, `report_path`, `report_truncated`, `gaps` |
| `shade` | `folder`, `session`, `round` | `svg`, `svg_path`, `report_path`, `report_truncated`, `found` |
| `preview` | `folder`, `session`, `round` | `svg`, `svg_path`, `report_path`, `report_truncated` |

Every action is named in the action registry (`ACTION_NAMES` in `src/cwa_dispatch.py`), which
the app's manifest is checked against, and each has its handler there.

A `folder` is always absolute, because the tool runs in no particular working directory. A field
an action does not read is refused rather than ignored, so a misspelled one is caught.

- **`new-project`** makes `session.json` (every setting at its default) and `rounds/` in a new
  folder, or an empty existing one. A folder holding anything else is refused; Finder's
  `.DS_Store` does not count, since Finder writes one into any folder it shows.
- **`open-project`** answers `session.json`. A folder with a `shape.txt`, or with a root
  `grid_source.json` alone, and no `session.json` (one made with the command line) is adopted:
  its mask (or empty mask) with every default, `adopted` true, and no `session.json` written
  until the first save. When it holds a `grid_source.json` at its root and has no round yet,
  that grid is copied in as round 1, published whole as a fill's round is, with a `preview.svg`
  drawn by the crossword's `preview` when the grid can be drawn (a warning says why when it
  cannot). The root file stays where it is, and a grid that is a link leading out of the folder
  is not imported. An adopted session's `current_round` is the folder's last round. If
  `session.json` exists and fails to load, `open-project` returns exit 2 with
  `result={"session_malformed": true}` so the page can offer `reset-session`. `mask_errors`
  lists the mask's problems as `check-mask` judges them (a picture past 25 cells a side, say):
  the folder still opens, so the operator can fix the mask. A picture past the cap, by its
  rows or its widest row, is that one problem alone, never one per row, so the reply stays
  small however many rows the file holds. When the encoded mask exceeds `MASK_BUDGET`,
  `open-project` omits the mask rows from `session.mask` (`[]`), sets `mask_omitted` to `true`,
  and prepends a warning telling the operator to fix `shape.txt` or draw a new mask.
- **`save-session`** always writes `session.json`, so no edit is lost, refusing with exit 2 if
  the serialized `session.json` would exceed `cw_input.MAX_INPUT_BYTES`. When `preserve_mask`
  is `true`, the existing on-disk mask and `shape.txt` are preserved untouched while other
  session edits are saved. Otherwise, it writes `shape.txt` only when the mask is drawn and has
  no problems; when `mask` is empty it removes an existing regular `shape.txt` (never a
  symlink) so terminal runs match the unmasked session; otherwise `shape.txt` stays as it was
  and `mask_errors` says why.
- **`check-mask`** judges a mask without saving: envelope exit 0 when good, 2 when not.
  `mask_errors` are `{"line", "reason"}`, the line 1-based; a fault of the whole picture (too
  large, every cell masked) has `line` null and the crossword's own wording.
- **`bank-answers`** merges the banks as `fill` merges them, returning paginated slices
  (`offset`, `limit`, default 200, max 1000, shrinking automatically if needed to stay under
  `MAX_REPLY_BYTES`) with `total_answers`, `next_offset`, and `has_more`. Each answer carries
  `answer`, `theme`, `written`, `clue`, and `rating`. A bank the crossword refuses is answered
  in `bank_errors`, with exit 2.
- **`read-bank`** reads a `.json` word-bank file inside `folder` as raw UTF-8 text (even when
  currently invalid JSON, so the operator can repair it) in bounded chunks up to the
  crossword's 32 MiB input cap (`cw_input.MAX_INPUT_BYTES`). When the file begins with a UTF-8
  BOM or holds invalid UTF-8 bytes, it returns exit 2 with `result={"repairable": "bom"}` or
  `"utf8"`. Each reply stays within the 1 MiB shell stdout limit and carries `next_offset`,
  `total_chars`, `done`, and `sha256`; passing `offset` and `expected_sha256` on subsequent
  requests reassembles large banks without torn reads. Paths resolving outside `folder`
  (including escaping symlinks), the project folder itself, directories, non-`.json` files,
  and reserved project files (`session.json`, `shape.txt`, `grid_source.json`, and anything
  under `rounds/` or `.reports/`, matched case-insensitively) are refused.
- **`save-bank`** merges theme declarations across the session's other banks (from `banks` or
  `session.json`) before validating `text` with `cw_json.loads` and `cw_bank.parse_bank`, then
  atomically overwrites an existing `.json` word-bank file inside `folder` subject to the
  same path checks as `read-bank`. Conflicting theme definitions between banks are refused;
  broken peer banks are skipped so standalone editing keeps working. Large banks may be
  uploaded in staged chunks using `chunk_id`, `chunk_index`, and `done`, staying under the
  4 MiB request cap while binding the stage header to the target bank, appending chunk bytes
  in `O(N)` I/O, enforcing the 32 MiB total size bound, and cleaning up staging files on
  completion or refusal. Invalid JSON or schema errors return exit 2 without touching the file
  on disk.
- **`copy-bank`** copies an external `.json` bank (raw bytes, regular-file and size checks)
  into the project folder at `target` or a unique derived filename so it can be edited.
- **`repair-bank`** atomically repairs a BOM-prefixed (`strip-bom`) or invalid-UTF-8
  (`replace-invalid-utf8`) project-local bank. When `strip-bom` encounters invalid UTF-8 bytes
  after the BOM, it refuses without modifying the file and returns exit 2 with
  `result={"repairable": "utf8"}`.
- **`import-words`** imports a plain-text word list or dictionary (either from `source_path`
  on disk or pasted `words_text`, ignoring blank lines and `#` comments) into a new
  (`create: true`) or existing (`create: false`) project-local `.json` bank, merging session
  themes (from `banks` or `session.json`) when validating the existing bank. Each line is
  normalized and validated against `cw_answer.is_spelling` and `cw_grid.MIN_RUN`; duplicates
  and invalid lines are counted and reported (with up to 50 invalid-line samples), existing
  themes, clues, and ratings are preserved on merge, and writes go through
  `cw_emit.write_atomically`.
- **`read-report`** reads a round's `report.txt` (`round`) or a persisted read-action report
  under `.reports/` (`kind`: `gaps`, `shade`, or `preview`) in bounded UTF-8 chunks with
  `sha256` verification.
- **`read-list`** and **`save-list`** read (chunked) and create or overwrite project-local
  companion plain-text lists (`.txt`, `.lst`, `.dict`, `.words`, `.csv`), refusing reserved
  project files, `.reports/`, and `rounds/`.
- **`read-mask`** reads a mask file, dropping `#` comments and trimming trailing spaces, and
  returns `rows` and `mask_errors`. When the encoded mask exceeds `MASK_BUDGET`, it returns
  exit 2 with an empty `result` instead of truncating or exceeding `MAX_REPLY_BYTES`.
- **`read-grid`** reads a round's `grid_source.json` rows, stray letters, and SHA-256 digest.
- **`save-grid`** validates edited rows (with optional `expected_sha256` guard), writes a new
  round preserving metadata such as themes and clues, renders its `preview.svg`, and leaves the
  original round untouched.
- **`delete-round`** removes a real round directory and keeps `current_round` valid.
- **`reset-session`** backs up a malformed `session.json` (`session.json.bak` or numbered
  suffix), preserves a valid `shape.txt` (or backs up a malformed one to `shape.txt.bak`),
  and writes default settings preserving `rounds/`.
- **`command-line`** answers the CLI line for `mode` (`fill` default, `fill-again`, `gaps`,
  `shade`, or `preview`), honoring `source_round`, `source_path`, and `round` (`fill-again`
  requires `source_round` or `source_path`). For `fill` and
  `fill-again`, a session whose mask has problems is refused (exit 2, naming each problem), and
  a folder already holding round 999 is refused (exit 2);
  `text` leads with `mkdir -p rounds/NNN &&` (POSIX shell syntax, suitable for macOS Terminal,
  Linux, or Git Bash). For `gaps`, a valid mask whose dimensions differ
  from the round skips `--mask shape.txt` with a warning. `argv` starts at the subcommand,
  with project paths relative to the project folder; `text` puts the interpreter running this
  backend and the crossword's entry point, both absolute, in front of it. **Paste `text` into
  a terminal opened in the project folder**: its relative paths are read from there. A round's
  `command.txt` holds the line without the `mkdir`.

## The run actions

`fill`, `gaps`, `shade`, and `preview` run the crossword itself. Each builds its command line from
the session (`src/cwa_argv.py`), parses it with the crossword's own parser, and calls the
subcommand's own handler in-process, with the project folder as the working directory and both
streams captured. So:

- `exit` is the crossword's exit code, and `report` its stdout, byte for byte what a terminal
  run of the same line prints. On a refusal (exit 2) `report` is what it said on stderr, and
  `result` is `{}`.
- `warnings` are the stray-letter warnings it printed on stderr, one line each.
- `result` is read from the objects the report was rendered from (the search's outcome, the gaps
  search, the shade placement), never from the report's text. Cells are `[row, col]`, from 0. The
  shapes are the ones `app/samples/replies/` fixes.

Details per action:

- **`fill`** saves the session first (`session.json` and `shape.txt`), because the line reads
  the mask from `shape.txt`; a session whose mask has problems is refused before anything runs
  or is written. The run writes into a draft folder inside `rounds/` (named `.draft-` and a
  random part, which no round's three-digit name can match), which also gets `report.txt` and
  `command.txt`, and is then renamed whole to the next `rounds/NNN/`, the last step before the
  reply. A name already taken by something that is not a round (a file named `001`) is stepped
  past, and a folder already holding round 999, the last three digits can name, is refused. A
  rename is atomic, so a run stopped partway leaves a draft, never a half-written round, and the
  next run clears any leftover draft, though never through a link under a draft's name. A
  refusal writes no round. `command.txt` is the `command-line` action's `text` for that round without the leading `mkdir`,
  plus a newline: the run itself wrote into the draft, which the report never names, so the line
  prints the same report. `source_round` passes that round's grid as `--source`.
  - `missed` is `{reason, cells}`: the crossword's miss sentence, and the cells it names (a pin
    not held, a stray letter), empty for one naming none.
  - `strays` are the stray letters of the grid written, and `featured` each pin or featured
    answer the grid holds, with its cells.
- **`gaps`** saves the session as `fill` does (it passes the session's banks and `shape.txt`),
  and answers every group of gaps its report lists: `{pattern, cells, new_answers}`, where
  `new_answers` is the answers a gap of the group still needs: 0 for a ready group, 1 or 2 for
  the groups the report lists as needing one or two. Gaps that would absorb an answer are grouped
  only when `include_absorbing` lists them, and such a group carries its first gap's count, which
  may be 0 too: `new_answers` alone does not tell it from a ready group.
- **`shade`** answers `found`, `{word, cells}`: one word (`word`) with its picture as `svg`, or
  the ranked candidates of a word list (`words`), capped by `top` as the report caps them, with
  `svg` null, since the crossword draws only one word.
- **`preview`** answers the round drawn again with the session's `preview` settings.

`gaps`, `shade`, and `preview` draw into a draft that is removed once the SVG is read, leaving
`rounds/` untouched. They persist their latest full report and SVG (when one is drawn) under
`.reports/last-<kind>.txt` and `.reports/last-<kind>.svg` so the app can display the full
report and export the active SVG. On `fill`, `source_path` passes an external grid JSON as
`--source` (mutually exclusive with `source_round`), and non-conforming outcomes include
GUI-worded `remedies` without raw CLI flags. On `gaps`, a valid mask whose dimensions differ
from the round is skipped with a warning after running normal mask validation.

## The session

`session.json` is schema 1: `banks`, `mask` (text rows), `pins`, the `fill`, `gaps`, `shade`, and
`preview` settings, and `current_round`. Defaults come from the crossword's own configuration at
the moment a session is made, never from a copy here. A key missing from a stored session takes
its default, so an older session still opens; an unknown key is refused. Values are checked for
type here and for range by the crossword when it runs, so one judge, with the crossword's own
option names, decides what a setting may be.

## Where it writes

Only inside the project folder the request names, and only after resolving the path: a `..`
part, an absolute path elsewhere, and a link pointing out of the folder all resolve outside it
and are refused. Link policy differs by path role: plain-text lists (`read-list` and
`save-list`), the adopted root `grid_source.json`, `.reports/` and its files, `rounds/` and
round folders, `session.json` on `reset-session`, and `shape.txt` on unlink refuse all links
and reparse points, whereas word-bank paths (`read-bank`, `save-bank`, `import-words`,
`repair-bank`) and `save-session` writes resolve internal links that stay inside the
project folder. Project file writes
(`session.json`, `shape.txt`, `save-bank` single-shot and final commits, `import-words` bank
creation and merges, `repair-bank`, `save-list`, `.reports/` files, and
`.bank-save-<chunk_id>.tmp` stage headers) go through the crossword's atomic writer
(`cw_emit.write_atomically`), and raw-byte writes (`copy-bank` for non-UTF-8 files and
`reset-session`'s `session.json.bak` backup) use an atomic sibling temp-and-replace helper, so
each target file is whole or absent. Chunked `save-bank` uploads are the one non-atomic
intermediate write: chunk 0 creates `.bank-save-<chunk_id>.data.tmp` atomically, subsequent
intermediate chunks append raw UTF-8 bytes directly to `.bank-save-<chunk_id>.data.tmp` after
verified-open and prior-size checks (keeping total I/O `O(N)`), and both `.tmp` and `.data.tmp`
are removed on final commit or refusal (stale `.bank-save-*.tmp` files older than an hour are
swept on the next chunk-0 upload). A round (`fill` and `save-grid`) is published by one rename
of its finished draft, so a round is whole or absent too; `delete-round` removes a real round
directory. Word lists, phrase lists, mask files, external `--source` grids, and banks outside
the project folder may live anywhere; they are only read. Banks inside the project folder may
be created or merged via `import-words`, copied in via `copy-bank`, repaired via `repair-bank`,
and edited in place via `read-bank` and `save-bank`.

A round folder that is a link is no round: `rounds` never lists it, and a run asked to read it
(`gaps`, `shade`, `preview`, or `source_round`) is refused before anything runs, so a link cannot
point a round's reads elsewhere on disk.

## Layout

| Path | Holds |
| --- | --- |
| `cw_app.py` | The entry point: the two options, the import bootstrap, exit codes |
| `src/cwa_request.py` | Request parsing and validation (a fuzz target) |
| `src/cwa_schema.py` | The session schema: read, default, write back |
| `src/cwa_session.py` | The session on disk, the mask check, round folders |
| `src/cwa_adopt.py` | Adopting a CLI folder (and its root `grid_source.json`) as a project |
| `src/cwa_argv.py` | The exact `fill`, `gaps`, `shade`, and `preview` argv a session asks for |
| `src/cwa_paths.py` | The inside-the-folder check and command-line paths |
| `src/cwa_envelope.py` | The reply envelope |
| `src/cwa_errors.py` | `RequestError` |
| `src/cwa_project_actions.py` | Project lifecycle, mask check, bank-answers, and command-line actions |
| `src/cwa_bank_actions.py` | Chunked `read-bank`, `save-bank`, and `import-words` actions |
| `src/cwa_bank_extras.py` | Cross-bank theme merging, `copy-bank`, and `repair-bank` |
| `src/cwa_bank_stage.py` | Bank-bound, append-only chunk staging for `save-bank` |
| `src/cwa_file_actions.py` | `.reports/` persistence, `read-report`, `read-list`, `save-list`, and `read-mask` |
| `src/cwa_grid_actions.py` | `read-grid`, `save-grid`, `delete-round`, and `reset-session` |
| `src/cwa_run_actions.py` | The four run actions |
| `src/cwa_cli_run.py` | One crossword command run in-process, its streams captured |
| `src/cwa_run_results.py` | A run's structured result, from the crossword's objects |
| `src/cwa_rounds.py` | Round drafts, published whole as `rounds/NNN/` |
| `src/cwa_dispatch.py` | `ACTION_NAMES` and the handler table |
| `tests/` | One suite per module, run by `test_cw_app.py` |
| `samples/` | Two `check-mask` requests and their replies, to run by hand |
