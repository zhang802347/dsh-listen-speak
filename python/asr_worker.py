#!/usr/bin/env python
"""听与说的耳朵：常驻进程，加载一次 Whisper，之后逐条转写。

协议（stdin/stdout 各一行 JSON）：
  启动完成  {"event":"ready","load_ms":...}
  启动失败  {"event":"error","error":"..."}
  请求      {"id":1,"wav":"...","language":"zh","prompt":"...","beam_size":5,"vad":true}
  应答      {"id":1,"ok":true,"text":"...","segments":[...],"duration":7.2,"elapsed":1.1}
            {"id":1,"ok":false,"error":"..."}

日志一律走 stderr，stdout 只留给协议。
"""
import argparse
import json
import sys
import time


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="large-v3-turbo")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--compute-type", default="int8")
    parser.add_argument("--download-root", default=None)
    parser.add_argument("--threads", type=int, default=0)
    args = parser.parse_args()

    sys.stderr.write(
        f"[asr] model={args.model} device={args.device} compute={args.compute_type}\n"
    )
    sys.stderr.flush()

    started = time.time()
    try:
        from faster_whisper import WhisperModel

        kwargs = {
            "device": args.device,
            "compute_type": args.compute_type,
        }
        if args.threads > 0:
            kwargs["cpu_threads"] = args.threads
        if args.download_root:
            kwargs["download_root"] = args.download_root

        model = WhisperModel(args.model, **kwargs)
    except Exception as error:  # noqa: BLE001 - 启动失败要如实报给宿主
        emit({"event": "error", "error": f"{type(error).__name__}: {error}"})
        return 1

    emit({"event": "ready", "load_ms": round((time.time() - started) * 1000)})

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
            segments, info = model.transcribe(
                request["wav"],
                language=request.get("language") or "zh",
                vad_filter=bool(request.get("vad", True)),
                beam_size=int(request.get("beam_size") or 5),
                initial_prompt=request.get("prompt") or None,
            )
            collected = []
            for segment in segments:
                collected.append(
                    {
                        "start": round(segment.start, 2),
                        "end": round(segment.end, 2),
                        "text": segment.text.strip(),
                    }
                )
            emit(
                {
                    "id": request_id,
                    "ok": True,
                    "text": "".join(part["text"] for part in collected).strip(),
                    "segments": collected,
                    "duration": round(getattr(info, "duration", 0.0) or 0.0, 2),
                    "elapsed": round(time.time() - begin, 2),
                }
            )
        except Exception as error:  # noqa: BLE001 - 单条失败不影响后续
            emit({"id": request_id, "ok": False, "error": f"{type(error).__name__}: {error}"})

    return 0


if __name__ == "__main__":
    sys.exit(main())
