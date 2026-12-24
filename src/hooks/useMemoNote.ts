// Pense-bête (notes personnelles) du compte, lu depuis la base locale et relu après chaque synchro.
import { eq } from "drizzle-orm";

import { db } from "@/database";
import { memos, services } from "@/database/schema";
import type { ServiceKind } from "@/services/shared/models";
import { SERVICE_CAPABILITIES } from "@/services/shared/plugin";

import { Source, useQuery } from "./useQuery";

export interface MemoView {
  serviceId: string;
  service: ServiceKind;
  content: string;
  /** Vrai quand une modification locale n'a pas encore été envoyée au service. */
  dirty: boolean;
  updatedAt?: Date;
}

export async function loadMemo(accountId: string): Promise<MemoView | null> {
  const rows = await db
    .select({
      serviceId: services.id,
      service: services.kind,
      content: memos.content,
      dirty: memos.dirty,
      updatedAt: memos.updatedAt,
    })
    .from(services)
    .leftJoin(memos, eq(memos.serviceId, services.id))
    .where(eq(services.accountId, accountId));
  const row = rows.find(candidate =>
    SERVICE_CAPABILITIES[candidate.service].includes("MEMO")
  );
  if (!row) {
    return null;
  }
  return {
    serviceId: row.serviceId,
    service: row.service,
    content: row.content ?? "",
    dirty: row.dirty ?? false,
    updatedAt: row.updatedAt ?? undefined,
  };
}

const source = new Source<MemoView | null>("memo");

export function useMemoNote(accountId: string | undefined) {
  return useQuery(source, `${accountId}`, () =>
    accountId ? loadMemo(accountId) : Promise.resolve(null)
  );
}
