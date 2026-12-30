"""Grouped suite: bank and file parity edge branches.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import os
import stat
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_emit  # noqa: E402 - on sys.path once the fixtures are imported
import cw_input  # noqa: E402 - same bootstrap
import cwa_bank_extras as bank_extras  # noqa: E402 - same bootstrap
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_file_actions as file_actions  # noqa: E402 - same bootstrap
import cwa_paths  # noqa: E402 - same bootstrap
import cwa_project_actions as actions  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap
import cwa_schema  # noqa: E402 - same bootstrap

_THEME_BANK = {
    "themes": {"stars": {"label": "Stars", "summary": "Bright lights"}},
    "entries": [{"answer": "VEGA", "theme": "stars"}],
}


def _request(action: str, **fields: object) -> cwa_request.Request:
    """Build a parsed request for `action`."""
    body = {
        key: str(value) if isinstance(value, Path) else value
        for key, value in fields.items()
    }
    return cwa_request.parse_request(action, json.dumps(body).encode("utf-8"))


class TestBankParityEdges(fx.FolderCase):
    """Edge branches in `cwa_bank_actions` and `cwa_bank_extras`."""

    def test_import_words_handles_bad_existing_bank_and_theme_conflict(self) -> None:
        folder = self.project()
        (folder / "bad.json").write_text("{", encoding="utf-8", newline="\n")
        bad_json = actions.import_words(
            _request(
                "import-words",
                folder=folder,
                bank="bad.json",
                words_text="VEGA\n",
                create=False,
            )
        )
        self.assertEqual(bad_json.exit, 2)

        (folder / "bad_schema.json").write_text(
            json.dumps({"themes": {}, "entries": [{"answer": "12"}]}),
            encoding="utf-8",
            newline="\n",
        )
        bad_schema = actions.import_words(
            _request(
                "import-words",
                folder=folder,
                bank="bad_schema.json",
                words_text="VEGA\n",
                create=False,
            )
        )
        self.assertEqual(bad_schema.exit, 2)

        # Conflicting theme across session banks returns refused Answer.
        (folder / "p1.json").write_text(
            json.dumps(_THEME_BANK), encoding="utf-8", newline="\n"
        )
        (folder / "p2.json").write_text(
            json.dumps(
                {
                    "themes": {"stars": {"label": "Other", "summary": "Bright lights"}},
                    "entries": [{"answer": "RIGEL", "theme": "stars"}],
                }
            ),
            encoding="utf-8",
            newline="\n",
        )
        conflict = actions.import_words(
            _request(
                "import-words",
                folder=folder,
                bank="p2.json",
                words_text="DENEB\n",
                create=False,
                banks=["p1.json", "p2.json"],
            )
        )
        self.assertEqual(conflict.exit, 2)
        self.assertIn("differs", conflict.report)

    def test_session_declared_themes_edges(self) -> None:
        folder = self.project()
        (folder / "session.json").write_text("{", encoding="utf-8", newline="\n")
        target = folder / "a.json"
        target.write_text(json.dumps(_THEME_BANK), encoding="utf-8", newline="\n")
        self.assertIsNone(
            bank_extras.session_declared_themes(folder, target, _THEME_BANK, None)
        )
        peer = folder / "b.json"
        peer.write_text(json.dumps(_THEME_BANK), encoding="utf-8", newline="\n")
        self.assertTrue(bank_extras._same_path(target, target))
        self.assertFalse(bank_extras._same_path(target, peer))
        missing = folder / "missing.json"
        with mock.patch.object(Path, "resolve", side_effect=OSError("no")):
            self.assertFalse(bank_extras._same_path(target, missing))
        alias_target = folder / "a.json"
        self.assertTrue(bank_extras._same_path(target, alias_target))
        merged = bank_extras.session_declared_themes(
            folder, target, _THEME_BANK, ("a.json", "b.json")
        )
        self.assertIsInstance(merged, dict)
        bad = bank_extras.session_declared_themes(
            folder, target, {"themes": [], "entries": []}, ("a.json", "b.json")
        )
        self.assertIsInstance(bad, cwa_envelope.Answer)

    def test_read_regular_bytes_and_atomic_binary_write_edges(self) -> None:
        folder = self.project()
        src = folder / "raw.json"
        src.write_bytes(b"\xff\xfe")

        fifo = mock.MagicMock(st_mode=stat.S_IFIFO | 0o600, st_size=2)
        with (
            mock.patch.object(os, "fstat", return_value=fifo),
            self.assertRaisesRegex(cwa_errors.RequestError, "not a regular"),
        ):
            bank_extras._read_regular_bytes(src, "raw.json")

        with (
            mock.patch.object(os, "fstat", side_effect=OSError("stat fail")),
            self.assertRaisesRegex(cwa_errors.RequestError, "stat fail"),
        ):
            bank_extras._read_regular_bytes(src, "raw.json")

        reg = mock.MagicMock(st_mode=stat.S_IFREG | 0o600, st_size=2)
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 2),
            mock.patch.object(os, "fstat", return_value=reg),
            mock.patch.object(cwa_paths, "read_at_most", return_value=b"abc"),
            self.assertRaisesRegex(cwa_errors.RequestError, "larger than"),
        ):
            bank_extras._read_regular_bytes(src, "raw.json")

        dest = folder / "copy.bin"
        bank_extras.write_bytes_atomically(dest, b"\xff\xfe")
        self.assertEqual(dest.read_bytes(), b"\xff\xfe")
        with (
            mock.patch.object(
                cw_emit, "write_atomically", side_effect=cw_emit.EmitError("boom")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "boom"),
        ):
            bank_extras.write_bytes_atomically(dest, b"{}")
        with (
            mock.patch.object(os, "open", side_effect=OSError("no open")),
            self.assertRaisesRegex(cwa_errors.RequestError, "no open"),
        ):
            bank_extras.write_bytes_atomically(dest, b"\xff")
        with (
            mock.patch.object(os, "write", side_effect=OSError("no write")),
            self.assertRaisesRegex(cwa_errors.RequestError, "no write"),
        ):
            bank_extras.write_bytes_atomically(dest, b"\xff")
        with (
            mock.patch.object(os, "write", return_value=0),
            self.assertRaisesRegex(cwa_errors.RequestError, "short write"),
        ):
            bank_extras.write_bytes_atomically(dest, b"\xff")
        with (
            mock.patch.object(os, "replace", side_effect=OSError("no replace")),
            self.assertRaisesRegex(cwa_errors.RequestError, "no replace"),
        ):
            bank_extras.write_bytes_atomically(dest, b"\xff")

    def test_copy_and_repair_bank_edges(self) -> None:
        folder = self.project()
        (folder / "dup.json").write_text("{}", encoding="utf-8", newline="\n")
        with (
            mock.patch.object(bank_extras, "_MAX_UNIQUE_SUFFIX", 1),
            self.assertRaisesRegex(cwa_errors.RequestError, "unique filename"),
        ):
            bank_extras._unique_bank_target(folder, "dup.json")

        outside = self.root / "ext.json"
        outside.write_text("{}", encoding="utf-8", newline="\n")
        real_resolve = Path.resolve

        def fail_source_resolve(self_path: Path, strict: bool = False) -> Path:
            if self_path.name == "ext.json":
                raise OSError("loop")
            return real_resolve(self_path, strict=strict)

        with (
            mock.patch.object(Path, "resolve", fail_source_resolve),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not read"),
        ):
            actions.copy_bank(_request("copy-bank", folder=folder, bank=str(outside)))
        with (
            mock.patch.object(Path, "mkdir", side_effect=OSError("ro")),
            self.assertRaisesRegex(cwa_errors.RequestError, "parent folder"),
        ):
            actions.copy_bank(
                _request(
                    "copy-bank", folder=folder, bank=str(outside), target="sub/ext.json"
                )
            )

        text, count = bank_extras._decode_with_replacements(b"ab\xff")
        self.assertEqual((text, count), ("ab\ufffd", 1))
        mixed_text, mixed_count = bank_extras._decode_with_replacements(
            b"\xef\xbf\xbd\xe2\x82\xff\xef\xbf\xbd"
        )
        self.assertEqual((mixed_text, mixed_count), ("\ufffd\ufffd\ufffd\ufffd", 2))

        bad_mode = cwa_request.Request(
            action="repair-bank", folder=folder, bank="dup.json", mode="bogus"
        )
        with self.assertRaisesRegex(cwa_errors.RequestError, "repair mode"):
            actions.repair_bank(bad_mode)
        with (
            mock.patch.object(
                cwa_paths, "read_verified_bytes", side_effect=OSError("unreadable")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "unreadable"),
        ):
            actions.repair_bank(
                _request(
                    "repair-bank", folder=folder, bank="dup.json", mode="strip-bom"
                )
            )
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 1),
            self.assertRaisesRegex(cwa_errors.RequestError, "larger than"),
        ):
            actions.repair_bank(
                _request(
                    "repair-bank", folder=folder, bank="dup.json", mode="strip-bom"
                )
            )
        (folder / "bom.json").write_bytes(b"\xef\xbb\xbf{}")
        with (
            mock.patch.object(Path, "is_file", side_effect=OSError("stat failed")),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"),
        ):
            actions.repair_bank(
                _request(
                    "repair-bank", folder=folder, bank="bom.json", mode="strip-bom"
                )
            )
        with (
            mock.patch.object(
                cw_emit, "write_atomically", side_effect=cw_emit.EmitError("disk full")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "disk full"),
        ):
            actions.repair_bank(
                _request(
                    "repair-bank", folder=folder, bank="bom.json", mode="strip-bom"
                )
            )


class TestFileParityEdges(fx.FolderCase):
    """Edge branches in `cwa_file_actions`."""

    def test_reports_lists_and_mask_edges(self) -> None:
        folder = self.project()
        with (
            mock.patch.object(Path, "mkdir", side_effect=OSError("ro")),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not create"),
        ):
            file_actions.persist_report(folder, "gaps", "hi")

        reports = folder / file_actions.REPORT_DIR
        reports.mkdir()
        (reports / "last-gaps.txt").symlink_to(folder / "missing.txt")
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            file_actions.persist_report(folder, "gaps", "hi")
        (reports / "last-gaps.svg").symlink_to(folder / "missing.svg")
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            file_actions.persist_svg(folder, "gaps", "<svg/>")
        with (
            mock.patch.object(
                cw_emit, "write_atomically", side_effect=cw_emit.EmitError("full")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "full"),
        ):
            file_actions.persist_report(folder, "shade", "hi")
        with (
            mock.patch.object(
                cw_emit, "write_atomically", side_effect=cw_emit.EmitError("full")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "full"),
        ):
            file_actions.persist_svg(folder, "shade", "<svg/>")

        self.assertEqual(
            file_actions.mask_agrees_with_round(
                folder, cwa_schema.default_session(), 1
            ),
            (False, None),
        )

        calls = {"n": 0}
        real_render = cwa_envelope.Answer.render

        def fail_once(self: cwa_envelope.Answer, action: str) -> str:
            calls["n"] += 1
            if calls["n"] == 1:
                raise cwa_envelope.ReplyTooLargeError("too big")
            return real_render(self, action)

        with mock.patch.object(cwa_envelope.Answer, "render", fail_once):
            chunk = file_actions._bounded_text_chunk("read-list", "x", "abcd", 0, "0")
        self.assertEqual(chunk.result["text"], "ab")

        sample = folder / "sample.txt"
        sample.write_bytes(b"\xff")
        with (
            mock.patch.object(
                cwa_paths, "read_verified_bytes", side_effect=OSError("bad")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "bad"),
        ):
            file_actions._read_utf8_verified(sample, "sample.txt")
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 0),
            self.assertRaisesRegex(cwa_errors.RequestError, "exceeds"),
        ):
            file_actions._read_utf8_verified(sample, "sample.txt")
        with self.assertRaisesRegex(cwa_errors.RequestError, "could not read"):
            file_actions._read_utf8_verified(sample, "sample.txt")

        with self.assertRaisesRegex(cwa_errors.RequestError, "kind must be"):
            file_actions.read_report(
                _request("read-report", folder=folder, kind="bogus")
            )
        real_is_dir = Path.is_dir

        def fail_reports_dir(self_path: Path) -> bool:
            if self_path.name == file_actions.REPORT_DIR:
                raise OSError("stat failed")
            return real_is_dir(self_path)

        with (
            mock.patch.object(Path, "is_dir", fail_reports_dir),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"),
        ):
            file_actions.read_report(
                _request("read-report", folder=folder, kind="shade")
            )
        (reports / "last-shade.txt").write_text("hi\n", encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, "past the end"):
            file_actions.read_report(
                _request("read-report", folder=folder, kind="shade", offset=99)
            )

        with self.assertRaisesRegex(cwa_errors.RequestError, "project folder itself"):
            file_actions.editable_list_path(folder, ".")
        dir_txt = folder / "sub.txt"
        dir_txt.mkdir()
        with self.assertRaisesRegex(cwa_errors.RequestError, "is a folder"):
            file_actions.editable_list_path(folder, "sub.txt")
        with (
            mock.patch.object(Path, "is_dir", side_effect=OSError("stat failed")),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"),
        ):
            file_actions.editable_list_path(folder, "sub.txt")

        lst = folder / "ok.txt"
        lst.write_text("hi\n", encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, "changed on disk"):
            file_actions.read_list(
                _request(
                    "read-list", folder=folder, path="ok.txt", expected_sha256="0" * 64
                )
            )
        with self.assertRaisesRegex(cwa_errors.RequestError, "past the end"):
            file_actions.read_list(
                _request("read-list", folder=folder, path="ok.txt", offset=99)
            )

        surrogate_req = cwa_request.Request(
            action="save-list",
            folder=folder,
            path="s.txt",
            text="\ud800",
            create=True,
        )
        with self.assertRaisesRegex(cwa_errors.RequestError, "valid UTF-8"):
            file_actions.save_list(surrogate_req)
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 1),
            self.assertRaisesRegex(cwa_errors.RequestError, "larger than"),
        ):
            file_actions.save_list(
                _request(
                    "save-list", folder=folder, path="big.txt", text="abc", create=True
                )
            )
        with (
            mock.patch.object(Path, "mkdir", side_effect=OSError("ro")),
            self.assertRaisesRegex(cwa_errors.RequestError, "parent folder"),
        ):
            file_actions.save_list(
                _request(
                    "save-list", folder=folder, path="n/a.txt", text="a", create=True
                )
            )
        with self.assertRaisesRegex(cwa_errors.RequestError, "not an existing"):
            file_actions.save_list(
                _request(
                    "save-list", folder=folder, path="none.txt", text="a", create=False
                )
            )
        with (
            mock.patch.object(Path, "is_file", side_effect=OSError("stat failed")),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"),
        ):
            file_actions.save_list(
                _request(
                    "save-list", folder=folder, path="ok.txt", text="a", create=False
                )
            )
        with (
            mock.patch.object(
                cw_emit, "write_atomically", side_effect=cw_emit.EmitError("full")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "full"),
        ):
            file_actions.save_list(
                _request(
                    "save-list", folder=folder, path="ok.txt", text="a", create=False
                )
            )

        bad_mask = folder / "bad_mask.txt"
        bad_mask.write_bytes(b"\xff")
        with self.assertRaisesRegex(cwa_errors.RequestError, "could not read mask"):
            file_actions.read_mask(
                _request("read-mask", folder=folder, path="bad_mask.txt")
            )


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
