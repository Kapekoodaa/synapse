#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
pkg=0
[[ "${1:-}" == "--package" ]] && pkg=1
[[ -n "${1:-}" && "${1:-}" != "--package" ]] && { printf 'usage: %s [--package]\n' "$0" >&2; exit 2; }
logdir=$(mktemp -d "${TMPDIR:-/tmp}/check.XXXXXX")
chmod 700 "$logdir"
run() {
  local name=$1 log="$logdir/$1.log" t0=$SECONDS rc=0 n c
  shift
  "$@" >"$log" 2>&1 || rc=$?
  n=$(wc -l <"$log" | tr -d '[:space:]')
  c=$(grep -Eo '[0-9]+ (passed|failed|skipped|errors?|warnings?)' "$log" | tr '\n' ' ' || true)
  if ((rc == 0)); then
    printf '%s ok %ss lines=%s %s\n' "$name" "$((SECONDS - t0))" "$n" "$c"
    return
  fi
  printf '%s FAIL %ss rc=%s lines=%s %s\n' "$name" "$((SECONDS - t0))" "$rc" "$n" "$c"
  if [[ "$name" == e2e ]]; then
    # Keep failing assertion locations even when Playwright puts the useful
    # stack frames below its error summary. Avoid dumping test data or URLs.
    grep -Eo 'tests/[[:alnum:]_./-]+\.spec\.ts:[0-9]+:[0-9]+' "$log" \
      | awk '!seen[$0]++ && n++ < 12 {print "  " $0}' || true
  fi
  {
    grep -Ei 'error|fail|err!|✖|×|TS[0-9]+|not ok|Error:' "$log" || grep -Ev '^[[:space:]]*$' "$log" || true
  } | sed -E \
    -e 's#[[:alpha:]][[:alnum:]+.-]*://[^[:space:]"'\''<>]+#<url>#g' \
    -e 's#(password|passwd|pwd|secret|token|api[_-]?key|authorization|bearer)[=:[:space:]]+[^[:space:]]+#\1=<redacted>#Ig' \
    -e 's#(Bearer|Basic)[[:space:]]+[^[:space:]]+#\1 <redacted>#Ig' \
    | awk 'NR<=12{print substr($0,1,200)}'
  exit 1
}
run check pnpm check
run test pnpm test
run build pnpm build
run e2e pnpm e2e
if ((pkg))
then
  run rust cargo test --locked --release --manifest-path apps/desktop/Cargo.toml
  run package bash scripts/package-linux.sh
  version="$(node -p "require('./package.json').version")"
  [[ -n "$version" ]] || { printf 'error: could not read version from package.json\n' >&2; exit 1; }
  archive="release/synapse-${version}-linux-x64.tar.gz"
  [[ -f "$archive" && -f "${archive}.sha256" ]] || { printf 'error: matching package archive missing\n' >&2; exit 1; }
  run pkgtest bash scripts/test-package.sh "$archive"
fi
exit 0
