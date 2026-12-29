#!/usr/bin/env bash
# Run this on Ubuntu 24.04 x86_64 after configuring -DAMI_VERSION with the tag minus v.
set -euo pipefail
cd "$(dirname "$0")/../.."
tag=${1:?Usage: package.sh TAG [BUILD_DIRECTORY]}
version=${tag#v}
[[ $version =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,126}$ ]] || { echo 'Unsupported tag' >&2; exit 1; }
build=$(realpath "${2:-build}")
export AGENTKIT_SRC=${AGENTKIT_SRC:-$build/_deps/agentkit-src}
export JSON_SRC=${JSON_SRC:-$build/_deps/nlohmann_json-src}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
name=ami-linux-x86_64
bundle="$work/$name"
image="localhost/ami-agent:$version"
mkdir -p "$bundle" dist

deploy/linux/stage.sh "$build/ami" "$work/runtime"
podman build --network=none -t "$image" -f deploy/linux/Containerfile "$work/runtime"
podman run --pull=never --network=none --rm "$image" --help
podman save --format docker-archive -o "$bundle/ami.tar" "$image"
sed "s/@VERSION@/$version/g" deploy/linux/ami-podman.service > "$bundle/ami-podman.service"
cp deploy/linux/{install.sh,dependencies.sh,README.md} deploy/Caddyfile LICENSE "$bundle/"
printf '%s\n' "$version" > "$bundle/VERSION"
(cd "$bundle" && sha256sum ami.tar ami-podman.service install.sh dependencies.sh Caddyfile README.md LICENSE VERSION > SHA256SUMS)

tar -C "$work" -czf "dist/$name.tar.gz" "$name"
digest=$(sha256sum "dist/$name.tar.gz" | cut -d' ' -f1)
sed -e '/^# @DEPENDENCIES@$/r deploy/linux/dependencies.sh' -e '/^# @DEPENDENCIES@$/d' \
    -e "s/@TAG@/$tag/g" -e "s/@SHA256@/$digest/g" deploy/linux/bootstrap.sh.in > dist/install.sh
chmod +x dist/install.sh
(cd dist && sha256sum "$name.tar.gz" install.sh > SHA256SUMS)
