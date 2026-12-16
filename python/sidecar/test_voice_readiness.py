"""Offline fixture tests for voice readiness; no microphone or model downloads."""
import unittest
from unittest.mock import patch, Mock
import voice


class VoiceReadinessTests(unittest.TestCase):
    def test_missing_voice_does_not_download(self):
        with patch.object(voice, "_find_voice_files", return_value=None), patch.object(voice, "_get_tts_voice") as load:
            with self.assertRaisesRegex(RuntimeError, "missing"):
                voice.verify_speech_output()
            load.assert_not_called()

    def test_silent_output_fails(self):
        from unittest.mock import MagicMock
        samples = MagicMock()
        samples.__len__ = Mock(return_value=16000)
        samples.any.return_value = False
        with patch.object(voice, "_find_voice_files", return_value=("model", "config")), patch.object(voice, "_get_tts_voice"), patch.object(voice, "_decode_recording", return_value=samples):
            with self.assertRaisesRegex(RuntimeError, "silent"):
                voice.verify_speech_output()


if __name__ == "__main__":
    unittest.main()
