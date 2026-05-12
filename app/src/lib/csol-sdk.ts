/**
 * cSOL SDK — raw web3.js client (no IDL needed)
 * Discriminators computed via sha256("global:<instruction_name>").subarray(0, 8)
 */
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  SYSVAR_RENT_PUBKEY,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddress,
} from "@solana/spl-token";
import BN from "bn.js";

// SHA-256 in browser via SubtleCrypto (ArrayBuffer to satisfy strict TS types)
async function sha256(data: ArrayBuffer): Promise<Uint8Array> {
  const buf = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(buf);
}

const enc = new TextEncoder();

export async function discriminator(name: string): Promise<Buffer> {
  const encoded = enc.encode(`global:${name}`);
  const ab = encoded.buffer.slice(
    encoded.byteOffset,
    encoded.byteOffset + encoded.byteLength
  ) as ArrayBuffer;
  const h = await sha256(ab);
  return Buffer.from(h.slice(0, 8));
}

// ─── Constants ──────────────────────────────────────────────────────────────

export const VAULT_PROGRAM_ID = new PublicKey(
  "9fjfnD4g7TfhmbdcXAJCBzLy2Dem6spa1zExy75U1pKb"
);
export const CASINO_PROGRAM_ID = new PublicKey(
  "AkvczapRmK9rGF4w2MXdTFhULtUo6fqkYpZeAEtbYEX3"
);

export const NAV_SCALE = new BN("1000000000");
export const HOUSE_EDGE_BPS = 250;
export const BPS = 10_000;

// ─── PDAs ───────────────────────────────────────────────────────────────────

export function findVaultStatePDA(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("vault_state")],
    VAULT_PROGRAM_ID
  )[0];
}
export function findCsolMintPDA(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("csol_mint")],
    VAULT_PROGRAM_ID
  )[0];
}
export function findSolReservePDA(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("sol_reserve")],
    VAULT_PROGRAM_ID
  )[0];
}
export function findCasinoStatePDA(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("casino_state")],
    CASINO_PROGRAM_ID
  )[0];
}
export function findBankrollTreasuryPDA(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bankroll_treasury")],
    CASINO_PROGRAM_ID
  )[0];
}
export function findBetStatePDA(player: PublicKey, betId: BN): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bet"), player.toBuffer(), betId.toArrayLike(Buffer, "le", 8)],
    CASINO_PROGRAM_ID
  )[0];
}
export function findBetEscrowPDA(player: PublicKey, betId: BN): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("bet_escrow"),
      player.toBuffer(),
      betId.toArrayLike(Buffer, "le", 8),
    ],
    CASINO_PROGRAM_ID
  )[0];
}

// ─── Account decoders ───────────────────────────────────────────────────────

export interface VaultState {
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

export function decodeVaultState(data: Buffer): VaultState {
  let o = 8; // discriminator
  const pk = () => {
    const k = new PublicKey(data.subarray(o, o + 32));
    o += 32;
    return k;
  };
  const u64 = () => {
    const v = new BN(data.subarray(o, o + 8), "le");
    o += 8;
    return v;
  };
  return {
    authority: pk(),
    csolMint: pk(),
    solReserve: pk(),
    casinoProgramAuthority: pk(),
    navPerCsol: u64(),
    totalSolDeposited: u64(),
    csolSupply: u64(),
    liquidityBuffer: u64(),
    baseYieldAllocation: u64(),
    activityAllocation: u64(),
    reserveSmoothing: u64(),
    totalActivityRevenue: u64(),
    lastNavUpdate: u64(),
    bump: data[o++],
    solReserveBump: data[o++],
  };
}

export interface CasinoState {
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

export function decodeCasinoState(data: Buffer): CasinoState {
  let o = 8;
  const pk = () => {
    const k = new PublicKey(data.subarray(o, o + 32));
    o += 32;
    return k;
  };
  const u64 = () => {
    const v = new BN(data.subarray(o, o + 8), "le");
    o += 8;
    return v;
  };
  return {
    authority: pk(),
    vaultProgram: pk(),
    bankroll: u64(),
    totalWagered: u64(),
    totalGrossRevenue: u64(),
    pendingGrossRevenue: u64(),
    betCounter: u64(),
    dailyLoss: u64(),
    dayStart: u64(),
    treasuryBump: data[o++],
    bump: data[o++],
  };
}

// ─── Fetchers ───────────────────────────────────────────────────────────────

export async function fetchVaultState(conn: Connection): Promise<VaultState | null> {
  const info = await conn.getAccountInfo(findVaultStatePDA());
  return info ? decodeVaultState(info.data) : null;
}

export async function fetchCasinoState(conn: Connection): Promise<CasinoState | null> {
  const info = await conn.getAccountInfo(findCasinoStatePDA());
  return info ? decodeCasinoState(info.data) : null;
}

// ─── Instructions ───────────────────────────────────────────────────────────

export async function buildDepositIx(
  user: PublicKey,
  solLamports: BN
): Promise<TransactionInstruction> {
  const vaultState = findVaultStatePDA();
  const csolMint = findCsolMintPDA();
  const solReserve = findSolReservePDA();
  const userAta = await getAssociatedTokenAddress(csolMint, user);

  const data = Buffer.concat([
    await discriminator("deposit"),
    solLamports.toArrayLike(Buffer, "le", 8),
  ]);

  return new TransactionInstruction({
    programId: VAULT_PROGRAM_ID,
    keys: [
      { pubkey: user, isSigner: true, isWritable: true },
      { pubkey: vaultState, isSigner: false, isWritable: true },
      { pubkey: csolMint, isSigner: false, isWritable: true },
      { pubkey: solReserve, isSigner: false, isWritable: true },
      { pubkey: userAta, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export async function buildRedeemIx(
  user: PublicKey,
  csolAmount: BN
): Promise<TransactionInstruction> {
  const vaultState = findVaultStatePDA();
  const csolMint = findCsolMintPDA();
  const solReserve = findSolReservePDA();
  const userAta = await getAssociatedTokenAddress(csolMint, user);

  const data = Buffer.concat([
    await discriminator("redeem"),
    csolAmount.toArrayLike(Buffer, "le", 8),
  ]);

  return new TransactionInstruction({
    programId: VAULT_PROGRAM_ID,
    keys: [
      { pubkey: user, isSigner: true, isWritable: true },
      { pubkey: vaultState, isSigner: false, isWritable: true },
      { pubkey: csolMint, isSigner: false, isWritable: true },
      { pubkey: solReserve, isSigner: false, isWritable: true },
      { pubkey: userAta, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export async function buildPlaceDiceBetIx(
  player: PublicKey,
  betAmount: BN,
  target: number,
  betOver: boolean,
  clientSeed: Uint8Array,
  betId: BN
): Promise<TransactionInstruction> {
  const casinoState = findCasinoStatePDA();
  const betState = findBetStatePDA(player, betId);
  const betEscrow = findBetEscrowPDA(player, betId);

  const data = Buffer.concat([
    await discriminator("place_dice_bet"),
    betAmount.toArrayLike(Buffer, "le", 8),
    Buffer.from([target]),
    Buffer.from([betOver ? 1 : 0]),
    Buffer.from(clientSeed),
  ]);

  return new TransactionInstruction({
    programId: CASINO_PROGRAM_ID,
    keys: [
      { pubkey: player, isSigner: true, isWritable: true },
      { pubkey: casinoState, isSigner: false, isWritable: true },
      { pubkey: betState, isSigner: false, isWritable: true },
      { pubkey: betEscrow, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

// ─── Math helpers ───────────────────────────────────────────────────────────

export function navToFloat(nav: BN): number {
  return nav.toNumber() / NAV_SCALE.toNumber();
}

export function lamportsToSol(lamports: BN | number): number {
  const n = typeof lamports === "number" ? lamports : lamports.toNumber();
  return n / LAMPORTS_PER_SOL;
}

export function solToLamports(sol: number): BN {
  return new BN(Math.floor(sol * LAMPORTS_PER_SOL));
}

/**
 * Compute live APR from vault state.
 * APR = (cumulative_activity_revenue * 365 / days_since_launch * yield_factor) / TVL
 * Simplification: assume `total_activity_revenue` is over (now - last_nav_update).
 */
export function computeImpliedApr(v: VaultState): number {
  const tvl = v.totalSolDeposited.toNumber();
  if (tvl === 0) return 0;
  // NAV growth APR (annualized)
  const navDelta = v.navPerCsol.sub(NAV_SCALE).toNumber() / NAV_SCALE.toNumber();
  // Time since first deposit (rough). Use lastNavUpdate as proxy.
  const now = Math.floor(Date.now() / 1000);
  const elapsed = Math.max(now - v.lastNavUpdate.toNumber(), 60); // min 60s
  const annualized = (navDelta * 365 * 86400) / elapsed;
  return annualized * 100; // %
}

export function computeDicePayout(
  betLamports: BN,
  target: number,
  betOver: boolean
): { winProbability: number; multiplier: number; maxPayout: BN } {
  const winProb = betOver ? 98 - target : target;
  if (winProb <= 0) return { winProbability: 0, multiplier: 0, maxPayout: new BN(0) };
  const multiplierScaledBps = ((BPS - HOUSE_EDGE_BPS) * 100) / winProb;
  const maxPayout = betLamports
    .muln(Math.floor(multiplierScaledBps))
    .divn(BPS);
  return {
    winProbability: winProb / 100,
    multiplier: multiplierScaledBps / BPS,
    maxPayout,
  };
}

export const RPC_ENDPOINT =
  process.env.NEXT_PUBLIC_RPC_ENDPOINT || "http://127.0.0.1:8899";
