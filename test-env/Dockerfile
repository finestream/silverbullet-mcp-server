# The tools of the test environment (test-env/compose.yaml): the init that
# bootstraps SilverBullet and writes the MCP server's configuration, and the
# acceptance test. Built from this working copy, so the seed, the libraries
# and the scripts reach a Docker daemon on another machine without a bind mount.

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

ENV LIBRARIES_DIR=/opt/libraries/releases
