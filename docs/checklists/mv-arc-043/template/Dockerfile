# MV-ARC-043: a small image with git and nothing else the extension could lean on.
FROM debian:stable-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git \
 && rm -rf /var/lib/apt/lists/*
# The workspace is mounted from the host, owned by the host's user; git, running as root here,
# refuses such a repository ("detected dubious ownership") unless it is marked safe.
RUN git config --system --add safe.directory '*'
