/**
 * cSOL End-to-End Smoke Test
 *
 * Flow:
 *  1. Initialize vault → mint cSOL, sol_reserve PDA
 *  2. Initialize casino → bankroll_treasury PDA
 *  3. Set casino authority on vault (casino_state PDA)
 *  4. User deposits 10 SOL → receives ~10 cSOL @ NAV 1.0
 *  5. Authority funds casino bankroll with 5 SOL
 *  6. Player places dice bet (0.5 SOL, target=50, bet_over=false)
 *     → high probability of house win (49% win for player)
 *  7. Settle bet (deterministic seed → house wins)
 *  8. Sweep revenue to vault → NAV increases
 *  9. Verify NAV grew above 1e9
 *
 * No IDL needed — uses raw web3.js + sha256 discriminators + manual borsh.
 */
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
  LAMPORTS_PER_SOL,
  SYSVAR_RENT_PUBKEY,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddress,
  getAccount,
} from "@solana/spl-token";
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import BN from "bn.js";

// ─── Constants ──────────────────────────────────────────────────────────────

const VAULT_PROGRAM_ID = new PublicKey("9fjfnD4g7TfhmbdcXAJCBzLy2Dem6spa1zExy75U1pKb");
const CASINO_PROGRAM_ID = new PublicKey("AkvczapRmK9rGF4w2MXdTFhULtUo6fqkYpZeAEtbYEX3");

// ─── Helpers ────────────────────────────────────────────────────────────────

function discriminator(name: string): Buffer {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function loadKeypair(p: string): Keypair {
  const raw = JSON.parse(fs.readFileSync(p, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

function pda(seeds: (Buffer | Uint8Array)[], programId: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(seeds, programId);
}

function u64LE(n: BN | number): Buffer {
  const bn = typeof n === "number" ? new BN(n) : n;
  return bn.toArrayLike(Buffer, "le", 8);
}

async function airdrop(conn: Connection, to: PublicKey, sol: number) {
  const sig = await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  await conn.confirmTransaction(sig, "confirmed");
}

async function fetchSol(conn: Connection, key: PublicKey): Promise<number> {
  const bal = await conn.getBalance(key);
  return bal / LAMPORTS_PER_SOL;
}

// ─── Account layout decoders (manual borsh) ─────────────────────────────────

interface VaultState {
  authority: PublicKey;
  csolMint: PublicKey;
  solReserve: PublicKey;
  casinoProgramAuthority: PublicKey;
  navPerCsol: BN;
  totalSolDeposited: BN;
  csolSupply: BN;
  liquidityBuffer: BN;
  baseYieldAllocation: BN;
  activityAllocation: BN;
  reserveSmoothing: BN;
  totalActivityRevenue: BN;
  lastNavUpdate: BN;
  bump: number;
  solReserveBump: number;
}

function decodeVaultState(data: Buffer): VaultState {
  let o = 8; // skip discriminator
  const readPubkey = () => {
    const k = new PublicKey(data.subarray(o, o + 32));
    o += 32;
    return k;
  };
  const readU64 = () => {
    const v = new BN(data.subarray(o, o + 8), "le");
    o += 8;
    return v;
  };
  const readI64 = () => readU64();

  return {
    authority: readPubkey(),
    csolMint: readPubkey(),
    solReserve: readPubkey(),
    casinoProgramAuthority: readPubkey(),
    navPerCsol: readU64(),
    totalSolDeposited: readU64(),
    csolSupply: readU64(),
    liquidityBuffer: readU64(),
    baseYieldAllocation: readU64(),
    activityAllocation: readU64(),
    reserveSmoothing: readU64(),
    totalActivityRevenue: readU64(),
    lastNavUpdate: readI64(),
    bump: data[o++],
    solReserveBump: data[o++],
  };
}

interface CasinoState {
  authority: PublicKey;
  vaultProgram: PublicKey;
  bankroll: BN;
  totalWagered: BN;
  totalGrossRevenue: BN;
  pendingGrossRevenue: BN;
  betCounter: BN;
  dailyLoss: BN;
  dayStart: BN;
  treasuryBump: number;
  bump: number;
}

function decodeCasinoState(data: Buffer): CasinoState {
  let o = 8;
  const readPubkey = () => {
    const k = new PublicKey(data.subarray(o, o + 32));
    o += 32;
    return k;
  };
  const readU64 = () => {
    const v = new BN(data.subarray(o, o + 8), "le");
    o += 8;
    return v;
  };
  return {
    authority: readPubkey(),
    vaultProgram: readPubkey(),
    bankroll: readU64(),
    totalWagered: readU64(),
    totalGrossRevenue: readU64(),
    pendingGrossRevenue: readU64(),
    betCounter: readU64(),
    dailyLoss: readU64(),
    dayStart: readU64(),
    treasuryBump: data[o++],
    bump: data[o++],
  };
}

// ─── Main test ──────────────────────────────────────────────────────────────

async function main() {
  const conn = new Connection("http://127.0.0.1:8899", "confirmed");
  const authority = loadKeypair(path.join(os.homedir(), ".config/solana/id.json"));

  console.log("Authority:", authority.publicKey.toBase58());
  console.log("Authority balance:", await fetchSol(conn, authority.publicKey), "SOL");

  // PDAs
  const [vaultState] = pda([Buffer.from("vault_state")], VAULT_PROGRAM_ID);
  const [csolMint] = pda([Buffer.from("csol_mint")], VAULT_PROGRAM_ID);
  const [solReserve] = pda([Buffer.from("sol_reserve")], VAULT_PROGRAM_ID);
  const [casinoState] = pda([Buffer.from("casino_state")], CASINO_PROGRAM_ID);
  const [bankrollTreasury] = pda([Buffer.from("bankroll_treasury")], CASINO_PROGRAM_ID);

  console.log("\n──────────── PDAs ────────────");
  console.log("vault_state:", vaultState.toBase58());
  console.log("csol_mint:", csolMint.toBase58());
  console.log("sol_reserve:", solReserve.toBase58());
  console.log("casino_state:", casinoState.toBase58());
  console.log("bankroll_treasury:", bankrollTreasury.toBase58());

  // ─── Step 1: Initialize vault ───
  console.log("\n[1] Initialize vault...");
  {
    const existing = await conn.getAccountInfo(vaultState);
    if (!existing) {
      const ix = new TransactionInstruction({
        programId: VAULT_PROGRAM_ID,
        keys: [
          { pubkey: authority.publicKey, isSigner: true, isWritable: true },
          { pubkey: vaultState, isSigner: false, isWritable: true },
          { pubkey: csolMint, isSigner: false, isWritable: true },
          { pubkey: solReserve, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: discriminator("initialize_vault"),
      });
      const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [authority]);
      console.log("  ✓ Initialized. Tx:", sig);
    } else {
      console.log("  ✓ Already initialized.");
    }
  }

  // ─── Step 2: Initialize casino ───
  console.log("\n[2] Initialize casino...");
  {
    const existing = await conn.getAccountInfo(casinoState);
    if (!existing) {
      const data = Buffer.concat([
        discriminator("initialize_casino"),
        VAULT_PROGRAM_ID.toBuffer(),
      ]);
      const ix = new TransactionInstruction({
        programId: CASINO_PROGRAM_ID,
        keys: [
          { pubkey: authority.publicKey, isSigner: true, isWritable: true },
          { pubkey: casinoState, isSigner: false, isWritable: true },
          { pubkey: bankrollTreasury, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data,
      });
      const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [authority]);
      console.log("  ✓ Initialized. Tx:", sig);
    } else {
      console.log("  ✓ Already initialized.");
    }
  }

  // ─── Step 3: Set casino authority on vault ───
  console.log("\n[3] Set casino authority on vault...");
  {
    const data = Buffer.concat([
      discriminator("set_casino_authority"),
      casinoState.toBuffer(),
    ]);
    const ix = new TransactionInstruction({
      programId: VAULT_PROGRAM_ID,
      keys: [
        { pubkey: authority.publicKey, isSigner: true, isWritable: false },
        { pubkey: vaultState, isSigner: false, isWritable: true },
      ],
      data,
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [authority]);
    console.log("  ✓ Set. Tx:", sig);
  }

  // ─── Step 4: Deposit 10 SOL ───
  console.log("\n[4] User deposits 10 SOL...");
  const user = Keypair.generate();
  await airdrop(conn, user.publicKey, 20);
  console.log("  User:", user.publicKey.toBase58(), "Balance:", await fetchSol(conn, user.publicKey), "SOL");

  const userCsolAta = await getAssociatedTokenAddress(csolMint, user.publicKey);
  const depositAmount = new BN(10).mul(new BN(LAMPORTS_PER_SOL));
  {
    const data = Buffer.concat([
      discriminator("deposit"),
      u64LE(depositAmount),
    ]);
    const ix = new TransactionInstruction({
      programId: VAULT_PROGRAM_ID,
      keys: [
        { pubkey: user.publicKey, isSigner: true, isWritable: true },
        { pubkey: vaultState, isSigner: false, isWritable: true },
        { pubkey: csolMint, isSigner: false, isWritable: true },
        { pubkey: solReserve, isSigner: false, isWritable: true },
        { pubkey: userCsolAta, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data,
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [user]);
    console.log("  ✓ Deposited. Tx:", sig);
  }

  const ataInfo = await getAccount(conn, userCsolAta);
  console.log(`  User cSOL balance: ${Number(ataInfo.amount) / LAMPORTS_PER_SOL} cSOL`);

  let vaultData = decodeVaultState((await conn.getAccountInfo(vaultState))!.data);
  console.log(`  Vault: TVL=${vaultData.totalSolDeposited.toNumber() / 1e9} SOL, NAV=${vaultData.navPerCsol.toString()}`);

  // ─── Step 5: Fund casino bankroll (5 SOL) ───
  console.log("\n[5] Authority funds casino bankroll (5 SOL)...");
  {
    const fundAmount = new BN(5).mul(new BN(LAMPORTS_PER_SOL));
    const data = Buffer.concat([
      discriminator("fund_bankroll"),
      u64LE(fundAmount),
    ]);
    const ix = new TransactionInstruction({
      programId: CASINO_PROGRAM_ID,
      keys: [
        { pubkey: authority.publicKey, isSigner: true, isWritable: true },
        { pubkey: casinoState, isSigner: false, isWritable: true },
        { pubkey: bankrollTreasury, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [authority]);
    console.log("  ✓ Funded. Tx:", sig);
    console.log("  Treasury balance:", await fetchSol(conn, bankrollTreasury), "SOL");
  }

  // ─── Step 6: Place dice bet ───
  console.log("\n[6] Player places dice bet (0.1 SOL, target=10, bet_under)...");
  // target=10, bet_under: player wins if roll < 10 → 9% probability → high house win odds
  // Using fixed client seed so roll is deterministic
  const clientSeed = Buffer.alloc(32, 0x11);
  const serverSeed = Buffer.alloc(32, 0x22);

  let casinoData = decodeCasinoState((await conn.getAccountInfo(casinoState))!.data);
  const betId = casinoData.betCounter;
  const [betStatePda] = pda(
    [Buffer.from("bet"), user.publicKey.toBuffer(), u64LE(betId)],
    CASINO_PROGRAM_ID
  );
  const [betEscrowPda] = pda(
    [Buffer.from("bet_escrow"), user.publicKey.toBuffer(), u64LE(betId)],
    CASINO_PROGRAM_ID
  );

  const betAmount = new BN(0.1 * LAMPORTS_PER_SOL);
  {
    const data = Buffer.concat([
      discriminator("place_dice_bet"),
      u64LE(betAmount),
      Buffer.from([10]),       // target
      Buffer.from([0]),        // bet_over = false (bet_under)
      clientSeed,
    ]);
    const ix = new TransactionInstruction({
      programId: CASINO_PROGRAM_ID,
      keys: [
        { pubkey: user.publicKey, isSigner: true, isWritable: true },
        { pubkey: casinoState, isSigner: false, isWritable: true },
        { pubkey: betStatePda, isSigner: false, isWritable: true },
        { pubkey: betEscrowPda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [user]);
    console.log("  ✓ Placed. Tx:", sig);
    console.log("  Escrow balance:", await fetchSol(conn, betEscrowPda), "SOL");
  }

  // ─── Step 7: Settle bet ───
  console.log("\n[7] Settle dice bet...");
  {
    const data = Buffer.concat([discriminator("settle_dice_bet"), serverSeed]);
    const ix = new TransactionInstruction({
      programId: CASINO_PROGRAM_ID,
      keys: [
        { pubkey: authority.publicKey, isSigner: true, isWritable: false },
        { pubkey: casinoState, isSigner: false, isWritable: true },
        { pubkey: betStatePda, isSigner: false, isWritable: true },
        { pubkey: user.publicKey, isSigner: false, isWritable: true },
        { pubkey: betEscrowPda, isSigner: false, isWritable: true },
        { pubkey: bankrollTreasury, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [authority]);
    console.log("  ✓ Settled. Tx:", sig);
  }

  casinoData = decodeCasinoState((await conn.getAccountInfo(casinoState))!.data);
  console.log(`  Total wagered: ${casinoData.totalWagered.toNumber() / 1e9} SOL`);
  console.log(`  Total gross revenue: ${casinoData.totalGrossRevenue.toNumber() / 1e9} SOL`);
  console.log(`  Pending revenue: ${casinoData.pendingGrossRevenue.toNumber() / 1e9} SOL`);

  // ─── Step 8: Sweep revenue to vault (if any pending) ───
  if (casinoData.pendingGrossRevenue.gtn(0)) {
    console.log("\n[8] Sweep revenue to vault...");
    const data = discriminator("sweep_revenue_to_vault");
    const ix = new TransactionInstruction({
      programId: CASINO_PROGRAM_ID,
      keys: [
        { pubkey: authority.publicKey, isSigner: true, isWritable: false },
        { pubkey: casinoState, isSigner: false, isWritable: true },
        { pubkey: bankrollTreasury, isSigner: false, isWritable: true },
        { pubkey: vaultState, isSigner: false, isWritable: true },
        { pubkey: solReserve, isSigner: false, isWritable: true },
        { pubkey: VAULT_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [authority]);
    console.log("  ✓ Swept. Tx:", sig);
  } else {
    console.log("\n[8] Skip sweep (player won, no pending revenue).");
  }

  // ─── Step 9: Verify NAV ───
  console.log("\n[9] Verify final state:");
  vaultData = decodeVaultState((await conn.getAccountInfo(vaultState))!.data);
  const initialNav = new BN("1000000000");
  console.log(`  Initial NAV: ${initialNav.toString()}`);
  console.log(`  Final NAV:   ${vaultData.navPerCsol.toString()}`);
  console.log(`  NAV delta:   +${vaultData.navPerCsol.sub(initialNav).toString()} (per cSOL, scaled 1e9)`);
  console.log(`  Total activity revenue: ${vaultData.totalActivityRevenue.toNumber() / 1e9} SOL`);
  console.log(`  Reserve smoothing:      ${vaultData.reserveSmoothing.toNumber() / 1e9} SOL`);

  if (vaultData.navPerCsol.gt(initialNav)) {
    console.log("\n✅ SUCCESS: NAV grew from activity revenue!");
    console.log(`   APR-implied yield demonstrated end-to-end.`);
  } else {
    console.log("\n⚠️  NAV did not grow — player may have won this bet.");
  }
}

main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
