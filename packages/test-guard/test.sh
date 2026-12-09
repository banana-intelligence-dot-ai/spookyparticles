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
n=0
for form in 'it.only("a", () => {});' 'xit("a", () => {});' 'xdescribe("a", () => {});' 'it.todo("a");'; do
  n=$((n + 1)); newrepo skipform$n; printf 'it("a", () => {});\n' > "$R/f.test.js"; B=$(commit base)
  printf '%s\n' "$form" > "$R/f.test.js"; H=$(commit head); run "$B" "$H"
  check "new skip form $form fails" 'fails_with "file=f.test.js,line=1,title=New skip"'
done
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

[ "$fails" -eq 0 ] && echo "all test-guard tests passed" && exit 0
echo "$fails test-guard test(s) failed"; exit 1
