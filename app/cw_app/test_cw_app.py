"""Suite for `cw_app`: the entry point in-process, and the aggregator for `tests/`.

Entry point assumptions: run as a script, so this file's own directory is on
`sys.path` and `import cw_app` resolves the sibling subject. The
behavior suites live in `tests/`, one per module; `load_tests` below adds them,
and the floors keep one that stops being discovered from vanishing unnoticed.
"""

from __future__ import annotations

import contextlib
import errno
import io
import json
import os
import shutil
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

_HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE))

import cw_app  # noqa: E402 - import follows the sys.path bootstrap above
import cwa_paths  # noqa: E402 - on sys.path once the entry point is imported
import cwa_request  # noqa: E402 - on sys.path once the entry point is imported

#: Per-file floors. A grouped file that stops being discovered (a rename, a
#: lost `load_tests`) would otherwise drop silently to zero. Raise a floor when
#: you add tests; never lower one to make a run pass. Tool-PREFIXED filenames:
#: mypy names a non-package module by its basename, so a bare `test_cli.py`
#: would collide with another folder's.
_MIN_GROUPED_TESTS_BY_FILE: dict[str, int] = {
    "test_cwa_request.py": 31,
    "test_cwa_schema.py": 37,
    "test_cwa_paths.py": 18,
    "test_cwa_session.py": 28,
    "test_cwa_argv.py": 26,
    "test_cwa_project_actions.py": 25,
    "test_cwa_bank_edit.py": 21,
    "test_cwa_bank_chunks.py": 7,
    "test_cwa_bank_stage.py": 11,
    "test_cwa_word_import.py": 17,
    "test_cwa_adopt.py": 13,
    "test_cwa_dispatch.py": 14,
    "test_cwa_cli.py": 5,
    "test_cwa_run_argv.py": 11,
    "test_cwa_run_rounds.py": 13,
    "test_cwa_run_fill.py": 21,
    "test_cwa_run_reads.py": 18,
    "test_cwa_run_contract.py": 15,
    "test_cwa_bank_parity.py": 12,
    "test_cwa_file_parity.py": 9,
    "test_cwa_grid_parity.py": 8,
    "test_cwa_bank_file_edges.py": 5,
    "test_cwa_grid_edges.py": 2,
}


def _grouped_suite() -> unittest.TestSuite:
    """Every `test_*.py` under `tests/`, loaded as top-level modules."""
    suite_dir = _HERE / "tests"
    return unittest.TestLoader().discover(str(suite_dir), top_level_dir=str(suite_dir))


def load_tests(
    loader: unittest.TestLoader, tests: unittest.TestSuite, pattern: str | None
) -> unittest.TestSuite:
    """Add the grouped suites under `tests/` to this module's own.

    Top-level discovery skips the `tests/` dir, so this hook is what runs those
    files and includes them in this suite's coverage.
    """
    suite = unittest.TestSuite([tests])
    suite.addTest(_grouped_suite())
    return suite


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
    """Fail loudly when this module's real test load is missing a grouped suite."""

    def test_module_load_includes_the_grouped_suites(self) -> None:
        loaded = unittest.TestLoader().loadTestsFromModule(sys.modules[__name__])
        counts = _tests_by_module(loaded)
        for filename, floor in _MIN_GROUPED_TESTS_BY_FILE.items():
            self.assertGreaterEqual(counts.get(filename, 0), floor, filename)


class MainCase(unittest.TestCase):
    """Drives `cw_app.main` with a request file in a fresh temporary folder."""

    def setUp(self) -> None:
        """Make the folder, removed again when the case ends."""
        self.root = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.root)

    def _main(self, *argv: str) -> tuple[int, str, str]:
        """`main(argv)`'s exit code, stdout and stderr."""
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cw_app.main(list(argv))
        return code, out.getvalue(), err.getvalue()

    def _request(self, body: bytes) -> str:
        """A request file holding `body`, by path."""
        path = self.root / "request.json"
        path.write_bytes(body)
        return str(path)


class TestMain(MainCase):
    """One action per process: an envelope and exit 0, or exit 2 and one stderr line."""

    def test_an_answered_request_prints_one_envelope(self) -> None:
        request = self._request(b'{"mask": ["X.", ".."]}')
        code, out, err = self._main("--action", "check-mask", "--request", request)
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(json.loads(out)["result"], {"mask_errors": []})

    def test_a_crossword_refusal_still_exits_zero(self) -> None:
        request = self._request(b'{"mask": ["XX"]}')
        code, out, _ = self._main("--action", "check-mask", "--request", request)
        self.assertEqual((code, json.loads(out)["exit"]), (0, 2))

    def test_an_unparsable_request_is_exit_two(self) -> None:
        request = self._request(b"{")
        code, out, err = self._main("--action", "check-mask", "--request", request)
        self.assertEqual((code, out), (2, ""))
        self.assertEqual(len(err.splitlines()), 1)
        self.assertIn("JSON", err)

    def test_a_missing_request_file_is_exit_two(self) -> None:
        missing = str(self.root / "missing.json")
        code, _, err = self._main("--action", "check-mask", "--request", missing)
        self.assertEqual(code, 2)
        self.assertIn("could not read", err)

    def test_a_request_file_that_is_a_folder_is_exit_two(self) -> None:
        code, _, err = self._main("--action", "check-mask", "--request", str(self.root))
        self.assertEqual(code, 2)
        self.assertIn("not a regular file", err)

    def test_an_oversize_request_file_is_exit_two(self) -> None:
        request = self._request(b" " * (cwa_request.MAX_REQUEST_BYTES + 1))
        code, _, err = self._main("--action", "check-mask", "--request", request)
        self.assertEqual(code, 2)
        self.assertIn("bytes", err)

    def test_a_run_action_missing_its_fields_is_exit_two(self) -> None:
        request = self._request(b"{}")
        code, out, err = self._main("--action", "fill", "--request", request)
        self.assertEqual((code, out), (2, ""))
        self.assertIn("needs the field", err)

    def test_an_unknown_action_is_refused_by_the_parser(self) -> None:
        request = self._request(b"{}")
        with (
            contextlib.redirect_stderr(io.StringIO()),
            self.assertRaises(SystemExit) as caught,
        ):
            cw_app.main(["--action", "bogus", "--request", request])
        self.assertEqual(caught.exception.code, 2)


class TestReadRequestFileHardening(MainCase):
    """`read_request_file` opens with O_NONBLOCK/O_NOFOLLOW and verifies fstat."""

    def test_opens_with_nonblock_and_nofollow_flags(self) -> None:
        path = Path(self._request(b'{"mask": []}'))
        seen_flags: list[int] = []
        real_open = os.open

        def spy_open(
            target: str | bytes | os.PathLike[str] | os.PathLike[bytes],
            flags: int,
            mode: int = 0o777,
        ) -> int:
            seen_flags.append(flags)
            return real_open(target, flags, mode)

        with mock.patch.object(os, "open", spy_open):
            data = cw_app.read_request_file(path)
        self.assertEqual(data, b'{"mask": []}')
        self.assertEqual(len(seen_flags), 1)
        expected = (
            os.O_RDONLY
            | getattr(os, "O_NONBLOCK", 0)
            | getattr(os, "O_NOCTTY", 0)
            | getattr(os, "O_BINARY", 0)
            | getattr(os, "O_NOFOLLOW", 0)
        )
        self.assertEqual(seen_flags[0] & expected, expected)

    def test_refuses_symlink_or_windows_reparse_point(self) -> None:
        path = Path(self._request(b"{}"))
        fake_reparse = mock.MagicMock(
            st_mode=stat.S_IFREG | 0o644,
            st_file_attributes=0x400,
        )
        with (
            mock.patch.object(Path, "lstat", return_value=fake_reparse),
            self.assertRaisesRegex(cwa_request.RequestError, "link|reparse"),
        ):
            cw_app.read_request_file(path)

    def test_refuses_toctou_swap_and_non_regular_fstat(self) -> None:
        path = Path(self._request(b"{}"))
        real_stat = path.lstat()
        swapped = mock.MagicMock(
            st_mode=real_stat.st_mode,
            st_dev=real_stat.st_dev,
            st_ino=real_stat.st_ino + 1,
            st_size=2,
        )
        with (
            mock.patch.object(os, "fstat", return_value=swapped),
            self.assertRaisesRegex(cwa_request.RequestError, "replaced|regular"),
        ):
            cw_app.read_request_file(path)

        fifo_stat = mock.MagicMock(
            st_mode=stat.S_IFIFO | 0o600,
            st_dev=real_stat.st_dev,
            st_ino=real_stat.st_ino,
            st_size=0,
        )
        with (
            mock.patch.object(os, "fstat", return_value=fifo_stat),
            self.assertRaisesRegex(cwa_request.RequestError, "regular"),
        ):
            cw_app.read_request_file(path)

    def test_handles_eloop_and_unverifiable_inode_and_short_reads(self) -> None:
        path = Path(self._request(b'{"a":1}'))
        with (
            mock.patch.object(cwa_paths, "_O_NOFOLLOW", 1),
            mock.patch.object(
                os, "open", side_effect=OSError(errno.ELOOP, "too many links")
            ),
            self.assertRaisesRegex(cwa_request.RequestError, "symbolic link"),
        ):
            cw_app.read_request_file(path)

        with (
            mock.patch.object(
                os, "open", side_effect=PermissionError(errno.EACCES, "denied")
            ),
            self.assertRaisesRegex(cwa_request.RequestError, "could not read"),
        ):
            cw_app.read_request_file(path)

        zero_ino = mock.MagicMock(
            st_mode=stat.S_IFREG | 0o644,
            st_dev=1,
            st_ino=0,
            st_size=7,
            st_file_attributes=0,
        )
        with (
            mock.patch.object(cwa_paths, "_O_NOFOLLOW", 0),
            mock.patch.object(Path, "lstat", return_value=zero_ino),
            mock.patch.object(os, "fstat", return_value=zero_ino),
            self.assertRaisesRegex(cwa_request.RequestError, "swap"),
        ):
            cw_app.read_request_file(path)

        # Short reads concatenate cleanly; read loop stops at cap if file grows after fstat.
        pieces = iter([b'{"a":', b"1}", b""])
        with mock.patch.object(os, "read", side_effect=lambda _fd, _n: next(pieces)):
            self.assertEqual(cw_app.read_request_file(path), b'{"a":1}')

        with (
            mock.patch.object(cwa_request, "MAX_REQUEST_BYTES", 4),
            mock.patch.object(
                os,
                "fstat",
                return_value=mock.MagicMock(
                    st_mode=path.lstat().st_mode,
                    st_dev=path.lstat().st_dev,
                    st_ino=path.lstat().st_ino,
                    st_size=4,
                ),
            ),
        ):
            self.assertEqual(cw_app.read_request_file(path), b'{"a":')

        real_stat = path.lstat()
        huge_stat = mock.MagicMock(
            st_mode=real_stat.st_mode,
            st_dev=real_stat.st_dev,
            st_ino=real_stat.st_ino,
            st_size=cwa_request.MAX_REQUEST_BYTES + 1,
        )
        with (
            mock.patch.object(os, "fstat", return_value=huge_stat),
            self.assertRaisesRegex(cwa_request.RequestError, "bytes"),
        ):
            cw_app.read_request_file(path)


class TestProjectRoot(unittest.TestCase):
    """The crossword is found at the root, two folders above the backend's folder."""

    def test_this_tool_finds_its_project(self) -> None:
        self.assertTrue((cw_app.PROJECT / "decorative_crossword.py").is_file())

    def test_a_tree_without_one_is_a_clear_exit(self) -> None:
        root = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, root)
        with self.assertRaises(SystemExit) as caught:
            cw_app.find_project(root / "app" / "cw_app" / "cw_app.py")
        self.assertIn("decorative_crossword.py", str(caught.exception.code))


class TestHelp(unittest.TestCase):
    """`--help` documents both options and the run order."""

    def test_help_names_the_options_and_prerequisites(self) -> None:
        out = io.StringIO()
        with contextlib.redirect_stdout(out), self.assertRaises(SystemExit):
            cw_app.main(["--help"])
        for words in ("--action", "--request", "Prerequisites"):
            self.assertIn(words, out.getvalue())

    def test_main_escapes_control_characters_in_request_error(self) -> None:
        out, err = io.StringIO(), io.StringIO()
        with (
            mock.patch.object(
                cw_app,
                "read_request_file",
                side_effect=cwa_request.RequestError("bad\x1b[31mpath\u202e"),
            ),
            contextlib.redirect_stdout(out),
            contextlib.redirect_stderr(err),
        ):
            code = cw_app.main(["--action", "check-mask", "--request", "req.json"])
        self.assertEqual(code, 2)
        self.assertEqual(out.getvalue(), "")
        self.assertIn(r"\x1b", err.getvalue())
        self.assertIn(r"\u202e", err.getvalue())
        self.assertNotIn("\x1b", err.getvalue())


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
