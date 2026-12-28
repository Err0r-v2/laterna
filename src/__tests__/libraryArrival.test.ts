import { beforeEach, describe, expect, it, vi } from "vitest";
import { noteLibraryVersion, onLibraryChange, resetLibraryArrivalForTests } from "@/lib/libraryArrival";

describe("la version reçue par l'écran (§211)", () => {
  beforeEach(() => resetLibraryArrivalForTests());

  it("la première apprend, les suivantes préviennent, une réponse sans version ne dit rien", () => {
    const told = vi.fn();
    const stop = onLibraryChange(told);
    noteLibraryVersion(undefined);
    noteLibraryVersion("a");
    noteLibraryVersion("a");
    noteLibraryVersion(undefined);
    noteLibraryVersion("a");
    expect(told).not.toHaveBeenCalled();
    noteLibraryVersion("b");
    expect(told).toHaveBeenCalledTimes(1);
    stop();
    noteLibraryVersion("c");
    expect(told).toHaveBeenCalledTimes(1);
  });
});
