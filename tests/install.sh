#!/usr/bin/env bash
# Only for clean, disposable CI machines. Run as root in the extracted bundle.
set -euo pipefail
config=/etc/ami/podman.env
legacy=/etc/ami/rocky.env
[[ ! -e $config && ! -e $legacy && ! -e /etc/systemd/system/ami-podman.service ]]
trap 'journalctl -u ami-podman -n 60 --no-pager || true' ERR
export NO_PROXY=127.0.0.1
api=http://127.0.0.1:8765/api
bash install.sh </dev/null
[[ $(stat -c %a "$config") == 600 ]]
if grep -q '^AMI_MODEL' "$config"; then exit 1; fi
admin=$(sed -n 's/^AMI_ADMIN_TOKEN=//p' "$config")
test -n "$admin"
auth="Authorization: Bearer $admin"
curl -fsS -H "$auth" "$api/tasks" | jq -e '.configured == false and .canConfigure'
curl -fsS -H "$auth" -H 'Content-Type: application/json' "$api/providers" \
  -d '{"action":"save","baseUrl":"http://127.0.0.1:11434/v1","name":"local","model":"test"}' | jq -e '.active != ""'
cp -p "$config" /etc/ami/before.env
bash install.sh </dev/null
cmp /etc/ami/before.env "$config"
curl -fsS -H "$auth" "$api/tasks" | jq -e '.configured and .model == "test"'

# Recreate the pre-Web installer layout and verify both paths still work.
mv "$config" "$legacy"
sed -i '/^AMI_ADMIN_TOKEN=/d' "$legacy"
bash install.sh </dev/null
[[ $config -ef $legacy ]]
grep -q '^AMI_ADMIN_TOKEN=.' "$config"
diff <(grep -vE '^(AMI_ADMIN_TOKEN=|$)' /etc/ami/before.env) <(grep -vE '^(AMI_ADMIN_TOKEN=|$)' "$legacy")
client=$(sed -n 's/^AMI_TOKEN=//p' "$legacy")
curl -fsS -H "Authorization: Bearer $client" "$api/tasks" | jq -e '.configured and .model == "test" and (.canConfigure | not)'
systemctl is-enabled ami-podman
systemctl is-active ami-podman
systemctl disable --now ami-podman
