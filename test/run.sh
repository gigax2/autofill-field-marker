#!/bin/sh
# Headless test of ../autofill-field-marker.user.js (Tampermonkey GM_* calls are shimmed with localStorage).
# Needs Node and Playwright with Chromium: npm install && npx playwright install chromium
cd "$(dirname "$0")"
node server.js & SP=$!
sleep 0.5
timeout 90 node test.js; RC=$?
kill $SP
exit $RC
