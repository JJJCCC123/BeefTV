import io
import json
import unittest
from unittest.mock import patch

from transcribe import main, subtitle_segments


class SubtitleSegmentsTest(unittest.TestCase):
    def test_preserves_pauses_and_word_times(self):
        rows = [{"text": "你 好 世 界", "timestamp": [[250, 400], [400, 600], [1400, 1600], [1600, 1800]]}]
        self.assertEqual(subtitle_segments(rows, 2000), [
            {"startMs": 250, "endMs": 600, "text": "你好"},
            {"startMs": 1400, "endMs": 1800, "text": "世界"},
        ])

    def test_english_spacing_and_readable_line_length(self):
        rows = [{"text": "hello world 你 好", "timestamp": [[0, 500], [500, 1000], [1100, 1200], [1200, 1400]]}]
        self.assertEqual(subtitle_segments(rows, 2000)[0]["text"], "hello world你好")
        long = [{"text": " ".join("字" * 25), "timestamp": [[i * 100, (i + 1) * 100] for i in range(25)]}]
        self.assertEqual([len(row["text"]) for row in subtitle_segments(long, 2500)], [20, 5])

    def test_rejects_missing_overlapping_or_outside_clocks(self):
        for row in [
            {"text": "你 好", "timestamp": [[0, 500]]},
            {"text": "你 好", "timestamp": [[0, 500], [300, 600]]},
            {"text": "你", "timestamp": [[0, 9000]]},
        ]:
            with self.assertRaises(ValueError):
                subtitle_segments([row], 2000)

    def test_silence_does_not_create_text(self):
        self.assertEqual(subtitle_segments([], 2000), [])

    def test_model_diagnostics_are_not_exposed_as_public_errors(self):
        output = io.StringIO()
        with patch("transcribe.transcribe", side_effect=ValueError("private model path")), \
                patch("sys.stdin", io.StringIO("{}")), patch("sys.stdout", output):
            main()
        result = json.loads(output.getvalue())
        self.assertIn("本地字幕识别失败", result["error"])
        self.assertNotIn("private model path", result["error"])


if __name__ == "__main__":
    unittest.main()
