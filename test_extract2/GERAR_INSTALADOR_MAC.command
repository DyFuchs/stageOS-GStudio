#!/bin/bash
cd "$(dirname "$0")"
npm install --no-audit --no-fund
node node_modules/electron/install.js
npm run build:mac
open dist
