"""Bounded OpenAI-compatible chat transport to a literal loopback socket."""

import http.client
import json

from .database import encode

LOCAL_HOSTS = {"127.0.0.1", "::1"}
MAX_REPLY_BYTES = 64 * 1024


def chat_text(endpoint, payload):
    if (
        endpoint[0] not in LOCAL_HOSTS
        or type(endpoint[1]) is not int
        or not 1 <= endpoint[1] <= 65535
    ):
        raise ValueError(
            "The model endpoint must use a literal loopback address and valid port."
        )
    # HTTPConnection does not follow redirects or use environment proxy settings.
    connection = http.client.HTTPConnection(*endpoint, timeout=30)
    try:
        connection.request(
            "POST",
            "/v1/chat/completions",
            body=encode(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError(f"Local chat endpoint returned HTTP {response.status}.")
        body = response.read(MAX_REPLY_BYTES + 1)
    except http.client.HTTPException as error:
        raise RuntimeError("The local model returned an invalid HTTP reply.") from error
    finally:
        connection.close()
    if len(body) > MAX_REPLY_BYTES:
        raise RuntimeError("Local chat response exceeds the size limit.")
    try:
        text = json.loads(body)["choices"][0]["message"]["content"]
    except (ValueError, TypeError, KeyError, IndexError) as error:
        raise RuntimeError("Local chat endpoint did not return a message.") from error
    if not isinstance(text, str) or len(text) > 4096:
        raise RuntimeError("Local chat endpoint returned an invalid message.")
    return text
