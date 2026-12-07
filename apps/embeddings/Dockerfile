# syntax=docker/dockerfile:1
FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS wheels
WORKDIR /app
COPY requirements.txt .
RUN pip install --target=/opt/packages --disable-pip-version-check --no-cache-dir --only-binary=:all: --require-hashes -r requirements.txt

# Mirror only the locked packages and the signed upstream index for this architecture.
ARG TARGETARCH
COPY runtime-apks.sha256 /tmp/runtime-apks.sha256
RUN python - <<'PY'
import hashlib
import os
from pathlib import Path
from urllib.request import urlopen

arch = {"amd64": "x86_64", "arm64": "aarch64"}[os.environ["TARGETARCH"]]
output = Path("/mirror") / arch
output.mkdir(parents=True)
feed = "https://apk.cgr.dev/chainguard/" + arch + "/"
with urlopen(feed + "APKINDEX.tar.gz", timeout=60) as response:
    (output / "APKINDEX.tar.gz").write_bytes(response.read())
for line in Path("/tmp/runtime-apks.sha256").read_text().splitlines():
    checksum, path = line.split()
    directory, filename = path.split("/")
    if directory == arch:
        with urlopen(feed + filename, timeout=60) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != checksum:
            raise ValueError(f"Checksum mismatch for {filename}")
        (output / filename).write_bytes(data)
PY

# APK verifies the upstream index signature and its package checksums offline.
# Only the installed rootfs and its package inventory enter the service image.
FROM cgr.dev/chainguard/wolfi-base@sha256:cc7d4006ee760d035bbfb8475cabbed324d2ee400bfce8972742a318608d31fd AS runtime
COPY --from=wheels /mirror /mirror
RUN mkdir /runtime && echo /mirror > /mirror.list && \
    apk --root /runtime --initdb --keys-dir /etc/apk/keys --repositories-file /mirror.list \
        --no-network --no-cache --no-scripts add python-3.13=3.13.18_git20261130-r0 libstdc++=16.2.0-r5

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
