import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Le client TV ne charge ni React ni les bundles Next. Servir la même version
// de hls.js que le lecteur principal, y compris dans l'image standalone.
export const dynamic = "force-static";

export async function GET() {
  const script = await readFile(join(process.cwd(), "node_modules/hls.js/dist/hls.light.min.js"), "utf8");
  return new Response(script, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
}
