#!/usr/bin/env python3
"""常驻本地 Qwen3-ASR（MLX）语音转写 worker：按行读 stdin JSON，往 stdout 输出一行 JSON。"""
import contextlib
import json
import os
import sys


def emit(obj):
    sys.__stdout__.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.__stdout__.flush()


def main():
    if len(sys.argv) < 2:
        emit({"error": "missing model dir"})
        sys.exit(2)
    model_dir = sys.argv[1]
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    try:
        with contextlib.redirect_stdout(sys.stderr):
            from mlx_audio.stt.utils import load_model
            model = load_model(model_dir)
    except Exception as e:
        emit({"error": f"load failed: {e}"})
        sys.exit(1)

    emit({"ready": True})

    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            wav = req.get("wav", "")
            if not wav:
                emit({"error": "missing wav"})
                continue
            # 长录音按 30 秒左右在停顿处切开；每段限住字数：噪音、重复的话会让模型一直重复下去，几十秒出不来
            kwargs = {"verbose": False, "chunk_duration": 30.0, "max_tokens": 512}
            if req.get("language"):
                kwargs["language"] = req["language"]
            if req.get("hotwords"):
                kwargs["hotwords"] = req["hotwords"]
            with contextlib.redirect_stdout(sys.stderr):
                res = model.generate(wav, **kwargs)
            text = (getattr(res, "text", None) or "").strip()
            emit({"text": text})
        except Exception as e:
            emit({"error": str(e)})


if __name__ == "__main__":
    main()
