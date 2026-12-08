import { describe, expect, it, vi } from "vitest";

import { getEcoledirecteFiles } from "./files";
import type { EcoledirecteSession } from "./session";

describe("getEcoledirecteFiles", () => {
  it("ajoute une extension PDF aux documents qui n'en ont pas", async () => {
    const session = {
      selectedAccount: { id: 123 },
      requestData: vi.fn(async () => ({
        administratifs: [
          {
            id: 1,
            libelle: "Certificat de scolarité",
            date: "2026-09-02",
          },
          { id: 2, libelle: "Convention.pdf", date: "2026-09-03" },
        ],
      })),
    } as unknown as EcoledirecteSession;

    const files = await getEcoledirecteFiles(session, ["documents"]);

    expect(files.map(file => file.attachment.name)).toEqual([
      "Certificat de scolarité.pdf",
      "Convention.pdf",
    ]);
  });
});
