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

  it("porte l'entité dans la ref d'un fichier, espace de travail comme cloud personnel", async () => {
    const session = {
      selectedAccount: { id: 123 },
      requestData: vi.fn(async (path: string) => {
        if (path === "/v3/cloud/E/123.awp") {
          return [
            {
              type: "file",
              id: "\\\\CLOUD08\\cloud\\0921365J\\E\\12345\\perso.pdf",
              libelle: "perso.pdf",
              date: "26/11/2024",
            },
          ];
        }
        if (path === "/v3/E/123/espacestravail.awp") {
          return [{ id: 314, titre: "Français", cloud: true, estMembre: true }];
        }
        if (path === "/v3/cloud/W/314.awp") {
          return [
            {
              type: "file",
              id: "fichier-98765",
              libelle: "cours.pdf",
              date: "26/11/2024",
            },
          ];
        }
        return [];
      }),
    } as unknown as EcoledirecteSession;

    const files = await getEcoledirecteFiles(session, ["cloud", "workspaces"]);

    expect(files).toHaveLength(2);
    const [personal, workspace] = files;
    expect(JSON.parse(personal!.attachment.ref ?? "")).toEqual({
      source: "cloud",
      id: "\\\\CLOUD08\\cloud\\0921365J\\E\\12345\\perso.pdf",
      type: "CLOUD",
      entityId: 123,
      entityType: "E",
    });
    // L'id du fichier ne suit pas la forme UNC attendue : le
    // téléchargement ne peut pas deviner l'entité, elle est donc portée
    // dans la ref.
    expect(JSON.parse(workspace!.attachment.ref ?? "")).toEqual({
      source: "cloud",
      id: "fichier-98765",
      type: "CLOUD",
      entityId: 314,
      entityType: "W",
    });
  });
});
