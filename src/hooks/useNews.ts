// Les actualités d'un compte, de la plus récente à la plus ancienne. Le contenu est ramené à
// du texte (les services l'envoient en HTML), ses images sont gardées à part : une actualité
// qui n'est qu'une image n'aurait sinon rien à afficher. Relues après chaque synchronisation.
import { desc, eq } from "drizzle-orm";

import { db } from "@/database";
import { news, services } from "@/database/schema";
import { type ContentImage, htmlImages, htmlToTextWithLinks } from "@/lib/html";
import type { News, ServiceKind } from "@/services/shared/models";

import { Source, useQuery } from "./useQuery";

/** Une actualité telle que l'app l'affiche ; `content` est du texte, `images` ses images. */
export interface NewsView extends News {
  serviceId: string;
  service: ServiceKind;
  images: ContentImage[];
}

export async function loadNews(accountId: string): Promise<NewsView[]> {
  const rows = await db
    .select({ item: news, service: services.kind })
    .from(news)
    .innerJoin(services, eq(services.id, news.serviceId))
    .where(eq(services.accountId, accountId))
    .orderBy(desc(news.date));
  return rows.map(({ item, service }) => ({
    ...item,
    title: item.title ?? undefined,
    category: item.category ?? undefined,
    content: htmlToTextWithLinks(item.content),
    images: htmlImages(item.content),
    service,
  }));
}

const source = new Source<NewsView[]>("news");

export function useNews(accountId: string | undefined) {
  return useQuery(source, `${accountId}`, () =>
    accountId ? loadNews(accountId) : Promise.resolve([])
  );
}
