"""Local subtitle runner. The host supplies an authorized 16 kHz mono WAV."""
from __future__ import annotations

import contextlib
import json
from pathlib import Path
import sys
import wave


class SubtitleInputError(ValueError):
    """A validated public error, safe to show in the task result."""


def subtitle_segments(rows: list[dict], duration_ms: int) -> list[dict]:
    """Keep real pauses and word clocks, splitting readable subtitle lines."""
    words = []
    for row in rows:
        tokens = str(row.get("text") or "").split()
        clocks = row.get("timestamp") or []
        if len(tokens) != len(clocks):
            raise SubtitleInputError("字幕文字与时间戳不匹配")
        for text, clock in zip(tokens, clocks):
            start, end = round(float(clock[0])), round(float(clock[1]))
            if start < 0 or end <= start or end > duration_ms + 250:
                raise SubtitleInputError("字幕时间超出音频范围")
            if words and start < words[-1][2]:
                raise SubtitleInputError("字幕时间相互重叠")
            words.append((text, start, min(end, duration_ms)))
    segments = []
    current = None
    previous = ""
    for text, start, end in words:
        if end <= start:
            continue
        if current and (start - current["endMs"] >= 450 or
                        len(current["text"]) + len(text) > 20 or
                        end - current["startMs"] > 4000):
            segments.append(current)
            current = None
        if current is None:
            current = {"startMs": start, "endMs": end, "text": text}
        else:
            space = " " if previous.isascii() and previous[-1:].isalnum() and text.isascii() and text[:1].isalnum() else ""
            current["text"] += space + text
            current["endMs"] = end
        previous = text
    if current:
        segments.append(current)
    return segments


def transcribe(request: dict, root: Path) -> dict:
    if request.get("language", "") not in ("", "auto", "zh", "zh-CN"):
        raise SubtitleInputError("当前本地字幕组件用于中文，请选择中文或自动识别")
    audio = Path(request["audioPath"])
    with wave.open(str(audio), "rb") as wav:
        if wav.getframerate() != 16000 or wav.getnchannels() != 1:
            raise SubtitleInputError("字幕识别需要单声道 16 kHz 音频")
        duration_ms = round(wav.getnframes() * 1000 / wav.getframerate())
    model_root = root / "models"
    for name in ("paraformer", "vad"):
        if not (model_root / name / "model.pt").is_file():
            raise SubtitleInputError("本地字幕模型不完整，请重新安装字幕组件")
    import torch
    from funasr import AutoModel
    torch.set_num_threads(4)
    torch.set_num_interop_threads(1)
    model = AutoModel(model=str(model_root / "paraformer"), vad_model=str(model_root / "vad"),
                      vad_kwargs={"max_single_segment_time": 20000}, device="cpu", ncpu=4,
                      disable_update=True, disable_log=True, disable_pbar=True)
    rows = model.generate(input=str(audio), fs=16000, batch_size_s=60, pred_timestamp=True)
    return {"segments": subtitle_segments(rows, duration_ms), "language": "zh"}


def main() -> None:
    try:
        request = json.load(sys.stdin)
        # Libraries write startup messages to stdout; keep the host protocol JSON.
        with contextlib.redirect_stdout(sys.stderr):
            result = transcribe(request, Path(__file__).resolve().parent)
    except SubtitleInputError as error:
        result = {"error": str(error)}
    except Exception:
        result = {"error": "本地字幕识别失败，请检查字幕组件和视频原声后重试"}
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
