# syntax=docker/dockerfile:1
FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS wheels
WORKDIR /app
COPY requirements.txt .
RUN pip install --target=/opt/packages --disable-pip-version-check --no-cache-dir --only-binary=:all: --require-hashes -r requirements.txt

# The vendor publishes CPython security backports for this glibc-based runtime.
FROM registry.access.redhat.com/hi/python:3.13@sha256:2443ef81f776c9753c748f618fa4085fa2a4ae06b39500631057782e49a4bddb AS installed

FROM registry.access.redhat.com/hi/python:3.13-builder@sha256:170c28cf4acec3e37a75bc587d8046de2fc39191f2313c087b11e9e16dce0211 AS runtime
USER 0
COPY --from=installed / /runtime/
# All wheels are installed during the build. Remove the optional pip installer and its RPM record.
RUN --network=none rpm --root /runtime --erase --noscripts --notriggers python-pip-wheel

FROM scratch
COPY --from=runtime /runtime /
WORKDIR /app
ENV PYTHONPATH=/opt/packages PYTHONDONTWRITEBYTECODE=1 HF_HUB_OFFLINE=1 TOKENIZERS_PARALLELISM=false OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
COPY --from=wheels /opt/packages /opt/packages

# Fetch pinned public weights at build time. Runtime has no model downloads or outbound network.
ADD --chmod=0444 --checksum=sha256:6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4 https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/ea104dacec62c0de699686887e3f920caeb4f3e3/onnx/model_quantized.onnx /app/model.onnx
ADD --chmod=0444 --checksum=sha256:d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66 https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/ea104dacec62c0de699686887e3f920caeb4f3e3/tokenizer.json /app/tokenizer.json
COPY server.py MODEL-NOTICE .
USER 65534:65534
EXPOSE 8080
ENTRYPOINT ["/usr/bin/python3.13"]
CMD ["/app/server.py"]
