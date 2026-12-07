"""Private CPU embedding service. Runtime egress is disabled by the container binding."""

import asyncio
import json

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer
import uvicorn

MAX_INPUTS = 9
MAX_REQUEST_BYTES = 32_000  # Allows JSON escaping within the worker's passage budget.
TOKENIZER = Tokenizer.from_file("tokenizer.json")
TOKENIZER.enable_truncation(max_length=512)
ort.disable_telemetry_events()
options = ort.SessionOptions()
options.intra_op_num_threads = 1
options.inter_op_num_threads = 1
options.log_severity_level = 4
SESSION = ort.InferenceSession("model.onnx", sess_options=options, providers=["CPUExecutionProvider"])


def embed(inputs):
    vectors = []
    # Independent forwards keep dynamic quantization consistent between a cold
    # cache and a later query-only request, while bounding working memory.
    for text in inputs:
        item = TOKENIZER.encode(text)
        feed = {
            "input_ids": np.array([item.ids], dtype=np.int64),
            "attention_mask": np.array([item.attention_mask], dtype=np.int64),
            "token_type_ids": np.array([item.type_ids], dtype=np.int64),
        }
        hidden = SESSION.run(None, feed)[0]
        cls = hidden[:, 0, :]
        normalized = cls / np.linalg.norm(cls, axis=1, keepdims=True)
        vectors.extend(normalized.tolist())
    return vectors


inference_lock = asyncio.Lock()


async def app(scope, receive, send):
    async def respond(status, value=None):
        body = json.dumps(value or {}, separators=(",", ":")).encode()
        await send({"type": "http.response.start", "status": status,
                    "headers": [(b"content-type", b"application/json"), (b"cache-control", b"no-store")]})
        await send({"type": "http.response.body", "body": body})

    if scope["path"] == "/health" and scope["method"] == "GET":
        return await respond(200)
    if scope["path"] != "/embed" or scope["method"] != "POST":
        return await respond(404)
    body = bytearray()
    while True:
        event = await receive()
        if event["type"] == "http.disconnect":
            return
        body.extend(event.get("body", b""))
        if len(body) > MAX_REQUEST_BYTES:
            return await respond(413)
        if not event.get("more_body", False):
            break
    try:
        texts = json.loads(body)["text"]
        if (not isinstance(texts, list) or not 1 <= len(texts) <= MAX_INPUTS
                or not all(isinstance(t, str) and 0 < len(t.encode()) <= 1050 for t in texts)):
            return await respond(400)
    except (ValueError, TypeError, KeyError, UnicodeError):
        return await respond(400)
    if inference_lock.locked():
        return await respond(503)
    async with inference_lock:
        try:
            vectors = await asyncio.to_thread(embed, texts)
        except Exception:
            return await respond(503)
    await respond(200, {"data": vectors})


if __name__ == "__main__":
    # Text, paths and vectors must never appear in access or exception logs.
    uvicorn.run(app, host="0.0.0.0", port=8080, lifespan="off", ws="none",
                access_log=False, log_level="critical", limit_concurrency=8)
