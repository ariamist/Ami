#!/usr/bin/env bash
# Offline installer, also invoked by the release's one-command installer.
set -euo pipefail
cd "$(dirname "$0")"
[[ $(uname -m) == x86_64 ]] || { echo '需要 x86_64 服务器。' >&2; exit 1; }
(( EUID == 0 )) || { echo '请使用 sudo bash install.sh。' >&2; exit 1; }
sha256sum -c SHA256SUMS
version=$(<VERSION)
unit=ami-podman.service
config=/etc/ami/podman.env
. ./dependencies.sh
ami_require podman openssl curl
read -r _ _ podman_version _ <<<"$(podman --version)"
major=${podman_version%%.*}
[[ $major =~ ^[0-9]+$ && $major -ge 4 ]] || { echo '需要 Podman 4 或更高版本。' >&2; exit 1; }
podman load -i ami.tar
podman run --pull=never --rm --network=none "localhost/ami-agent:$version" --help >/dev/null

umask 077
mkdir -p /etc/ami
tmp=$(mktemp -d /etc/ami/.install.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
# Keep the v0.1.0/v0.1.1 file in place, including for rollback to the old unit.
legacy=/etc/ami/rocky.env
if [[ -f $legacy && ! -e $config ]]; then ln -s rocky.env "$config"; fi
if [[ $config -ef $legacy ]]; then config=$legacy; fi
if [[ ! -e $config ]]; then
  client=$(openssl rand -hex 32)
  viewer=$(openssl rand -hex 32)
  cat > "$tmp/config" <<ENV
AMI_ADMIN_TOKEN=$(openssl rand -hex 32)
AMI_TOKEN=$client
AMI_VIEW_TOKEN=$viewer
AMI_PORT=8765
AMI_PUBLIC_URL=http://127.0.0.1:8765
ENV
  mv "$tmp/config" "$config"
else
  if ! grep -q '^AMI_ADMIN_TOKEN=.' "$config"; then
    sed '/^AMI_ADMIN_TOKEN=/d' "$config" > "$tmp/config"
    printf '\nAMI_ADMIN_TOKEN=%s\n' "$(openssl rand -hex 32)" >> "$tmp/config"
    mv "$tmp/config" "$config"
  fi
  echo "保留现有配置 $config 和数据卷 ami-agent-data。"
fi
port=$(sed -n 's/^AMI_PORT=//p' "$config" | tail -1)
port=${port:-8765}
[[ $port =~ ^[0-9]{1,5}$ ]] || { echo "请检查 $config 中的 AMI_PORT。" >&2; exit 1; }
target="/etc/systemd/system/$unit"
if [[ -f $target ]]; then cp -p "$target" "$tmp/previous"; fi
install -m 0644 "$unit" "$target"
if command -v restorecon >/dev/null; then restorecon "$config" "$target"; fi
systemctl daemon-reload
systemctl enable "$unit"
ready() {
  systemctl restart "$unit" || return 1
  for _ in {1..30}; do
    if systemctl is-active --quiet "$unit" &&
       curl -fs --noproxy '*' --max-time 2 "http://127.0.0.1:$port/.well-known/agent-card.json" |
         grep -Fq "\"version\":\"$version\""; then
      return 0
    fi
    sleep 1
  done
  return 1
}
if ! ready; then
  echo "启动检查失败，请执行 sudo journalctl -u $unit -n 60 --no-pager" >&2
  if [[ -f $tmp/previous ]]; then
    echo '正在恢复之前的服务配置。' >&2
    install -m 0644 "$tmp/previous" "$target"
    systemctl daemon-reload
    systemctl restart "$unit"
  else
    systemctl disable --now "$unit"
  fi
  exit 1
fi
echo "Ami $version 已启动并设置开机自启，本机端口 $port。"
echo "查看网页管理令牌：sudo grep '^AMI_ADMIN_TOKEN=' $config"
echo "在电脑上运行 ssh -N -L 127.0.0.1:$port:127.0.0.1:$port user@server（替换用户名和主机）。"
echo "浏览器打开 http://127.0.0.1:$port，输入管理令牌，在「模型供应商」中保存并启用模型。"
echo "查看 Ariamist 和网页只读令牌：sudo grep -E '^AMI_(VIEW_)?TOKEN=' $config"
