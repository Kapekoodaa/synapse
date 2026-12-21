#!/usr/bin/env bash
set -euo pipefail
die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# -eq 1 ]] || die "usage: $0 <archive.tar.gz>"
ARCHIVE="$1"
[[ -f "$ARCHIVE" && -f "${ARCHIVE}.sha256" ]] || die "archive or companion .sha256 missing"
expected="$(cut -d ' ' -f 1 "${ARCHIVE}.sha256")"
actual="$(sha256sum -- "$ARCHIVE")"; actual="${actual%% *}"
[[ "$actual" == "$expected" ]] || die "sha256 mismatch"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/synapse pkg test.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
export HOME="${TMP}/home dir"
[[ "$HOME" == "$TMP/"* ]] || die "temp HOME required"
export XDG_DATA_HOME="${HOME}/.local/share" XDG_CONFIG_HOME="${HOME}/.config"
export XDG_CACHE_HOME="${HOME}/.cache" XDG_RUNTIME_DIR="${TMP}/run dir"
export SYNAPSE_HOME="${XDG_DATA_HOME}/synapse"
mkdir -p "$HOME" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR" \
  "${TMP}/unpack dir" "${TMP}/unrelated work" "${TMP}/vault dir"
chmod 700 "$XDG_RUNTIME_DIR"
tar -xzf "$ARCHIVE" -C "${TMP}/unpack dir"
SRC="${TMP}/unpack dir/Synapse"
[[ -f "${SRC}/install.sh" && -x "${SRC}/runtime/node" && -f "${SRC}/runtime/server.mjs" && -d "${SRC}/runtime/web" ]] || die "incomplete package"
OPT="${HOME}/.local/opt/synapse"
PREV="${HOME}/.local/opt/synapse.previous"
DESKTOP="${HOME}/.local/share/applications/dev.kapekoodaa.synapse.desktop"
mkdir -p "$OPT"
printf 'foreign\n' > "${OPT}/keep-me"
if "${SRC}/install.sh" >/dev/null 2>&1; then die "foreign destination was overwritten"; fi
[[ -f "${OPT}/keep-me" ]] || die "foreign destination changed"
rm -rf "$OPT"
ln -s "$TMP/unused" "$DESKTOP"
if "$SRC/install.sh" >/dev/null 2>&1; then die "linked launcher was accepted"; fi
[[ -L "$DESKTOP" && ! -e "$TMP/unused" ]] || die "linked launcher was modified"
rm -- "$DESKTOP"
"${SRC}/install.sh" >/dev/null
[[ -x "${OPT}/synapse" && -x "${OPT}/runtime/node" && -f "$DESKTOP" ]] || die "install failed"
grep -Fqx 'X-Synapse-Id=dev.kapekoodaa.synapse' "$DESKTOP" || die "desktop marker missing"
if command -v desktop-file-validate >/dev/null 2>&1; then desktop-file-validate "$DESKTOP"; fi
printf 'preserved\n' > "$OPT/reinstall-marker"
# Force a failure at the last move and check that the old app and launcher survive.
mkdir "$TMP/shim"
export REAL_MV="$(command -v mv)"
cat > "$TMP/shim/mv" <<'SHIM'
#!/usr/bin/env bash
case "$*" in *".synapse-launcher."*) exit 42 ;; esac
exec "$REAL_MV" "$@"
SHIM
chmod +x "$TMP/shim/mv"
if PATH="$TMP/shim:$PATH" "$SRC/install.sh" >/dev/null 2>&1; then die "expected failed launcher update"; fi
[[ -f "$OPT/reinstall-marker" && -x "$OPT/runtime/node" && -f "$DESKTOP" && ! -e "$PREV" ]] || die "rollback failed"
"${SRC}/install.sh" >/dev/null
[[ -f "${PREV}/reinstall-marker" && -x "${OPT}/runtime/node" ]] || die "reinstall did not preserve old install"
[[ ! -e "${OPT}/node_modules" && ! -e "${OPT}/runtime/node_modules" && ! -e "${TMP}/unrelated work/node_modules" ]] || die "node_modules present"
cd "${TMP}/unrelated work"
SYNAPSE_NODE="${OPT}/runtime/node" SYNAPSE_SERVER="${OPT}/runtime/server.mjs" SYNAPSE_VAULT="${TMP}/vault dir" \
"${OPT}/runtime/node" --input-type=module <<'JS'
import { spawn } from 'node:child_process'
const bin = process.env.SYNAPSE_NODE, app = process.env.SYNAPSE_SERVER, vault = process.env.SYNAPSE_VAULT
const marker = 'office-loopback-note'
const fail = (msg) => { console.error(msg); process.exit(1) }
async function launch() {
  const child = spawn(bin, [app], { cwd: process.cwd(), env: { ...process.env, SYNAPSE_DESKTOP: '1', SYNAPSE_PORT: '0' }, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stderr.resume()
  const line = await new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('start')), 8000)
    child.stdout.on('data', (chunk) => { buf += chunk; const i = String(buf).indexOf('\n'); if (i >= 0) { clearTimeout(timer); resolve(String(buf).slice(0, i).trim()) } })
    child.once('exit', () => { clearTimeout(timer); reject(new Error('exit')) })
  }).catch(() => fail('server failed to start'))
  let url
  try { url = new URL(line) } catch { fail('invalid handshake') }
  const token = new URLSearchParams(url.hash.slice(1)).get('token')
  if (!url.origin.startsWith('http://127.0.0.1:') || !token) fail('loopback auth missing')
  return { child, origin: url.origin, token }
}
async function stop(child) {
  child.stdin.end()
  const exited = await Promise.race([new Promise((resolve) => child.once('exit', () => resolve(true))), new Promise((resolve) => setTimeout(() => resolve(false), 8000))])
  if (!exited) { child.kill('SIGKILL'); fail('server did not exit within 8s') }
}
async function call(origin, token, path, body) {
  const res = await fetch(origin + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  if (!res.ok) fail(path + ' failed')
  return res.text()
}
const first = await launch()
const page = await fetch(first.origin + '/')
if (!page.ok || (await page.text()).length < 20) fail('browser index failed')
await call(first.origin, first.token, '/api/workspace')
const project = JSON.parse(await call(first.origin, first.token, '/api/projects', { name: 'Office', description: '', root: '', vault, remote: '', remotePath: '' }))
await call(first.origin, first.token, '/api/notes', { projectId: project.id, kind: 'note', path: 'Notes/office.md', body: marker })
await stop(first.child)
const second = await launch()
const snap = await call(second.origin, second.token, '/api/workspace')
if (!snap.includes(marker) && !snap.includes('office.md')) {
  const found = await call(second.origin, second.token, '/api/search?q=' + encodeURIComponent(marker))
  if (!found.includes(marker) && !found.includes('office.md')) fail('saved notes missing')
}
await stop(second.child)
JS
mkdir -p "$SYNAPSE_HOME"
printf 'keep\n' > "${SYNAPSE_HOME}/preserve-me"
UNINSTALL="${OPT}/uninstall.sh"
[[ -f "$UNINSTALL" ]] || UNINSTALL="${SRC}/uninstall.sh"
if [[ -f "$UNINSTALL" ]]; then
  "$UNINSTALL" >/dev/null
  [[ ! -e "$DESKTOP" && ! -x "${OPT}/synapse" ]] || die "uninstall incomplete"
  [[ -f "${SYNAPSE_HOME}/preserve-me" ]] || die "uninstall removed data"
fi
printf 'package tests passed\n'
