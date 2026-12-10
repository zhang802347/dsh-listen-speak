"""声纹：常驻进程，把一段 wav 变成向量。

模型用 sherpa-onnx 的 CAM++（3D-Speaker，中文，16k）。协议跟 asr_worker 一样：

  启动完成  {"event":"ready","dim":192}
  请求      {"id":1,"wav":"..."}
  应答      {"id":1,"ok":true,"embedding":[...],"seconds":5.2}
            {"id":1,"ok":false,"error":"..."}
"""
import argparse
import json
import sys
import time

import numpy as np


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def load_wav(path, target=16000):
    import soundfile as sf

    samples, rate = sf.read(path, dtype="float32", always_2d=True)
    mono = samples.mean(axis=1)
    if rate != target:
        # 线性插值凑合；录音本来就是 16k，这里只是兜底。
        duration = len(mono) / rate
        count = int(round(duration * target))
        src = np.linspace(0, duration, len(mono), endpoint=False)
        dst = np.linspace(0, duration, count, endpoint=False)
        mono = np.interp(dst, src, mono).astype(np.float32)
    return mono


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--threads", type=int, default=2)
    args = parser.parse_args()

    import sherpa_onnx

    started = time.time()
    try:
        config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=args.model, num_threads=args.threads
        )
        extractor = sherpa_onnx.SpeakerEmbeddingExtractor(config)
    except Exception as error:  # noqa: BLE001
        emit({"event": "error", "error": f"{type(error).__name__}: {error}"})
        return 1

    dim = extractor.dim
    emit({"event": "ready", "dim": dim, "load_ms": round((time.time() - started) * 1000)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError as error:
            emit({"id": None, "ok": False, "error": f"请求不是 JSON: {error}"})
            continue

        request_id = request.get("id")
        try:
            begin = time.time()
            samples = load_wav(request["wav"])
            if len(samples) < 8000:
                raise ValueError("音频太短，至少 0.5 秒")
            stream = extractor.create_stream()
            stream.accept_waveform(16000, samples)
            stream.input_finished()
            if not extractor.is_ready(stream):
                raise ValueError("算不出声纹")
            embedding = extractor.compute(stream)
            emit(
                {
                    "id": request_id,
                    "ok": True,
                    "embedding": [round(float(x), 5) for x in embedding],
                    "seconds": round(len(samples) / 16000, 2),
                    "elapsed": round(time.time() - begin, 2),
                }
            )
        except Exception as error:  # noqa: BLE001
            emit({"id": request_id, "ok": False, "error": f"{type(error).__name__}: {error}"})

    return 0


if __name__ == "__main__":
    sys.exit(main())
