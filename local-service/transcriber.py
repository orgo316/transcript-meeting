from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any, Callable

from faster_whisper import WhisperModel


WHISPER_MODEL_SIZE = os.getenv("WHISPER_MODEL_SIZE", "medium")
WHISPER_DEVICE = os.getenv("WHISPER_DEVICE", "auto")
WHISPER_COMPUTE_TYPE = os.getenv("WHISPER_COMPUTE_TYPE", "default")
WHISPER_BEAM_SIZE = int(os.getenv("WHISPER_BEAM_SIZE", "5"))
WHISPER_VAD_FILTER = os.getenv("WHISPER_VAD_FILTER", "true").lower() == "true"
WHISPER_CONDITION_ON_PREVIOUS_TEXT = os.getenv("WHISPER_CONDITION_ON_PREVIOUS_TEXT", "false").lower() == "true"
WHISPER_NO_SPEECH_THRESHOLD = float(os.getenv("WHISPER_NO_SPEECH_THRESHOLD", "0.72"))
WHISPER_LOG_PROB_THRESHOLD = float(os.getenv("WHISPER_LOG_PROB_THRESHOLD", "-1.0"))
WHISPER_COMPRESSION_RATIO_THRESHOLD = float(os.getenv("WHISPER_COMPRESSION_RATIO_THRESHOLD", "2.4"))
WHISPER_HALLUCINATION_SILENCE_THRESHOLD = float(os.getenv("WHISPER_HALLUCINATION_SILENCE_THRESHOLD", "2.0"))
WHISPER_FALLBACK_LANGUAGE = os.getenv("WHISPER_FALLBACK_LANGUAGE", "ru")
WHISPER_AUTO_LANGUAGES = {
    language.strip()
    for language in os.getenv("WHISPER_AUTO_LANGUAGES", "ru,en,de,ar,es,fr").split(",")
    if language.strip()
}

_model: WhisperModel | None = None
ProgressCallback = Callable[[float, str, float | None], None]


def get_model() -> WhisperModel:
    global _model
    if _model is None:
        _model = WhisperModel(
            WHISPER_MODEL_SIZE,
            device=WHISPER_DEVICE,
            compute_type=WHISPER_COMPUTE_TYPE,
        )
    return _model


def format_timestamp(seconds: float) -> str:
    total_seconds = max(0, int(seconds))
    hours, remainder = divmod(total_seconds, 3600)
    minutes, secs = divmod(remainder, 60)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}"


def transcribe_audio(
    audio_path: Path,
    language: str | None = None,
    progress_callback: ProgressCallback | None = None,
) -> dict[str, Any]:
    if progress_callback:
        progress_callback(0.0, "Loading transcription model", None)

    model = get_model()
    selected_language = None if not language or language == "auto" else language

    try:
        if progress_callback:
            progress_callback(0.0, "Starting transcription", None)

        def run_transcription(language_code: str | None):
            return model.transcribe(
                str(audio_path),
                language=language_code,
                beam_size=WHISPER_BEAM_SIZE,
                vad_filter=WHISPER_VAD_FILTER,
                vad_parameters={
                    "min_silence_duration_ms": 700,
                    "speech_pad_ms": 250,
                },
                condition_on_previous_text=WHISPER_CONDITION_ON_PREVIOUS_TEXT,
                no_speech_threshold=WHISPER_NO_SPEECH_THRESHOLD,
                log_prob_threshold=WHISPER_LOG_PROB_THRESHOLD,
                compression_ratio_threshold=WHISPER_COMPRESSION_RATIO_THRESHOLD,
                hallucination_silence_threshold=WHISPER_HALLUCINATION_SILENCE_THRESHOLD,
            )

        segments_iter, info = run_transcription(selected_language)
        forced_fallback_language = None
        if (
            selected_language is None
            and WHISPER_FALLBACK_LANGUAGE
            and info.language
            and WHISPER_AUTO_LANGUAGES
            and info.language not in WHISPER_AUTO_LANGUAGES
        ):
            forced_fallback_language = WHISPER_FALLBACK_LANGUAGE
            segments_iter, info = run_transcription(forced_fallback_language)

        duration = max(float(info.duration or 0), 0.0)
        started_at = time.monotonic()
        last_reported_percent = -1
        segments = []

        for segment in segments_iter:
            segments.append(
                {
                    "start": round(segment.start, 3),
                    "end": round(segment.end, 3),
                    "text": segment.text.strip(),
                }
            )
            if not progress_callback or duration <= 0:
                continue

            fraction = min(max(segment.end / duration, 0.0), 0.98)
            percent = int(fraction * 100)
            if percent <= last_reported_percent:
                continue

            elapsed = max(time.monotonic() - started_at, 0.1)
            eta_seconds = int((elapsed / max(fraction, 0.01)) * (1 - fraction))
            last_reported_percent = percent
            progress_callback(fraction, "Transcribing audio", eta_seconds)

        if progress_callback:
            progress_callback(0.99, "Finalizing transcript", 1)
    except Exception as exc:
        raise RuntimeError(f"whisper transcription failed: {exc}") from exc

    return {
        "language": info.language,
        "duration": info.duration,
        "model": WHISPER_MODEL_SIZE,
        "beam_size": WHISPER_BEAM_SIZE,
        "vad_filter": WHISPER_VAD_FILTER,
        "condition_on_previous_text": WHISPER_CONDITION_ON_PREVIOUS_TEXT,
        "fallback_language": forced_fallback_language,
        "segments": segments,
    }


def write_transcripts(result: dict[str, Any], txt_path: Path, json_path: Path) -> None:
    lines = []
    for segment in result["segments"]:
        start = format_timestamp(segment["start"])
        end = format_timestamp(segment["end"])
        text = segment["text"]
        lines.append(f"[{start} - {end}] {text}")

    txt_path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")

    with json_path.open("w", encoding="utf-8") as file:
        json.dump(result, file, ensure_ascii=False, indent=2)
