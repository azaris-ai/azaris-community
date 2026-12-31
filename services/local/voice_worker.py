# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Azaris LLC. The Commons Clause does not apply to this file, which
# loads a library linked with eSpeak NG (GPL).
"""Speech for Azaris, on this computer: hears one clip or says one sentence.

Azaris starts one of these for hearing and one for speaking, as a Unix user of
its own with no keys in its environment. It reads a line of JSON and then that
many bytes of sound, answers the same way, and ends when its input does.
"""
import json
import os
import sys


def main():
    kind, folder, threads = sys.argv[1], sys.argv[2], int(sys.argv[3])
    try:  # when memory runs out, this goes before an agent does
        with open("/proc/self/oom_score_adj", "w") as f:
            f.write("800")
    except OSError:
        pass
    # The libraries print to standard output now and then.
    out = os.fdopen(os.dup(1), "wb")
    os.dup2(2, 1)
    import numpy as np
    import sherpa_onnx as sherpa

    def answer(head, body=b""):
        out.write(json.dumps({**head, "bytes": len(body)}).encode() + b"\n" + body)
        out.flush()

    def path(name):
        return os.path.join(folder, name)

    def hearing():
        model = sherpa.OfflineRecognizer.from_transducer(
            path("encoder.int8.onnx"), path("decoder.int8.onnx"), path("joiner.int8.onnx"), path("tokens.txt"),
            num_threads=threads, model_type="nemo_transducer", decoding_method="modified_beam_search",
            max_active_paths=4, modeling_unit="bpe", bpe_vocab=path("bpe.vocab"), hotwords_score=1.5)

        def decode(ask, body):
            """A recording somebody sent, as the samples hear() takes."""
            import io
            import av
            most, parts, size = ask["decode"] * 16000, [], 0
            to = av.AudioResampler(format="s16", layout="mono", rate=16000)
            # Only plain recordings: a playlist could name other files to open.
            with av.open(io.BytesIO(body), options={"format_whitelist": "ogg,mov,mp4,m4a,matroska,webm,mp3,wav,aac,amr,flac"}) as source:
                for frame in source.decode(audio=0):
                    for piece in to.resample(frame):
                        parts.append(piece.to_ndarray().astype("<i2").tobytes())
                        size += piece.samples
                    if size > most:
                        break
                else:
                    parts += [piece.to_ndarray().astype("<i2").tobytes() for piece in to.resample(None)]
            return {"rate": 16000, "cut": size > most}, b"".join(parts)[:2 * most]

        def hear(ask, body):
            if "decode" in ask:
                return decode(ask, body)
            sound = np.frombuffer(body, dtype="<i2").astype(np.float32) / 32768
            rate = ask["rate"]
            # A single word needs some quiet around it to be heard.
            quiet = np.zeros(max(rate // 5, (rate - len(sound)) // 2), dtype=np.float32)
            words = ask.get("words")  # names to prefer over what sounds like them
            stream = model.create_stream(hotwords=words) if words else model.create_stream()
            stream.accept_waveform(rate, np.concatenate([quiet, sound, quiet]))
            model.decode_stream(stream)
            return {"text": stream.result.text.strip()}, b""

        hear({"rate": 16000}, bytes(16000))
        return hear

    def speaking():
        loaded = {}

        def voice(ask):
            key = (ask["lang"], ask["lexicon"])
            if loaded.get("key") != key:
                loaded.clear()  # one language at a time: each takes 400 MB
                loaded["model"] = sherpa.OfflineTts(sherpa.OfflineTtsConfig(
                    max_num_sentences=1,
                    model=sherpa.OfflineTtsModelConfig(num_threads=threads, kokoro=sherpa.OfflineTtsKokoroModelConfig(
                        model=path("model.onnx"), voices=path("voices.bin"), tokens=path("tokens.txt"),
                        data_dir=path("espeak-ng-data"), lang=ask["lang"],
                        lexicon=path(ask["lexicon"]) if ask["lexicon"] else ""))))
                loaded["key"] = key
            return loaded["model"]

        def speak(ask, _):
            model = voice(ask)
            if not ask["text"]:
                return {"rate": model.sample_rate}, b""
            sound = model.generate(ask["text"], sid=ask["speaker"], speed=1.0)
            samples = np.clip(np.array(sound.samples, dtype=np.float32), -1, 1)
            return {"rate": sound.sample_rate}, (samples * 32767).astype("<i2").tobytes()

        return speak

    work = hearing() if kind == "hear" else speaking()
    answer({"ready": True})
    source = sys.stdin.buffer
    while line := source.readline():
        ask = json.loads(line)
        body = source.read(ask["bytes"])
        if len(body) != ask["bytes"]:
            return
        try:
            head, sound = work(ask, body)
        except Exception as e:  # the next clip may be fine
            print(type(e).__name__, file=sys.stderr)
            head, sound = {"failed": True}, b""
        answer(head, sound)


main()
