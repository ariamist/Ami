#!/bin/bash
# Stage only the executable and runtime files from the Ubuntu 24.04 build environment.
set -euo pipefail
bin=$(realpath "$1")
dst="$2/root"
mkdir -p "$dst/data" "$dst/tmp" "$dst/etc"
install -Dm755 "$bin" "$dst/usr/bin/ami"
strip --strip-unneeded "$dst/usr/bin/ami"
tls=/usr/lib/x86_64-linux-gnu/gio/modules/libgiognutls.so
files=$(ldd "$bin" "$tls" | awk '/=> \// {print $3} /^\s*\/lib64\/ld/ {print $1}' | sort -u)
for lib in $files "$tls" /lib64/ld-linux-x86-64.so.2 /lib/x86_64-linux-gnu/libnss_{dns,files}.so.2 /etc/ssl/certs/ca-certificates.crt; do
  install -Dm644 "$lib" "$dst$lib"
done
chmod 755 "$dst/lib64/ld-linux-x86-64.so.2"
printf 'ami:x:65532:65532:Ami:/tmp:/sbin/nologin\n' > "$dst/etc/passwd"
printf 'ami:x:65532:\n' > "$dst/etc/group"
printf 'hosts: files dns\n' > "$dst/etc/nsswitch.conf"
install -Dm644 "$(dirname "$0")/../../LICENSE" "$dst/usr/share/doc/ami/Ami.LICENSE"
install -Dm644 "$HUXERUI_HOME/LICENSE" "$dst/usr/share/doc/ami/HuxerUI.LICENSE"
install -Dm644 "${AGENTKIT_SRC}/LICENSE" "$dst/usr/share/doc/ami/AgentKit.LICENSE"
install -Dm644 "${JSON_SRC}/LICENSE.MIT" "$dst/usr/share/doc/ami/json.LICENSE"
for doc in /usr/share/doc/*/copyright /usr/share/common-licenses/*; do
  if [[ -f "$doc" ]]; then install -Dm644 "$doc" "$dst$doc"; fi
done
