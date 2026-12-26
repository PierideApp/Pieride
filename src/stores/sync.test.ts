import { describe, expect, it, vi } from "vitest";

import { MANUAL_SYNC_INTERVAL } from "@/services/account-manager";

import { type SyncTarget, useSyncStore } from "./sync";

const { refreshAll, allowAuthRetries, takeChanges, announce } = vi.hoisted(
  () => ({
    refreshAll: vi.fn(),
    allowAuthRetries: vi.fn(),
    takeChanges: vi.fn(async (accountId: string) => [accountId]),
    announce: vi.fn(async () => undefined),
  })
);
vi.mock("@/services", () => ({
  accountManager: { refreshAll, allowAuthRetries, takeChanges },
}));
vi.mock("@/app/notices", () => ({ announce }));

const camille: SyncTarget = { accountId: "camille", capabilities: ["NEWS"] };
const lou: SyncTarget = { accountId: "lou", capabilities: [] };

const settled = () =>
  vi.waitFor(() => expect(useSyncStore.getState().syncing).toBe(false));

describe("syncNow", () => {
  it("n'accepte qu'un `Ctrl R` toutes les 5 minutes, même quand la synchro échoue", async () => {
    refreshAll.mockRejectedValue(new Error("ServiceUnavailable"));
    const { syncNow } = useSyncStore.getState();
    syncNow(camille, 0);
    await settled();
    syncNow(camille, MANUAL_SYNC_INTERVAL - 1);
    expect(useSyncStore.getState().refusedAt).toBe(MANUAL_SYNC_INTERVAL - 1);
    expect(refreshAll).toHaveBeenCalledOnce();
    // Un `Ctrl R` accepté lève l'attente des connexions, un refusé non.
    expect(allowAuthRetries).toHaveBeenCalledOnce();
    syncNow(camille, MANUAL_SYNC_INTERVAL);
    await settled();
    expect(refreshAll).toHaveBeenCalledTimes(2);
    expect(refreshAll).toHaveBeenLastCalledWith(
      "camille",
      ["NEWS"],
      expect.any(Date),
      MANUAL_SYNC_INTERVAL
    );
  });
});

describe("sync", () => {
  it("synchronise chaque compte, même quand l'un échoue", async () => {
    refreshAll
      .mockReset()
      .mockRejectedValueOnce(new Error("base"))
      .mockResolvedValue(undefined);
    await useSyncStore.getState().sync([camille, lou]);
    expect(refreshAll.mock.calls.map(([id]: unknown[]) => id)).toEqual([
      "camille",
      "lou",
    ]);
    expect(useSyncStore.getState()).toMatchObject({
      syncing: false,
      failed: true,
    });
  });

  it("annonce les nouveautés de chaque compte, sans bloquer la synchro en cas d'échec", async () => {
    refreshAll.mockReset().mockResolvedValue(undefined);
    announce.mockReset().mockRejectedValueOnce(new Error("système"));
    await useSyncStore.getState().sync([camille, lou]);
    expect(announce.mock.calls).toEqual([
      ["camille", ["camille"]],
      ["lou", ["lou"]],
    ]);
    expect(useSyncStore.getState()).toMatchObject({
      syncing: false,
      failed: false,
    });
  });

  it("relance à la fin la synchro demandée pendant une autre", async () => {
    refreshAll.mockReset().mockResolvedValue(undefined);
    const { sync } = useSyncStore.getState();
    const first = sync([camille]);
    void sync([{ accountId: "camille", capabilities: ["GRADES"] }]);
    await first;
    await settled();
    expect(
      refreshAll.mock.calls.map(([, capabilities]: unknown[]) => capabilities)
    ).toEqual([["NEWS"], ["GRADES"]]);
  });
});
