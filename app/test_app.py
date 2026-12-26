"""Suite for `app`: the Dock app's manifest, its entry file, its icons, and the page's limits.

Nothing here builds, signs or installs the app, and nothing touches the real home folder:
the manifest is only loaded, and each run of the entry file points ``HOME`` at a temporary
folder. The page's copies of three crossword limits are read out of its scripts and held
to the crossword's own values, so the page cannot drift from what the CLI accepts.

Entry point assumptions: run as a script, so this file's own directory is on `sys.path`
and `import app` resolves the sibling subject, whose import puts the kit on `sys.path`.
"""

from __future__ import annotations

import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ElementTree
from contextlib import redirect_stderr
from pathlib import Path

_HERE = Path(__file__).resolve().parent
_PROJECT = _HERE.parent
sys.path.insert(0, str(_HERE))
# The backend's modules and the crossword's own, both imported by bare name.
sys.path[1:1] = [str(_HERE / "cw_app" / "src"), str(_PROJECT / "src")]

import app  # noqa: E402 - beside this file; its import puts the kit on sys.path
import cw_config  # noqa: E402 - the crossword's src/, inserted above
import cw_grid  # noqa: E402 - the crossword's src/, inserted above
import cw_island  # noqa: E402 - the crossword's src/, inserted above
import cw_symmetry  # noqa: E402 - the crossword's src/, inserted above
import cwa_argv  # noqa: E402 - the backend's src/, inserted above
import cwa_dispatch  # noqa: E402 - the backend's src/, inserted above
import cwa_schema  # noqa: E402 - the backend's src/, inserted above
from pak_manifest import Manifest, describe, load_manifest  # noqa: E402 - via app

# The shared bounded-subprocess library, found where the entry finds every library.
sys.path.append(str(app.find_library(_HERE / "app.py", "bounded_run")))
from bounded_run import run_bounded  # noqa: E402 - appended just above

#: How long one run of the entry file may take.
_RUN_TIMEOUT_SECONDS = 60
#: Each action's timeout and whether the page may cancel it: the long runs may be stopped.
_LIMITS = {
    "new-project": (30.0, False),
    "open-project": (30.0, False),
    "save-session": (30.0, False),
    "check-mask": (30.0, False),
    "bank-answers": (30.0, False),
    "read-bank": (30.0, False),
    "save-bank": (30.0, False),
    "copy-bank": (30.0, False),
    "repair-bank": (30.0, False),
    "import-words": (30.0, False),
    "read-report": (30.0, False),
    "read-list": (30.0, False),
    "save-list": (30.0, False),
    "read-mask": (30.0, False),
    "read-grid": (30.0, False),
    "save-grid": (60.0, False),
    "delete-round": (30.0, False),
    "reset-session": (30.0, False),
    "command-line": (30.0, False),
    "fill": (900.0, True),
    "gaps": (300.0, True),
    "shade": (300.0, True),
    "preview": (60.0, True),
}
#: The web root's entries that must never ship: development files and tool configs.
_NEVER_SHIPPED = (
    "dev",
    "tests",
    "node_modules",
    "package.json",
    "package-lock.json",
    "eslint.config.mjs",
    "tsconfig.json",
    "playwright.config.mjs",
)
_SVG_NS = "{http://www.w3.org/2000/svg}"
_ICON_DIR = _HERE / "icon"
_JS_DIR = _HERE / "web" / "js"
_SAMPLE_REPORT = _HERE / "samples" / "check-manifest.txt"


def _manifest() -> Manifest:
    """The app's manifest, loaded and validated by the kit."""
    return load_manifest(app.MANIFEST)


class ManifestTest(unittest.TestCase):
    """The manifest loads through the kit and names exactly the backend's actions."""

    def test_loads_with_the_app_identity(self) -> None:
        """Name, display name, document and icons are the crossword's."""
        manifest = _manifest()
        self.assertEqual(manifest.name, "decorative-crossword")
        self.assertEqual(manifest.display_name, "Decorative Crossword")
        self.assertEqual(manifest.bundle_id, "local.pageappkit.decorative-crossword")
        self.assertEqual(manifest.document_kind, "folder")
        self.assertEqual(manifest.new_title, "New Crossword")
        self.assertEqual(manifest.icon, _ICON_DIR / "app-icon.svg")
        self.assertEqual(manifest.small_icon, _ICON_DIR / "app-icon-small.svg")
        self.assertEqual(manifest.python_floor, (3, 12))

    def test_actions_equal_the_backend_registry(self) -> None:
        """Every manifest action has a backend name, and every backend name an action."""
        self.assertEqual(tuple(_manifest().actions), cwa_dispatch.ACTION_NAMES)

    def test_each_action_runs_the_backend_with_its_own_name(self) -> None:
        """One command shape for all: the backend, the action's name, the request file."""
        for name, action in _manifest().actions.items():
            with self.subTest(action=name):
                self.assertEqual(
                    action.command,
                    (
                        "{python}",
                        "./cw_app/cw_app.py",
                        "--action",
                        name,
                        "--request",
                        "{request}",
                    ),
                )

    def test_each_action_has_its_timeout_and_cancel_flag(self) -> None:
        """The long runs get long timeouts and may be canceled; the quick ones not."""
        actions = _manifest().actions
        found = {n: (a.timeout_seconds, a.cancelable) for n, a in actions.items()}
        self.assertEqual(found, _LIMITS)

    def test_the_file_menu_adds_export_svg(self) -> None:
        """Export SVG is the manifest's one menu item, so the kit's menu stays generic."""
        items = [(i.item, i.title, i.key) for i in _manifest().menu_items]
        self.assertEqual(items, [("export-svg", "Export SVG…", "e")])

    def test_ships_only_runtime_web_entries(self) -> None:
        """The page ships, and no development file or tool config does."""
        include = _manifest().web_include
        self.assertEqual(include, ("index.html", "css", "js"))
        for name in _NEVER_SHIPPED:
            with self.subTest(entry=name):
                self.assertNotIn(name, include)

    def test_sample_report_is_what_check_manifest_prints(self) -> None:
        """The hand-verification sample matches the kit's report for this manifest."""
        expected = _SAMPLE_REPORT.read_text(encoding="utf-8")
        self.assertEqual("\n".join(describe(_manifest())) + "\n", expected)


class EntryRunTest(unittest.TestCase):
    """The entry file run as a script, in a fresh interpreter, under a temporary home."""

    def setUp(self) -> None:
        """A temporary home, so no run can read or write the real one."""
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name)

    def run_entry(self, *argv: str) -> subprocess.CompletedProcess[str]:
        """Run ``app.py`` with *argv* in an isolated interpreter; the finished run."""
        env = {**os.environ, "HOME": str(self.home), "PYTHONDONTWRITEBYTECODE": "1"}
        return run_bounded(
            [sys.executable, "-I", str(_HERE / "app.py"), *argv],
            timeout=_RUN_TIMEOUT_SECONDS,
            env=env,
        )

    def test_help_names_the_modes_and_prerequisites(self) -> None:
        """``--help`` runs and documents itself."""
        done = self.run_entry("--help")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("--mode", done.stdout)
        self.assertIn("check-manifest", done.stdout)
        self.assertIn("Prerequisites", done.stdout)

    def test_check_manifest_prints_the_sample_report(self) -> None:
        """``--mode check-manifest`` accepts the manifest and prints the sample's report."""
        done = self.run_entry("--mode", "check-manifest")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, _SAMPLE_REPORT.read_text(encoding="utf-8"))
        self.assertEqual(list(self.home.iterdir()), [])


class FindLibraryTest(unittest.TestCase):
    """The fixed place of a shared library: directly under the project root."""

    def test_finds_the_kit_at_the_project_root(self) -> None:
        """The kit is found in its folder directly under the project root."""
        found = app.find_library(Path(app.__file__).resolve(), "page_app_kit")
        self.assertEqual(found, _PROJECT / "page_app_kit")
        self.assertTrue((found / "page_app_kit.py").is_file())

    def test_finds_a_library_directly_under_the_root(self) -> None:
        """A library in a folder of its own name beside ``app/`` is the one taken."""
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            (root / "page_app_kit").mkdir()
            (root / "page_app_kit" / "page_app_kit.py").write_text(
                "", encoding="utf-8", newline="\n"
            )
            start = root / "app" / "app.py"
            self.assertEqual(
                app.find_library(start, "page_app_kit"), root / "page_app_kit"
            )

    def test_a_library_above_the_root_is_never_taken(self) -> None:
        """A library planted above the root is not searched for: exit 2, naming it."""
        err = io.StringIO()
        with tempfile.TemporaryDirectory() as scratch:
            above = Path(scratch)
            (above / "page_app_kit").mkdir()
            (above / "page_app_kit" / "page_app_kit.py").write_text(
                "", encoding="utf-8", newline="\n"
            )
            start = above / "project" / "app" / "app.py"
            with self.assertRaises(SystemExit) as caught, redirect_stderr(err):
                app.find_library(start, "page_app_kit")
        self.assertEqual(caught.exception.code, 2)
        self.assertIn("page_app_kit", err.getvalue())

    def test_a_missing_library_exits_2_naming_it(self) -> None:
        """No library above the start: exit 2, could not run, with one stderr line."""
        err = io.StringIO()
        with tempfile.TemporaryDirectory() as scratch:
            start = Path(scratch) / "app" / "app.py"
            with self.assertRaises(SystemExit) as caught, redirect_stderr(err):
                app.find_library(start, "no_such_library")
        self.assertEqual(caught.exception.code, 2)
        self.assertIn("no_such_library", err.getvalue())
        self.assertEqual(err.getvalue().count("\n"), 1)


class KitShadowTest(unittest.TestCase):
    """A same-named module earlier on ``sys.path`` never runs in the kit's place."""

    def test_a_module_from_elsewhere_is_refused(self) -> None:
        """A module loaded from another folder, or from no file, exits 2 naming it."""
        kit_dir = app.find_library(_HERE / "app.py", "page_app_kit")
        for module_file in (str(_HERE / "page_app_kit.py"), None):
            with self.subTest(module_file=module_file):
                err = io.StringIO()
                with self.assertRaises(SystemExit) as caught, redirect_stderr(err):
                    app.require_found(module_file, kit_dir, "page_app_kit")
                self.assertEqual(caught.exception.code, 2)
                self.assertIn("page_app_kit", err.getvalue())

    def test_the_found_module_passes(self) -> None:
        """The kit loaded from the folder the search found is accepted."""
        kit_dir = app.find_library(_HERE / "app.py", "page_app_kit")
        app.require_found(str(kit_dir / "page_app_kit.py"), kit_dir, "page_app_kit")

    def test_a_shadowing_kit_stops_the_entry_with_exit_2(self) -> None:
        """The entry runs only the kit its own search found, or stops naming it."""
        with tempfile.TemporaryDirectory() as scratch:
            (Path(scratch) / "page_app_kit.py").write_text(
                'def main(argv, **kwargs):\n    print("shadow ran")\n    return 0\n',
                encoding="utf-8",
                newline="\n",
            )
            probe = (
                "import runpy, sys; "
                f"sys.path.insert(0, {scratch!r}); "
                f"sys.argv = [{str(_HERE / 'app.py')!r}, '--help']; "
                f"runpy.run_path({str(_HERE / 'app.py')!r}, run_name='__main__')"
            )
            env = {**os.environ, "HOME": scratch, "PYTHONDONTWRITEBYTECODE": "1"}
            done = run_bounded(
                [sys.executable, "-I", "-c", probe],
                timeout=_RUN_TIMEOUT_SECONDS,
                env=env,
            )
        self.assertNotIn("shadow ran", done.stdout)
        self.assertEqual(done.returncode, 2, done.stdout)
        self.assertIn("page_app_kit", done.stderr)


def _parse_svg(path: Path) -> ElementTree.Element:
    """The root element of the SVG file at *path*."""
    return ElementTree.parse(path).getroot()


class IconTest(unittest.TestCase):
    """The two icon drawings: both parse, the small one is letterless."""

    def test_both_parse_as_titled_svg(self) -> None:
        """Each drawing is an SVG document with a title."""
        for name in ("app-icon.svg", "app-icon-small.svg"):
            with self.subTest(icon=name):
                root = _parse_svg(_ICON_DIR / name)
                self.assertEqual(root.tag, _SVG_NS + "svg")
                self.assertIsNotNone(root.find(_SVG_NS + "title"))

    def test_small_icon_has_no_text(self) -> None:
        """At 16 and 32 pixels the letters drop out."""
        root = _parse_svg(_ICON_DIR / "app-icon-small.svg")
        self.assertEqual(list(root.iter(_SVG_NS + "text")), [])

    def test_full_icon_spells_draws_down_and_art_across(self) -> None:
        """DRAWS down the first column, ART across the middle row, crossing at the A."""
        root = _parse_svg(_ICON_DIR / "app-icon.svg")
        letters = [
            (float(t.get("y", "0")), float(t.get("x", "0")), t.text or "")
            for t in root.iter(_SVG_NS + "text")
        ]
        first_x = min(x for _, x, _ in letters)
        down = "".join(c for _, x, c in sorted(letters) if x == first_x)
        middle_y = sorted({y for y, _, _ in letters})[len(down) // 2]
        across = "".join(
            c for y, _, c in sorted(letters, key=lambda t: t[1]) if y == middle_y
        )
        self.assertEqual(down, "DRAWS")
        self.assertEqual(across, "ART")


def _js_constant(path: Path, name: str) -> object:
    """The JSON-literal value of ``const <name> = ...;`` in the script at *path*."""
    pattern = re.compile(
        rf"^(?:export\s+)?const\s+{re.escape(name)}\s*=\s*(.+?);\s*$", re.MULTILINE
    )
    found = pattern.search(path.read_text(encoding="utf-8"))
    if found is None:
        raise AssertionError(f"no const {name} in {path.name}")
    return json.loads(found.group(1))


class PageLimitsTest(unittest.TestCase):
    """The page's copies of the crossword's limits equal the crossword's own."""

    def test_max_side(self) -> None:
        """The mask editor's largest side is the grid's."""
        self.assertEqual(
            _js_constant(_JS_DIR / "mask.js", "MAX_SIDE"), cw_grid.MAX_SIDE
        )

    def test_symmetry_kinds(self) -> None:
        """The settings panel offers exactly the crossword's symmetry kinds, in order."""
        kinds = _js_constant(_JS_DIR / "settings.js", "SYMMETRY_KINDS")
        self.assertEqual(kinds, list(cw_symmetry.KINDS))

    def test_island_letters(self) -> None:
        """The settings panel accepts exactly the crossword's island letters."""
        letters = _js_constant(_JS_DIR / "settings.js", "ISLAND_LETTERS")
        self.assertIsInstance(letters, str)
        self.assertEqual(tuple(str(letters)), cw_island.ISLAND_LETTERS)

    def test_max_time_budget(self) -> None:
        """The longest time budget plus its margin is the fill action's timeout."""
        settings = _JS_DIR / "settings.js"
        timeout = _js_constant(settings, "FILL_TIMEOUT")
        margin = _js_constant(settings, "TIME_BUDGET_MARGIN")
        self.assertEqual(timeout, _manifest().actions["fill"].timeout_seconds)
        self.assertIsInstance(margin, int)
        self.assertGreater(int(str(margin)), 0)
        # The cap is the timeout less the margin, as written: cap + margin == timeout.
        self.assertRegex(
            settings.read_text(encoding="utf-8"),
            r"(?m)^const MAX_TIME_BUDGET = FILL_TIMEOUT - TIME_BUDGET_MARGIN;$",
        )

    def test_max_cell(self) -> None:
        """The settings panel's largest cell size is the crossword's."""
        self.assertEqual(
            _js_constant(_JS_DIR / "settings.js", "MAX_CELL"), cw_config.MAX_CELL
        )

    def test_min_run(self) -> None:
        """The settings panel's minimum shade length matches the grid's minimum run."""
        self.assertEqual(
            _js_constant(_JS_DIR / "settings.js", "MIN_RUN"), cw_grid.MIN_RUN
        )

    def test_a_missing_constant_is_reported(self) -> None:
        """A renamed constant fails loudly rather than comparing nothing."""
        with self.assertRaises(AssertionError):
            _js_constant(_JS_DIR / "mask.js", "NO_SUCH_CONSTANT")


#: Per-file floors for the grouped suites under `tests/`. A file that stops being
#: discovered (a rename, a lost `load_tests`) would otherwise drop silently to zero.
#: Raise a floor when you add tests; never lower one to make a run pass. Skipped tests
#: still count: the floor is about loading, and the live suite skips off macOS.
_MIN_GROUPED_TESTS_BY_FILE: dict[str, int] = {
    "test_app_live.py": 22,
}


def _grouped_suite() -> unittest.TestSuite:
    """Every `test_*.py` under `tests/`, loaded as top-level modules."""
    suite_dir = _HERE / "tests"
    return unittest.TestLoader().discover(str(suite_dir), top_level_dir=str(suite_dir))


def load_tests(
    _loader: unittest.TestLoader, tests: unittest.TestSuite, _pattern: str | None
) -> unittest.TestSuite:
    """unittest's hook: this module's own tests and the grouped suites under `tests/`.

    Top-level discovery skips the `tests/` dir, so this hook is what runs them.
    """
    return unittest.TestSuite([tests, _grouped_suite()])


def _tests_by_module(suite: unittest.TestSuite) -> dict[str, int]:
    """Flatten a possibly-nested suite into a per-module test count."""
    counts: dict[str, int] = {}
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            for module, count in _tests_by_module(item).items():
                counts[module] = counts.get(module, 0) + count
        else:
            filename = f"{type(item).__module__}.py"
            counts[filename] = counts.get(filename, 0) + 1
    return counts


class GroupedSuiteDiscoveryTest(unittest.TestCase):
    """Fail loudly when a grouped suite under `tests/` stops loading."""

    def test_grouped_suites_meet_their_floors(self) -> None:
        """Each grouped file yields at least its floor of tests."""
        counts = _tests_by_module(_grouped_suite())
        self.assertEqual(counts.keys(), _MIN_GROUPED_TESTS_BY_FILE.keys())
        for filename, floor in _MIN_GROUPED_TESTS_BY_FILE.items():
            with self.subTest(suite=filename):
                self.assertGreaterEqual(counts[filename], floor)


class PageSettingsTest(unittest.TestCase):
    """The page's settings tables stay tied to the backend's session schema.

    The page's own suite holds each table's keys to the sample session's; this
    holds the sample to the schema, and the page's option rule to the argv
    builder's, so a setting added to the backend fails one of the two.
    """

    def test_sample_session_holds_every_schema_setting_in_order(self) -> None:
        """Each section of the sample session lists the schema's keys, in its order."""
        sample = json.loads((_HERE / "samples" / "session.json").read_text("utf-8"))
        for section, fields in cwa_schema.SECTIONS.items():
            with self.subTest(section=section):
                self.assertEqual(list(sample[section]), list(fields))

    def test_each_option_is_its_key_with_dashes_but_feature(self) -> None:
        """The page derives an option as ``--`` plus the key with ``-`` for ``_``."""
        tables = {
            "fill": cwa_argv.FILL_OPTIONS,
            "gaps": cwa_argv.GAPS_OPTIONS,
            "shade": cwa_argv.SHADE_OPTIONS,
            "preview": cwa_argv.PREVIEW_OPTIONS,
        }
        for section, options in tables.items():
            for key, option in options.items():
                with self.subTest(section=section, key=key):
                    derived = "--" + key.replace("_", "-")
                    expected = "--feature" if key == "features" else derived
                    self.assertEqual(option, expected)


if __name__ == "__main__":  # pragma: no cover - the suite's direct entry point
    unittest.main()
