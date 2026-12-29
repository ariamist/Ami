#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ $(uname -m) != x86_64 ]]; then echo "This image requires an x86_64 server." >&2; exit 1; fi
if [[ $EUID != 0 ]]; then echo "Run sudo bash install.sh" >&2; exit 1; fi
for tool in podman openssl systemctl; do
  command -v "$tool" >/dev/null || { echo "Missing $tool. Run sudo dnf install -y podman openssl" >&2; exit 1; }
done
sha256sum -c SHA256SUMS
podman load -i ami.tar
podman run --pull=never --rm --network=none localhost/ami-agent:0.1.0 --help
umask 077
mkdir -p /etc/ami
config=/etc/ami/rocky.env
if [[ ! -e $config ]]; then
  client=$(openssl rand -hex 32)
  viewer=$(openssl rand -hex 32)
  tmp=$(mktemp /etc/ami/.rocky.XXXXXX)
  trap 'rm -f "$tmp"' EXIT
  cat > "$tmp" <<ENV
AMI_TOKEN=$client
AMI_VIEW_TOKEN=$viewer
AMI_PORT=8765
AMI_PUBLIC_URL=http://127.0.0.1:8765
AMI_MODEL_BASE_URL=
AMI_MODEL=
AMI_MODEL_API_KEY=
ENV
  mv "$tmp" "$config"
fi
install -m 0644 ami-podman.service /etc/systemd/system/ami-podman.service
if command -v restorecon >/dev/null; then restorecon "$config" /etc/systemd/system/ami-podman.service; fi
systemctl daemon-reload
echo 'Edit /etc/ami/rocky.env, then run systemctl enable --now ami-podman.'
echo 'If upgrading an active service, use systemctl restart ami-podman.'
