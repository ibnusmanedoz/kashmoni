#!/usr/bin/env bash
# Builds the Kash Moni agent daemon: bundles the shared agent brain (pc/extension/js/agent.js +
# tools.js) with agent_main.mjs into one file, dist/kashmoni-agent.mjs.
# Needs Node 20+ (npx downloads esbuild the first time).
set -e
cd "$(dirname "$0")"
mkdir -p dist
npx --yes esbuild@0.24 agent_main.mjs --bundle --platform=node --format=esm --target=node20 \
  --outfile=dist/kashmoni-agent.mjs --log-level=warning
node --check dist/kashmoni-agent.mjs
node --check km_agent_import.mjs
echo "Built $(wc -c < dist/kashmoni-agent.mjs) bytes -> pc/daemon/dist/kashmoni-agent.mjs"
