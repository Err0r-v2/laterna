import { NextRequest } from "next/server";
import { libraryVersion, onLibraryVersion } from "@/lib/libraryEvents";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Sous le délai d'inactivité des relais, comme `/api/sse`. */
const HEARTBEAT_MS = 30_000;

/**
 * La version de la bibliothèque : une fois à la connexion, puis à chaque changement. Un écran qui se
 * reconnecte la compare à la sienne et n'a donc rien manqué. Voir `libraryEvents.ts`.
 */
export async function GET(req: NextRequest) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      const heartbeat = setInterval(() => send(": vivant\n\n"), HEARTBEAT_MS);
      const unsubscribe = onLibraryVersion((version) => send(`event: library\ndata: ${version}\n\n`));
      function stop() {
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Déjà fermé.
        }
      }
      req.signal.addEventListener("abort", stop);
      send(`event: library\ndata: ${libraryVersion()}\n\n`);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
