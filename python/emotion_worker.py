"""语气：一段 wav → 情绪标签。

模型是 emotion2vec_plus_base 的 ONNX 导出：输入 16k 原始波形，输出逐帧 768 维，
取平均后用附带的线性头分类（9 类：angry/disgusted/fearful/happy/neutral/other/sad/surprised/unknown）。

协议同 speaker_worker：
  {"event":"ready","labels":[...]}
  {"id":1,"wav":"..."} → {"id":1,"ok":true,"label":"neutral","score":0.82,"scores":{...}}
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
        duration = len(mono) / rate
        count = int(round(duration * target))
        mono = np.interp(
            np.linspace(0, duration, count, endpoint=False),
            np.linspace(0, duration, len(mono), endpoint=False),
            mono,
        ).astype(np.float32)
    return mono


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--classifier", required=True)
    parser.add_argument("--labels", required=True)
    parser.add_argument("--threads", type=int, default=2)
    args = parser.parse_args()

    import onnxruntime as ort

    started = time.time()
    try:
        session = ort.InferenceSession(
            args.model, providers=["CPUExecutionProvider"], sess_options=None
        )
        labels = [line.strip() for line in open(args.labels, encoding="utf-8") if line.strip()]
        with open(args.classifier, "rb") as handle:
            header = np.frombuffer(handle.read(8), dtype=np.int32)
            weights = np.frombuffer(handle.read(), dtype=np.float32)
        rows, cols = int(header[0]), int(header[1])
        if rows != len(labels):
            raise ValueError(f"分类头行数 {rows} 跟标签数 {len(labels)} 对不上")
        matrix = weights[: rows * cols].reshape(rows, cols)
        bias = weights[rows * cols : rows * cols + rows]
    except Exception as error:  # noqa: BLE001
        emit({"event": "error", "error": f"{type(error).__name__}: {error}"})
        return 1

    emit({"event": "ready", "labels": labels, "load_ms": round((time.time() - started) * 1000)})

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
            # 太长的截最后 8 秒：语气看最近这一段更准，也快。
            if len(samples) > 8 * 16000:
                samples = samples[-8 * 16000 :]
            output = session.run(None, {"input": samples[np.newaxis, :].astype(np.float32)})[0]
            pooled = output.mean(axis=1)[0]
            logits = matrix @ pooled + bias
            logits = logits - logits.max()
            probs = np.exp(logits) / np.exp(logits).sum()
            order = np.argsort(-probs)
            scores = {labels[i]: round(float(probs[i]), 4) for i in order}
            emit(
                {
                    "id": request_id,
                    "ok": True,
                    "label": labels[int(order[0])],
                    "score": round(float(probs[order[0]]), 4),
                    "scores": scores,
                    "elapsed": round(time.time() - begin, 3),
                }
            )
        except Exception as error:  # noqa: BLE001
            emit({"id": request_id, "ok": False, "error": f"{type(error).__name__}: {error}"})

    return 0


if __name__ == "__main__":
    sys.exit(main())
