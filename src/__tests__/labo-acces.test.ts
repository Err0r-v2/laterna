import { expect, it } from "vitest";
import { isAdminOnlyPage } from "@/proxy";

it("le labo et ses anciennes adresses sont à l'administrateur", () => {
  expect(["/labo", "/labo-bascule", "/labo-mse"].map(isAdminOnlyPage)).toEqual([true, true, true]);
});
