import { expect, it } from "vitest";
import { isAdminOnlyPage } from "@/proxy";

it("le labo est à l'administrateur", () => {
  expect(isAdminOnlyPage("/labo")).toBe(true);
});
