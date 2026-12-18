"""Live boundary smoke for the Dock app: the real bundle, the real shell, the real backend.

Nothing here is faked. The app is built and signed into a temporary folder by the kit's
``install-app --dry-bundle`` (which installs nothing and writes nothing under the home), and
its signature is checked with ``codesign --verify --strict``. Then the kit's Swift package
runs its three environment-gated live tests against what the bundle holds: a ``fill`` of the
sample session through the backend it bakes in, which must reply exit 0 and publish round 1;
a ``fill`` stopped with the native ``cancel`` while it runs, which must reply ``canceled``
and publish no round; and the bundle's own page, loaded through the app's window, whose
scripts must set up ``pageApp.receive`` and whose stylesheet must apply.

The whole class is skipped, with the reason, off macOS, without Swift or codesign, without
the signing setting the kit signs with, or without Inkscape when `icon/AppIcon.icns` is absent.

Entry point assumptions: loaded by ``test_app.py`` from this folder's parent, which puts the
app's entry on ``sys.path``; its import puts the kit and its libraries there in turn.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import ClassVar

# This folder, so the guard module beside this file imports by bare name.
sys.path.insert(0, str(Path(__file__).resolve().parent))

import app
import page_app_kit  # on sys.path once app is imported
import pak_install  # the kit's src/, on sys.path once page_app_kit is imported
from _app_live_guard import (
    DRY_BUNDLE,
    DryBundleRefused,
    Fingerprint,
    InstallPathChanged,
    fingerprint,
    require_dry_bundle,
    run_watched,
)
from pak_manifest import load_manifest  # the kit's src/, as above

_APP_DIR = Path(__file__).resolve().parent.parent
_PROJECT = _APP_DIR.parent
_SAMPLE_SESSION = _APP_DIR / "samples" / "session.json"
#: The heart sample's bank, which the sample session names relative to app/samples/.
_SAMPLE_BANK = _PROJECT / "samples" / "heart_mask" / "bank.json"
_DISPLAY_NAME = "Decorative Crossword"
_KIT_DIR = app.find_library(_APP_DIR / "app.py", "page_app_kit")
_SWIFT_PACKAGE = _KIT_DIR / "app"

sys.path.append(str(app.find_library(_APP_DIR / "app.py", "bounded_run")))
sys.path.append(str(app.find_library(_APP_DIR / "app.py", "inkscape_locate")))
from bounded_run import run_bounded  # noqa: E402 - appended just above
from inkscape_locate import discover_inkscape  # noqa: E402 - appended just above

#: The kit's default signing setting, the one ``--dry-bundle`` signs with here.
_SIGNING_CONFIG = Path(page_app_kit.DEFAULT_SIGNING_CONFIG).expanduser()
#: How long building and signing the bundle may take.
_BUNDLE_TIMEOUT_SECONDS = 300
#: How long building the Swift package's tests and running the three live tests may take.
_SWIFT_TIMEOUT_SECONDS = 480
#: How long ``codesign --verify`` may take.
_CODESIGN_TIMEOUT_SECONDS = 60
#: The ``swift test --filter`` pattern that selects the three live tests.
_LIVE_FILTER = "test_real_backend_|test_real_page_"
#: The live tests, each of which must report that it passed (not that it was skipped).
_LIVE_TESTS = (
    "test_real_backend_roundtrip",
    "test_real_backend_cancel",
    "test_real_page_loads",
)
#: One rule of the page's own stylesheet (``css/app.css``), which the live page test
#: requires to have applied: the header toolbar is a flex row.
_PAGE_STYLE = {"selector": ".toolbar", "property": "display", "value": "flex"}
#: Settings taken from samples/replies/fill-exit0.json's command (its seed, blocked range,
#: entries per theme, zero budget, step cap and empty blocks) and laid over the sample
#: session, whose own pins and theme floor stay: a run that places every pin, exit 0. The
#: run is not that command, only these of its settings.
_CONFORMING_FILL: dict[str, object] = {
    "seed": 5,
    "min_blocked": 20.0,
    "max_blocked": 50.0,
    "min_entries_per_theme": 2,
    "time_budget": 0.0,
    "max_steps": 50000,
    "empty_blocks": True,
}
#: The web root's entries the manifest whitelists, and so all the bundle's web/ may hold.
_WEB_WHITELIST = {"index.html", "css", "js"}
#: A published round's folder name: digits only, never a hidden draft.
_ROUND_NAME = re.compile(r"^[0-9]+$")


def _skip_reason() -> str | None:
    """Why this host cannot run the live smoke, or None when it can."""
    if sys.platform != "darwin":
        return "the Dock app builds and runs on macOS only"
    for tool in ("swift", "codesign"):
        if shutil.which(tool) is None:
            return f"no {tool} on PATH: the bundle cannot be built and signed here"
    if not _SIGNING_CONFIG.is_file():
        return f"no signing setting at {page_app_kit.DEFAULT_SIGNING_CONFIG}: nothing to sign with"
    prebuilt_icon = load_manifest(app.MANIFEST).icon.with_name("AppIcon.icns")
    if not prebuilt_icon.is_file() and shutil.which(discover_inkscape(None)) is None:
        return "no Inkscape and no prebuilt AppIcon.icns: the bundle's icon cannot be drawn"
    return None


def _real_install_paths() -> tuple[Path, Path]:
    """Where a real install of this app writes under the real home: the app and its state."""
    home = Path.home()
    state = pak_install.state_dir(load_manifest(app.MANIFEST), home)
    return home / "Applications" / f"{_DISPLAY_NAME}.app", state


def _bundle_argv(target: Path) -> tuple[list[str], int]:
    """The argv that builds and signs the app into *target* with the kit's dry bundle.

    Returned with the index at which the builder put ``--dry-bundle``, so the guard checks
    the position the builder chose rather than searching for one.
    """
    argv = [sys.executable, str(_APP_DIR / "app.py"), "--mode", "install-app"]
    argv += ["--python", sys.executable]
    index = len(argv)
    argv += [DRY_BUNDLE, str(target), "--signing-config", str(_SIGNING_CONFIG)]
    return argv, index


def _sample_session(fill: dict[str, object] | None = None) -> dict[str, object]:
    """The sample session, its bank made absolute, with *fill*'s settings laid over."""
    session = json.loads(_SAMPLE_SESSION.read_text(encoding="utf-8"))
    session["banks"] = [str(_SAMPLE_BANK)]
    session["fill"].update(fill or {})
    return session


def _write_request(path: Path, folder: Path, session: dict[str, object]) -> Path:
    """Write the ``fill`` request the page would post for *folder*; return its path."""
    folder.mkdir()
    request = json.dumps({"folder": str(folder), "session": session})
    path.write_text(request, encoding="utf-8", newline="\n")
    return path


def _published_rounds(folder: Path) -> list[str]:
    """The round folders published in *folder*'s ``rounds/``; a hidden draft is not one."""
    rounds = folder / "rounds"
    if not rounds.is_dir():
        return []
    return sorted(
        entry.name for entry in rounds.iterdir() if _ROUND_NAME.match(entry.name)
    )


@unittest.skipIf(_skip_reason() is not None, _skip_reason() or "")
class LiveBoundaryTest(unittest.TestCase):
    """The signed bundle, and the real shell running the real backend it bakes in."""

    scratch: ClassVar[tempfile.TemporaryDirectory[str]]
    root: ClassVar[Path]
    home: ClassVar[Path]
    bundle: ClassVar[Path]
    built: ClassVar[subprocess.CompletedProcess[str]]
    #: The real install paths' fingerprints before the build, and after it.
    install_paths_before: ClassVar[list[Fingerprint]]
    install_paths_after: ClassVar[list[Fingerprint]]
    settings: ClassVar[dict[str, object]]
    swift: ClassVar[subprocess.CompletedProcess[str]]

    @classmethod
    def setUpClass(cls) -> None:
        """Build the bundle once, then run the live Swift tests once, for every test here."""
        cls.scratch = tempfile.TemporaryDirectory(prefix="cw-app-live-")
        # Registered at once, so a setUpClass that fails part way leaks no scratch tree.
        cls.addClassCleanup(cls.scratch.cleanup)
        cls.root = Path(cls.scratch.name)
        cls.home = cls.root / "home"
        cls.home.mkdir()
        # Compared in the setup, not only in a test, so deselecting that test cannot hide
        # a leak, and compared even when the build raises.
        cls.built, cls.install_paths_before, cls.install_paths_after = run_watched(
            cls._build_bundle, _real_install_paths()
        )
        cls.bundle = cls.root / "bundle" / f"{_DISPLAY_NAME}.app"
        settings_file = cls.bundle / "Contents" / "Resources" / "page-app.json"
        cls.settings = (
            json.loads(settings_file.read_text(encoding="utf-8"))
            if settings_file.is_file()
            else {}
        )
        cls.swift = cls._run_live_swift_tests()

    @classmethod
    def _build_bundle(cls) -> subprocess.CompletedProcess[str]:
        """Build and sign the app into ``bundle/`` with the kit's dry bundle; never install."""
        target = cls.root / "bundle"
        target.mkdir()
        argv, index = _bundle_argv(target)
        # The real HOME, unlike the Swift run: codesign finds the signing identity through
        # the user's keychain search list, read from the home, and under a temporary HOME it
        # fails with "no identity found". So the exact argv run is first held to a dry
        # build inside the scratch folder, before any process starts, and the class checks
        # that the real app path and the kit's real state folder are unchanged after it.
        require_dry_bundle(argv, index, cls.root)
        return run_bounded(argv, timeout=_BUNDLE_TIMEOUT_SECONDS)

    @classmethod
    def _isolated_env(cls) -> dict[str, str]:
        """This environment with ``HOME`` at the class's temporary home, for the Swift run.

        Nothing the live tests write can then reach the real home.
        """
        return {**os.environ, "HOME": str(cls.home)}

    @classmethod
    def _fill_argv(cls) -> list[str]:
        """The baked ``fill`` command, with the baked interpreter in its ``{python}`` slot."""
        actions = cls.settings.get("actions")
        if not isinstance(actions, dict):
            return []
        command = list(actions["fill"]["command"])
        return [str(cls.settings["python"]), *command[1:]]

    @classmethod
    def _run_live_swift_tests(cls) -> subprocess.CompletedProcess[str]:
        """Run the kit's live tests against the bundle, in a build folder of our own."""
        conforming = _write_request(
            cls.root / "fill.json",
            cls.root / "conforming",
            _sample_session(_CONFORMING_FILL),
        )
        stopped = _write_request(
            cls.root / "cancel.json", cls.root / "stopped", _sample_session()
        )
        env = {
            **cls._isolated_env(),
            "PAGE_APP_KIT_LIVE_ARGV": json.dumps(cls._fill_argv()),
            "PAGE_APP_KIT_LIVE_REQUEST": str(conforming),
            "PAGE_APP_KIT_LIVE_CANCEL_REQUEST": str(stopped),
            # The draft appears in rounds/ once the run is under way: cancel then.
            "PAGE_APP_KIT_LIVE_CANCEL_WHEN": str(cls.root / "stopped" / "rounds"),
            # The page the bundle ships, loaded as the installed app loads it.
            "PAGE_APP_KIT_LIVE_WEB_ROOT": str(
                cls.bundle / "Contents" / "Resources" / "web"
            ),
            "PAGE_APP_KIT_LIVE_WEB_STYLE": json.dumps(_PAGE_STYLE),
        }
        argv = ["swift", "test", "--package-path", str(_SWIFT_PACKAGE)]
        argv += [
            "--scratch-path",
            str(cls.root / "swift-build"),
            "--filter",
            _LIVE_FILTER,
        ]
        return run_bounded(argv, timeout=_SWIFT_TIMEOUT_SECONDS, env=env)

    def test_the_dry_bundle_builds(self) -> None:
        """``install-app --dry-bundle`` exits 0 and names the bundle it built."""
        self.assertEqual(self.built.returncode, 0, self.built.stderr)
        self.assertIn("built (not installed)", self.built.stdout)
        self.assertTrue(self.bundle.is_dir())

    def test_the_build_left_the_real_install_paths_alone(self) -> None:
        """The real app path and the kit's real state folder are as they were before."""
        self.assertEqual(self.install_paths_after, self.install_paths_before)

    def test_the_bundle_verifies_strictly(self) -> None:
        """``codesign --verify --strict`` accepts the signed bundle."""
        done = run_bounded(
            ["codesign", "--verify", "--strict", str(self.bundle)],
            timeout=_CODESIGN_TIMEOUT_SECONDS,
        )
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_the_bundle_ships_only_the_web_whitelist(self) -> None:
        """``web/`` holds exactly the manifest's ``web_include`` entries."""
        web = self.bundle / "Contents" / "Resources" / "web"
        self.assertEqual({entry.name for entry in web.iterdir()}, _WEB_WHITELIST)

    def test_the_baked_settings_name_the_interpreter_and_the_backend(self) -> None:
        """``page-app.json`` names this interpreter and an absolute ``cw_app.py``."""
        self.assertEqual(self.settings.get("python"), sys.executable)
        backend = Path(self._fill_argv()[1])
        self.assertTrue(backend.is_absolute())
        self.assertEqual(backend, _APP_DIR / "cw_app" / "cw_app.py")
        actions = self.settings["actions"]
        assert isinstance(actions, dict)
        self.assertIs(actions["fill"]["cancelable"], True)

    def test_every_live_swift_test_passes(self) -> None:
        """Every live test ran and passed: none was skipped for a variable left unset."""
        output = self.swift.stdout + self.swift.stderr
        self.assertEqual(self.swift.returncode, 0, output[-4000:])
        for name in _LIVE_TESTS:
            with self.subTest(test=name):
                self.assertRegex(output, rf"Test {name}\(\) passed")

    def test_the_conforming_fill_published_round_one(self) -> None:
        """The exit-0 fill through the shell published its round as ``rounds/001``."""
        self.assertEqual(_published_rounds(self.root / "conforming"), ["001"])

    def test_the_canceled_fill_published_no_round(self) -> None:
        """The fill stopped mid-run published nothing; at most a hidden draft is left."""
        self.assertTrue((self.root / "stopped" / "rounds").is_dir())
        self.assertEqual(_published_rounds(self.root / "stopped"), [])


class DryBundleGuardTest(unittest.TestCase):
    """The guard the live build passes before it runs: dry, and into the scratch folder.

    These run on every host, the live class's skips aside, since they start no process.
    """

    def setUp(self) -> None:
        """A scratch folder of the test's own, standing in for the class's."""
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.scratch = Path(scratch.name)

    def refused(self, argv: list[str], index: int, words: str) -> None:
        """Assert the guard refuses *argv* with *index*, saying *words*."""
        with self.assertRaisesRegex(DryBundleRefused, words):
            require_dry_bundle(argv, index, self.scratch)

    def test_the_real_argv_passes_and_names_its_target(self) -> None:
        """The argv the live build runs is accepted, and its target is returned resolved."""
        target = self.scratch / "bundle"
        argv, index = _bundle_argv(target)
        self.assertEqual(
            require_dry_bundle(argv, index, self.scratch), target.resolve()
        )

    def test_an_index_that_is_not_the_flag_is_refused(self) -> None:
        """The builder's index must hold ``--dry-bundle``; one past the end is refused too."""
        argv, index = _bundle_argv(self.scratch / "b")
        missing = [element for element in argv if element != "--dry-bundle"]
        self.refused(missing, index, "not --dry-bundle")
        self.refused(argv, len(argv), "not --dry-bundle")

    def test_a_second_dry_bundle_is_refused(self) -> None:
        """Given twice, the parser would take the last: refused."""
        argv, index = _bundle_argv(self.scratch / "b")
        self.refused([*argv, "--dry-bundle", str(self.scratch / "c")], index, "once")

    def test_a_dry_bundle_with_no_path_after_it_is_refused(self) -> None:
        """A trailing ``--dry-bundle`` names no folder: refused."""
        self.refused(["python", "app.py", "--dry-bundle"], 2, "names no folder")

    def test_a_flag_that_is_another_options_value_is_refused(self) -> None:
        """``--python --dry-bundle <path>``: the flag is the value of ``--python``."""
        target = str(self.scratch / "b")
        argv = ["python", "app.py", "--mode", "install-app", "--python", "--dry-bundle"]
        self.refused([*argv, target], 5, "option and value pairs")

    def test_a_target_outside_the_scratch_folder_is_refused(self) -> None:
        """A plain outside path, a ``..`` escape, and the scratch folder itself."""
        with tempfile.TemporaryDirectory() as elsewhere:
            for target in (
                Path(elsewhere),
                self.scratch / ".." / "bundle",
                self.scratch / "a" / ".." / ".." / "bundle",
                self.scratch,
            ):
                with self.subTest(target=target):
                    self.refused(*_bundle_argv(target), "outside")

    def test_a_target_that_leaves_through_a_link_is_refused(self) -> None:
        """A link inside the scratch folder pointing out of it is followed, and refused."""
        with tempfile.TemporaryDirectory() as elsewhere:
            link = self.scratch / "link"
            link.symlink_to(elsewhere, target_is_directory=True)
            self.refused(*_bundle_argv(link / "bundle"), "outside")


class WatchedBuildTest(unittest.TestCase):
    """The before-and-after watch on the real install paths, around a fake build."""

    def setUp(self) -> None:
        """A watched path of the test's own, absent at first."""
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.watched = Path(scratch.name) / "Watched.app"

    def leak(self) -> None:
        """What a real install would do: put something at the watched path."""
        self.watched.mkdir()

    def test_a_clean_build_returns_its_result_and_equal_fingerprints(self) -> None:
        """Nothing changed: the build's result, with before equal to after."""
        result, before, after = run_watched(lambda: "built", [self.watched])
        self.assertEqual((result, before), ("built", after))

    def test_a_build_that_leaks_is_refused(self) -> None:
        """A build that returns but changed a watched path fails."""

        def build() -> str:
            self.leak()
            return "built"

        with self.assertRaisesRegex(InstallPathChanged, "Watched.app"):
            run_watched(build, [self.watched])

    def test_a_crashing_build_that_leaks_reports_both(self) -> None:
        """The leak is still reported, with the build's own error as its context."""

        def build() -> str:
            self.leak()
            raise RuntimeError("the build crashed")

        with self.assertRaises(InstallPathChanged) as caught:
            run_watched(build, [self.watched])
        self.assertIsInstance(caught.exception.__context__, RuntimeError)

    def test_a_crashing_build_that_leaks_nothing_raises_its_own_error(self) -> None:
        """No leak: the build's own error comes through unchanged."""

        def build() -> str:
            raise RuntimeError("the build crashed")

        with self.assertRaisesRegex(RuntimeError, "crashed"):
            run_watched(build, [self.watched])


class FingerprintTest(unittest.TestCase):
    """The fingerprint the live class takes of the real install paths, before and after."""

    def setUp(self) -> None:
        """A folder of the test's own, standing in for the kit's state folder."""
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.folder = Path(scratch.name) / "state"
        self.folder.mkdir()
        self.child = self.folder / "app.json"
        self.child.write_text("{}", encoding="utf-8", newline="\n")

    def test_an_in_place_rewrite_of_a_child_changes_it(self) -> None:
        """Rewriting a child file in place, same inode, still changes the fingerprint."""
        before = fingerprint(self.folder)
        inode = self.child.stat().st_ino
        stamp = self.child.stat().st_mtime_ns
        with self.child.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write('{"bundle": "elsewhere"}')
        # The test's own stamp, one second on, so a coarse clock cannot hide the rewrite.
        os.utime(self.child, ns=(stamp + 10**9, stamp + 10**9))
        self.assertEqual(self.child.stat().st_ino, inode)
        self.assertNotEqual(fingerprint(self.folder), before)

    def test_an_unchanged_folder_keeps_it(self) -> None:
        """Two readings with nothing written in between are equal."""
        self.assertEqual(fingerprint(self.folder), fingerprint(self.folder))

    def test_a_missing_path_or_one_under_a_file_is_absent(self) -> None:
        """Nothing there, or a path through a file, reads as absent."""
        self.assertIsNone(fingerprint(self.folder / "missing"))
        self.assertIsNone(fingerprint(self.child / "under-a-file"))


if __name__ == "__main__":  # pragma: no cover - the suite's direct entry point
    unittest.main()
