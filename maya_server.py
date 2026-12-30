# Maya 2 Native (Maya Research, Apache-2.0) on Apple Silicon through mlx-audio: a natural Hindi / Hinglish voice.
# server.js starts this once and keeps it running (the model takes a while to load). It reads one JSON request per
# line on stdin, {"id", "text", "voice", "norm"}, and answers one JSON line on stdout: {"id", "sr", "pcm"} with the
# audio as base64 float32 samples, or {"id", "error"}. The first line it prints is {"ready": true, "voices": [...]}.
# One speaker, one accent: every line is generated with the same language tag (MAYA_LANG, Hindi by default), like an
# Indian teacher who reads English and Hinglish alike. The model takes its accent from that tag, so a tag chosen line
# by line made English lines sound foreign next to Hinglish ones. Only numbers, dates and the like are spelled out
# in the line's own language ("norm": "en" says 100 as "one hundred", "hi" as "एक सौ").
import base64, json, os, sys

out = sys.stdout
sys.stdout = sys.stderr   # the library's own prints must not mix with the answers

import mlx.core as mx
import numpy as np
from mlx_audio.tts.utils import load
from mlx_audio.tts.models.maya2.normalization import normalise_text

LANG = os.environ.get("MAYA_LANG", "hi")

model = load(os.environ.get("MAYA_MODEL", "aruntemme/maya2-native-mlx-8bit"))
# The depth decoder runs the same 31 steps for every 80 ms of sound. Compiled once, instead of set up again each time, it
# takes about half as long and gives the same codes. (The random state goes in and out, so each frame still samples afresh.)
depth_generate, compiled = model.depth.generate, {}
def fast_depth(hidden, cb0, memory, temperature, top_k):
    key = (temperature, top_k)
    if key not in compiled:
        compiled[key] = mx.compile(lambda h, c, m: depth_generate(h, c, m, temperature, top_k), inputs=[mx.random.state], outputs=[mx.random.state])
    return compiled[key](hidden, cb0, memory)
model.depth.generate = fast_depth
next(model.generate("नमस्ते।", voice="Ahana", lang_code="hi"))   # warm up, so the first real line is not slow
out.write(json.dumps({"ready": True, "voices": list(model.voices)}) + "\n"); out.flush()

for line in sys.stdin:
    req = {}
    try:
        req = json.loads(line)
        text = normalise_text(req["text"], req["norm"])
        results = list(model.generate(text, voice=req["voice"], lang_code=LANG, normalize=False))
        sr = results[0].sample_rate if results else 24000
        audio = np.concatenate([np.asarray(r.audio, dtype=np.float32) for r in results]) if results else np.zeros(sr // 10, dtype=np.float32)
        out.write(json.dumps({"id": req.get("id"), "sr": sr, "pcm": base64.b64encode(audio.astype("<f4").tobytes()).decode()}) + "\n")
    except Exception as e:
        out.write(json.dumps({"id": req.get("id"), "error": str(e)[:300]}) + "\n")
    out.flush()
