#!/bin/sh
# Everything .github/workflows/check.yml runs on a pull request, on this machine. Use it when GitHub Actions cannot start a job.
# Run from anywhere in the repository (Git Bash on Windows, or any Linux shell): sh scripts/local-ci.sh
# Change this file together with the workflow. It never deploys, pushes or writes to a live service.
set -eu
cd "$(git rev-parse --show-toplevel)"

node_major=$(node -p 'process.versions.node.split(".")[0]')
[ "$node_major" = 22 ] || echo "note: GitHub uses Node 22, this is Node $node_major"

npm ci
npm run typecheck
npm run lint
npm test
npm run build

echo "local-ci: PASS $(git rev-parse --short HEAD)$(git diff --quiet HEAD || echo ' plus uncommitted changes')"
