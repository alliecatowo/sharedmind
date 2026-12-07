# syntax=docker/dockerfile:1
FROM node:24.23.0-alpine3.25@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS runtime
# Use the pinned image's installed packages. APK retains its inventory and
# removes the shell, package manager and their dependencies without a download.
RUN --network=none apk --no-network --no-scripts add ca-certificates-bundle && \
    apk --no-network --no-scripts del alpine-baselayout apk-tools busybox libatomic musl-utils

FROM scratch
COPY --from=runtime /etc /etc
COPY --from=runtime /lib /lib
COPY --from=runtime /usr/lib /usr/lib
COPY --from=runtime /usr/share/apk /usr/share/apk
COPY --from=runtime /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY src/delivery.ts src/server.ts ./
USER 1000:1000
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/node"]
CMD ["server.ts"]
