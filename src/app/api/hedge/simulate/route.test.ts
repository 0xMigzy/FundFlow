import { address, type Address } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as hedgeDeps from "@/lib/hedge-deps";

import solBuildJson from "@/lib/__fixtures__/hedge/jupiter-build-sol.json";
import lutJson from "@/lib/__fixtures__/hedge/phoenix-lut-addresses.json";
import phoenixJson from "@/lib/__fixtures__/hedge/phoenix-hedge-ixs-sol.json";
import okSim from "@/lib/__fixtures__/hedge/simulation-hedge-ok.json";
import {
  assembleHedge,
  computeUnitPriceOf,
  instructionFromJson,
  jupiterLookupTables,
  jupiterSwapInstructions,
  parseJupiterBuild,
  type SimulationResult,
} from "@/lib/hedge-tx";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: () => null }));
const rpc = vi.hoisted(() => ({
  isBlockhashValid: vi.fn<(blockhash: string) => Promise<boolean>>(),
  simulateTransaction: vi.fn<(transaction: string) => Promise<SimulationResult>>(),
  jupiterDexLabel: vi.fn<(programId: string) => Promise<string | null>>(),
}));
vi.mock("@/lib/hedge-deps", async (importOriginal) => ({ ...(await importOriginal<typeof hedgeDeps>()), ...rpc }));

// vi.mock is hoisted above this import, so the route sees the stand-ins.
import { POST } from "./route";

// The recorded $10 SOL hedge (9 Dec 2026), as POST /api/hedge returns it.
const PAYER = address("D4oyhJpW2FiGazJf1VcFmDGpB7U4XS5LFmoCuoZDyevJ");
const jupiter = parseJupiterBuild(solBuildJson);
const built = assembleHedge({
  payer: PAYER,
  blockhash: jupiter.blockhash,
  swap: jupiterSwapInstructions(jupiter),
  phoenix: phoenixJson.instructions.map(instructionFromJson),
  computeUnitLimit: 453_552,
  computeUnitPrice: computeUnitPriceOf(jupiter),
  loadedAccountsDataLimit: 14_784_146,
  lookupTables: { ...jupiterLookupTables(jupiter), [address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu")]: lutJson.addresses.map((a) => address(a)) } as Record<
    Address,
    Address[]
  >,
});
if (!built.ok) throw new Error(built.message);
const { transaction, legs } = built;
const WHIRLPOOL = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

const check = (body: object) =>
  POST(new Request("https://fundflow.test/api/hedge/simulate", { method: "POST", body: JSON.stringify({ transaction, legs, ...body }) }));
const loggedChecks = (calls: unknown[][]) => calls.map(([line]) => JSON.parse(String(line))).filter((l: { event?: string }) => l.event === "hedge.check");

describe("POST /api/hedge/simulate", () => {
  beforeEach(() => {
    rpc.isBlockhashValid.mockResolvedValue(true);
    rpc.simulateTransaction.mockResolvedValue(okSim);
    rpc.jupiterDexLabel.mockResolvedValue(null);
  });
  afterEach(() => vi.restoreAllMocks());

  it("refuses as expired when the transaction's own blockhash is no longer valid, even if it simulates", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    rpc.isBlockhashValid.mockResolvedValue(false);
    const res = await check({ flow: "open", step: "openSpot", quotedAt: Date.now() - 45_000 });
    expect(await res.json()).toEqual({ ok: false, expired: true, reason: "expired", message: "The quote expired." });
    expect(rpc.isBlockhashValid).toHaveBeenCalledWith(jupiter.blockhash.blockhash);
    const [logged, ...more] = loggedChecks(info.mock.calls);
    expect(more).toEqual([]);
    expect(logged).toMatchObject({ flow: "open", step: "openSpot", bytes: built.bytes, accounts: built.accounts, blockhashValid: false });
    expect(logged.quoteAgeMs).toBeGreaterThanOrEqual(45_000);
  });

  it("passes a valid transaction whose simulation passes", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const res = await check({});
    expect(await res.json()).toEqual({ ok: true, unitsConsumed: 302_368, loadedAccountsDataSize: null });
  });

  it("names the DEX of a pool that failed inside the swap, for the next build to exclude", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    rpc.jupiterDexLabel.mockImplementation(async (id) => (id === WHIRLPOOL ? "Whirlpool" : null));
    rpc.simulateTransaction.mockResolvedValue({
      err: { InstructionError: [4, { Custom: 6023 }] },
      logs: [
        `Program ${JUP} invoke [1]`,
        `Program ${WHIRLPOOL} invoke [2]`,
        `Program ${WHIRLPOOL} failed: custom program error: 0x1787`,
        `Program ${JUP} failed: custom program error: 0x1787`,
      ],
      unitsConsumed: 60_291,
    });
    const res = await check({ flow: "open", step: "openSpot" });
    expect(await res.json()).toEqual({
      ok: false,
      expired: false,
      reason: "routeFailed",
      excludeDex: "Whirlpool",
      message: "Pool route failed, trying another route. A pool on Jupiter's route (whir…tyCc) failed.",
    });
  });

  it("reads Phoenix errors on a close as the position having changed", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    rpc.simulateTransaction.mockResolvedValue({ err: { InstructionError: [8, { Custom: 0x6004 }] }, logs: [], unitsConsumed: 0 });
    const res = await check({ flow: "close", step: "closeShort" });
    expect(await res.json()).toMatchObject({ ok: false, reason: "positionChanged", message: expect.stringMatching(/^Position changed on Phoenix\./) });
  });
});
