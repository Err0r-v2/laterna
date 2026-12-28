#!/bin/sh
# La règle de ce dépôt (ou d'un autre `src`, en argument) sur des liens calculés. DETAIL=1 : chaque passage ; SECONDES : la durée.
set -e
here=$(cd "$(dirname "$0")/../.." && pwd)
modules=${NODE_MODULES:-$here/node_modules}
docker run --rm --name "bascule-simulation-$$" --network none --cpus 2 -e DETAIL -e SECONDES -e ANCIEN -v "$modules":/m/node_modules:ro \
  -v "$here/tools/bascule-fluide":/s:ro -v "${1:-$here/src}":/src:ro -w /tmp node:26-alpine sh -c '
cat > b.mjs <<X
import { rolldown } from "/m/node_modules/rolldown/dist/index.mjs";
const b = await rolldown({ input: "/s/simulation.ts", platform: "node", resolve: { alias: { "@": "/src" } }, onLog: () => {} });
await b.write({ file: "/tmp/simulation.mjs", format: "esm" });
X
node b.mjs && node simulation.mjs'
