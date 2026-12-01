FROM node:22-alpine

RUN apk add --no-cache \
      bash \
      coreutils \
      findutils \
      gawk \
      grep \
      jq \
      python3 \
      ripgrep \
      sed \
    && addgroup -S sandbox \
    && adduser -S -G sandbox -h /home/sandbox sandbox \
    && mkdir -p /workspace /run/wec-bridge \
    && chown -R sandbox:sandbox /workspace /home/sandbox

COPY apps/api/src/agent/cli/intel-cli.mjs /usr/local/lib/wec-intel/intel-cli.mjs
RUN printf '#!/bin/sh\nexec node /usr/local/lib/wec-intel/intel-cli.mjs "$@"\n' > /usr/local/bin/intel \
    && chmod 0755 /usr/local/bin/intel /usr/local/lib/wec-intel/intel-cli.mjs

USER sandbox
WORKDIR /workspace
CMD ["sleep", "infinity"]
