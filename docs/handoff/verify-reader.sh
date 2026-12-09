#!/bin/bash
# Pre-merge verification on the integration checkout (R162): the one full verification of a build.
# usage: verify-reader.sh <label> <task-branch>[,<task-branch>...] [desktop] [libsetup] [ext] [py]
# It needs, from the environment:
#   AO_VERIFY_CHECKOUT  a git worktree kept ONLY for this (it is reset --hard to the base branch on every run)
#   AO_VERIFY_TRAILERS  the two commit trailer lines of the session that runs it (Co-Authored-By and Claude-Session)
#   AO_VERIFY_LOGS      (optional) the folder for verify-<label>.log and the per-step outputs; default: the temporary folder
#   AO_VERIFY_BASE      (optional) the branch the checkout is reset to; default: claude/pdf-reader-highlights
# Read the lines that begin with RESULT in verify-<label>.log; "VERIFY DONE" is the last line. Run nothing else that
# runs tests while it runs. Kept here so that a new session has it (it lived in a session's scratch folder before).
set -u
# R497 d: this machine's NODE_OPTIONS carries --max-old-space-size, which overrides the memory cap the citation sandbox
# gives its worker (GitHub's runner and the Mac app have no such setting): remove it for the verification.
export NODE_OPTIONS="$(echo "${NODE_OPTIONS:-}" | sed -E 's/--max-old-space-size=[0-9]+//g; s/  +/ /g; s/^ +| +$//g')"
# ONLY="typecheck root-test e2e-app" runs just those steps (a re-run after a mend).
ONLY="${ONLY:-}"
# R949 (FR-872): every run that can start the media worker's Python carries ORT_DISABLE_TELEMETRY=1; the worker's own
# suite (which on purpose holds short runs that load onnxruntime WITHOUT the switch) runs inside an empty network
# namespace with only the loopback interface up (verify-netns.py beside this file; it needs root), so nothing can
# leave the machine.
export ORT_DISABLE_TELEMETRY=1
NETNS=${AO_VERIFY_NETNS:-$(cd "$(dirname "$0")" && pwd)/verify-netns.py}
I=${AO_VERIFY_CHECKOUT:?set AO_VERIFY_CHECKOUT to the worktree kept for verification}
BASE=${AO_VERIFY_BASE:-claude/pdf-reader-highlights}
label=$1; branches=$2; shift 2; extra=" $* "
LOG=${AO_VERIFY_LOGS:-${TMPDIR:-/tmp}}/verify-$label.log
: > "$LOG"
cd "$I" || exit 9
TR=$'\n\n'"${AO_VERIFY_TRAILERS:?set AO_VERIFY_TRAILERS to the two commit trailer lines of this session}"
say() { echo "$*" | tee -a "$LOG"; }
git merge --abort 2>/dev/null; git reset -q --hard "$BASE" >> "$LOG" 2>&1 || { say "RESULT reset-to-base FAILED"; exit 1; }  # the checkout is shared by both lines of work: start from the base branch exactly
for b in ${branches//,/ }; do
  git merge -q --no-ff -m "Merge $b into the integration checkout for pre-merge verification$TR" "$b" >> "$LOG" 2>&1 || { say "RESULT merge-$b CONFLICT: $(git diff --name-only --diff-filter=U | tr '\n' ' ')"; git merge --abort; exit 1; }
done
say "integration head $(git rev-parse --short HEAD)"
step() { # name, command...
  local name=$1; shift
  if [ -n "$ONLY" ] && [[ " $ONLY " != *" $name "* ]]; then return 0; fi
  local out; out=$(mktemp)
  "$@" > "$out" 2>&1; local rc=$?
  cp "$out" "${LOG%.log}-$name.out"; { echo "===== $name (exit $rc)"; tail -40 "$out"; } >> "$LOG"
  if [ "$name" = root-test ] && [ $rc -ne 0 ]; then say "FAILED FILES: $(sed "s/\x1b\[[0-9;]*m//g" "$out" | grep -E "^ +(FAIL|❯) .*\.test\.(ts|tsx|mjs)" | sed -E "s/ > .*//" | sort -u | tr "\n" ";" | cut -c1-1500)"; fi
  say "RESULT $name exit=$rc :: $(grep -E 'Tests +[0-9]|Test Files|^# (pass|fail)|passed|failed|all checks passed|error TS' "$out" | tail -4 | tr '\n' '|' | cut -c1-400)"
  rm -f "$out"
  return $rc
}
ordinary_unit_tests() (
  if (( UID != 0 && EUID != 0 )); then
    exec nice -n 10 pnpm test
  fi

  if [[ $(uname -s) != Linux ]] || ! command -v unshare >/dev/null; then
    echo "The unit suite needs an ordinary user. Run verification from a checkout prepared by that user." >&2
    exit 1
  fi
  local test_home
  test_home=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$test_home"' EXIT
  # Use the UID/GID mapping from the build 30 handover (FR-895); verify its permissions inside the namespace.
  echo "Starting the unit suite in a Linux user namespace. If setup fails, use a checkout prepared by an ordinary user."
  HOME="$test_home" unshare --user --map-user=1000 --map-group=1000 -- bash -c '
    node <<\NODE || exit 1
const fs = require("node:fs");
const path = require("node:path");
try {
  if ([process.getuid(), process.geteuid(), process.getgid(), process.getegid()].some(id => id !== 1000)) {
    throw new Error("expected real and effective UID and GID 1000");
  }
  const probe = path.join(process.env.HOME, "permission-probe");
  fs.writeFileSync(probe, "", { flag: "wx", mode: 0o000 });
  try {
    fs.readFileSync(probe);
    throw new Error("the mapped user could read a mode-000 file");
  } catch (error) {
    if (error.code !== "EACCES") throw error;
  } finally {
    fs.unlinkSync(probe);
  }
  fs.rmdirSync(fs.mkdtempSync(path.join(process.cwd(), ".verify-write-")));
} catch (error) {
  console.error("Could not establish ordinary-user mode:", error.message);
  process.exitCode = 1;
}
NODE
    exec nice -n 10 pnpm test
  '
)
step install pnpm install --frozen-lockfile
step typecheck pnpm -r typecheck
step root-test ordinary_unit_tests # Retain the historical name for ONLY=root-test and log readers.
step scripts pnpm test:scripts
# The tests that skip themselves as root, run as an unprivileged user (FR-421; the script exists once Task FR-C1 is merged).
if grep -q '"test:nonroot"' package.json; then step nonroot pnpm test:nonroot; fi
step lint-css pnpm --filter @ao/ui run lint:css
step lint-colours pnpm --filter @ao/ui run lint:colours
step ui-build pnpm --filter @ao/ui run build
step e2e-app nice -n -15 pnpm e2e -- --app-only --trace off
# "ext": the browser extension's own end-to-end run (real Chromium with the built extension) — for tasks that change apps/browser-extension.
if [[ "$extra" == *" ext "* ]]; then
  step e2e-extension nice -n -15 pnpm e2e -- --extension-only --trace off
fi
if [[ "$extra" == *" py "* ]]; then step py unshare -n /usr/bin/python3 -I "$NETNS" pnpm test:py; fi
if [[ "$extra" == *" desktop "* ]]; then
  step desktop-test pnpm --filter @ao/desktop test
  step build-linux pnpm --filter @ao/desktop run build:linux
  # "libsetup": the library scenarios too (F19): they change this machine's hosts file and certificate store and put both back (R343, R346, R350).
  if [[ "$extra" == *" libsetup "* ]]; then
    { sha256sum /etc/hosts /etc/ssl/certs/ca-certificates.crt; ls -la /usr/local/share/ca-certificates; ls /etc/ssl/certs | wc -l; } > "${LOG%.log}-machine-before.txt" 2>&1
    step e2e-desktop env AO_E2E_SYSTEM_SETUP=1 nice -n -15 pnpm e2e -- --desktop-only
    { sha256sum /etc/hosts /etc/ssl/certs/ca-certificates.crt; ls -la /usr/local/share/ca-certificates; ls /etc/ssl/certs | wc -l; } > "${LOG%.log}-machine-after.txt" 2>&1
    if cmp -s "${LOG%.log}-machine-before.txt" "${LOG%.log}-machine-after.txt" && [ ! -e /var/lib/ao-e2e-library-standin ]; then say "RESULT machine-unchanged exit=0 :: hosts file, bundle and local authorities identical; no state folder left"; else say "RESULT machine-unchanged exit=1 :: THE MACHINE DIFFERS AFTER THE LIBRARY SCENARIOS — see verify-$label-machine-before/after.txt and apps/desktop/README.md"; fi
  else
    step e2e-desktop nice -n -15 pnpm e2e -- --desktop-only
  fi
  step launch-check pnpm --filter @ao/desktop run launch-check
fi
say "VERIFY DONE $label"
