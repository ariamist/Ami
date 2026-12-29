#!/usr/bin/env bash
# Run on an ephemeral GitHub-hosted Linux runner, with no host bind mounts.
set -euo pipefail
image=${1:?Missing distro image}
docker build --pull --build-arg BASE="$image" -t ami-ci-system - <<'DOCKER'
ARG BASE
FROM ${BASE}
ENV container=docker
RUN if command -v apt-get >/dev/null; then \
      apt-get -o Acquire::Retries=3 update && DEBIAN_FRONTEND=noninteractive apt-get install -y systemd-sysv dbus jq tar gzip diffutils ca-certificates; \
    else \
      dnf install -y systemd dbus jq tar gzip diffutils; \
    fi
# Avoid overlay-on-overlay during nested Podman tests. Production uses host defaults.
RUN mkdir -p /etc/containers && printf '[storage]\ndriver="vfs"\nrunroot="/run/containers/storage"\ngraphroot="/var/lib/containers/storage"\n' >/etc/containers/storage.conf
CMD ["/sbin/init"]
DOCKER
machine=$(docker run -d --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp ami-ci-system)
cleanup() {
  if [[ $? != 0 ]]; then docker logs --tail 100 "$machine" || true; fi
  docker rm -f "$machine" >/dev/null
}
trap cleanup EXIT
for _ in {1..60}; do
  if docker exec "$machine" systemctl show --property=Version --value 2>/dev/null; then break; fi
  sleep 1
done
docker exec "$machine" systemctl show --property=Version --value
docker exec "$machine" cat /etc/os-release
docker cp tests/install.sh "$machine:/tmp/test.sh"
docker cp dist/ami-linux-x86_64.tar.gz "$machine:/tmp/bundle.tar.gz"
docker exec "$machine" bash -ec '
  if command -v podman; then echo "Expected a clean test system" >&2; exit 1; fi
  cd /tmp
  tar -xzf bundle.tar.gz
  cd ami-linux-x86_64
  bash /tmp/test.sh
'
