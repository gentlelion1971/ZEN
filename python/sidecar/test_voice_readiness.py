"""Offline fixture tests for voice readiness; no microphone or model downloads."""
import unittest
from types import SimpleNamespace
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
        with tempfile.TemporaryDirectory(prefix="ZEN \u4e2d\u6587 ") as root:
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


class RecordingTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory(prefix="ZEN \u8bed\u97f3 ")
        self.addCleanup(root.cleanup)
        self.capture = Path(root.name, "private recording.wav")

    def record(self, frames, amplitude=500):
        import struct
        with wave.open(str(self.capture), "wb") as stream:
            stream.setparams((1, 2, 16000, 0, "NONE", ""))
            stream.writeframes(struct.pack("<hh", amplitude, -amplitude) * (frames // 2))

    @staticmethod
    def pcm(path):
        # Stdlib fixture decoder for runners without the optional voice environment.
        with wave.open(str(path), "rb") as stream:
            size = stream.getnframes()
            data = stream.readframes(size)
            return SimpleNamespace(size=size, any=lambda: any(data))

    def test_capture_failures_do_not_load_model(self):
        with patch.object(voice, "_get_stt_model") as load, patch.object(
            voice, "_decode_recording", side_effect=self.pcm
        ):
            for frames, amplitude, detail in [(16000, 0, "silent"), (40, 500, "too short")]:
                self.record(frames, amplitude)
                with self.assertRaisesRegex(RuntimeError, detail):
                    voice.transcribe(self.capture)
            load.assert_not_called()

    def test_local_model_retry_bilingual_and_empty_segments(self):
        self.record(16000)
        model = Mock()
        with patch.object(voice, "_decode_recording", side_effect=self.pcm), patch.object(
            voice, "_get_stt_model", side_effect=[OSError(str(self.capture)), model, model, model]
        ) as load:
            with self.assertRaisesRegex(RuntimeError, "Repair Voice") as failure:
                voice.transcribe(self.capture)
            self.assertNotIn(str(self.capture), str(failure.exception))
            for text, language in [("Hello", "en"), ("\u4f60\u597d", "zh")]:
                model.transcribe.return_value = (iter([SimpleNamespace(text=text)]), SimpleNamespace(language=language))
                self.assertEqual(voice.transcribe(self.capture), (text, language))
            model.transcribe.return_value = (iter([]), None)
            with self.assertRaisesRegex(RuntimeError, "No speech"):
                voice.transcribe(self.capture)
            for call in load.call_args_list:
                self.assertIs(call.kwargs["allow_download"], False)

    def test_missing_piper_requires_explicit_repair(self):
        with patch.object(voice, "_find_voice_files", return_value=None):
            with self.assertRaisesRegex(RuntimeError, "Repair Voice"):
                voice.ensure_voice_files(voice.DEFAULT_VOICE)

    def test_real_pyav_decode_when_installed(self):
        try:
            import av
            import numpy
        except ImportError:
            self.skipTest("PyAV and NumPy require the voice environment")
        self.record(16000)
        samples = voice._decode_recording(str(self.capture))
        self.assertEqual(samples.size, 16000)
        self.assertTrue(samples.any())
        self.record(16000, 0)
        with self.assertRaisesRegex(RuntimeError, "silent"):
            voice.transcribe(str(self.capture))


if __name__ == "__main__":
    unittest.main()
