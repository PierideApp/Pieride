// Texte d'un contenu HTML venant d'un service (consigne d'un devoir PRONOTE), pour l'afficher
// comme du texte : rien n'est jamais inséré en HTML. `DOMParser` donne un document inerte
// (aucun script exécuté, aucune image chargée).

/** Éléments qui passent à la ligne. */
const BLOCKS = "br, p, div, li, tr, h1, h2, h3, h4, h5, h6";

export function htmlToText(html: string): string {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  return bodyToText(body);
}

/** Texte d'une actualité, en conservant l'adresse des liens présents dans son HTML. */
export function htmlToTextWithLinks(html: string): string {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  for (const link of body.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href");
    if (!href) {
      continue;
    }
    let url: URL;
    try {
      url = new URL(href, "https://www.ecoledirecte.com");
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      continue;
    }
    const label = link.textContent?.trim();
    link.replaceWith(
      body.ownerDocument.createTextNode(
        label && label !== href && label !== url.href
          ? `${label} (${url.href})`
          : url.href
      )
    );
  }
  return bodyToText(body);
}

/** Une image embarquée dans le HTML d'une actualité, avec son lien éventuel. */
export interface ContentImage {
  /** Adresse de l'image, toujours une `data:` : la CSP du shell n'autorise que `data:` et `self`. */
  src: string;
  /** Texte alternatif, quand l'image en a un. */
  alt?: string;
  /** Lien qui enveloppe l'image, quand il y en a un. */
  link?: string;
}

/**
 * Images d'un contenu HTML venant d'un service (actualité ÉcoleDirecte) : seules
 * les images embarquées (`data:`) sont gardées, une adresse distante ne
 * s'afficherait pas sous la CSP du shell. Sans elles, une actualité qui n'est
 * qu'une image arrive vide à l'affichage.
 */
export function htmlImages(html: string): ContentImage[] {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const images: ContentImage[] = [];
  for (const image of body.querySelectorAll("img[src]")) {
    const src = image.getAttribute("src") ?? "";
    if (!src.startsWith("data:image/")) {
      continue;
    }
    const alt = image.getAttribute("alt")?.trim() || undefined;
    const parentLink = image.closest("a[href]");
    const href = parentLink?.getAttribute("href")?.trim() ?? "";
    let link: string | undefined;
    if (href) {
      try {
        const url = new URL(href, "https://www.ecoledirecte.com");
        if (url.protocol === "https:" || url.protocol === "http:") {
          link = url.href;
        }
      } catch {
        link = undefined;
      }
    }
    images.push({
      src,
      ...(alt !== undefined && { alt }),
      ...(link !== undefined && { link }),
    });
  }
  return images;
}

function bodyToText(body: HTMLElement): string {
  for (const element of body.querySelectorAll(BLOCKS)) {
    element.after("\n");
  }
  return (body.textContent ?? "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\s]*/g, "\n")
    .trim();
}
