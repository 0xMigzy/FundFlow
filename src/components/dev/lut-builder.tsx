"use client";

import { useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { toast } from "sonner";
import { cn } from "cn";

import { transactionFromBase64, waitForConfirmation } from "@/components/hedge/send";
import { Button } from "@/components/ui/button";
import { CANCELLED_MESSAGE, isWalletRejection, solscanTransactionUrl } from "@/lib/hedge-flow";
import { formatInteger, formatUnits } from "@/lib/math";

type Plan = {
  lookupTable: string;
  transactions: string[];
  adding: number;
  total: number;
  existing: boolean;
  rentLamports: number;
  lastValidBlockHeight: number;
};

type State =
  | { step: "idle" }
  | { step: "building" }
  | { step: "ready"; plan: Plan }
  | { step: "sending"; plan: Plan; sent: string[] }
  | { step: "done"; plan: Plan; sent: string[] }
  | { step: "error"; message: string; plan?: Plan; sent?: string[] };

const CARD = "flex flex-col gap-3 rounded-[14px] border bg-card p-5 shadow-sm";

/** Builds, signs (in the wallet) and sends the lookup table transactions one after another. */
export function LutBuilder({ configured }: { configured: string | null }) {
  const { publicKey, signAllTransactions } = useWallet();
  const { connection } = useConnection();
  const { setVisible } = useWalletModal();
  const [state, setState] = useState<State>({ step: "idle" });

  const build = async () => {
    if (!publicKey) return;
    setState({ step: "building" });
    try {
      const res = await fetch("/api/dev/lut", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authority: publicKey.toBase58() }),
      });
      const body: unknown = await res.json();
      if (!res.ok || typeof body !== "object" || body === null || !("transactions" in body)) {
        const message = typeof body === "object" && body !== null && "error" in body ? String(body.error) : "Couldn't build the transactions.";
        return setState({ step: "error", message });
      }
      // Our own dev route's answer.
      setState({ step: "ready", plan: body as Plan });
    } catch {
      setState({ step: "error", message: "Couldn't reach FundFlow." });
    }
  };

  const signAndSend = async (plan: Plan) => {
    if (!signAllTransactions) return setState({ step: "error", message: "This wallet can't sign transactions here.", plan });
    let signed;
    try {
      signed = await signAllTransactions(plan.transactions.map(transactionFromBase64));
    } catch (error) {
      return setState({ step: "error", message: isWalletRejection(error) ? CANCELLED_MESSAGE : "Your wallet couldn't sign.", plan });
    }
    const sent: string[] = [];
    setState({ step: "sending", plan, sent });
    // In order: the table must exist before it can be extended.
    for (const [i, tx] of signed.entries()) {
      try {
        const signature = await connection.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed", maxRetries: 3 });
        sent.push(signature);
        setState({ step: "sending", plan, sent: [...sent] });
        const outcome = await waitForConfirmation(connection, signature, plan.lastValidBlockHeight, new AbortController().signal);
        if (outcome !== "landed") {
          const why = outcome === "reverted" ? "failed on-chain" : "expired before it landed";
          return setState({ step: "error", message: `Transaction ${i + 1} of ${signed.length} ${why}; the ones after it weren't sent.`, plan, sent });
        }
      } catch {
        return setState({ step: "error", message: `Transaction ${i + 1} of ${signed.length} wasn't accepted; the ones after it weren't sent.`, plan, sent });
      }
    }
    setState({ step: "done", plan, sent });
  };

  if (!publicKey) {
    return (
      <div className={CARD}>
        <p>Connect the wallet that will own the table. It signs every transaction; FundFlow never sees a private key.</p>
        <Button className="h-11 self-start" onClick={() => setVisible(true)}>
          Connect wallet
        </Button>
      </div>
    );
  }

  const plan = "plan" in state ? state.plan : undefined;
  const sent = "sent" in state ? (state.sent ?? []) : [];
  return (
    <div className="flex flex-col gap-4">
      <div className={CARD}>
        <p>
          {configured
            ? `NEXT_PUBLIC_PHOENIX_LUT is ${configured}. Building adds only the Phoenix accounts it's missing.`
            : "No table yet: building creates a new one owned by this wallet."}
        </p>
        <Button className="h-11 self-start" onClick={build} disabled={state.step === "building" || state.step === "sending"}>
          {state.step === "building" ? "Building…" : "Build transactions"}
        </Button>
      </div>

      {plan && (
        <div className={CARD}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-muted-foreground">Table</dt>
            <dd className="font-mono text-[13px] break-all">{plan.lookupTable}</dd>
            <dt className="text-muted-foreground">Adds</dt>
            <dd>
              {formatInteger(plan.adding)} of {formatInteger(plan.total)} Phoenix accounts
            </dd>
            <dt className="text-muted-foreground">Rent when full</dt>
            <dd>≈ {formatUnits(BigInt(plan.rentLamports), 9)} SOL, held by the table</dd>
            <dt className="text-muted-foreground">Transactions</dt>
            <dd>{formatInteger(plan.transactions.length)}, sent one after another</dd>
          </dl>
          {state.step === "ready" && plan.transactions.length > 0 && (
            <Button className="h-11 self-start" onClick={() => signAndSend(plan)}>
              Sign {formatInteger(plan.transactions.length)} transactions in wallet
            </Button>
          )}
          {state.step === "ready" && plan.transactions.length === 0 && <p role="status">The table already holds every Phoenix account.</p>}
        </div>
      )}

      {sent.length > 0 && (
        <ol className={cn(CARD, "list-decimal pl-9")} aria-label="Sent transactions">
          {sent.map((s) => (
            <li key={s}>
              <a href={solscanTransactionUrl(s)} target="_blank" rel="noopener noreferrer" className="font-mono text-[13px] underline">
                {s.slice(0, 16)}…<span className="sr-only"> on Solscan (opens in a new tab)</span>
              </a>
            </li>
          ))}
        </ol>
      )}

      {state.step === "sending" && <p role="status">Sending {formatInteger(sent.length)} of {formatInteger(state.plan.transactions.length)}…</p>}
      {state.step === "error" && (
        <p role="alert" className="rounded-lg bg-muted px-3 py-2.5">
          {state.message}
        </p>
      )}
      {(state.step === "done" || (state.step === "error" && sent.length > 0 && plan && !plan.existing)) && plan && (
        <EnvLine table={plan.lookupTable} partial={state.step === "error"} />
      )}
    </div>
  );
}

function EnvLine({ table, partial }: { table: string; partial: boolean }) {
  const line = `NEXT_PUBLIC_PHOENIX_LUT=${table}`;
  return (
    <div className={CARD}>
      <p role="status" className="font-medium">
        {partial ? "The table exists but isn't full yet." : "The table is ready."} Add this line to .env.local and to the
        Vercel project, then redeploy{partial ? " and build again here to add the rest" : ""}:
      </p>
      <pre className="overflow-x-auto rounded-lg bg-muted px-3 py-2.5 font-mono text-[13px]">{line}</pre>
      <Button
        variant="outline"
        className="h-11 self-start"
        onClick={() => navigator.clipboard.writeText(line).then(() => toast.success("Copied"), () => toast.error("Couldn't copy"))}
      >
        Copy line
      </Button>
    </div>
  );
}
