# Included verbatim in the online installer and sourced by the offline installer.
ami_require() (
  set -euo pipefail
  local package
  local -a missing=()
  for package in "$@"; do
    command -v "$package" >/dev/null || missing+=("$package")
  done
  (( ${#missing[@]} )) || return 0

  # Package managers must not inherit the private file mode used for Ami credentials.
  umask 022
  . /etc/os-release
  case " ${ID:-} ${ID_LIKE:-} " in
    *" ubuntu "*|*" debian "*)
      export DEBIAN_FRONTEND=noninteractive
      apt-get -o Acquire::Retries=3 update
      apt-get -o Acquire::Retries=3 install -y "${missing[@]}"
      ;;
    *" fedora "*|*" rocky "*|*" rhel "*|*" centos "*)
      # curl-minimal on Fedora/Rocky already provides curl.
      dnf install -y "${missing[@]}"
      ;;
    *)
      echo "请先手动安装依赖：${missing[*]}" >&2
      return 1
      ;;
  esac
)
