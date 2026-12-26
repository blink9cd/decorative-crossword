"""Grouped suite: every write lands inside the project folder, checked after resolution.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_errors  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_paths  # noqa: E402 - same bootstrap


class TestInside(fx.FolderCase):
    """`inside` returns the resolved path, or refuses one that leaves the folder."""

    def test_a_relative_name_inside_resolves(self) -> None:
        folder = self.project()
        self.assertEqual(
            cwa_paths.inside(folder, Path("rounds/001/x.json")),
            folder / "rounds" / "001" / "x.json",
        )

    def test_an_absolute_path_inside_is_kept(self) -> None:
        folder = self.project()
        self.assertEqual(cwa_paths.inside(folder, folder / "a"), folder / "a")

    def test_the_folder_itself_is_inside(self) -> None:
        folder = self.project()
        self.assertEqual(cwa_paths.inside(folder, folder), folder)

    def test_dot_dot_out_is_refused(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(cwa_errors.RequestError, "outside"):
            cwa_paths.inside(folder, Path("../escape.json"))

    def test_an_absolute_escape_is_refused(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(cwa_errors.RequestError, "outside"):
            cwa_paths.inside(folder, self.root / "elsewhere.json")

    def test_a_symlink_pointing_out_is_refused(self) -> None:
        folder = self.project()
        outside = self.root / "outside.json"
        outside.write_text("{}", encoding="utf-8", newline="\n")
        (folder / "session.json").symlink_to(outside)
        with self.assertRaisesRegex(cwa_errors.RequestError, "outside"):
            cwa_paths.inside(folder, Path("session.json"))

    def test_a_linked_folder_is_judged_by_where_it_resolves(self) -> None:
        folder = self.project()
        link = self.root / "link"
        link.symlink_to(folder)
        self.assertEqual(cwa_paths.inside(link, Path("a")), folder / "a")

    def test_resolve_oserror_is_refused(self) -> None:
        folder = self.project()
        with mock.patch.object(Path, "resolve", side_effect=OSError("too many links")):
            with self.assertRaisesRegex(cwa_errors.RequestError, "could not resolve"):
                cwa_paths.inside(folder, Path("a.json"))


class TestProjectFolder(fx.FolderCase):
    """`project_folder` accepts an existing directory only."""

    def test_an_existing_directory_is_returned_resolved(self) -> None:
        folder = self.project()
        self.assertEqual(cwa_paths.project_folder(folder), folder)

    def test_a_missing_folder_is_refused(self) -> None:
        with self.assertRaisesRegex(cwa_errors.RequestError, "no folder"):
            cwa_paths.project_folder(self.root / "missing")

    def test_a_file_is_refused(self) -> None:
        path = self.root / "file"
        path.write_text("", encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, "no folder"):
            cwa_paths.project_folder(path)

    def test_oserror_during_check_or_resolve_is_refused(self) -> None:
        folder = self.project()
        with mock.patch.object(
            Path, "is_dir", side_effect=OSError("permission denied")
        ):
            with self.assertRaisesRegex(cwa_errors.RequestError, "could not resolve"):
                cwa_paths.project_folder(folder)
        with mock.patch.object(Path, "resolve", side_effect=OSError("too many links")):
            with self.assertRaisesRegex(cwa_errors.RequestError, "could not resolve"):
                cwa_paths.project_folder(folder)


class TestReadPath(fx.FolderCase):
    """`read_path` resolves a relative input against the folder, an absolute one as is."""

    def test_relative_joins_the_folder(self) -> None:
        folder = self.project()
        self.assertEqual(cwa_paths.read_path(folder, "b.json"), folder / "b.json")

    def test_absolute_is_kept(self) -> None:
        folder = self.project()
        self.assertEqual(
            cwa_paths.read_path(folder, str(self.root / "b.json")), self.root / "b.json"
        )


class TestShownPath(fx.FolderCase):
    """`shown_path` writes a path the way a terminal in the project folder reads it."""

    def test_inside_the_folder_is_relative(self) -> None:
        folder = self.project()
        self.assertEqual(
            cwa_paths.shown_path(folder, folder / "rounds" / "001" / "g.json"),
            "rounds/001/g.json",
        )

    def test_relative_text_stays_as_written(self) -> None:
        folder = self.project()
        self.assertEqual(cwa_paths.shown_path(folder, "../b.json"), "../b.json")

    def test_a_path_through_a_linked_folder_is_relative(self) -> None:
        folder = self.project()
        link = self.root / "link"
        link.symlink_to(folder)
        self.assertEqual(cwa_paths.shown_path(folder, link / "b.json"), "b.json")

    def test_absolute_outside_stays_absolute(self) -> None:
        folder = self.project()
        elsewhere = self.root / "b.json"
        self.assertEqual(cwa_paths.shown_path(folder, elsewhere), str(elsewhere))


class TestIsLink(fx.FolderCase):
    """`is_link` detects symlinks/reparse points and returns False when absent."""

    def test_absent_regular_link_and_non_directory_parent(self) -> None:
        folder = self.project()
        self.assertFalse(cwa_paths.is_link(folder / "missing"))
        regular = folder / "regular.txt"
        regular.write_text("hi", encoding="utf-8", newline="\n")
        self.assertFalse(cwa_paths.is_link(regular))
        self.assertFalse(cwa_paths.is_link(regular / "child"))
        link = folder / "sym.txt"
        link.symlink_to(folder / "absent_target.txt")
        self.assertTrue(cwa_paths.is_link(link))


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
