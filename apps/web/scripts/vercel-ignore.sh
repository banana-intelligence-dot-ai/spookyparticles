#!/bin/sh
# Vercel "Ignored Build Step": exit 0 skips the build, exit 1 builds.
# Build when the last deployed commit is missing from Vercel's shallow clone
# (git diff would exit 128 and fail the deploy).
base="${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}"
git cat-file -e "${base}^{commit}" 2>/dev/null || exit 1
git diff --quiet "$base" HEAD -- . ../../packages ../../package.json ../../package-lock.json \
  ':(exclude,top)*.test.ts' ':(exclude,top)*.test.tsx' ':(exclude)scripts' ':(exclude)README.md' ':(exclude)AGENTS.md'
