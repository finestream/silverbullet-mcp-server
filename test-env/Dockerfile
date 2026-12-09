# The tools of the test environment (test-env/compose.yaml): the init that
# bootstraps SilverBullet and writes the MCP server's configuration, and the
# acceptance test. Published with each release as
# ghcr.io/finestream/silverbullet-mcp-server-test-tools:<version> (ci.yml), or
# built from a working copy, so the seed, the libraries and the scripts reach a
# Docker daemon on another machine without a bind mount.

FROM node:24-alpine

# The libraries Personal runs, from the public repository at one commit (their releases/ folder).
ARG LIBRARIES_REF
RUN test -n "$LIBRARIES_REF" \
 && mkdir -p /opt/libraries \
 && wget -qO- "https://codeload.github.com/finestream/silverbullet-libraries/tar.gz/${LIBRARIES_REF}" \
  | tar -xz -C /opt/libraries --strip-components=1 \
 && test -d /opt/libraries/releases

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional && npm cache clean --force

COPY src ./src
COPY scripts ./scripts
COPY library ./library
COPY config/allowlist ./config/allowlist
COPY test/lib ./test/lib
COPY test-env ./test-env
# test-env/Dockerfile.dockerignore is read by BuildKit only; the classic builder applies the root .dockerignore,
# which leaves out test/ and *.md. Stop here rather than build an image without the seed and the library pages.
RUN test -f library/IndexEscape.md && test -f test-env/seed/personal/index.md && test -f test/lib/sb.ts \
 || { echo "test-env needs BuildKit (DOCKER_BUILDKIT=1, the default since Docker 23)"; exit 1; }

ENV LIBRARIES_DIR=/opt/libraries/releases
