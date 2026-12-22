#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || {
  printf 'error: Linux x86_64 required\n' >&2
  exit 1
}

VERSION="$(node -p "require('./package.json').version")"
[[ -n "$VERSION" ]] || {
  printf 'error: could not read version from package.json\n' >&2
  exit 1
}

NODE_VERSION="v24.24.0"
NODE_DIST="node-${NODE_VERSION}-linux-x64"
NODE_URL="https://nodejs.org/dist/${NODE_VERSION}/${NODE_DIST}.tar.xz"
NODE_SHA256="e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17"
ARCHIVE="synapse-${VERSION}-linux-x64.tar.gz"

pnpm build
# Rust panic locations can embed the developer's registry and checkout paths.
# Use the encoded form to preserve spaces in directory names.
separator=$'\x1f'
flags="${CARGO_ENCODED_RUSTFLAGS:-}"
if [[ -z "$flags" && -n "${RUSTFLAGS:-}" ]]; then
  read -ra prior_flags <<< "$RUSTFLAGS"
  flags="$(IFS="$separator"; printf '%s' "${prior_flags[*]}")"
fi
for mapping in "$HOME=/build/home" "$ROOT=/build/synapse"; do
  flags+="${flags:+$separator}--remap-path-prefix=$mapping"
done
export CARGO_ENCODED_RUSTFLAGS="$flags"
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" pnpm desktop

[[ -f apps/desktop/target/release/synapse ]] || {
  printf 'error: missing apps/desktop/target/release/synapse\n' >&2
  exit 1
}
path_leaked() {
  local prefix=$1 target=$2 rc=0
  [[ -n "$prefix" && "$prefix" == /* && "$prefix" != "/" ]] || return 1
  if [[ -d "$target" ]]; then
    LC_ALL=C grep -a -rFq -- "${prefix}/" "$target" || rc=$?
  else
    LC_ALL=C grep -aFq -- "${prefix}/" "$target" || rc=$?
  fi
  ((rc == 0)) && return 0
  ((rc == 1)) && return 1
  printf 'error: path leak scan failed\n' >&2
  exit 1
}
if path_leaked "$HOME" apps/desktop/target/release/synapse || path_leaked "$ROOT" apps/desktop/target/release/synapse; then
  printf 'error: build path remained in the native executable\n' >&2
  exit 1
fi
[[ -f dist/server.mjs ]] || {
  printf 'error: missing dist/server.mjs\n' >&2
  exit 1
}
[[ -d dist/web ]] || {
  printf 'error: missing dist/web\n' >&2
  exit 1
}
[[ -f apps/desktop/icons/icon.png ]] || {
  printf 'error: missing apps/desktop/icons/icon.png\n' >&2
  exit 1
}

WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/synapse-pack.XXXXXX")"
trap 'rm -rf "$WORKDIR"' EXIT

NODE_TAR="${WORKDIR}/${NODE_DIST}.tar.xz"
curl -fsSL -o "$NODE_TAR" "$NODE_URL"
printf '%s  %s\n' "$NODE_SHA256" "$NODE_TAR" | sha256sum -c -
tar -xJf "$NODE_TAR" -C "$WORKDIR"

STAGE="${WORKDIR}/stage"
mkdir -p "${STAGE}/Synapse/runtime/web"
cp apps/desktop/target/release/synapse "${STAGE}/Synapse/synapse"
cp "${WORKDIR}/${NODE_DIST}/bin/node" "${STAGE}/Synapse/runtime/node"
cp dist/server.mjs "${STAGE}/Synapse/runtime/server.mjs"
cp -a dist/web/. "${STAGE}/Synapse/runtime/web/"
cp "${WORKDIR}/${NODE_DIST}/LICENSE" "${STAGE}/Synapse/runtime/LICENSE.node"
cp apps/desktop/icons/icon.png "${STAGE}/Synapse/icon.png"
[[ -f README.md ]] && cp README.md "${STAGE}/Synapse/README.md"
{
  echo '# Synapse third-party notices'
  echo
  echo 'The bundled Node runtime has its own license in runtime/LICENSE.node.'
  echo
  node scripts/notices.mjs
  node scripts/native-notices.mjs
} > "${STAGE}/Synapse/THIRD_PARTY_NOTICES.md"
printf 'dev.kapekoodaa.synapse\n' > "${STAGE}/Synapse/.synapse-install"

chmod +x "${STAGE}/Synapse/synapse" "${STAGE}/Synapse/runtime/node"

cat > "${STAGE}/Synapse/install.sh" << 'INSTALL'
#!/usr/bin/env bash
set -euo pipefail

die() { printf '%s\n' "$*" >&2; exit 1; }

is_synapse_dir() {
  [[ ! -L "$1" && -f "$1/synapse" && -d "$1/runtime" && -f "$1/.synapse-install" ]] &&
    grep -qxF 'dev.kapekoodaa.synapse' "$1/.synapse-install"
}

escape_desktop_exec() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//\`/\\\`}"
  s="${s//\$/\\\$}"
  s="${s//%/%%}"
  printf '"%s"' "$s"
}

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPT_PARENT="${HOME}/.local/opt"
OPT_DIR="${OPT_PARENT}/synapse"
PREV_DIR="${OPT_PARENT}/synapse.previous"
APP_DIR="${HOME}/.local/share/applications"
DESKTOP="${APP_DIR}/dev.kapekoodaa.synapse.desktop"
MARKER="X-Synapse-Id=dev.kapekoodaa.synapse"

[[ -f "${SRC}/synapse" ]] || die "synapse binary missing"
[[ -f "${SRC}/runtime/node" ]] || die "runtime/node missing"
[[ -f "${SRC}/icon.png" ]] || die "icon.png missing"

mkdir -p "$OPT_PARENT" "$APP_DIR"

exec 9< "$OPT_PARENT"
flock -n 9 || die "another installation is in progress"
[[ ! -L "$DESKTOP" && ! -L "$OPT_DIR" && ! -L "$PREV_DIR" ]] || die "refusing to overwrite a symbolic link"
if [[ -e "$DESKTOP" ]]; then
  grep -Fqx "$MARKER" "$DESKTOP" || die "refusing to overwrite unknown desktop file: $DESKTOP"
fi

write_desktop() {
  local bin
  bin="$(escape_desktop_exec "${OPT_DIR}/synapse")"
  cat > "$TEMP_DESKTOP" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=Synapse
Comment=Connect Markdown notes and coding sessions
Exec=${bin}
Icon=${OPT_DIR}/icon.png
Path=${OPT_DIR}
Terminal=false
Categories=Development;
StartupWMClass=synapse
StartupNotify=false
${MARKER}
EOF
  chmod 644 "$TEMP_DESKTOP"
  mv -T -- "$TEMP_DESKTOP" "$DESKTOP"
}

TEMP_DESKTOP="$(mktemp "$APP_DIR/.synapse-launcher.XXXXXX")"
STAGE_INSTALL=""
ROTATED=""
moved_old=0
moved_new=0
cleanup() {
  local result=$?
  set +e
  if ((result != 0)); then
    if ((moved_new)); then mv -T -- "$OPT_DIR" "$STAGE_INSTALL"; fi
    if ((moved_old)) && [[ ! -e "$OPT_DIR" ]]; then mv -T -- "$PREV_DIR" "$OPT_DIR"; fi
    if [[ -n "$ROTATED" && ! -e "$PREV_DIR" && -d "$ROTATED" ]]; then mv -T -- "$ROTATED" "$PREV_DIR"; fi
  fi
  rm -f -- "$TEMP_DESKTOP"
  if [[ -n "$STAGE_INSTALL" && -d "$STAGE_INSTALL" ]]; then rm -rf -- "$STAGE_INSTALL"; fi
  exit "$result"
}
trap cleanup EXIT

src_real="$(readlink -f "$SRC")"
if [[ -e "$OPT_DIR" && "$src_real" == "$(readlink -f "$OPT_DIR")" ]]; then
  chmod +x "${OPT_DIR}/synapse" "${OPT_DIR}/runtime/node"
  write_desktop
  printf 'Synapse already installed at %s\n' "$OPT_DIR"
  exit 0
fi

if [[ -e "$OPT_DIR" ]]; then
  is_synapse_dir "$OPT_DIR" || die "refusing to overwrite unknown path: $OPT_DIR"
fi
if [[ -e "$PREV_DIR" ]]; then
  is_synapse_dir "$PREV_DIR" || die "refusing to overwrite unknown path: $PREV_DIR"
fi

STAGE_INSTALL="$(mktemp -d "$OPT_PARENT/.synapse-install.XXXXXX")"
cp -a "${SRC}/." "$STAGE_INSTALL/"
chmod +x "${STAGE_INSTALL}/synapse" "${STAGE_INSTALL}/runtime/node"

if [[ -e "$PREV_DIR" ]]; then
  ROTATED="${PREV_DIR}.$(date +%Y%m%d%H%M%S)"
  [[ -e "$ROTATED" ]] && die "refusing to overwrite unknown path: $ROTATED"
  mv -T -- "$PREV_DIR" "$ROTATED"
fi
if [[ -e "$OPT_DIR" ]]; then
  mv -T -- "$OPT_DIR" "$PREV_DIR"
  moved_old=1
fi

mv -T -- "$STAGE_INSTALL" "$OPT_DIR"
moved_new=1
write_desktop
trap - EXIT

printf 'Installed Synapse to %s\n' "$OPT_DIR"
if [[ -d "$PREV_DIR" ]]; then
  printf 'Previous install preserved at %s\n' "$PREV_DIR"
fi
INSTALL
chmod +x "${STAGE}/Synapse/install.sh"

cat > "${STAGE}/Synapse/uninstall.sh" <<'REMOVE'
#!/usr/bin/env bash
set -eu
dest="$HOME/.local/opt/synapse"
launcher="$HOME/.local/share/applications/dev.kapekoodaa.synapse.desktop"
exec 9< "$HOME/.local/opt"
flock -n 9 || { echo 'Another installation is in progress.' >&2; exit 1; }
if [[ -L "$dest" || ! -f "$dest/.synapse-install" ]] || ! grep -Fxq 'dev.kapekoodaa.synapse' "$dest/.synapse-install"; then
  echo 'No managed Synapse installation found.' >&2
  exit 1
fi
if [[ -f "$launcher" ]] && grep -Fxq 'X-Synapse-Id=dev.kapekoodaa.synapse' "$launcher"; then
  rm -- "$launcher"
fi
rm -r -- "$dest"
echo 'Removed the app. Your profile, notes, backups and any previous installs were kept.'
REMOVE
chmod +x "${STAGE}/Synapse/uninstall.sh"

if path_leaked "$HOME" "${STAGE}/Synapse" || path_leaked "$ROOT" "${STAGE}/Synapse"; then
  printf 'error: build path remained in the package\n' >&2
  exit 1
fi

mkdir -p release
tar -C "$STAGE" -czf "release/${ARCHIVE}" Synapse
(
  cd release
  sha256sum "$ARCHIVE" > "${ARCHIVE}.sha256"
)
printf 'Wrote release/%s\n' "$ARCHIVE"
