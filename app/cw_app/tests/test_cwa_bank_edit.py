"""Grouped suite: reading and saving a project-local word bank in place.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_emit  # noqa: E402 - on sys.path once the fixtures are imported
import cw_input  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_paths  # noqa: E402 - same bootstrap
import cwa_project_actions as actions  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap

_VALID_BANK = (
    json.dumps(
        {
            "themes": {"stars": {"label": "Stars", "summary": "Bright lights"}},
            "entries": [{"answer": "VEGA", "theme": "stars", "clue": "Lyra star"}],
        },
        indent=2,
    )
    + "\n"
)

_UPDATED_BANK = (
    json.dumps(
        {
            "themes": {"stars": {"label": "Stars", "summary": "Bright lights"}},
            "entries": [
                {"answer": "VEGA", "theme": "stars", "clue": "Lyra star"},
                {"answer": "RIGEL", "theme": "stars", "clue": "Orion foot"},
            ],
        },
        indent=2,
    )
    + "\n"
)


def _request(action: str, **fields: object) -> cwa_request.Request:
    """A request for `action`, through the real parser."""
    body = {
        key: str(value) if isinstance(value, Path) else value
        for key, value in fields.items()
    }
    return cwa_request.parse_request(action, json.dumps(body).encode("utf-8"))


class TestReadBank(fx.FolderCase):
    """read-bank reads a project-local .json bank file as raw UTF-8 text."""

    def test_reads_a_local_bank_verbatim(self) -> None:
        folder = self.project()
        (folder / "bank.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        answer = actions.read_bank(
            _request("read-bank", folder=folder, bank="bank.json")
        )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["text"], _VALID_BANK)
        self.assertTrue(answer.result["done"])
        self.assertEqual(answer.result["next_offset"], len(_VALID_BANK))
        self.assertEqual(answer.result["total_chars"], len(_VALID_BANK))

    def test_reads_a_broken_bank_so_the_operator_can_fix_it(self) -> None:
        folder = self.project()
        broken = "{not valid json"
        (folder / "bank.json").write_text(broken, encoding="utf-8", newline="\n")
        answer = actions.read_bank(
            _request("read-bank", folder=folder, bank="bank.json")
        )
        self.assertEqual((answer.exit, answer.result["text"]), (0, broken))
        self.assertTrue(answer.result["done"])

    def test_reads_a_bank_in_a_subfolder(self) -> None:
        folder = self.project()
        sub = folder / "banks"
        sub.mkdir()
        (sub / "extra.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        answer = actions.read_bank(
            _request("read-bank", folder=folder, bank="banks/extra.json")
        )
        self.assertEqual((answer.exit, answer.result["text"]), (0, _VALID_BANK))
        self.assertTrue(answer.result["done"])

    def test_refuses_an_unreadable_or_missing_bank(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(cwa_errors.RequestError, "could not read"):
            actions.read_bank(_request("read-bank", folder=folder, bank="missing.json"))

    def test_refuses_non_utf8_bank(self) -> None:
        folder = self.project()
        (folder / "bad.json").write_bytes(b"\xff\xfe")
        answer = actions.read_bank(
            _request("read-bank", folder=folder, bank="bad.json")
        )
        self.assertEqual(answer.exit, 2)
        self.assertIn("could not read", answer.report)
        self.assertEqual(answer.result, {"repairable": "utf8"})

    def test_refuses_a_path_outside_the_project_folder(self) -> None:
        folder = self.project()
        outside = self.root / "shared.json"
        outside.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        for candidate in ("../shared.json", str(outside)):
            with self.subTest(candidate=candidate):
                with self.assertRaisesRegex(cwa_errors.RequestError, "outside"):
                    actions.read_bank(
                        _request("read-bank", folder=folder, bank=candidate)
                    )

    def test_refuses_a_symlink_escaping_the_project_folder(self) -> None:
        folder = self.project()
        outside = self.root / "shared.json"
        outside.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        link = folder / "escape.json"
        link.symlink_to(outside)
        with self.assertRaisesRegex(cwa_errors.RequestError, "outside"):
            actions.read_bank(_request("read-bank", folder=folder, bank="escape.json"))

    def test_refuses_the_project_root_itself(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(cwa_errors.RequestError, "project folder"):
            actions.read_bank(_request("read-bank", folder=folder, bank="."))

    def test_refuses_a_directory_named_like_a_bank(self) -> None:
        folder = self.project()
        (folder / "dir.json").mkdir()
        with self.assertRaisesRegex(cwa_errors.RequestError, "folder"):
            actions.read_bank(_request("read-bank", folder=folder, bank="dir.json"))

    def test_refuses_non_bank_project_files(self) -> None:
        folder = self.project()
        (folder / "session.json").write_text("{}", encoding="utf-8", newline="\n")
        (folder / "grid_source.json").write_text("{}", encoding="utf-8", newline="\n")
        (folder / "shape.txt").write_text("..\n", encoding="utf-8", newline="\n")
        (folder / "notes.txt").write_text("hi\n", encoding="utf-8", newline="\n")
        round_dir = folder / "rounds" / "001"
        round_dir.mkdir(parents=True)
        (round_dir / "grid_source.json").write_text(
            "{}", encoding="utf-8", newline="\n"
        )
        for name in (
            "session.json",
            "grid_source.json",
            "shape.txt",
            "notes.txt",
            "rounds/001/grid_source.json",
        ):
            with self.subTest(name=name):
                with self.assertRaises(cwa_errors.RequestError):
                    actions.read_bank(_request("read-bank", folder=folder, bank=name))

    def test_refuses_reserved_project_files_case_insensitively(self) -> None:
        folder = self.project()
        (folder / "session.json").write_text("{}", encoding="utf-8", newline="\n")
        (folder / "grid_source.json").write_text("{}", encoding="utf-8", newline="\n")
        round_dir = folder / "rounds" / "001"
        round_dir.mkdir(parents=True)
        (round_dir / "grid_source.json").write_text(
            "{}", encoding="utf-8", newline="\n"
        )
        for name in (
            "SESSION.JSON",
            "GRID_SOURCE.JSON",
            "Rounds/001/grid_source.json",
            "\u017fession.json",
            "grid_\u017fource.json",
            "round\u017f/001/grid_source.json",
        ):
            with self.subTest(name=name):
                with self.assertRaisesRegex(cwa_errors.RequestError, "project file"):
                    actions.read_bank(_request("read-bank", folder=folder, bank=name))

    def test_refuses_hardlink_to_reserved_project_file(self) -> None:
        folder = self.project()
        (folder / "session.json").write_text("{}", encoding="utf-8", newline="\n")
        os.link(folder / "session.json", folder / "alias.json")
        with self.assertRaisesRegex(cwa_errors.RequestError, "project file"):
            actions.read_bank(_request("read-bank", folder=folder, bank="alias.json"))

    def test_wraps_oserror_when_inspecting_or_resolving_bank(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        with mock.patch.object(
            cwa_paths,
            "inside",
            side_effect=cwa_errors.RequestError("could not resolve"),
        ):
            with self.assertRaisesRegex(cwa_errors.RequestError, "could not resolve"):
                actions.read_bank(
                    _request("read-bank", folder=folder, bank="bank.json")
                )
        original_is_dir = Path.is_dir

        def fail_on_target(self_path: Path) -> bool:
            if self_path == target:
                raise OSError("name too long")
            return original_is_dir(self_path)

        with mock.patch.object(Path, "is_dir", fail_on_target):
            with self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"):
                actions.read_bank(
                    _request("read-bank", folder=folder, bank="bank.json")
                )


class TestSaveBank(fx.FolderCase):
    """save-bank validates JSON and bank schema before writing atomically in place."""

    def test_saves_a_valid_bank_and_preserves_text(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        answer = actions.save_bank(
            _request("save-bank", folder=folder, bank="bank.json", text=_UPDATED_BANK)
        )
        self.assertEqual((answer.exit, answer.result), (0, {}))
        self.assertEqual(target.read_text(encoding="utf-8"), _UPDATED_BANK)

    def test_refuses_missing_bank_file_without_creating_it(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(cwa_errors.RequestError, "not a bank file"):
            actions.save_bank(
                _request("save-bank", folder=folder, bank="new.json", text=_VALID_BANK)
            )
        self.assertFalse((folder / "new.json").exists())

    def test_refuses_invalid_json_without_modifying_file(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        answer = actions.save_bank(
            _request("save-bank", folder=folder, bank="bank.json", text="{bad")
        )
        self.assertEqual(answer.exit, 2)
        self.assertIn("not valid JSON", answer.report)
        self.assertEqual(target.read_text(encoding="utf-8"), _VALID_BANK)

    def test_refuses_repeated_json_keys_without_modifying_file(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        dup = '{"themes": {}, "themes": {}, "entries": [{"answer": "VEGA"}]}'
        answer = actions.save_bank(
            _request("save-bank", folder=folder, bank="bank.json", text=dup)
        )
        self.assertEqual(answer.exit, 2)
        self.assertIn("more than once", answer.report)
        self.assertEqual(target.read_text(encoding="utf-8"), _VALID_BANK)

    def test_refuses_schema_invalid_bank_without_modifying_file(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        bad = json.dumps(
            {"themes": {}, "entries": [{"answer": "VEGA", "theme": "nope"}]}
        )
        answer = actions.save_bank(
            _request("save-bank", folder=folder, bank="bank.json", text=bad)
        )
        self.assertEqual(answer.exit, 2)
        self.assertIn("undeclared theme", answer.report)
        self.assertEqual(target.read_text(encoding="utf-8"), _VALID_BANK)

    def test_wraps_emit_error_as_request_error(self) -> None:
        folder = self.project()
        (folder / "bank.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        with mock.patch.object(
            cw_emit, "write_atomically", side_effect=cw_emit.EmitError("disk full")
        ):
            with self.assertRaisesRegex(cwa_errors.RequestError, "disk full"):
                actions.save_bank(
                    _request(
                        "save-bank", folder=folder, bank="bank.json", text=_UPDATED_BANK
                    )
                )

    def test_refuses_outside_symlink_and_project_files(self) -> None:
        folder = self.project()
        outside = self.root / "shared.json"
        outside.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        (folder / "link.json").symlink_to(outside)
        (folder / "session.json").write_text("{}", encoding="utf-8", newline="\n")
        (folder / "grid_source.json").write_text("{}", encoding="utf-8", newline="\n")
        round_dir = folder / "rounds" / "001"
        round_dir.mkdir(parents=True)
        (round_dir / "grid_source.json").write_text(
            "{}", encoding="utf-8", newline="\n"
        )
        for candidate in (
            "../shared.json",
            "link.json",
            "session.json",
            "SESSION.JSON",
            "GRID_SOURCE.JSON",
            "Rounds/001/grid_source.json",
        ):
            with self.subTest(candidate=candidate):
                with self.assertRaises(cwa_errors.RequestError):
                    actions.save_bank(
                        _request(
                            "save-bank",
                            folder=folder,
                            bank=candidate,
                            text=_UPDATED_BANK,
                        )
                    )
        self.assertEqual(outside.read_text(encoding="utf-8"), _VALID_BANK)
        self.assertEqual((folder / "session.json").read_text(encoding="utf-8"), "{}")

    def test_read_bank_preserves_crlf_and_uses_verified_open(self) -> None:
        folder = self.project()
        crlf_text = _VALID_BANK.replace("\n", "\r\n")
        bank_path = folder / "crlf.json"
        bank_path.write_bytes(crlf_text.encode("utf-8"))
        answer = actions.read_bank(
            _request("read-bank", folder=folder, bank="crlf.json")
        )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["text"], crlf_text)

        real_stat = bank_path.lstat()
        reparse = mock.MagicMock(st_mode=real_stat.st_mode, st_file_attributes=0x400)
        with (
            mock.patch.object(Path, "lstat", return_value=reparse),
            self.assertRaisesRegex(cwa_errors.RequestError, "reparse"),
        ):
            actions.read_bank(_request("read-bank", folder=folder, bank="crlf.json"))

        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 4),
            self.assertRaisesRegex(cwa_errors.RequestError, "larger than"),
        ):
            actions.read_bank(_request("read-bank", folder=folder, bank="crlf.json"))

        (folder / "bom.json").write_bytes(b"\xef\xbb\xbf" + _VALID_BANK.encode("utf-8"))
        bom = actions.read_bank(_request("read-bank", folder=folder, bank="bom.json"))
        self.assertEqual(bom.exit, 2)
        self.assertIn("byte-order mark", bom.report)
        self.assertEqual(bom.result, {"repairable": "bom"})

        reports = folder / ".reports"
        reports.mkdir()
        (reports / "last.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, "project file"):
            actions.read_bank(
                _request("read-bank", folder=folder, bank=".reports/last.json")
            )


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
