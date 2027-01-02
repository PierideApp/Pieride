import { describe, expect, it, vi } from "vitest";

import { htmlImages } from "./html";

/**
 * Le vrai `DOMParser` est celui du navigateur : le test ne simule que le strict
 * minimum dont `htmlImages` a besoin (`querySelectorAll`, `getAttribute`,
 * `closest`), pour vérifier sa logique de filtrage, pas l'analyse HTML.
 */
function fakeDocument(images: { src: string; alt?: string; link?: string }[]) {
  const elements = images.map(image => {
    const href = image.link;
    const linkElement =
      href === undefined
        ? null
        : {
            getAttribute: (name: string) => (name === "href" ? href : null),
          };
    return {
      getAttribute: (name: string) =>
        name === "src"
          ? image.src
          : name === "alt"
            ? (image.alt ?? null)
            : null,
      closest: (selector: string) =>
        selector === "a[href]" ? linkElement : null,
    };
  });
  vi.stubGlobal(
    "DOMParser",
    class {
      parseFromString() {
        return { body: { querySelectorAll: () => elements } };
      }
    }
  );
}

describe("htmlImages", () => {
  it("garde les images embarquées, avec leur texte alternatif et leur lien", () => {
    fakeDocument([
      {
        src: "data:image/png;base64,iVBORw0KGgo=",
        alt: "Affiche de Noël",
        link: "https://example.com/vente",
      },
      { src: "data:image/jpeg;base64,/9j/4AAQ==" },
    ]);
    expect(htmlImages("<p>Affiche</p>")).toEqual([
      {
        src: "data:image/png;base64,iVBORw0KGgo=",
        alt: "Affiche de Noël",
        link: "https://example.com/vente",
      },
      { src: "data:image/jpeg;base64,/9j/4AAQ==" },
    ]);
  });

  it("ignore les images distantes, que la CSP du shell bloquerait", () => {
    fakeDocument([
      { src: "https://api.ecoledirecte.com/v3/telechargement.awp?verbe=get" },
      { src: "data:image/png;base64,iVBORw0KGgo=" },
    ]);
    expect(htmlImages("<p>Affiche</p>")).toEqual([
      { src: "data:image/png;base64,iVBORw0KGgo=" },
    ]);
  });

  it("ignore un lien qui n'est pas une adresse web", () => {
    fakeDocument([
      {
        src: "data:image/png;base64,iVBORw0KGgo=",
        link: "javascript:alert(1)",
      },
    ]);
    expect(htmlImages("<p>Affiche</p>")).toEqual([
      { src: "data:image/png;base64,iVBORw0KGgo=" },
    ]);
  });

  it("ne retient rien d'un contenu sans image", () => {
    fakeDocument([]);
    expect(htmlImages("<p>Affiche</p>")).toEqual([]);
  });
});
