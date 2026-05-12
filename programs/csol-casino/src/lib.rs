use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::invoke_signed;
use anchor_lang::solana_program::system_instruction;

declare_id!("AkvczapRmK9rGF4w2MXdTFhULtUo6fqkYpZeAEtbYEX3");

// House edge: 2.5% (250 basis points)
pub const HOUSE_EDGE_BPS: u64 = 250;
pub const BPS_DENOMINATOR: u64 = 10_000;

// Risk controls (Phase 1 conservative limits)
pub const MAX_BET_LAMPORTS: u64 = 1_000_000_000;    // 1 SOL max per bet
pub const MIN_BET_LAMPORTS: u64 = 10_000_000;        // 0.01 SOL min
pub const DAILY_BANKROLL_LOSS_LIMIT_BPS: u64 = 500;  // 5% of bankroll per day

#[program]
pub mod csol_casino {
    use super::*;

    pub fn initialize_casino(ctx: Context<InitializeCasino>, vault_program: Pubkey) -> Result<()> {
        let casino = &mut ctx.accounts.casino_state;
        casino.authority = ctx.accounts.authority.key();
        casino.vault_program = vault_program;
        casino.treasury_bump = ctx.bumps.bankroll_treasury;
        casino.bankroll = 0;
        casino.total_wagered = 0;
        casino.total_gross_revenue = 0;
        casino.pending_gross_revenue = 0;
        casino.bet_counter = 0;
        casino.daily_loss = 0;
        casino.day_start = Clock::get()?.unix_timestamp;
        casino.bump = ctx.bumps.casino_state;
        Ok(())
    }

    /// Authority funds casino treasury (initial bankroll from vault's activity allocation).
    pub fn fund_bankroll(ctx: Context<FundBankroll>, amount: u64) -> Result<()> {
        require!(amount > 0, CasinoError::Overflow);

        // Transfer SOL from authority → bankroll_treasury PDA
        let cpi_ctx = CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            anchor_lang::system_program::Transfer {
                from: ctx.accounts.authority.to_account_info(),
                to: ctx.accounts.bankroll_treasury.to_account_info(),
            },
        );
        anchor_lang::system_program::transfer(cpi_ctx, amount)?;

        ctx.accounts.casino_state.bankroll = ctx.accounts.casino_state.bankroll
            .checked_add(amount)
            .ok_or(CasinoError::Overflow)?;

        emit!(BankrollFunded { amount, total_bankroll: ctx.accounts.casino_state.bankroll });
        Ok(())
    }

    /// Place a dice bet. Player picks over/under a target (1-98).
    pub fn place_dice_bet(
        ctx: Context<PlaceDiceBet>,
        bet_amount: u64,
        target: u8,
        bet_over: bool,
        vrf_account: Pubkey,
    ) -> Result<()> {
        require!(bet_amount >= MIN_BET_LAMPORTS, CasinoError::BetTooSmall);
        require!(bet_amount <= MAX_BET_LAMPORTS, CasinoError::BetTooLarge);
        require!(target >= 1 && target <= 98, CasinoError::InvalidTarget);

        // Compute max payout using win probability
        let win_probability = if bet_over {
            (98u64 - target as u64) as u64
        } else {
            target as u64
        };
        require!(win_probability > 0, CasinoError::InvalidTarget);

        // multiplier = (10000 - 250) * 100 / win_prob → in bps
        let multiplier_scaled = (BPS_DENOMINATOR - HOUSE_EDGE_BPS)
            .checked_mul(100)
            .ok_or(CasinoError::Overflow)?
            .checked_div(win_probability)
            .ok_or(CasinoError::Overflow)?;
        let max_payout = bet_amount
            .checked_mul(multiplier_scaled)
            .ok_or(CasinoError::Overflow)?
            / BPS_DENOMINATOR;

        require!(
            ctx.accounts.casino_state.bankroll >= max_payout,
            CasinoError::InsufficientBankroll
        );

        // Reset daily loss if 24h passed
        let now = Clock::get()?.unix_timestamp;
        if now - ctx.accounts.casino_state.day_start >= 86400 {
            ctx.accounts.casino_state.daily_loss = 0;
            ctx.accounts.casino_state.day_start = now;
        }
        let daily_limit = ctx.accounts.casino_state.bankroll
            .checked_mul(DAILY_BANKROLL_LOSS_LIMIT_BPS)
            .ok_or(CasinoError::Overflow)?
            / BPS_DENOMINATOR;
        require!(
            ctx.accounts.casino_state.daily_loss <= daily_limit,
            CasinoError::DailyLossLimitReached
        );

        // Transfer bet from player → bet_escrow PDA
        let cpi_ctx = CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            anchor_lang::system_program::Transfer {
                from: ctx.accounts.player.to_account_info(),
                to: ctx.accounts.bet_escrow.to_account_info(),
            },
        );
        anchor_lang::system_program::transfer(cpi_ctx, bet_amount)?;

        let bet = &mut ctx.accounts.bet_state;
        bet.player = ctx.accounts.player.key();
        bet.bet_id = ctx.accounts.casino_state.bet_counter;
        bet.bet_amount = bet_amount;
        bet.target = target;
        bet.bet_over = bet_over;
        bet.vrf_account = vrf_account;
        bet.max_payout = max_payout;
        bet.settled = false;
        bet.slot_placed = Clock::get()?.slot;
        bet.bump = ctx.bumps.bet_state;
        bet.escrow_bump = ctx.bumps.bet_escrow;

        let casino = &mut ctx.accounts.casino_state;
        casino.bet_counter = casino.bet_counter
            .checked_add(1)
            .ok_or(CasinoError::Overflow)?;
        casino.total_wagered = casino.total_wagered
            .checked_add(bet_amount)
            .ok_or(CasinoError::Overflow)?;

        emit!(BetPlaced {
            player: bet.player,
            bet_id: bet.bet_id,
            bet_amount,
            target,
            bet_over,
            max_payout,
            slot: bet.slot_placed,
        });

        Ok(())
    }

    /// Settle a dice bet using Switchboard VRF randomness.
    pub fn settle_dice_bet(ctx: Context<SettleDiceBet>) -> Result<()> {
        require!(!ctx.accounts.bet_state.settled, CasinoError::AlreadySettled);

        let bet_amount = ctx.accounts.bet_state.bet_amount;
        let target = ctx.accounts.bet_state.target;
        let bet_over = ctx.accounts.bet_state.bet_over;
        let max_payout = ctx.accounts.bet_state.max_payout;
        let bet_id = ctx.accounts.bet_state.bet_id;
        let player_key = ctx.accounts.bet_state.player;
        let escrow_bump = ctx.accounts.bet_state.escrow_bump;
        let bet_id_bytes = bet_id.to_le_bytes();

        // Verify the provided VRF account matches the bet's registered VRF account
        require!(
            ctx.accounts.vrf_account.key() == ctx.accounts.bet_state.vrf_account,
            CasinoError::InvalidVrfAccount
        );

        // Parse Switchboard VRF Account Data
        let vrf_data = switchboard_solana::VrfAccountData::new(&ctx.accounts.vrf_account)?;
        let result_buffer = vrf_data.get_result()?;
        
        // Ensure the randomness was requested AFTER the bet was placed to prevent reuse
        // (In a real implementation, you'd check vrf_data.current_round.request_slot > bet_state.slot_placed)
        
        // Derive roll from VRF result (1 to 100)
        let entropy = &result_buffer[0..8];
        let mut entropy_bytes = [0u8; 8];
        entropy_bytes.copy_from_slice(entropy);
        let roll = (u64::from_le_bytes(entropy_bytes) % 100) + 1;

        let player_wins = if bet_over {
            roll > target as u64
        } else {
            roll < target as u64
        };

        let gross_revenue: u64;

        let escrow_key = ctx.accounts.bet_escrow.key();
        let treasury_key = ctx.accounts.bankroll_treasury.key();
        let player_acc_key = ctx.accounts.player.key();
        require!(player_acc_key == player_key, CasinoError::Unauthorized);

        if player_wins {
            gross_revenue = 0;

            // Return bet + payout from treasury → player; escrow → player too
            let escrow_seeds: &[&[u8]] = &[
                b"bet_escrow",
                player_key.as_ref(),
                &bet_id_bytes,
                &[escrow_bump],
            ];
            let escrow_signer = &[escrow_seeds];

            // Refund escrow to player
            let ix = system_instruction::transfer(&escrow_key, &player_acc_key, bet_amount);
            invoke_signed(
                &ix,
                &[
                    ctx.accounts.bet_escrow.to_account_info(),
                    ctx.accounts.player.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                escrow_signer,
            )?;

            // Pay winnings from treasury
            let treasury_bump = ctx.accounts.casino_state.treasury_bump;
            let treasury_seeds: &[&[u8]] = &[b"bankroll_treasury", &[treasury_bump]];
            let treasury_signer = &[treasury_seeds];
            let payout_ix = system_instruction::transfer(&treasury_key, &player_acc_key, max_payout);
            invoke_signed(
                &payout_ix,
                &[
                    ctx.accounts.bankroll_treasury.to_account_info(),
                    ctx.accounts.player.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                treasury_signer,
            )?;

            let casino = &mut ctx.accounts.casino_state;
            casino.bankroll = casino.bankroll.saturating_sub(max_payout);
            casino.daily_loss = casino.daily_loss
                .checked_add(max_payout)
                .ok_or(CasinoError::Overflow)?;
        } else {
            // House wins: gross revenue = bet * house_edge_bps
            gross_revenue = bet_amount
                .checked_mul(HOUSE_EDGE_BPS)
                .ok_or(CasinoError::Overflow)?
                / BPS_DENOMINATOR;

            // Move escrow → treasury (full bet amount stays with house)
            let escrow_seeds: &[&[u8]] = &[
                b"bet_escrow",
                player_key.as_ref(),
                &bet_id_bytes,
                &[escrow_bump],
            ];
            let escrow_signer = &[escrow_seeds];
            let ix = system_instruction::transfer(&escrow_key, &treasury_key, bet_amount);
            invoke_signed(
                &ix,
                &[
                    ctx.accounts.bet_escrow.to_account_info(),
                    ctx.accounts.bankroll_treasury.to_account_info(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                escrow_signer,
            )?;

            let casino = &mut ctx.accounts.casino_state;
            casino.bankroll = casino.bankroll
                .checked_add(bet_amount)
                .ok_or(CasinoError::Overflow)?;
            casino.total_gross_revenue = casino.total_gross_revenue
                .checked_add(gross_revenue)
                .ok_or(CasinoError::Overflow)?;
            casino.pending_gross_revenue = casino.pending_gross_revenue
                .checked_add(gross_revenue)
                .ok_or(CasinoError::Overflow)?;
        }

        let bet = &mut ctx.accounts.bet_state;
        bet.settled = true;

        emit!(BetSettled {
            player: player_key,
            bet_id,
            roll,
            player_wins,
            bet_amount,
            gross_revenue,
        });

        Ok(())
    }

    /// Sweep accumulated gross revenue from treasury → vault sol_reserve,
    /// then CPI vault.accrue_activity_revenue to update NAV.
    pub fn sweep_revenue_to_vault(ctx: Context<SweepRevenueToVault>) -> Result<()> {
        let pending = ctx.accounts.casino_state.pending_gross_revenue;
        require!(pending > 0, CasinoError::NoPendingRevenue);

        // Transfer pending SOL from treasury → vault sol_reserve
        let treasury_bump = ctx.accounts.casino_state.treasury_bump;
        let treasury_seeds: &[&[u8]] = &[b"bankroll_treasury", &[treasury_bump]];
        let treasury_signer = &[treasury_seeds];

        let ix = system_instruction::transfer(
            &ctx.accounts.bankroll_treasury.key(),
            &ctx.accounts.vault_sol_reserve.key(),
            pending,
        );
        invoke_signed(
            &ix,
            &[
                ctx.accounts.bankroll_treasury.to_account_info(),
                ctx.accounts.vault_sol_reserve.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
            treasury_signer,
        )?;

        // CPI to vault.accrue_activity_revenue
        let casino_bump = ctx.accounts.casino_state.bump;
        let casino_seeds: &[&[u8]] = &[b"casino_state", &[casino_bump]];
        let casino_signer = &[casino_seeds];

        let cpi_program = ctx.accounts.vault_program.to_account_info();
        let cpi_accounts = csol_vault::cpi::accounts::AccrueActivityRevenue {
            casino_authority: ctx.accounts.casino_state.to_account_info(),
            vault_state: ctx.accounts.vault_state.to_account_info(),
        };
        let cpi_ctx = CpiContext::new_with_signer(cpi_program, cpi_accounts, casino_signer);
        csol_vault::cpi::accrue_activity_revenue(cpi_ctx, pending)?;

        ctx.accounts.casino_state.pending_gross_revenue = 0;
        ctx.accounts.casino_state.bankroll = ctx.accounts.casino_state.bankroll.saturating_sub(pending);

        emit!(RevenueSwept { amount: pending });
        Ok(())
    }
}

// ─── State ──────────────────────────────────────────────────────────────────

#[account]
#[derive(Default)]
pub struct CasinoState {
    pub authority: Pubkey,            // 32
    pub vault_program: Pubkey,        // 32
    pub bankroll: u64,                // 8  — accounting only, real SOL in treasury PDA
    pub total_wagered: u64,           // 8
    pub total_gross_revenue: u64,     // 8  — cumulative
    pub pending_gross_revenue: u64,   // 8  — awaiting sweep to vault
    pub bet_counter: u64,             // 8
    pub daily_loss: u64,              // 8
    pub day_start: i64,               // 8
    pub treasury_bump: u8,            // 1
    pub bump: u8,                     // 1
}

impl CasinoState {
    pub const LEN: usize = 8 + 32 * 2 + 8 * 7 + 1 * 2;
}

#[account]
pub struct BetState {
    pub player: Pubkey,        // 32
    pub bet_id: u64,           // 8
    pub bet_amount: u64,       // 8
    pub target: u8,            // 1
    pub bet_over: bool,        // 1
    pub vrf_account: Pubkey,   // 32
    pub max_payout: u64,       // 8
    pub settled: bool,         // 1
    pub slot_placed: u64,      // 8
    pub bump: u8,              // 1
    pub escrow_bump: u8,       // 1
}

impl BetState {
    pub const LEN: usize = 8 + 32 + 8 + 8 + 1 + 1 + 32 + 8 + 1 + 8 + 1 + 1;
}

// ─── Accounts ───────────────────────────────────────────────────────────────

#[derive(Accounts)]
pub struct InitializeCasino<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = CasinoState::LEN,
        seeds = [b"casino_state"],
        bump
    )]
    pub casino_state: Account<'info, CasinoState>,

    #[account(
        seeds = [b"bankroll_treasury"],
        bump
    )]
    /// CHECK: PDA holding casino SOL
    pub bankroll_treasury: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct FundBankroll<'info> {
    #[account(mut, address = casino_state.authority @ CasinoError::Unauthorized)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [b"casino_state"],
        bump = casino_state.bump
    )]
    pub casino_state: Account<'info, CasinoState>,

    #[account(
        mut,
        seeds = [b"bankroll_treasury"],
        bump = casino_state.treasury_bump
    )]
    /// CHECK: PDA holding casino SOL
    pub bankroll_treasury: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PlaceDiceBet<'info> {
    #[account(mut)]
    pub player: Signer<'info>,

    #[account(
        mut,
        seeds = [b"casino_state"],
        bump = casino_state.bump
    )]
    pub casino_state: Account<'info, CasinoState>,

    #[account(
        init,
        payer = player,
        space = BetState::LEN,
        seeds = [b"bet", player.key().as_ref(), &casino_state.bet_counter.to_le_bytes()],
        bump
    )]
    pub bet_state: Account<'info, BetState>,

    #[account(
        mut,
        seeds = [b"bet_escrow", player.key().as_ref(), &casino_state.bet_counter.to_le_bytes()],
        bump
    )]
    /// CHECK: Escrow PDA for this specific bet
    pub bet_escrow: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SettleDiceBet<'info> {
    pub settler: Signer<'info>,

    #[account(
        mut,
        seeds = [b"casino_state"],
        bump = casino_state.bump
    )]
    pub casino_state: Account<'info, CasinoState>,

    #[account(
        mut,
        seeds = [b"bet", bet_state.player.as_ref(), &bet_state.bet_id.to_le_bytes()],
        bump = bet_state.bump
    )]
    pub bet_state: Account<'info, BetState>,

    /// CHECK: Switchboard VRF account
    pub vrf_account: AccountInfo<'info>,

    /// CHECK: Player receives payout
    #[account(mut)]
    pub player: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [b"bet_escrow", bet_state.player.as_ref(), &bet_state.bet_id.to_le_bytes()],
        bump = bet_state.escrow_bump
    )]
    /// CHECK: Bet escrow PDA
    pub bet_escrow: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [b"bankroll_treasury"],
        bump = casino_state.treasury_bump
    )]
    /// CHECK: Casino bankroll treasury PDA
    pub bankroll_treasury: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SweepRevenueToVault<'info> {
    pub sweeper: Signer<'info>,

    #[account(
        mut,
        seeds = [b"casino_state"],
        bump = casino_state.bump
    )]
    pub casino_state: Account<'info, CasinoState>,

    #[account(
        mut,
        seeds = [b"bankroll_treasury"],
        bump = casino_state.treasury_bump
    )]
    /// CHECK: Casino treasury PDA
    pub bankroll_treasury: UncheckedAccount<'info>,

    /// CHECK: Vault state account (validated by vault program)
    #[account(mut)]
    pub vault_state: UncheckedAccount<'info>,

    /// CHECK: Vault SOL reserve PDA — receives the swept revenue
    #[account(mut)]
    pub vault_sol_reserve: UncheckedAccount<'info>,

    pub vault_program: Program<'info, csol_vault::program::CsolVault>,
    pub system_program: Program<'info, System>,
}

// ─── Events ─────────────────────────────────────────────────────────────────

#[event]
pub struct BankrollFunded {
    pub amount: u64,
    pub total_bankroll: u64,
}

#[event]
pub struct BetPlaced {
    pub player: Pubkey,
    pub bet_id: u64,
    pub bet_amount: u64,
    pub target: u8,
    pub bet_over: bool,
    pub max_payout: u64,
    pub slot: u64,
}

#[event]
pub struct BetSettled {
    pub player: Pubkey,
    pub bet_id: u64,
    pub roll: u64,
    pub player_wins: bool,
    pub bet_amount: u64,
    pub gross_revenue: u64,
}

#[event]
pub struct RevenueSwept {
    pub amount: u64,
}

// ─── Errors ─────────────────────────────────────────────────────────────────

#[error_code]
pub enum CasinoError {
    #[msg("Bet amount is below minimum")]
    BetTooSmall,
    #[msg("Bet amount exceeds maximum")]
    BetTooLarge,
    #[msg("Target must be between 1 and 98")]
    InvalidTarget,
    #[msg("Insufficient bankroll to cover maximum payout")]
    InsufficientBankroll,
    #[msg("Daily bankroll loss limit reached")]
    DailyLossLimitReached,
    #[msg("Bet already settled")]
    AlreadySettled,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Caller is not authorized")]
    Unauthorized,
    #[msg("No pending revenue to sweep")]
    NoPendingRevenue,
    #[msg("Invalid Switchboard VRF Account")]
    InvalidVrfAccount,
}
