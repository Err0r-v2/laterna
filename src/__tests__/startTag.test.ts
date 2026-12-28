import { describe, expect, it } from "vitest";
import { withStartTag } from "@/lib/startTag";

describe("EXT-X-START dans la liste maître", () => {
  const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?x=1\n";

  it("se pose juste après l'en-tête, et ne change rien d'autre", () => {
    const out = withStartTag(master, 757.4);
    expect(out).toBe("#EXTM3U\n#EXT-X-START:TIME-OFFSET=757.4,PRECISE=YES\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?x=1\n");
    expect(out.replace(/#EXT-X-START.*\n/, "")).toBe(master);
  });

  it("garde les fins de ligne de la liste", () => {
    expect(withStartTag("#EXTM3U\r\nx\r\n", 5)).toBe("#EXTM3U\r\n#EXT-X-START:TIME-OFFSET=5,PRECISE=YES\r\nx\r\n");
  });

  it("rend le texte tel quel sans position utile, déjà marqué, ou qui n'est pas une liste", () => {
    for (const at of [null, undefined, 0, -3, NaN, Infinity]) expect(withStartTag(master, at)).toBe(master);
    expect(withStartTag("<html>", 5)).toBe("<html>");
    const marked = withStartTag(master, 5);
    expect(withStartTag(marked, 9)).toBe(marked);
  });
});
