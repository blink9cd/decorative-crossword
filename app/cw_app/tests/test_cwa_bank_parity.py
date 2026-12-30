"""Grouped suite: bank parity actions.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_emit  # noqa: E402 - on sys.path once the fixtures are imported
import cw_input  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_project_actions as actions  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap
import cwa_schema  # noqa: E402 - same bootstrap

_PRIMARY = {
    "themes": {"stars": {"label": "Stars", "summary": "Bright lights"}},
    "entries": [{"answer": "VEGA", "theme": "stars", "clue": "Lyra star", "rating": 4}],
}
_SECONDARY = {
    "themes": {},
    "entries": [{"answer": "RIGEL", "theme": "stars", "clue": "Orion foot"}],
}


def _request(action: str, **fields: object) -> cwa_request.Request:
    """Build a parsed request for `action`."""
    body = {
        key: str(value) if isinstance(value, Path) else value
        for key, value in fields.items()
    }
    return cwa_request.parse_request(action, json.dumps(body).encode("utf-8"))


class TestCrossBankThemeValidation(fx.FolderCase):
    """save-bank and import-words merge session bank themes."""

    def test_save_bank_accepts_secondary_bank_using_session_theme(self) -> None:
        folder = self.project()
        (folder / "primary.json").write_text(
            json.dumps(_PRIMARY), encoding="utf-8", newline="\n"
        )
        (folder / "secondary.json").write_text(
            json.dumps(_SECONDARY), encoding="utf-8", newline="\n"
        )
        session = cwa_schema.session_to_json(cwa_schema.default_session())
        session["banks"] = ["primary.json", "secondary.json"]
        (folder / "session.json").write_text(
            json.dumps(session), encoding="utf-8", newline="\n"
        )
        updated = json.dumps(
            {
                "themes": {},
                "entries": [
                    {"answer": "RIGEL", "theme": "stars", "clue": "Updated clue"},
                    {"answer": "ALTAIR", "theme": "stars"},
                ],
            }
        )
        # Works via explicit request banks and via session.json fallback.
        for fields in (
            {"banks": ["primary.json", "secondary.json"]},
            {},
        ):
            with self.subTest(fields=fields):
                answer = actions.save_bank(
                    _request(
                        "save-bank",
                        folder=folder,
                        bank="secondary.json",
                        text=updated,
                        **fields,
                    )
                )
                self.assertEqual(answer.exit, 0, answer.report)

    def test_save_bank_refuses_conflicting_theme_definition(self) -> None:
        folder = self.project()
        (folder / "primary.json").write_text(
            json.dumps(_PRIMARY), encoding="utf-8", newline="\n"
        )
        conflict = {
            "themes": {"stars": {"label": "Other", "summary": "Different"}},
            "entries": [{"answer": "RIGEL", "theme": "stars"}],
        }
        (folder / "secondary.json").write_text(
            json.dumps(conflict), encoding="utf-8", newline="\n"
        )
        answer = actions.save_bank(
            _request(
                "save-bank",
                folder=folder,
                bank="secondary.json",
                text=json.dumps(conflict),
                banks=["primary.json", "secondary.json"],
            )
        )
        self.assertEqual(answer.exit, 2)
        self.assertIn("differs", answer.report)

    def test_save_bank_ignores_broken_peer_bank_when_target_is_standalone(self) -> None:
        folder = self.project()
        (folder / "broken.json").write_text("{bad", encoding="utf-8", newline="\n")
        (folder / "primary.json").write_text(
            json.dumps(_PRIMARY), encoding="utf-8", newline="\n"
        )
        answer = actions.save_bank(
            _request(
                "save-bank",
                folder=folder,
                bank="primary.json",
                text=json.dumps(_PRIMARY),
                banks=["broken.json", "primary.json"],
            )
        )
        self.assertEqual(answer.exit, 0, answer.report)

    def test_import_words_accepts_secondary_bank_using_session_theme(self) -> None:
        folder = self.project()
        (folder / "primary.json").write_text(
            json.dumps(_PRIMARY), encoding="utf-8", newline="\n"
        )
        (folder / "secondary.json").write_text(
            json.dumps(_SECONDARY), encoding="utf-8", newline="\n"
        )
        answer = actions.import_words(
            _request(
                "import-words",
                folder=folder,
                bank="secondary.json",
                words_text="DENEB\n",
                create=False,
                banks=["primary.json", "secondary.json"],
            )
        )
        self.assertEqual(answer.exit, 0, answer.report)
        saved = json.loads((folder / "secondary.json").read_text(encoding="utf-8"))
        self.assertEqual([e["answer"] for e in saved["entries"]], ["RIGEL", "DENEB"])


class TestCopyBank(fx.FolderCase):
    """copy-bank copies an external bank into the project folder."""

    def test_copies_external_bank_with_auto_and_unique_name(self) -> None:
        folder = self.project()
        outside = self.root / "shared.json"
        raw = json.dumps(_PRIMARY) + "\r\n"
        outside.write_bytes(raw.encode("utf-8"))

        first = actions.copy_bank(
            _request("copy-bank", folder=folder, bank=str(outside))
        )
        self.assertEqual(first.exit, 0, first.report)
        self.assertEqual(first.result["bank"], "shared.json")
        self.assertEqual((folder / "shared.json").read_bytes(), raw.encode("utf-8"))

        second = actions.copy_bank(
            _request("copy-bank", folder=folder, bank=str(outside))
        )
        self.assertEqual(second.exit, 0, second.report)
        self.assertEqual(second.result["bank"], "shared-2.json")

    def test_copies_to_explicit_target_and_refuses_collision_or_escape(self) -> None:
        folder = self.project()
        outside = self.root / "ext.json"
        outside.write_text(json.dumps(_PRIMARY), encoding="utf-8", newline="\n")

        ok = actions.copy_bank(
            _request(
                "copy-bank", folder=folder, bank=str(outside), target="banks/ext.json"
            )
        )
        self.assertEqual(ok.exit, 0, ok.report)
        self.assertEqual(ok.result["bank"], "banks/ext.json")
        self.assertTrue((folder / "banks" / "ext.json").is_file())

        collision = actions.copy_bank(
            _request(
                "copy-bank", folder=folder, bank=str(outside), target="banks/ext.json"
            )
        )
        self.assertEqual(collision.exit, 2)
        self.assertIn("already exists", collision.report)

        with self.assertRaisesRegex(cwa_errors.RequestError, "outside"):
            actions.copy_bank(
                _request(
                    "copy-bank", folder=folder, bank=str(outside), target="../x.json"
                )
            )

    def test_refuses_missing_non_regular_or_oversized_source(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(cwa_errors.RequestError, "could not read"):
            actions.copy_bank(
                _request("copy-bank", folder=folder, bank=str(self.root / "gone.json"))
            )
        outside = self.root / "big.json"
        outside.write_text(json.dumps(_PRIMARY), encoding="utf-8", newline="\n")
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 4),
            self.assertRaisesRegex(cwa_errors.RequestError, "larger than"),
        ):
            actions.copy_bank(_request("copy-bank", folder=folder, bank=str(outside)))
        with (
            mock.patch.object(
                cw_emit, "write_atomically", side_effect=cw_emit.EmitError("full")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "full"),
        ):
            actions.copy_bank(_request("copy-bank", folder=folder, bank=str(outside)))

    def test_copy_bank_skips_reserved_name_and_refuses_bad_links(self) -> None:
        folder = self.project()
        reserved_src = self.root / "session.json"
        reserved_src.write_text(json.dumps(_PRIMARY), encoding="utf-8", newline="\n")
        copied = actions.copy_bank(
            _request("copy-bank", folder=folder, bank=str(reserved_src))
        )
        self.assertEqual(copied.exit, 0, copied.report)
        self.assertEqual(copied.result["bank"], "session-2.json")

        notes = self.root / "notes.txt"
        notes.write_text("hi", encoding="utf-8", newline="\n")
        alias = self.root / "alias.json"
        alias.symlink_to(notes)
        with self.assertRaisesRegex(cwa_errors.RequestError, r"\.json"):
            actions.copy_bank(_request("copy-bank", folder=folder, bank=str(alias)))

        dangling = folder / "dangling.json"
        dangling.symlink_to(folder / "missing.json")
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            actions.copy_bank(
                _request(
                    "copy-bank",
                    folder=folder,
                    bank=str(reserved_src),
                    target="dangling.json",
                )
            )

        ext_link = self.root / "ext_link.json"
        ext_link.symlink_to(reserved_src)
        with self.assertRaisesRegex(cwa_errors.RequestError, "resolves outside"):
            actions.copy_bank(
                _request(
                    "copy-bank",
                    folder=folder,
                    bank=str(reserved_src),
                    target="../ext_link.json",
                )
            )

    def test_refuses_non_json_source_name(self) -> None:
        folder = self.project()
        outside = self.root / "notes.txt"
        outside.write_text("hi", encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, r"\.json"):
            actions.copy_bank(_request("copy-bank", folder=folder, bank=str(outside)))


class TestBankAnswersMetadata(fx.FolderCase):
    """bank-answers preserves clue and rating fields."""

    def test_preserves_clue_and_rating_fields(self) -> None:
        folder = self.project()
        payload = {
            "themes": {"stars": {"label": "Stars", "summary": "Bright lights"}},
            "entries": [
                {"answer": "VEGA", "theme": "stars", "clue": "Lyra star", "rating": 4},
                {"answer": "RIGEL"},
            ],
        }
        (folder / "b.json").write_text(
            json.dumps(payload), encoding="utf-8", newline="\n"
        )
        answer = actions.bank_answers(
            _request("bank-answers", folder=folder, banks=["b.json"])
        )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(
            answer.result["answers"],
            [
                {
                    "answer": "VEGA",
                    "theme": "stars",
                    "written": "VEGA",
                    "clue": "Lyra star",
                    "rating": 4,
                },
                {
                    "answer": "RIGEL",
                    "theme": None,
                    "written": "RIGEL",
                    "clue": None,
                    "rating": None,
                },
            ],
        )


class TestRepairBank(fx.FolderCase):
    """read-bank marks BOM/invalid UTF-8 repairable and repair-bank fixes them."""

    def test_read_bank_marks_bom_and_invalid_utf8_repairable(self) -> None:
        folder = self.project()
        (folder / "bom.json").write_bytes(
            b"\xef\xbb\xbf" + json.dumps(_PRIMARY).encode()
        )
        bom = actions.read_bank(_request("read-bank", folder=folder, bank="bom.json"))
        self.assertEqual(bom.exit, 2)
        self.assertEqual(bom.result, {"repairable": "bom"})

        (folder / "bad.json").write_bytes(b'{"a": "\xff"}')
        bad = actions.read_bank(_request("read-bank", folder=folder, bank="bad.json"))
        self.assertEqual(bad.exit, 2)
        self.assertEqual(bad.result, {"repairable": "utf8"})

    def test_repair_bank_strips_bom_and_replaces_invalid_utf8(self) -> None:
        folder = self.project()
        raw = json.dumps(_PRIMARY) + "\n"
        (folder / "bom.json").write_bytes(b"\xef\xbb\xbf" + raw.encode("utf-8"))
        repaired_bom = actions.repair_bank(
            _request("repair-bank", folder=folder, bank="bom.json", mode="strip-bom")
        )
        self.assertEqual(repaired_bom.exit, 0, repaired_bom.report)
        self.assertTrue(repaired_bom.result["stripped_bom"])
        self.assertEqual(repaired_bom.result["replacements"], 0)
        self.assertEqual((folder / "bom.json").read_text(encoding="utf-8"), raw)

        (folder / "bad.json").write_bytes(b'{"clue": "caf\xff"}')
        repaired_utf8 = actions.repair_bank(
            _request(
                "repair-bank",
                folder=folder,
                bank="bad.json",
                mode="replace-invalid-utf8",
            )
        )
        self.assertEqual(repaired_utf8.exit, 0, repaired_utf8.report)
        self.assertFalse(repaired_utf8.result["stripped_bom"])
        self.assertEqual(repaired_utf8.result["replacements"], 1)
        self.assertIn("\ufffd", (folder / "bad.json").read_text(encoding="utf-8"))

        # Literal U+FFFD bytes must not be counted as replacements.
        (folder / "literal_fffd.json").write_bytes(b'{"a": "\xef\xbf\xbd"}')
        clean_fffd = actions.repair_bank(
            _request(
                "repair-bank",
                folder=folder,
                bank="literal_fffd.json",
                mode="replace-invalid-utf8",
            )
        )
        self.assertEqual(clean_fffd.exit, 2)

        (folder / "mixed_fffd.json").write_bytes(
            b'{"a": "\xef\xbf\xbd\xff\xfe\xef\xbf\xbd"}'
        )
        mixed = actions.repair_bank(
            _request(
                "repair-bank",
                folder=folder,
                bank="mixed_fffd.json",
                mode="replace-invalid-utf8",
            )
        )
        self.assertEqual(mixed.exit, 0, mixed.report)
        self.assertEqual(mixed.result["replacements"], 2)

    def test_repair_bank_refuses_mode_mismatch_missing_or_clean_file(self) -> None:
        folder = self.project()
        (folder / "clean.json").write_text(
            json.dumps(_PRIMARY), encoding="utf-8", newline="\n"
        )
        no_bom = actions.repair_bank(
            _request("repair-bank", folder=folder, bank="clean.json", mode="strip-bom")
        )
        self.assertEqual(no_bom.exit, 2)
        (folder / "bom_bad.json").write_bytes(b"\xef\xbb\xbf\xff")
        mismatch = actions.repair_bank(
            _request(
                "repair-bank", folder=folder, bank="bom_bad.json", mode="strip-bom"
            )
        )
        self.assertEqual(mismatch.exit, 2)
        self.assertIn("invalid UTF-8", mismatch.report)
        self.assertEqual(mismatch.result, {"repairable": "utf8"})
        with self.assertRaisesRegex(cwa_errors.RequestError, "not a bank file"):
            actions.repair_bank(
                _request(
                    "repair-bank", folder=folder, bank="missing.json", mode="strip-bom"
                )
            )
        # Clean file without BOM returns exit 2 cleanly (not repaired).
        self.assertEqual(
            actions.repair_bank(
                _request(
                    "repair-bank",
                    folder=folder,
                    bank="clean.json",
                    mode="replace-invalid-utf8",
                )
            ).exit,
            2,
        )

    def test_copy_bank_refuses_target_through_symlink_directory(self) -> None:
        folder = self.project()
        external = self.root / "ext.json"
        external.write_text(json.dumps(_PRIMARY), encoding="utf-8", newline="\n")
        real_dir = folder / "real_sub"
        real_dir.mkdir()
        (folder / "link_sub").symlink_to(real_dir, target_is_directory=True)
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            actions.copy_bank(
                _request(
                    "copy-bank",
                    folder=folder,
                    bank=str(external),
                    target="link_sub/copied.json",
                )
            )
        self.assertEqual(list(real_dir.iterdir()), [])


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
