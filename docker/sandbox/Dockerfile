# Official BreakMyApp image for Render Sandboxes and cloud coding agents.
# Meets Render Sandbox custom image requirements: linux/amd64 with /bin/sh, cat, mkdir, mount,
# pivot_root, umount, plus GNU stat, find, mv, rm, tar, git, and curl.
# Build with `--platform linux/amd64` (as in .github/workflows/sandbox-image.yml).
FROM node:22-bookworm

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV BREAKMYAPP_TELEMETRY=0

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    coreutils \
    curl \
    findutils \
    git \
    openssh-client \
    procps \
    tar \
    util-linux \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/breakmyapp

COPY package.json package-lock.json tsconfig.json ./
COPY bin ./bin
COPY src ./src

RUN npm ci --ignore-scripts --no-audit --no-fund \
  && npm run build \
  && npx playwright install --with-deps chromium firefox webkit \
  && npm prune --omit=dev --no-audit --no-fund \
  && chmod +x /opt/breakmyapp/bin/breakmyapp.js \
  && ln -sf /opt/breakmyapp/bin/breakmyapp.js /usr/local/bin/breakmyapp \
  && rm -rf /var/lib/apt/lists/* /root/.npm

RUN mkdir -p /workspace
WORKDIR /workspace
