#!/usr/bin/env bash
set -e
cd /home/ali/development/opencode-chat
npm run lint
npm run typecheck
npm test
npm run build
echo "VERIFY-OK"
