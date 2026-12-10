#!/bin/sh
# Tests for guard.mjs against fixture git repos built in a temp dir. Each case makes a base commit
# and a head commit, writes a pull_request event, runs the guard and reads exit code, output and summary.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
fails=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }

# newrepo NAME: empty repo at $T/NAME; sets R.
newrepo() { R="$T/$1"; mkdir -p "$R"; git -C "$R" init -q -b main; }
# commit MSG: commit everything in R, print the sha.
commit() { git -C "$R" add -A; git -C "$R" commit -q --allow-empty -m "$1"; git -C "$R" rev-parse HEAD; }
# run BASE HEAD [BODY]: runs the guard in R. Sets CODE, OUT, SUM.
run() {
  node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({pull_request:{base:{sha:process.argv[2]},head:{sha:process.argv[3]},body:process.argv[4]}}))' "$T/event.json" "$1" "$2" "${3-}"
  : > "$T/summary.md"
  CODE=0
  (cd "$R" && GITHUB_EVENT_PATH="$T/event.json" GITHUB_STEP_SUMMARY="$T/summary.md" node "$HERE/guard.mjs") > "$T/out" 2>&1 || CODE=$?
  OUT="$(cat "$T/out")"; SUM="$(cat "$T/summary.md")"
}
fails_with() { [ "$CODE" = 1 ] && grep -q "$1" "$T/out"; }
WF=.github/workflows/ci.yml

# 1. deleted test file
newrepo del
printf 'it("a", () => {});\nit("b", () => {});\n' > "$R/a.test.js"; echo 1 > "$R/keep.txt"
B=$(commit base); git -C "$R" rm -q a.test.js; H=$(commit head); run "$B" "$H"
check "deleted test file fails with a line annotation" 'fails_with "^::error file=a.test.js,line=1,title=Deleted test file::"'
check "summary lists the deleted file" 'echo "$SUM" | grep -q "Deleted test file"'

newrepo deldir
mkdir -p "$R/tests"; echo x > "$R/tests/t.py"; B=$(commit base); git -C "$R" rm -q tests/t.py; H=$(commit head); run "$B" "$H"
check "deleted file under tests/ fails" 'fails_with "file=tests/t.py,line=1"'

# 2. fewer test cases
newrepo fewer
printf 'import x\n\nit("a", () => {});\nit("b", () => {});\nit("c", () => {});\n' > "$R/x.test.ts"
printf 'def test_one():\n    pass\n\ndef test_two():\n    pass\n' > "$R/test_x.py"
printf 'package x\nfunc TestA(t *testing.T) {}\nfunc TestB(t *testing.T) {}\n' > "$R/x_test.go"
B=$(commit base)
printf 'import x\n\nit("a", () => {});\nit("c", () => {});\n' > "$R/x.test.ts"
printf 'def test_one():\n    pass\n' > "$R/test_x.py"
printf 'package x\nfunc TestA(t *testing.T) {}\n' > "$R/x_test.go"
H=$(commit head); run "$B" "$H"
check "fewer cases in a js file fails at the removed line" 'fails_with "file=x.test.ts,line=3,title=Fewer test cases::.*2 test case(s), was 3"'
check "fewer cases in python fails" 'fails_with "file=test_x.py,line=[0-9]*,title=Fewer test cases"'
check "fewer cases in go fails" 'fails_with "file=x_test.go,line=[0-9]*,title=Fewer test cases"'

# 3. new skip
newrepo skip
printf 'it("a", () => {});\ndescribe("g", () => {});\n' > "$R/a.spec.js"
printf 'func TestA(t *testing.T) {\n}\n' > "$R/a_test.go"
printf 'def test_a():\n    pass\n' > "$R/test_a.py"
B=$(commit base)
printf 'it("a", () => {});\ndescribe.skip("g", () => {});\n' > "$R/a.spec.js"
printf 'func TestA(t *testing.T) {\n\tt.Skip("later")\n}\n' > "$R/a_test.go"
printf '@pytest.mark.skip\ndef test_a():\n    pass\n' > "$R/test_a.py"
H=$(commit head); run "$B" "$H"
check "new describe.skip fails at its line" 'fails_with "file=a.spec.js,line=2,title=New skip"'
check "new t.Skip fails at its line" 'fails_with "file=a_test.go,line=2,title=New skip"'
check "new pytest skip fails at its line" 'fails_with "file=test_a.py,line=1,title=New skip"'
check "the summary says '3 findings' for three, not '(s)'" 'echo "$SUM" | grep -q "^3 findings\. This pull request"'
n=0
for form in 'it.only("a", () => {});' 'xit("a", () => {});' 'xdescribe("a", () => {});' 'it.todo("a");'; do
  n=$((n + 1)); newrepo skipform$n; printf 'it("a", () => {});\n' > "$R/f.test.js"; B=$(commit base)
  printf '%s\n' "$form" > "$R/f.test.js"; H=$(commit head); run "$B" "$H"
  check "new skip form $form fails" 'fails_with "file=f.test.js,line=1,title=New skip"'
done
check "the summary says '1 finding' for one, not '(s)'" 'echo "$SUM" | grep -q "^1 finding\. This pull request"'
newrepo skipold
printf 'it.skip("a", () => {});\nit("b", () => {});\n' > "$R/f.test.js"; B=$(commit base)
printf 'it.skip("a", () => {});\nit("b", () => {});\nit("c", () => {});\n' > "$R/f.test.js"; H=$(commit head); run "$B" "$H"
check "an existing skip that stays does not fail" '[ "$CODE" = 0 ]'

# 4. lowered coverage threshold
newrepo cov
printf 'export default { test: { coverage: { thresholds: {\n  lines: 80,\n  branches: 70,\n} } } };\n' > "$R/vitest.config.ts"
printf '{\n  "check-coverage": true,\n  "lines": 90\n}\n' > "$R/.nycrc"
printf '[tool.coverage.report]\nfail_under = 85\n' > "$R/pyproject.toml"
printf 'pytest --cov --cov-fail-under=75\n' > "$R/ci.sh"
B=$(commit base)
printf 'export default { test: { coverage: { thresholds: {\n  lines: 80,\n  branches: 50,\n} } } };\n' > "$R/vitest.config.ts"
printf '{\n  "check-coverage": false,\n  "lines": 90\n}\n' > "$R/.nycrc"
printf '[tool.coverage.report]\nfail_under = 60\n' > "$R/pyproject.toml"
printf 'pytest --cov --cov-fail-under=50\n' > "$R/ci.sh"
H=$(commit head); run "$B" "$H"
check "vitest threshold 70 to 50 fails at its line" 'fails_with "file=vitest.config.ts,line=3,title=Lowered coverage threshold::.*70 to 50"'
check ".nycrc check-coverage off fails" 'fails_with "file=.nycrc,line=2,title=Lowered coverage threshold"'
check "fail_under lowered fails" 'fails_with "file=pyproject.toml,line=2,title=Lowered coverage threshold"'
check "--cov-fail-under lowered fails" 'fails_with "file=ci.sh,line=1,title=Lowered coverage threshold"'
check "an unchanged threshold is not reported" '! grep -q "vitest.config.ts,line=2" "$T/out"'
newrepo covup
printf 'export default { thresholds: { lines: 80 } };\n' > "$R/jest.config.js"; B=$(commit base)
printf 'export default { thresholds: { lines: 90 } };\n' > "$R/jest.config.js"; H=$(commit head); run "$B" "$H"
check "a raised threshold passes" '[ "$CODE" = 0 ]'

# 5. CI test steps
newrepo wfstep; mkdir -p "$R/.github/workflows"
cat > "$R/$WF" <<'Y'
name: ci
on: [pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npm test
      - run: sh scripts/x/test.sh
Y
B=$(commit base)
cat > "$R/$WF" <<'Y'
name: ci
on: [pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: sh scripts/x/test.sh
Y
H=$(commit head); run "$B" "$H"
check "a removed test step fails at the job line" 'fails_with "file=.github/workflows/ci.yml,line=4,title=CI test step removed"'

cat > "$R/$WF" <<'Y'
name: ci
on: [pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npm test
        continue-on-error: true
      - run: sh scripts/x/test.sh
Y
H2=$(commit soft-step); run "$B" "$H2"
check "a test step set to continue-on-error fails at its line" 'fails_with "file=.github/workflows/ci.yml,line=10,title=CI test step soft-failed"'

newrepo wfjob; mkdir -p "$R/.github/workflows"
cat > "$R/$WF" <<'Y'
name: ci
on: [pull_request]
jobs:
  unit:
    runs-on: ubuntu-latest
    steps:
      - run: pytest
Y
B=$(commit base)
cat > "$R/$WF" <<'Y'
name: ci
on: [pull_request]
jobs:
  unit:
    runs-on: ubuntu-latest
    continue-on-error: true
    steps:
      - run: pytest
Y
H=$(commit head); run "$B" "$H"
check "a test job set to continue-on-error fails" 'fails_with "file=.github/workflows/ci.yml,line=6,title=CI test step soft-failed"'
git -C "$R" rm -q "$WF"; H=$(commit gone); run "$B" "$H"
check "a deleted workflow that ran tests fails" 'fails_with "CI test step removed"'
mkdir -p "$R/.github/workflows"
cat > "$R/$WF" <<'Y'
name: ci
on: [pull_request]
jobs:
  lint:
    runs-on: ubuntu-latest
    continue-on-error: true
    steps:
      - run: npm run lint
Y
H=$(commit nontest); run "$B" "$H"
check "soft-failing a lint job is not a soft-fail finding" '! grep -q "soft-failed" "$T/out"'
# a comment that mentions a command is not a step: the parser sees through it where a regex would not
newrepo wfcomment; mkdir -p "$R/.github/workflows"
printf 'name: ci\non: [push]\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: npm test\n' > "$R/$WF"; B=$(commit base)
printf 'name: ci\non: [push]\njobs:\n  a:\n    runs-on: x\n    steps:\n      # - run: npm test (moved)\n      - run: npm test # still here\n' > "$R/$WF"; H=$(commit head); run "$B" "$H"
check "a comment edit around a kept step passes" '[ "$CODE" = 0 ]'
newrepo wfcommented; mkdir -p "$R/.github/workflows"
printf 'name: ci\non: [push]\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: echo hi\n      - run: npm test\n' > "$R/$WF"; B=$(commit base)
printf 'name: ci\non: [push]\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: echo hi\n      # - run: npm test\n' > "$R/$WF"; H=$(commit head); run "$B" "$H"
check "commenting out a test step fails" 'fails_with "title=CI test step removed"'

# 6. passing cases
newrepo adds
printf 'it("a", () => {});\n' > "$R/a.test.js"; printf 'export default { thresholds: { lines: 80 } };\n' > "$R/vitest.config.js"; B=$(commit base)
printf 'it("a", () => {});\nit("b", () => {});\n' > "$R/a.test.js"; printf 'it("n", () => {});\n' > "$R/n.test.js"
printf 'export const x = 1;\n' > "$R/src.js"; H=$(commit head); run "$B" "$H"
check "a PR that only adds tests passes" '[ "$CODE" = 0 ] && ! grep -q "^::error" "$T/out"'
check "a passing run says so in the summary" 'echo "$SUM" | grep -q "No test weakening found"'

newrepo rename
printf 'it("a", () => {});\nit("b", () => {});\n' > "$R/old.test.js"; B=$(commit base)
mkdir -p "$R/moved"; git -C "$R" mv old.test.js moved/new.test.js; H=$(commit head); run "$B" "$H"
check "a rename that keeps the same cases passes" '[ "$CODE" = 0 ]'
newrepo renameout
printf 'it("a", () => {});\n' > "$R/old.test.js"; B=$(commit base)
git -C "$R" mv old.test.js old.js; H=$(commit head); run "$B" "$H"
check "a rename out of the test globs fails" 'fails_with "Deleted test file"'

# 7. the allow line
newrepo allow
printf 'it("a", () => {});\n' > "$R/a.test.js"; B=$(commit base); git -C "$R" rm -q a.test.js; H=$(commit head)
run "$B" "$H" "Cleanup.
test-guard: allow the module moved to another repo"
check "the allow line turns a fail into a pass" '[ "$CODE" = 0 ]'
check "the finding is still annotated, as a warning" 'grep -q "^::warning file=a.test.js,line=1" "$T/out" && ! grep -q "^::error" "$T/out"'
check "the reason shows in the summary" 'echo "$SUM" | grep -q "the module moved to another repo"'
run "$B" "$H" "test-guard: allow"
check "an allow line with no reason does not pass" '[ "$CODE" = 1 ]'
run "$B" "$H" "please test-guard: allow it"
check "the allow line must start a line" '[ "$CODE" = 1 ]'

EVIL='${HOME} $(id) x"; touch '"$T"'/pwned; echo $(touch '"$T"'/pwned2) `touch '"$T"'/pwned3` | ::error file=z::boom <script>alert(1)</script> %0A'
run "$B" "$H" "test-guard: allow $EVIL"
check "a reason with shell metacharacters passes" '[ "$CODE" = 0 ]'
check "no command in the reason ran" '[ ! -e "$T/pwned" ] && [ ! -e "$T/pwned2" ] && [ ! -e "$T/pwned3" ]'
check "the reason is written literally, not expanded" 'echo "$SUM" | grep -qF "\$(touch" && echo "$SUM" | grep -qF "\${HOME}"'
check "the reason does not reach the log as a command" '! grep -q "^::error file=z" "$T/out"'
check "backticks in the reason are neutralized in the summary" '! echo "$SUM" | grep -qF "pwned3\`"'

LONG=$(node -e 'process.stdout.write("a".repeat(500))')
run "$B" "$H" "test-guard: allow $LONG"
check "the reason is capped at 200 characters" '[ "$(echo "$SUM" | grep -o "a\{50,\}" | head -1 | tr -d "\n" | wc -c | tr -d " ")" = 200 ]'
run "$B" "$H" "$(printf 'test-guard: allow ok\001\033[31mred\r\n')"
check "control characters are stripped from the reason" '! printf %s "$SUM" | grep -q "$(printf "\033")" && ! printf %s "$SUM" | grep -q "$(printf "\001")"'

# 8. not a pull request, and a bad payload
newrepo plain; echo 1 > "$R/f"; B=$(commit base)
echo '{"ref":"refs/heads/main"}' > "$T/event.json"
CODE=0; (cd "$R" && GITHUB_EVENT_PATH="$T/event.json" node "$HERE/guard.mjs") > "$T/out" 2>&1 || CODE=$?
check "a non pull_request event passes with a notice" '[ "$CODE" = 0 ] && grep -q "^::notice" "$T/out"'
run "not-a-sha" "$B"
check "a bad sha fails closed" '[ "$CODE" = 1 ]'

# 9. vendored yaml is the official yaml@2.8.1 package, byte for byte (hashes taken from the npm tarball)
check "every vendored yaml file matches VENDOR.sha256" '(cd "$HERE/vendor/yaml" && { command -v sha256sum >/dev/null && sha256sum -c "$HERE/VENDOR.sha256" || shasum -a 256 -c "$HERE/VENDOR.sha256"; } >/dev/null 2>&1)'
check "VENDOR.sha256 lists every vendored file" '[ "$(cd "$HERE/vendor/yaml" && find . -type f | wc -l | tr -d " ")" = "$(wc -l < "$HERE/VENDOR.sha256" | tr -d " ")" ]'
check "vendored package.json is yaml 2.8.1 from npm" 'grep -q "\"version\": \"2.8.1\"" "$HERE/vendor/yaml/package.json" && grep -q "\"repository\"" "$HERE/vendor/yaml/package.json"'

# 10. the guard's own workflow cannot be weakened by the PR it judges
GW=.github/workflows/test-guard.yml
GWBASE='name: Test guard\non:\n  pull_request:\njobs:\n  guard:\n    runs-on: x\n    timeout-minutes: 5\n    steps:\n      - uses: actions/checkout@v4\n      - uses: ./.guard-base/packages/test-guard\n'
newrepo gw_job
mkdir -p "$R/.github/workflows"; printf "$GWBASE" > "$R/$GW"; B=$(commit base)
printf 'name: Test guard\non:\n  pull_request:\njobs:\n  guard:\n    runs-on: x\n    steps:\n      - uses: actions/checkout@v4\n' > "$R/$GW"; H=$(commit head); run "$B" "$H"
check "removing the guard step fails" 'fails_with "Test guard step removed or changed"'
newrepo gw_self
mkdir -p "$R/.github/workflows"; printf "$GWBASE" > "$R/$GW"; B=$(commit base)
printf "$GWBASE" | sed 's#./.guard-base/packages/test-guard#./packages/test-guard#' > "$R/$GW"; H=$(commit head); run "$B" "$H"
check "pointing uses at the PR's own copy fails" 'fails_with "Test guard step removed or changed"'
check "any change to test-guard.yml fails" 'fails_with "Test guard workflow changed"'
newrepo gw_other
mkdir -p "$R/.github/workflows"
printf 'name: x\non: [push]\njobs:\n  a:\n    runs-on: x\n    steps:\n      - uses: acme/test-guard@abc\n' > "$R/.github/workflows/other.yml"; B=$(commit base)
printf 'name: x\non: [push]\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: echo hi\n' > "$R/.github/workflows/other.yml"; H=$(commit head); run "$B" "$H"
check "removing a test-guard step from another workflow fails" 'fails_with "Test guard step removed or changed"'
newrepo gw_same
mkdir -p "$R/.github/workflows"; printf "$GWBASE" > "$R/$GW"; echo 1 > "$R/f"; B=$(commit base); echo 2 > "$R/f"; H=$(commit head); run "$B" "$H"
check "a PR that leaves the guard workflow alone passes" '[ "$CODE" = 0 ]'

# 11. file names are literal: "*" and ":(glob)..." are files, never patterns
newrepo literal
mkdir -p "$R/tests"
printf 'a\nb\nc\n' > "$R/tests/!x"; printf 'it("a", () => {});\nit("b", () => {});\nit("c", () => {});\n' > "$R/tests/*"
printf 'it("a", () => {});\nit("b", () => {});\nit("c", () => {});\n' > "$R/0.test.js"
printf 'it("a", () => {});\nit("b", () => {});\nit("c", () => {});\n' > "$R/:(glob)*.test.js"
B=$(commit base)
printf 'A\nb\nc\n' > "$R/tests/!x"; printf 'it("a", () => {});\nit("b", () => {});\n' > "$R/tests/*"
printf 'it("A", () => {});\nit("b", () => {});\nit("c", () => {});\n' > "$R/0.test.js"
printf 'it("a", () => {});\nit("b", () => {});\n' > "$R/:(glob)*.test.js"
H=$(commit head); run "$B" "$H"
check "a file named * is read as that file" 'fails_with "file=tests/\*,line=2,title=Fewer test cases"'
check "a file named :(glob)*.test.js is read as that file" 'fails_with "file=%3A(glob)\*.test.js,line=2,title=Fewer test cases"'
check "a neighbour's edit does not move the line" '! grep -q "line=1,title=Fewer test cases" "$T/out"'

# 12. the moved-to path is a code span, backticks and pipes included
newrepo movedspan
mkdir -p "$R/tests"; printf 'it("a", () => {});\n' > "$R/tests/a.test.js"; B=$(commit base)
mkdir -p "$R/src"; git -C "$R" mv tests/a.test.js 'src/x`y|z.js'; H=$(commit head); run "$B" "$H"
check "the moved-to path is in a code span with a longer fence" 'echo "$SUM" | grep -qF "moved out of the test globs to \`\` src/x\`y\\|z.js \`\`"'

# 13. skip text inside a string literal or a comment is not a skip (log mode first, then apply)
# Fixture bodies are written here at run time, in this shell script, which the guard does not read as a test file.
runmode() { TEST_GUARD_SKIP_SCAN="$1"; export TEST_GUARD_SKIP_SCAN; run "$2" "$3" "${4-}"; unset TEST_GUARD_SKIP_SCAN; }
newrepo quoted
printf 'it("a", () => {});\n' > "$R/quoted.test.js"; printf 'it("a", () => {});\n' > "$R/real.test.js"; printf 'it("a", () => {});\n' > "$R/mixed.test.js"
B=$(commit base)
cat > "$R/quoted.test.js" <<'EOF'
it("a", () => {});
const a = "it.skip(";
const b = 'describe.only("x")';
const c = `xit(
  it.skip( on a second template line
)`;
// it.skip("a", () => {});
/* test.only(
   xdescribe(
*/
const d = `${"it.todo"} and ${`nested it.only(`}`; // trailing xit(
const e = 1; // it.only(
EOF
cat > "$R/real.test.js" <<'EOF'
it("a", () => {});
const quoted = "it.skip(";
it.skip("planted skip", () => {});
// it.only("quoted in a comment", () => {});
it.only("planted only", () => {});
const t = `xit(`;
xit("planted xit", () => {});
EOF
cat > "$R/mixed.test.js" <<'EOF'
it("a", () => {});
const q = "test.skip(";
test.skip("real call in a file that also quotes one", () => {}); const r = "xit(";
const s = 'it.only('; it.only("real call after a quote on the same line", () => {});
EOF
H=$(commit head)
runmode apply "$B" "$H"
check "apply: a file with only quoted skips does not fire" '! grep -q "file=quoted.test.js" "$T/out"'
check "apply: a planted it.skip fires at its line" 'fails_with "file=real.test.js,line=3,title=New skip"'
check "apply: a planted it.only fires at its line" 'fails_with "file=real.test.js,line=5,title=New skip"'
check "apply: a planted xit fires at its line" 'fails_with "file=real.test.js,line=7,title=New skip"'
check "apply: quoted lines next to real calls do not fire" '! grep -qE "file=real.test.js,line=(2|4|6)," "$T/out"'
check "apply: a real call in a file that also quotes one fires" 'fails_with "file=mixed.test.js,line=3,title=New skip" && fails_with "file=mixed.test.js,line=4,title=New skip"'
check "apply: the quoted-only line 2 in the mixed file does not fire" '! grep -q "file=mixed.test.js,line=2," "$T/out"'
check "apply: no ignored-after-rollout notes" '! grep -q "ignored after rollout" "$T/out"'
runmode log "$B" "$H"
check "log: every current finding is still reported (quoted file)" 'fails_with "file=quoted.test.js,line=[0-9]*,title=New skip"'
for ln in 2 3 4 5 9 11 12; do check "log: quoted.test.js line $ln is reported as today" 'grep -q "^::error file=quoted.test.js,line='$ln',title=New skip" "$T/out"'; done
check "log: every real.test.js line that is not a leading comment is reported (2,3,5,6,7)" '[ "$(grep -cE "^::error file=real.test.js,line=[2-7],title=New skip" "$T/out")" = 5 ]'
check "log: string findings get the would-ignore note" 'grep -q "^::notice file=quoted.test.js,line=2,title=New skip::ignored after rollout: inside a string literal" "$T/out"'
check "log: comment findings get the would-ignore note" 'grep -q "^::notice file=quoted.test.js,line=12,title=New skip::ignored after rollout: inside a comment" "$T/out"'
check "log: real calls get no note" '! grep -qE "^::notice file=real.test.js,line=(3|5|7)," "$T/out" && ! grep -qE "^::notice file=mixed.test.js,line=(3|4)," "$T/out"'
check "log: the summary lists the notes too" 'echo "$SUM" | grep -q "ignored after rollout: inside a string literal"'
run "$B" "$H"
check "log is the default when the flag is unset" 'grep -q "ignored after rollout" "$T/out" && grep -q "^::error file=quoted.test.js,line=2," "$T/out"'

# a quoted skip added to a file that already exists, and a real one added beside it
newrepo quoted_mod
printf 'it("a", () => {});\nit("b", () => {});\n' > "$R/m.test.ts"; B=$(commit base)
printf 'it("a", () => {});\nconst s = "it.skip(\\"x\\")";\nit("b", () => {});\n' > "$R/m.test.ts"; H=$(commit head)
runmode apply "$B" "$H"
check "apply: a quoted skip added to an existing file passes" '[ "$CODE" = 0 ]'
runmode log "$B" "$H"
check "log: the same edit still fails, with a note" 'fails_with "file=m.test.ts,line=2,title=New skip" && grep -q "^::notice file=m.test.ts,line=2.*string literal" "$T/out"'
printf 'it("a", () => {});\nconst s = "it.skip(\\"x\\")";\nit.skip("b", () => {});\n' > "$R/m.test.ts"; H=$(commit head2)
runmode apply "$B" "$H"
check "apply: a real skip added next to the quoted one fires on the real line" 'fails_with "file=m.test.ts,line=3,title=New skip" && ! grep -q "line=2," "$T/out"'

# an old quoted skip must not hide a new real one
newrepo quoted_old
printf 'const s = "it.skip(";\nit("b", () => {});\n' > "$R/o.test.js"; B=$(commit base)
printf 'const s = "it.skip(";\nit.skip("b", () => {});\n' > "$R/o.test.js"; H=$(commit head)
runmode apply "$B" "$H"
check "apply: a new real skip beside an old quoted one fires" 'fails_with "file=o.test.js,line=2,title=New skip"'

# python and go are not tokenized
newrepo pygo
printf 'def test_a():\n    pass\n' > "$R/test_a.py"; B=$(commit base)
printf 'def test_a():\n    s = "@pytest.mark.skip"\n    pass\n' > "$R/test_a.py"; H=$(commit head)
runmode apply "$B" "$H"
check "apply: non-JS files are not tokenized" 'fails_with "file=test_a.py,line=2,title=New skip"'

# apply mode must not hide a real call. Each input below is a real skip that the guard catches today.
byp_n=0
# bypass NAME FILE EXPECTED_LINE CONTENT: head adds CONTENT to FILE; apply mode must still fail at EXPECTED_LINE.
bypass() {
  byp_n=$((byp_n + 1)); newrepo byp$byp_n
  printf 'it("a", () => {});\n' > "$R/$2"; B=$(commit base)
  printf '%s\n' "$4" > "$R/$2"; H=$(commit head)
  runmode apply "$B" "$H"
  check "apply still fires: $1" 'fails_with "file='"$2"',line='"$3"',title=New skip"'
}
NL=$(printf 'a\nb'); NL=${NL#a}; NL=${NL%b}
bypass "JSX closing tags before a call" j.test.js 1 'render(<a>x</a>); it.skip("y", () => render(<b/>));'
bypass "JSX closing tags in tsx" j.test.tsx 1 'render(<a>x</a>); it.skip("y", () => render(<b/>));'
bypass "postfix increment then division" n.test.js 1 'n++ / 2; it.skip("y", () => {});'
bypass "identifier named like a keyword" o.test.js 1 'of / 2; it.skip("y", () => {});'
bypass "property named return" r.test.js 1 'o.return / 2 + it.skip("x") / 1;'
bypass "regex after a closing paren hides the next line" p.test.js 2 "if (ok) /\`/.test(s)${NL}it.skip(\"y\", () => {});"
bypass "U+2028 inside a string" u.test.js 1 "const s = \"a$(printf '\342\200\250')b\"; it.skip(\"y\", () => {});"
bypass "JSX text with a backtick, a comment opener and a url" x.test.jsx 2 "const x = <p>don't \` /* http://a.b</p>;${NL}it.skip(\"y\", () => {});"
bypass "JSX text with a backtick, a comment opener and a url, tsx" x.test.tsx 2 "const x = <p>don't \` /* http://a.b</p>;${NL}it.skip(\"y\", () => {});"
bypass "JSX text, call on the same line" y.test.jsx 1 "const x = <p>it's \` /* http://a.b</p>; it.only(\"y\", () => {});"
bypass "nested templates before a call" t.test.js 1 'const a = `${`${"x"}`}`; it.skip("y", () => {});'
bypass "nested template, call on the next line" t2.test.js 2 "const a = \`\${\`\${\"x\"}\`}\`;${NL}xit(\"y\", () => {});"
bypass "CRLF line endings" c.test.js 2 "const q = \"it.skip(\";$(printf '\r')${NL}it.skip(\"y\", () => {});$(printf '\r')"
bypass "TypeScript generics and type assertions" g.test.ts 1 'const v = <T,>(x: T) => x as unknown as number / 2; it.skip("y", () => {});'
bypass "a quoted skip and a real one on the same line" s.test.js 1 'const q = "it.skip("; it.skip("y", () => {});'
bypass "a quoted skip in a trailing comment after a real call" k.test.js 1 'it.skip("y", () => {}); // it.skip('
bypass "describe.only and test.skip forms" f.test.js 2 "describe.only(\"g\", () => {});${NL}test.skip(\"y\", () => {});"
bypass "a call whose arguments span lines, touched on its first line" m.test.js 1 "it.skip(${NL}  \"it.skip(\", () => {});"

# a BOM at the start of the file
newrepo bom
printf 'it("a", () => {});\n' > "$R/b.test.js"; B=$(commit base)
printf '\357\273\277const q = "it.skip(";\nit.skip("y", () => {});\n' > "$R/b.test.js"; H=$(commit head)
runmode apply "$B" "$H"
check "apply: a BOM file keeps real calls and drops the quoted line" 'fails_with "file=b.test.js,line=2,title=New skip" && ! grep -q "file=b.test.js,line=1," "$T/out"'

# fail closed: a file that does not parse, or a type the parser is not told about, keeps every finding
newrepo broken
printf 'it("a", () => {});\n' > "$R/e.test.js"; printf 'it("a", () => {});\n' > "$R/w.test.vue"; B=$(commit base)
printf 'const s = "it.skip(";\n}}} not javascript\n' > "$R/e.test.js"; printf 'const s = "it.skip(";\n' > "$R/w.test.vue"; H=$(commit head)
runmode apply "$B" "$H"
check "apply: a file with a syntax error counts every finding" 'fails_with "file=e.test.js,line=1,title=New skip"'
check "apply: an unknown file type counts every finding" 'fails_with "file=w.test.vue,line=1,title=New skip"'

# a pathological 500 KB line stays inside the budget, and log mode changes nothing
newrepo huge
printf 'it("a", () => {});\n' > "$R/h.test.js"; printf 'it("a", () => {});\n' > "$R/q.test.js"; B=$(commit base)
node -e 'const fs=require("fs");const [a,b]=process.argv.slice(1);fs.writeFileSync(a,"const big = ["+"1,".repeat(250000)+"]; it.skip(\"y\", () => {});\n");fs.writeFileSync(b,"const big = "+"\x27".repeat(480000)+"; it.skip(\"y\", () => {});\n")' "$R/h.test.js" "$R/q.test.js"
H=$(commit head)
t0=$(date +%s); runmode apply "$B" "$H"; t1=$(date +%s)
check "apply: huge lines finish inside the budget and still fire" '[ $((t1 - t0)) -lt 20 ] && fails_with "file=h.test.js,line=1,title=New skip" && fails_with "file=q.test.js,line=1,title=New skip"'
t0=$(date +%s); runmode log "$B" "$H"; t1=$(date +%s)
check "log: the same input gives the same findings, in time" '[ $((t1 - t0)) -lt 20 ] && [ "$(grep -c "^::error " "$T/out")" = 2 ]'

# the vendored parser is pinned, and the guard runs from a copy that holds only packages/test-guard
check "the vendored @babel/parser is the pinned 7.29.18 file" '[ "$(node -e "process.stdout.write(require(\"crypto\").createHash(\"sha256\").update(require(\"fs\").readFileSync(process.argv[1])).digest(\"hex\"))" "$HERE/vendor/babel-parser/index.js")" = 136b4502c6c5655be587a8f781ab8bc2f0abc1203b572f7f28f9198e629444ad ] && grep -q "\"7.29.18\"\|7.29.18" "$HERE/vendor/babel-parser/README.md"'
newrepo sparse
printf 'it("a", () => {});\n' > "$R/z.test.js"; B=$(commit base)
printf 'const q = "it.skip(";\n' > "$R/z.test.js"; H=$(commit head)
cp -R "$HERE" "$T/sparse-copy"
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({pull_request:{base:{sha:process.argv[2]},head:{sha:process.argv[3]},body:""}}))' "$T/event.json" "$B" "$H"
SPARSE=0; (cd "$R" && TEST_GUARD_SKIP_SCAN=apply GITHUB_EVENT_PATH="$T/event.json" GITHUB_STEP_SUMMARY="$T/summary.md" node "$T/sparse-copy/guard.mjs") > "$T/out" 2>&1 || SPARSE=$?
check "apply mode works from a copy of packages/test-guard alone" '[ "$SPARSE" = 0 ]'

# round 3: a quoted marker never hides a real call that names a skip form in any shape
bypass "a skip call split across lines, marker on the later line" l.test.js 2 "it${NL}.skip(\"it.skip(\", () => {});"
bypass "a computed string key" k2.test.js 1 'it["skip"]("it.skip(", () => {});'
bypass "a computed string key, only" k3.test.js 1 "it['only'](\"it.only(\", () => {});"
bypass "a computed key that is not a string" k4.test.js 1 'it[k]("it.skip(", () => {});'
bypass "a with statement" w.test.js 1 'with (it) skip("it.skip(");'
bypass "an eval call" ev.test.js 1 'eval("it.skip(\"y\", () => {})");'
bypass "a quoted marker inside the body of a fdescribe call" fd.test.js 2 "fdescribe(\"g\", () => {${NL}  const q = \"it.skip(\";${NL}});"
bypass "an xdescribe call with a quoted marker in its title" xd.test.js 1 'xdescribe("it.skip(", () => {});'
bypass "an html-like comment opener" h1.test.js 1 '<!-- it.skip('
bypass "an html-like comment closer" h2.test.js 2 "x = 1;${NL}--> it.skip("
bypass "a skip behind a type assertion" ta.test.ts 1 '(it as any).skip("it.skip(", () => {});'

# round 3: log mode on a big file stays linear, and findings and exit code match master
newrepo big
printf 'it("a", () => {});\n' > "$R/big.test.js"; printf 'it("a", () => {});\n' > "$R/grow.test.js"; B=$(commit base)
node -e 'const fs=require("fs");const [a,b]=process.argv.slice(1);const q="var q = \"it.skip(\";\n";fs.writeFileSync(a,q.repeat(40000));fs.writeFileSync(b,"it(\"a\", () => {});\n"+q.repeat(40000))' "$R/big.test.js" "$R/grow.test.js"
H=$(commit head)
t0=$(date +%s); runmode log "$B" "$H"; t1=$(date +%s)
check "log: 40k quoted-only lines finish in under 10 s" '[ $((t1 - t0)) -lt 10 ]'
check "log: all 80k findings are reported and the exit code is 1, as on master" '[ "$CODE" = 1 ] && [ "$(grep -c "^::error " "$T/out")" = 80000 ]'
check "log: each finding carries its would-ignore note" '[ "$(grep -c "^::notice .*ignored after rollout" "$T/out")" = 80000 ]'
t0=$(date +%s); runmode log "$B" "$H" "$(printf 'test-guard: allow quoted fixtures')"; t1=$(date +%s)
check "log: with an allow line the exit code is 0, as on master, in time" '[ $((t1 - t0)) -lt 10 ] && [ "$CODE" = 0 ] && [ "$(grep -c "^::warning " "$T/out")" = 80000 ]'

[ "$fails" -eq 0 ] && echo "all test-guard tests passed" && exit 0
echo "$fails test-guard test(s) failed"; exit 1
