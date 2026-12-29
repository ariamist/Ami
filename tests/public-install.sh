#!/usr/bin/env bash
# Run as root in a fresh environment. Test the same pipeline as the README.
set -euo pipefail
url=${1:?Missing release URL}
version=${2:?Missing expected version}
trap 'journalctl -u ami-podman -n 60 --no-pager || true' ERR
curl --proto '=https' --proto-redir '=https' -fsSL --retry 5 --retry-all-errors "$url/install.sh" | bash
systemctl is-enabled ami-podman
systemctl is-active ami-podman
curl -fsS http://127.0.0.1:8765/.well-known/agent-card.json | jq -e --arg v "$version" '.version == $v'
admin=$(sed -n 's/^AMI_ADMIN_TOKEN=//p' /etc/ami/podman.env)
curl -fsS -H "Authorization: Bearer $admin" http://127.0.0.1:8765/api/providers |
  jq -e '.active == "" and .providers == []'
systemctl disable --now ami-podman
