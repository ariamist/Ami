#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
build_dir="${AMI_BUILD_DIR:-build}"
if [[ ! -x "$build_dir/ami" ]]; then
  cmake -S . -B "$build_dir" -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF
  cmake --build "$build_dir" --target ami -j 4
fi

# Keep the demo independent from production credentials and history.
umask 077
dir="$build_dir/demo"
mkdir -p "$dir"
for file in client.token viewer.token; do
  if [[ ! -s "$dir/$file" ]]; then
    openssl rand -hex 32 > "$dir/$file"
  fi
done
unset AMI_MODEL_BASE_URL AMI_MODEL AMI_MODEL_API_KEY AMI_WEB_ORIGIN AMI_PUBLIC_URL
export AMI_TOKEN="$(<"$dir/client.token")"
export AMI_VIEW_TOKEN="$(<"$dir/viewer.token")"
export AMI_DB="$dir/tasks.sqlite"
echo "Ariamist 令牌文件  $dir/client.token"
echo "网页只读令牌文件  $dir/viewer.token"
exec "$build_dir/ami" --demo
