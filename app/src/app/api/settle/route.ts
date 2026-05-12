/**
 * POST /api/settle
 * Body: { player: string, betId: string }
 *
 * Server-side bet settlement worker. Reads its keypair from
 * ~/.config/solana/id.json (PoC only — production would use a dedicated
 * settler keypair with limited permissions and pre-commit server_seed via hash).
 *
 * Settles the bet by revealing a randomly-generated server_seed.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { createHash, randomBytes } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import BN from "bn.js";

const RPC = process.env.NEXT_PUBLIC_RPC_ENDPOINT || "http://127.0.0.1:8899";
const VAULT_PROGRAM_ID = new PublicKey(
  "9fjfnD4g7TfhmbdcXAJCBzLy2Dem6spa1zExy75U1pKb"
);
const CASINO_PROGRAM_ID = new PublicKey(
  "AkvczapRmK9rGF4w2MXdTFhULtUo6fqkYpZeAEtbYEX3"
);

function discriminator(name: string): Buffer {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function loadSettler(): Keypair {
  const keyPath =
    process.env.SETTLER_KEYPAIR_PATH ||
    path.join(os.homedir(), ".config/solana/id.json");
  const raw = JSON.parse(fs.readFileSync(keyPath, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

export async function POST(req: NextRequest) {
  try {
    const { player, betId } = (await req.json()) as {
      player: string;
      betId: string;
    };
    if (!player || betId === undefined)
      return NextResponse.json(
        { error: "Missing player or betId" },
        { status: 400 }
      );

    const conn = new Connection(RPC, "confirmed");
    const settler = loadSettler();
    const playerKey = new PublicKey(player);
    const betIdBn = new BN(betId);
    const betIdBytes = betIdBn.toArrayLike(Buffer, "le", 8);

    const [casinoState] = PublicKey.findProgramAddressSync(
      [Buffer.from("casino_state")],
      CASINO_PROGRAM_ID
    );
    const [bankrollTreasury] = PublicKey.findProgramAddressSync(
      [Buffer.from("bankroll_treasury")],
      CASINO_PROGRAM_ID
    );
    const [betState] = PublicKey.findProgramAddressSync(
      [Buffer.from("bet"), playerKey.toBuffer(), betIdBytes],
      CASINO_PROGRAM_ID
    );
    const [betEscrow] = PublicKey.findProgramAddressSync(
      [Buffer.from("bet_escrow"), playerKey.toBuffer(), betIdBytes],
      CASINO_PROGRAM_ID
    );

    // Verify bet exists and is unsettled
    const betInfo = await conn.getAccountInfo(betState);
    if (!betInfo) {
      return NextResponse.json(
        { error: "Bet not found on-chain" },
        { status: 404 }
      );
    }
    // settled flag is at offset 8 + 32 + 8 + 8 + 1 + 1 + 32 + 8 = 98
    if (betInfo.data[98] === 1) {
      return NextResponse.json(
        { error: "Already settled", settled: true },
        { status: 200 }
      );
    }

    // Generate server seed (in production: pre-committed via hash before bet)
    const serverSeed = randomBytes(32);

    const data = Buffer.concat([
      discriminator("settle_dice_bet"),
      serverSeed,
    ]);

    const ix = new TransactionInstruction({
      programId: CASINO_PROGRAM_ID,
      keys: [
        { pubkey: settler.publicKey, isSigner: true, isWritable: false },
        { pubkey: casinoState, isSigner: false, isWritable: true },
        { pubkey: betState, isSigner: false, isWritable: true },
        { pubkey: playerKey, isSigner: false, isWritable: true },
        { pubkey: betEscrow, isSigner: false, isWritable: true },
        { pubkey: bankrollTreasury, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });

    const tx = new Transaction().add(ix);
    tx.feePayer = settler.publicKey;
    const blockhash = await conn.getLatestBlockhash();
    tx.recentBlockhash = blockhash.blockhash;
    tx.sign(settler);

    const sig = await conn.sendRawTransaction(tx.serialize());
    await conn.confirmTransaction(
      {
        signature: sig,
        blockhash: blockhash.blockhash,
        lastValidBlockHeight: blockhash.lastValidBlockHeight,
      },
      "confirmed"
    );

    // After settlement, try to sweep revenue if any pending
    let sweepSig: string | null = null;
    try {
      const casinoInfo = await conn.getAccountInfo(casinoState);
      if (casinoInfo) {
        // pending_gross_revenue is at offset 8 + 32 + 32 + 8 + 8 + 8 = 96
        const pending = new BN(casinoInfo.data.subarray(96, 104), "le");
        if (pending.gtn(0)) {
          sweepSig = await sweepRevenue(conn, settler);
        }
      }
    } catch (e) {
      console.warn("Sweep failed:", e);
    }

    return NextResponse.json({
      settled: true,
      signature: sig,
      serverSeed: serverSeed.toString("hex"),
      sweepSignature: sweepSig,
    });
  } catch (e: unknown) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    );
  }
}

async function sweepRevenue(
  conn: Connection,
  settler: Keypair
): Promise<string> {
  const [casinoState] = PublicKey.findProgramAddressSync(
    [Buffer.from("casino_state")],
    CASINO_PROGRAM_ID
  );
  const [bankrollTreasury] = PublicKey.findProgramAddressSync(
    [Buffer.from("bankroll_treasury")],
    CASINO_PROGRAM_ID
  );
  const [vaultState] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_state")],
    VAULT_PROGRAM_ID
  );
  const [solReserve] = PublicKey.findProgramAddressSync(
    [Buffer.from("sol_reserve")],
    VAULT_PROGRAM_ID
  );

  const data = discriminator("sweep_revenue_to_vault");
  const ix = new TransactionInstruction({
    programId: CASINO_PROGRAM_ID,
    keys: [
      { pubkey: settler.publicKey, isSigner: true, isWritable: false },
      { pubkey: casinoState, isSigner: false, isWritable: true },
      { pubkey: bankrollTreasury, isSigner: false, isWritable: true },
      { pubkey: vaultState, isSigner: false, isWritable: true },
      { pubkey: solReserve, isSigner: false, isWritable: true },
      { pubkey: VAULT_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
  const tx = new Transaction().add(ix);
  tx.feePayer = settler.publicKey;
  const bh = await conn.getLatestBlockhash();
  tx.recentBlockhash = bh.blockhash;
  tx.sign(settler);
  const sig = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction(
    {
      signature: sig,
      blockhash: bh.blockhash,
      lastValidBlockHeight: bh.lastValidBlockHeight,
    },
    "confirmed"
  );
  return sig;
}
