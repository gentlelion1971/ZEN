"""Offline fixture tests for voice readiness; no microphone or model downloads."""
import unittest
import tempfile
import wave
from pathlib import Path
from unittest.mock import patch
import voice


class VoiceReadinessTests(unittest.TestCase):
    def test_missing_voice_does_not_download(self):
        with patch.object(voice, "_find_voice_files", return_value=None), patch.object(voice, "_get_tts_voice") as load:
            with self.assertRaisesRegex(RuntimeError, "missing"):
                voice.verify_speech_output()
            load.assert_not_called()

    def test_synthesis_reads_real_pcm_for_each_voice(self):
        class Synth:
            def synthesize_wav(self, phrase, output):
                output.setparams((1, 2, 16000, 0, "NONE", ""))
                output.writeframes(sample * frames)

        class Samples(bytes):
            def any(self):
                return any(self)

        def decode(filename):
            with wave.open(filename, "rb") as stream:
                return Samples(stream.readframes(stream.getnframes())[::2])

        for sample, frames in [(bytes(2), 16000), (bytes([1, 0]), 80), (bytes([1, 0]), 16000)]:
            with self.subTest(frames=frames, sample=sample), patch.object(
                voice, "_find_voice_files", return_value=("model", "config")
            ), patch.object(voice, "_get_tts_voice", return_value=Synth()) as load, patch.object(
                voice, "_decode_recording", side_effect=decode
            ):
                if not any(sample) or frames < 1600:
                    with self.assertRaisesRegex(RuntimeError, "silent"):
                        voice.verify_speech_output()
                else:
                    voice.verify_speech_output()
                    self.assertEqual([c.args[0] for c in load.call_args_list], list(voice.KNOWN_VOICES))

    def test_candidate_is_private_until_pointer_switch(self):
        with tempfile.TemporaryDirectory(prefix="ZEN 中文 ") as root:
            self.assertIsNone(voice.package_directory(root))
            old, new = [Path(root, "voice-packages-" + suffix) for suffix in ("abc123", "xyz456")]
            old.mkdir()
            new.mkdir()
            pointer = Path(root, "voice-active.txt")
            pointer.write_text(old.name, encoding="ascii")
            self.assertEqual(voice.package_directory(root, new.name), str(new))
            for invalid in ("../escape", "voice-packages-absent", str(new)):
                with self.assertRaises(ValueError):
                    voice.package_directory(root, invalid)
            self.assertEqual(voice.package_directory(root), str(old))
            pointer.write_text(new.name, encoding="ascii")
            self.assertEqual(voice.package_directory(root), str(new))


if __name__ == "__main__":
    unittest.main()
