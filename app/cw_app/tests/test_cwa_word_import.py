"""Grouped suite: importing word lists and dictionaries into project-local banks.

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

import cw_bank  # noqa: E402 - on sys.path once the fixtures are imported
import cw_emit  # noqa: E402 - same bootstrap
import cw_input  # noqa: E402 - same bootstrap
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_project_actions as actions  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap

_EXISTING_BANK = (
    json.dumps(
        {
            "themes": {"stars": {"label": "Stars", "summary": "Bright lights"}},
            "entries": [
                {
                    "answer": "VEGA",
                    "theme": "stars",
                    "clue": "Lyra star",
                    "rating": 5,
                },
                {"answer": "SWEET PEA", "clue": "Fragrant climber"},
            ],
        },
        indent=2,
    )
    + "\n"
)


def _request(**fields: object) -> cwa_request.Request:
    """An `import-words` request parsed through the real parser."""
    body = {
        key: str(value) if isinstance(value, Path) else value
        for key, value in fields.items()
    }
    return cwa_request.parse_request("import-words", json.dumps(body).encode("utf-8"))


class TestImportWordsCreate(fx.FolderCase):
    """import-words with create=True writes a new validated bank atomically."""

    def test_imports_pasted_words_into_new_bank_with_counts(self) -> None:
        folder = self.project()
        raw = "\n".join(
            [
                "# Sample word list",
                "",
                "  vega ",
                "sweet   pea",
                "jack-o'-lantern",
                "VEGA",
                "SWEETPEA",
                "A",
                "bad123",
                "rigel",
            ]
        )
        answer = actions.import_words(
            _request(
                folder=folder,
                bank="imported.json",
                words_text=raw,
                create=True,
            )
        )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["bank"], "imported.json")
        self.assertTrue(answer.result["created"])
        self.assertEqual(answer.result["imported"], 4)
        self.assertEqual(answer.result["duplicates"], 2)
        self.assertEqual(answer.result["invalid"], 2)
        self.assertEqual(answer.result["total_entries"], 4)
        samples = answer.result["invalid_samples"]
        self.assertIsInstance(samples, list)
        assert isinstance(samples, list)
        self.assertEqual(len(samples), 2)
        self.assertEqual(samples[0]["line"], 8)
        self.assertEqual(samples[0]["text"], "A")
        self.assertEqual(samples[1]["line"], 9)
        self.assertEqual(samples[1]["text"], "bad123")

        loaded = cw_bank.load_bank(folder / "imported.json")
        self.assertEqual(
            [entry.written for entry in loaded.entries],
            ["VEGA", "SWEET PEA", "JACK-O'-LANTERN", "RIGEL"],
        )

    def test_imports_from_source_file_outside_project_folder(self) -> None:
        folder = self.project()
        source = self.root / "dictionary.txt"
        source.write_text("apple\nbanana\napple\n", encoding="utf-8", newline="\n")
        answer = actions.import_words(
            _request(
                folder=folder,
                bank="dict.json",
                source_path=str(source),
                create=True,
            )
        )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["imported"], 2)
        self.assertEqual(answer.result["duplicates"], 1)
        self.assertEqual(answer.result["invalid"], 0)
        loaded = cw_bank.load_bank(folder / "dict.json")
        self.assertEqual([e.answer for e in loaded.entries], ["APPLE", "BANANA"])

    def test_normalizes_bank_path_in_result_and_report(self) -> None:
        folder = self.project()
        answer = actions.import_words(
            _request(
                folder=folder,
                bank="./imported.json",
                words_text="ALPHA\nBETA\n",
                create=True,
            )
        )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["bank"], "imported.json")
        self.assertIn("into imported.json", answer.report)

    def test_refuses_creating_when_file_already_exists(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_EXISTING_BANK, encoding="utf-8", newline="\n")
        answer = actions.import_words(
            _request(
                folder=folder,
                bank="bank.json",
                words_text="ALPHA\nBETA\n",
                create=True,
            )
        )
        self.assertEqual(answer.exit, 2)
        self.assertIn("already exists", answer.report)
        self.assertEqual(target.read_text(encoding="utf-8"), _EXISTING_BANK)

    def test_refuses_creating_when_no_valid_words_found(self) -> None:
        folder = self.project()
        answer = actions.import_words(
            _request(
                folder=folder,
                bank="empty.json",
                words_text="# comment only\nA\n123\n",
                create=True,
            )
        )
        self.assertEqual(answer.exit, 2)
        self.assertIn("no valid words", answer.report.lower())
        self.assertEqual(answer.result["imported"], 0)
        self.assertEqual(answer.result["invalid"], 2)
        self.assertFalse((folder / "empty.json").exists())


class TestImportWordsMerge(fx.FolderCase):
    """import-words with create=False merges into an existing project-local bank."""

    def test_merges_into_existing_bank_preserving_metadata_and_deduplicating(
        self,
    ) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_EXISTING_BANK, encoding="utf-8", newline="\n")
        answer = actions.import_words(
            _request(
                folder=folder,
                bank="bank.json",
                words_text="vega\nsweetpea\naltair\ndeneb\n999\n",
                create=False,
            )
        )
        self.assertEqual(answer.exit, 0)
        self.assertFalse(answer.result["created"])
        self.assertEqual(answer.result["imported"], 2)
        self.assertEqual(answer.result["duplicates"], 2)
        self.assertEqual(answer.result["invalid"], 1)
        self.assertEqual(answer.result["total_entries"], 4)

        loaded = cw_bank.load_bank(target)
        self.assertEqual(loaded.themes["stars"].label, "Stars")
        by_ans = loaded.by_answer()
        self.assertEqual(by_ans["VEGA"].clue, "Lyra star")
        self.assertEqual(by_ans["VEGA"].rating, 5)
        self.assertEqual(by_ans["SWEETPEA"].written, "SWEET PEA")
        self.assertIn("ALTAIR", by_ans)
        self.assertIn("DENEB", by_ans)

    def test_merge_with_zero_new_words_succeeds_without_rewriting_file(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_EXISTING_BANK, encoding="utf-8", newline="\n")
        with mock.patch.object(cw_emit, "write_atomically") as writer:
            answer = actions.import_words(
                _request(
                    folder=folder,
                    bank="bank.json",
                    words_text="VEGA\n123\n",
                )
            )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["imported"], 0)
        self.assertEqual(answer.result["duplicates"], 1)
        self.assertEqual(answer.result["invalid"], 1)
        writer.assert_not_called()

    def test_caps_invalid_samples_to_keep_reply_bounded(self) -> None:
        folder = self.project()
        bad_lines = "\n".join(f"bad{i}" for i in range(119)) + "\nA\nVALID\n"
        answer = actions.import_words(
            _request(
                folder=folder,
                bank="capped.json",
                words_text=bad_lines,
                create=True,
            )
        )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["imported"], 1)
        self.assertEqual(answer.result["invalid"], 120)
        samples = answer.result["invalid_samples"]
        assert isinstance(samples, list)
        self.assertEqual(len(samples), 50)
        self.assertLess(
            len(answer.render("import-words")) + 1, cwa_envelope.MAX_REPLY_BYTES
        )


class TestImportWordsRefusals(fx.FolderCase):
    """import-words refuses malformed sources, bad targets, and write errors."""

    def test_refuses_missing_or_ambiguous_source(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(
            cwa_errors.RequestError, "either source_path or words_text"
        ):
            actions.import_words(_request(folder=folder, bank="a.json", create=True))
        with self.assertRaisesRegex(cwa_errors.RequestError, "not both"):
            actions.import_words(
                _request(
                    folder=folder,
                    bank="a.json",
                    source_path="w.txt",
                    words_text="ALPHA\n",
                    create=True,
                )
            )

    def test_refuses_missing_target_when_not_creating(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(cwa_errors.RequestError, "not a bank file"):
            actions.import_words(
                _request(folder=folder, bank="missing.json", words_text="ALPHA\n")
            )

    def test_refuses_unreadable_source_file(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(
            cwa_errors.RequestError, "could not read word list"
        ):
            actions.import_words(
                _request(
                    folder=folder,
                    bank="new.json",
                    source_path="nope.txt",
                    create=True,
                )
            )

    def test_refuses_invalid_existing_bank_on_merge(self) -> None:
        folder = self.project()
        (folder / "broken.json").write_text("{bad", encoding="utf-8", newline="\n")
        answer = actions.import_words(
            _request(folder=folder, bank="broken.json", words_text="ALPHA\n")
        )
        self.assertEqual(answer.exit, 2)
        self.assertIn("not valid JSON", answer.report)

    def test_refuses_missing_parent_directory_when_creating(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(cwa_errors.RequestError, "folder"):
            actions.import_words(
                _request(
                    folder=folder,
                    bank="missing_dir/new.json",
                    words_text="ALPHA\n",
                    create=True,
                )
            )

    def test_refuses_oversize_words_text_and_oversize_serialized_bank(self) -> None:
        folder = self.project()
        with mock.patch.object(cw_input, "MAX_INPUT_BYTES", 8):
            with self.assertRaisesRegex(cwa_errors.RequestError, "larger than"):
                actions.import_words(
                    _request(
                        folder=folder,
                        bank="new.json",
                        words_text="ABCDEFGHIJ\n",
                        create=True,
                    )
                )
        # Input fits under 32 bytes, but the serialized JSON bank exceeds 32 bytes.
        with mock.patch.object(cw_input, "MAX_INPUT_BYTES", 32):
            with self.assertRaisesRegex(cwa_errors.RequestError, "would exceed"):
                actions.import_words(
                    _request(
                        folder=folder,
                        bank="too-big.json",
                        words_text="ALPHA\nBETA\n",
                        create=True,
                    )
                )
        self.assertFalse((folder / "too-big.json").exists())

    def test_refuses_lone_surrogate_in_words_text(self) -> None:
        folder = self.project()
        with self.assertRaisesRegex(cwa_errors.RequestError, "not valid UTF-8"):
            actions.import_words(
                _request(
                    folder=folder,
                    bank="surrogate.json",
                    words_text="ALPHA\n\ud800\n",
                    create=True,
                )
            )

    def test_wraps_emit_error_as_request_error(self) -> None:
        folder = self.project()
        with mock.patch.object(
            cw_emit, "write_atomically", side_effect=cw_emit.EmitError("disk full")
        ):
            with self.assertRaisesRegex(cwa_errors.RequestError, "disk full"):
                actions.import_words(
                    _request(
                        folder=folder,
                        bank="new.json",
                        words_text="ALPHA\n",
                        create=True,
                    )
                )

    def test_rejects_non_space_whitespace_and_escapes_invalid_samples(self) -> None:
        folder = self.project()
        words = (
            "ALPHA\n"
            "ICE\tCREAM\n"
            "SEA\vLION\n"
            "RED\fFOX\n"
            "BLUE\x85JAY\n"
            "SUN\u2028SET\n"
            "MOON\u2029RISE\n"
            "BAD\x1b[31mWORD\n"
        )
        answer = actions.import_words(
            _request(folder=folder, bank="clean.json", words_text=words, create=True)
        )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["imported"], 1)
        self.assertEqual(answer.result["invalid"], 7)
        samples = answer.result["invalid_samples"]
        assert isinstance(samples, list)
        texts = [item["text"] for item in samples]
        self.assertTrue(any(r"\t" in t for t in texts))
        self.assertTrue(any(r"\x1b" in t for t in texts))
        self.assertTrue(any(r"\u2028" in t for t in texts))
        self.assertTrue(any(r"\u2029" in t for t in texts))
        self.assertTrue(
            all(
                "\t" not in t
                and "\x1b" not in t
                and "\u2028" not in t
                and "\u2029" not in t
                for t in texts
            )
        )


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
