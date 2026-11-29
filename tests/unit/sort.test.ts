import { describe, expect, it } from "vitest";
import { readSort, sortRows } from "@/lib/sort";

describe("tri des tableaux", () => {
  const rows = [
    { name: "Élan", n: 10 },
    { name: "atelier", n: 2 },
    { name: "Zèbre", n: 10 },
    { name: "Bois", n: 30 },
  ];

  it("trie les textes à la française et les nombres numériquement, avec départage", () => {
    expect(sortRows(rows, (r) => r.name, "asc").map((r) => r.name)).toEqual(["atelier", "Bois", "Élan", "Zèbre"]);
    expect(sortRows(rows, (r) => r.n, "desc", (a, b) => a.name.localeCompare(b.name, "fr")).map((r) => r.name)).toEqual([
      "Bois",
      "Élan",
      "Zèbre",
      "atelier",
    ]);
    expect(rows[0]!.name).toBe("Élan"); // tableau d'origine inchangé
  });

  it("lit le tri depuis l'URL et ignore les valeurs inconnues", () => {
    const allowed = ["brand", "gross"] as const;
    expect(readSort({ sort: "gross", dir: "desc" }, allowed, "brand")).toEqual({ sort: "gross", dir: "desc" });
    expect(readSort({ sort: "hack", dir: "x" }, allowed, "brand")).toEqual({ sort: "brand", dir: "asc" });
  });
});
