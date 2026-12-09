import { isAddress, type Blockhash } from "@solana/kit";
import { z } from "zod";

import { fetchLookupTable, lookupTableAddress } from "@/lib/hedge-deps";
import { buildLookupTableTransactions } from "@/lib/lookup-table";
import { phoenixStaticAccounts } from "@/lib/phoenix-sdk";
import { PlainError, rpcCall } from "@/lib/solana-rpc";

// Development only (404 in production): POST /api/dev/lut { authority } → the
// unsigned transactions that create FundFlow's Phoenix lookup table, or add
// what NEXT_PUBLIC_PHOENIX_LUT is missing, for the owner to sign on /dev/lut.

const LOOKUP_TABLE_HEADER_BYTES = 56;

export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production") return new Response(null, { status: 404 });
  const parsed = z.object({ authority: z.string().refine(isAddress) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success || !isAddress(parsed.data.authority)) return Response.json({ error: "Expected { authority }" }, { status: 400 });
  const authority = parsed.data.authority;

  try {
    const existing = lookupTableAddress();
    const [addresses, latest] = await Promise.all([
      phoenixStaticAccounts(),
      rpcCall(
        "getLatestBlockhash",
        [{ commitment: "confirmed" }],
        z.object({ value: z.object({ blockhash: z.string(), lastValidBlockHeight: z.number() }) })
      ),
    ]);
    const blockhash = { blockhash: latest.value.blockhash as Blockhash, lastValidBlockHeight: BigInt(latest.value.lastValidBlockHeight) };

    let table: Parameters<typeof buildLookupTableTransactions>[0]["table"];
    if (existing) {
      const loaded = await fetchLookupTable(existing);
      if (!loaded) throw new PlainError(`NEXT_PUBLIC_PHOENIX_LUT (${existing}) isn't a lookup table on mainnet.`);
      if (loaded.authority !== authority) {
        throw new PlainError(`The table at NEXT_PUBLIC_PHOENIX_LUT belongs to ${loaded.authority ?? "nobody (frozen)"}; connect that wallet to extend it.`);
      }
      table = { kind: "existing", address: existing, addresses: loaded.addresses };
    } else {
      // CreateLookupTable needs a recent slot; finalized is recent and can't be rolled back.
      const slot = await rpcCall("getSlot", [{ commitment: "finalized" }], z.number());
      table = { kind: "new", recentSlot: BigInt(slot) };
    }

    const plan = await buildLookupTableTransactions({ authority, blockhash, addresses, table });
    const rentLamports = await rpcCall(
      "getMinimumBalanceForRentExemption",
      [LOOKUP_TABLE_HEADER_BYTES + 32 * addresses.length],
      z.number()
    );
    return Response.json(
      {
        ...plan,
        existing: Boolean(existing),
        total: addresses.length,
        rentLamports,
        lastValidBlockHeight: latest.value.lastValidBlockHeight,
      },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (error) {
    const message = error instanceof PlainError ? error.message : "Couldn't build the lookup table transactions.";
    if (!(error instanceof PlainError)) console.error("Lookup table build failed:", error instanceof Error ? error.message : error);
    return Response.json({ error: message }, { status: 502 });
  }
}
