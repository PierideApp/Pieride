import { Link, Paper } from "@getpapillon/papicons";
import { describe, expect, it } from "vitest";

import type { Attachment } from "@/services/shared/models";

import { kindOf, typeOf } from "./attachmentKind";

const file = (name: string): Attachment => ({
  kind: "file",
  name,
  url: `https://exemple.fr/${name}`,
});

describe("typeOf", () => {
  it("rend l'extension en capitales, la dernière si le nom en a plusieurs", () => {
    expect(typeOf("devoir.pdf")).toBe("PDF");
    expect(typeOf("archive.tar.gz")).toBe("GZ");
  });

  it("ne rend rien sans extension, ni pour un fichier caché", () => {
    expect(typeOf("Makefile")).toBeUndefined();
    expect(typeOf(".gitignore")).toBeUndefined();
  });
});

describe("kindOf", () => {
  it.each([
    ["cours.docx", "word"],
    ["notes.txt", "word"],
    ["bilan.xlsx", "spreadsheet"],
    ["liste.csv", "spreadsheet"],
    ["expose.pptx", "presentation"],
    ["schema.png", "image"],
    ["photo.heic", "image"],
    ["page.html", "code"],
    ["config.json", "code"],
    ["dossier.zip", "archive"],
    ["sauvegarde.tar.gz", "archive"],
  ])("range %s dans « %s »", (name, type) => {
    expect(kindOf(file(name)).type).toBe(type);
  });

  it("ne tient pas compte de la casse de l'extension", () => {
    expect(kindOf(file("COURS.DOCX")).type).toBe("word");
    expect(kindOf(file("Photo.JpG")).type).toBe("image");
  });

  it("donne une icône différente à chaque genre", () => {
    const names = ["docx", "xlsx", "pptx", "png", "js", "zip", "pdf"];
    const icons = [
      Link,
      ...names.map(extension => kindOf(file(`a.${extension}`)).Icon),
    ];
    expect(new Set(icons).size).toBe(icons.length);
  });

  it("laisse « file » à un fichier inconnu, sans extension ou un PDF", () => {
    for (const name of ["devoir.pdf", "inconnu.xyz", "Makefile", ".env"]) {
      expect(kindOf(file(name))).toEqual({ type: "file", Icon: Paper });
    }
  });

  it("reconnaît un lien à son genre, pas à son nom", () => {
    expect(
      kindOf({ kind: "link", name: "cours.docx", url: "https://exemple.fr" })
    ).toEqual({ type: "link", Icon: Link });
  });
});
