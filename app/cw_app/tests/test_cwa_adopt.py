"""Grouped suite: opening a CLI-made folder adopts its root `grid_source.json` as round 1.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_input  # noqa: E402 - on sys.path once the fixtures are imported
import cw_read_commands  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_adopt  # noqa: E402 - same bootstrap
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_paths  # noqa: E402 - same bootstrap
import cwa_project_actions as actions  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap
import cwa_schema  # noqa: E402 - same bootstrap

#: The heart sample, a folder the CLI made: its mask, and the grid it filled.
_HEART = fx.PROJECT / "samples" / "heart_mask"


def _open(folder: Path) -> cwa_envelope.Answer:
    """`open-project` on `folder`, through the real request parser."""
    body = json.dumps({"folder": str(folder)}).encode("utf-8")
    return actions.open_project(cwa_request.parse_request("open-project", body))


class TestAdoptGrid(fx.FolderCase):
    """A root `grid_source.json` beside `shape.txt` becomes round 1, drawn when it can be."""

    def cli_folder(self) -> Path:
        """A folder holding the heart sample's `shape.txt` and `grid_source.json` only."""
        folder = self.project()
        for name in ("shape.txt", "grid_source.json"):
            shutil.copyfile(_HEART / name, folder / name)
        return folder

    def test_the_grid_becomes_round_one_with_its_preview(self) -> None:
        folder = self.cli_folder()
        answer = _open(folder)
        self.assertEqual(answer.exit, 0, answer.report)
        self.assertTrue(answer.result["adopted"])
        self.assertEqual(answer.result["rounds"], [1])
        round_one = folder / "rounds" / "001"
        self.assertEqual(
            (round_one / "grid_source.json").read_bytes(),
            (folder / "grid_source.json").read_bytes(),
        )
        self.assertIn("<svg", (round_one / "preview.svg").read_text(encoding="utf-8"))
        session = answer.result["session"]
        assert isinstance(session, dict)
        self.assertEqual(session["current_round"], 1)
        self.assertIn("round 1", answer.report)
        self.assertEqual(answer.warnings, ())
        # Nothing else is written: the session waits for the first change.
        self.assertFalse((folder / "session.json").exists())
        self.assertEqual(sorted(p.name for p in (folder / "rounds").iterdir()), ["001"])

    def test_opening_it_again_imports_nothing_more(self) -> None:
        folder = self.cli_folder()
        _open(folder)
        again = _open(folder)
        self.assertEqual(again.result["rounds"], [1])
        session = again.result["session"]
        assert isinstance(session, dict)
        self.assertEqual(session["current_round"], 1)
        self.assertNotIn("round 1", again.report)

    def test_a_grid_the_crossword_refuses_is_not_imported(self) -> None:
        folder = self.cli_folder()
        (folder / "grid_source.json").write_text("{", encoding="utf-8", newline="\n")
        answer = _open(folder)
        self.assertEqual(answer.exit, 0, answer.report)
        self.assertEqual(answer.result["rounds"], [])
        self.assertEqual(len(answer.warnings), 1)
        prefix = "grid_source.json was not imported: "
        self.assertTrue(answer.warnings[0].startswith(prefix), answer.warnings[0])
        self.assertNotEqual(answer.warnings[0], prefix)
        self.assertNotIn("round 1", answer.report)
        # The draft it was copied into is gone again, and no round was taken.
        self.assertEqual(list((folder / "rounds").iterdir()), [])

    def test_a_preview_that_fails_otherwise_still_imports_the_grid(self) -> None:
        # Only a refusal (exit 2) keeps the grid out; any other failed drawing leaves
        # the round without its picture.
        folder = self.cli_folder()
        with mock.patch.object(cw_read_commands, "run_preview", return_value=1):
            answer = _open(folder)
        self.assertEqual(answer.result["rounds"], [1])
        round_one = folder / "rounds" / "001"
        self.assertTrue((round_one / "grid_source.json").is_file())
        self.assertFalse((round_one / "preview.svg").exists())
        self.assertEqual(
            answer.warnings,
            ("round 1 has no preview: the crossword's preview ended with exit 1",),
        )

    def test_a_project_with_a_session_imports_nothing(self) -> None:
        folder = self.cli_folder()
        (folder / "session.json").write_text(
            json.dumps(fx.sample_session_payload()), encoding="utf-8", newline="\n"
        )
        answer = _open(folder)
        self.assertEqual(answer.result["rounds"], [])
        self.assertFalse((folder / "rounds").exists())

    def test_a_folder_with_rounds_already_imports_nothing(self) -> None:
        folder = self.cli_folder()
        (folder / "rounds" / "004").mkdir(parents=True)
        answer = _open(folder)
        self.assertEqual(answer.result["rounds"], [4])
        session = answer.result["session"]
        assert isinstance(session, dict)
        # The adopted session starts at the folder's last round.
        self.assertEqual(session["current_round"], 4)

    def test_a_shape_alone_imports_nothing(self) -> None:
        folder = self.cli_folder()
        (folder / "grid_source.json").unlink()
        answer = _open(folder)
        self.assertEqual(answer.result["rounds"], [])
        self.assertEqual(answer.warnings, ())

    def test_a_grid_linked_from_outside_is_not_read(self) -> None:
        folder = self.cli_folder()
        (folder / "grid_source.json").unlink()
        with tempfile.TemporaryDirectory() as elsewhere:
            outside = Path(elsewhere) / "grid_source.json"
            shutil.copyfile(_HEART / "grid_source.json", outside)
            (folder / "grid_source.json").symlink_to(outside)
            answer = _open(folder)
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["rounds"], [])
        self.assertEqual(
            answer.warnings,
            (
                "grid_source.json was not imported: "
                "it is a link leading out of the folder",
            ),
        )

    def test_a_grid_that_cannot_be_copied_is_not_imported(self) -> None:
        folder = self.cli_folder()
        (folder / "grid_source.json").unlink()
        (folder / "grid_source.json").mkdir()
        answer = _open(folder)
        self.assertEqual(answer.result["rounds"], [])
        self.assertIn("could not copy", answer.warnings[0])
        # The draft it copied into is gone again.
        self.assertEqual(list((folder / "rounds").iterdir()), [])

    def test_a_fifo_grid_is_refused_without_blocking(self) -> None:
        if sys.platform == "win32":
            self.skipTest("mkfifo is POSIX-only")
        folder = self.cli_folder()
        (folder / "grid_source.json").unlink()
        os.mkfifo(folder / "grid_source.json")
        answer = _open(folder)
        self.assertEqual(answer.result["rounds"], [])
        self.assertIn("not a regular file", answer.warnings[0])

    def test_an_inside_symlink_grid_is_refused(self) -> None:
        folder = self.cli_folder()
        real = folder / "real_grid.json"
        (folder / "grid_source.json").rename(real)
        (folder / "grid_source.json").symlink_to(real)
        answer = _open(folder)
        self.assertEqual(answer.result["rounds"], [])
        self.assertIn("could not copy", answer.warnings[0])

    @unittest.skipUnless(hasattr(os, "O_NOFOLLOW"), "the platform has no O_NOFOLLOW")
    def test_a_link_swapped_in_after_the_check_is_refused(self) -> None:
        folder = self.cli_folder()
        real = folder / "real_grid.json"
        (folder / "grid_source.json").rename(real)
        link = folder / "grid_source.json"
        link.symlink_to(real)
        real_stat = real.lstat()
        with (
            mock.patch.object(Path, "lstat", return_value=real_stat),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not copy"),
        ):
            cwa_adopt._read_root_grid(link)

    def test_an_oversized_or_growing_grid_is_refused(self) -> None:
        folder = self.cli_folder()
        session = cwa_schema.default_session()
        with mock.patch.object(cw_input, "MAX_INPUT_BYTES", 4):
            adoption = cwa_adopt.adopt(folder, session)
        self.assertIn("maximum input size", adoption.warnings[0])
        real_fstat = os.fstat

        def small_stat(fd: int) -> os.stat_result:
            st = real_fstat(fd)
            return os.stat_result((st.st_mode, *st[1:6], 1, *st[7:]))

        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 4),
            mock.patch.object(os, "fstat", side_effect=small_stat),
        ):
            grew = cwa_adopt.adopt(folder, session)
        self.assertIn("maximum input size", grew.warnings[0])

    def test_root_grid_refuses_reparse_point_swap_and_zero_inode(self) -> None:
        folder = self.cli_folder()
        grid = folder / "grid_source.json"
        real_stat = grid.lstat()

        reparse = mock.MagicMock(st_mode=real_stat.st_mode, st_file_attributes=0x400)
        with (
            mock.patch.object(Path, "lstat", return_value=reparse),
            self.assertRaisesRegex(cwa_errors.RequestError, "reparse"),
        ):
            cwa_adopt._read_root_grid(grid)

        swapped = mock.MagicMock(
            st_mode=real_stat.st_mode,
            st_dev=real_stat.st_dev,
            st_ino=real_stat.st_ino + 1,
            st_size=real_stat.st_size,
        )
        with (
            mock.patch.object(os, "fstat", return_value=swapped),
            self.assertRaisesRegex(cwa_errors.RequestError, "replaced"),
        ):
            cwa_adopt._read_root_grid(grid)

        zero_ino = mock.MagicMock(
            st_mode=real_stat.st_mode,
            st_dev=real_stat.st_dev,
            st_ino=0,
            st_size=real_stat.st_size,
            st_file_attributes=0,
        )
        with (
            mock.patch.object(cwa_paths, "_O_NOFOLLOW", 0),
            mock.patch.object(Path, "lstat", return_value=zero_ino),
            mock.patch.object(os, "fstat", return_value=zero_ino),
            self.assertRaisesRegex(cwa_errors.RequestError, "swap"),
        ):
            cwa_adopt._read_root_grid(grid)

        real_open = os.open

        def deny_grid_open(
            target: str | bytes | os.PathLike[str] | os.PathLike[bytes],
            flags: int,
            *args: object,
            **kwargs: object,
        ) -> int:
            if target == grid:
                raise PermissionError("denied")
            return real_open(target, flags, *args, **kwargs)  # type: ignore[arg-type]

        with mock.patch.object(os, "open", side_effect=deny_grid_open):
            adopted = cwa_adopt.adopt(folder, cwa_schema.default_session())
        self.assertIn("could not copy", adopted.warnings[0])


if __name__ == "__main__":  # pragma: no cover - the suite's direct entry point
    unittest.main()
