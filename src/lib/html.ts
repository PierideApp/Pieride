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

function bodyToText(body: HTMLElement): string {
  for (const element of body.querySelectorAll(BLOCKS)) {
    element.after("\n");
  }
  return (body.textContent ?? "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\s]*/g, "\n")
    .trim();
}
