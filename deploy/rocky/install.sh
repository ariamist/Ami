#!/usr/bin/env bash
# Offline installer, also invoked by the release's one-command installer.
set -euo pipefail
cd "$(dirname "$0")"
[[ $(uname -m) == x86_64 ]] || { echo '需要 x86_64 服务器。' >&2; exit 1; }
(( EUID == 0 )) || { echo '请使用 sudo bash install.sh。' >&2; exit 1; }
sha256sum -c SHA256SUMS
version=$(<VERSION)
unit=ami-podman.service
config=/etc/ami/rocky.env
if ! command -v podman >/dev/null || ! command -v openssl >/dev/null || ! command -v curl >/dev/null; then
  dnf install -y podman openssl
  command -v curl >/dev/null || dnf install -y curl
fi
podman load -i ami.tar
podman run --pull=never --rm --network=none "localhost/ami-agent:$version" --help >/dev/null

umask 077
mkdir -p /etc/ami
tmp=$(mktemp -d /etc/ami/.install.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
if [[ ! -e $config ]]; then
  url=${AMI_MODEL_BASE_URL:-}
  model=${AMI_MODEL:-}
  key=${AMI_MODEL_API_KEY:-}
  if [[ -z $url || -z $model ]]; then
    if ! exec 3<>/dev/tty; then
      echo '无终端时请提供 AMI_MODEL_BASE_URL、AMI_MODEL 和可选的 AMI_MODEL_API_KEY。' >&2
      exit 1
    fi
    if [[ -z $url ]]; then
      read -r -p '模型 API 根地址 [https://api.openai.com/v1]：' url <&3
      url=${url:-https://api.openai.com/v1}
    fi
    if [[ -z $model ]]; then read -r -p '模型名称：' model <&3; fi
    if [[ -z $key ]]; then
      read -r -s -p '模型 API 密钥（本地免鉴权可留空）：' key <&3
      echo >&2
    fi
    exec 3>&-
  fi
  [[ -n $model && $url =~ ^https?://[^[:space:]]+$ ]] || { echo '模型地址或名称有误。' >&2; exit 1; }
  for value in "$url" "$model" "$key"; do
    [[ $value != *$'\n'* && $value != *$'\r'* ]] || { echo '配置项不能含有换行符。' >&2; exit 1; }
  done
  client=$(openssl rand -hex 32)
  viewer=$(openssl rand -hex 32)
  cat > "$tmp/config" <<ENV
AMI_TOKEN=$client
AMI_VIEW_TOKEN=$viewer
AMI_PORT=8765
AMI_PUBLIC_URL=http://127.0.0.1:8765
AMI_MODEL_BASE_URL=$url
AMI_MODEL=$model
AMI_MODEL_API_KEY=$key
ENV
  mv "$tmp/config" "$config"
else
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
echo "查看连接令牌：sudo grep -E '^AMI_(VIEW_)?TOKEN=' $config"
echo "修改模型配置：sudo vi $config，然后 sudo systemctl restart $unit"
