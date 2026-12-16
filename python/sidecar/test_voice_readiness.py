"""Offline fixture tests for voice readiness; no microphone or model downloads."""
import unittest
import tempfile
import wave
from pathlib import Path
from unittest.mock import Mock, patch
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

    def test_offline_cache_miss_never_attempts_network_and_reuses_complete_snapshot(self):
        whisper = Mock()
        utils = Mock()
        with tempfile.TemporaryDirectory() as root, patch.dict("sys.modules", {
            "faster_whisper": whisper, "faster_whisper.utils": utils
        }), patch.object(voice, "models_dir", return_value=root), patch.object(voice, "_stt_models", {}):
            utils.download_model.return_value = root
            with self.assertRaisesRegex(RuntimeError, "incomplete"):
                voice._get_stt_model("tiny", allow_download=False)
            self.assertEqual(utils.download_model.call_count, 2)
            whisper.WhisperModel.assert_not_called()
            for name in ("config.json", "model.bin", "tokenizer.json"):
                Path(root, name).write_bytes(b"fixture")
            utils.download_model.side_effect = [OSError("managed cache missing"), root]
            model = voice._get_stt_model("tiny", allow_download=False)
            self.assertIs(model, whisper.WhisperModel.return_value)
            self.assertTrue(all(c.kwargs["local_files_only"] for c in utils.download_model.call_args_list))
            whisper.WhisperModel.assert_called_once_with(root, device="cpu", compute_type="int8", local_files_only=True)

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
