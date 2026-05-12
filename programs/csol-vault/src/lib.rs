use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, Mint, MintTo, Token, TokenAccount, Burn};

declare_id!("9fjfnD4g7TfhmbdcXAJCBzLy2Dem6spa1zExy75U1pKb");

// NAV scaled to 1e9: 1 cSOL = nav_per_csol lamports of SOL
// Initial NAV = 1_000_000_000 (1:1 with SOL)
pub const INITIAL_NAV: u64 = 1_000_000_000;
pub const NAV_SCALE: u64 = 1_000_000_000;

// Bucket allocation targets (basis points, 10_000 = 100%)
pub const LIQUIDITY_BUFFER_BPS: u64 = 1_500;   // 15%
pub const BASE_YIELD_BPS: u64 = 4_500;          // 45%
pub const ACTIVITY_BPS: u64 = 3_000;            // 30%
pub const RESERVE_BPS: u64 = 1_000;             // 10%

pub const BPS_DENOMINATOR: u64 = 10_000;

#[program]
pub mod csol_vault {
    use super::*;

    /// One-time vault initialization. Creates the vault state and cSOL mint.
    pub fn initialize_vault(ctx: Context<InitializeVault>) -> Result<()> {
        let vault = &mut ctx.accounts.vault_state;
        vault.authority = ctx.accounts.authority.key();
        vault.csol_mint = ctx.accounts.csol_mint.key();
        vault.sol_reserve = ctx.accounts.sol_reserve.key();
        vault.nav_per_csol = INITIAL_NAV;
        vault.total_sol_deposited = 0;
        vault.csol_supply = 0;
        vault.liquidity_buffer = 0;
        vault.base_yield_allocation = 0;
        vault.activity_allocation = 0;
        vault.reserve_smoothing = 0;
        vault.total_activity_revenue = 0;
        vault.last_nav_update = Clock::get()?.unix_timestamp;
        vault.bump = ctx.bumps.vault_state;
        vault.sol_reserve_bump = ctx.bumps.sol_reserve;

        emit!(VaultInitialized {
            authority: vault.authority,
            csol_mint: vault.csol_mint,
            timestamp: vault.last_nav_update,
        });

        Ok(())
    }

    /// Deposit SOL, receive cSOL at current NAV.
    /// csol_to_mint = sol_amount * NAV_SCALE / nav_per_csol
    pub fn deposit(ctx: Context<Deposit>, sol_amount: u64) -> Result<()> {
        require!(sol_amount > 0, CSOLError::ZeroAmount);

        // Read vault data before any mutable borrows
        let nav_per_csol = ctx.accounts.vault_state.nav_per_csol;
        let vault_bump = ctx.accounts.vault_state.bump;

        // Transfer SOL from user to reserve PDA
        let cpi_ctx = CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            system_program::Transfer {
                from: ctx.accounts.user.to_account_info(),
                to: ctx.accounts.sol_reserve.to_account_info(),
            },
        );
        system_program::transfer(cpi_ctx, sol_amount)?;

        // Calculate cSOL to mint at current NAV
        let csol_to_mint = sol_amount
            .checked_mul(NAV_SCALE)
            .ok_or(CSOLError::Overflow)?
            .checked_div(nav_per_csol)
            .ok_or(CSOLError::Overflow)?;

        require!(csol_to_mint > 0, CSOLError::ZeroAmount);

        // Mint cSOL to user (vault_state is mint authority via PDA)
        let seeds = &[b"vault_state".as_ref(), &[vault_bump]];
        let signer = &[&seeds[..]];
        let mint_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            MintTo {
                mint: ctx.accounts.csol_mint.to_account_info(),
                to: ctx.accounts.user_csol_account.to_account_info(),
                authority: ctx.accounts.vault_state.to_account_info(),
            },
            signer,
        );
        token::mint_to(mint_ctx, csol_to_mint)?;

        // Update vault state after CPIs complete
        let vault = &mut ctx.accounts.vault_state;
        vault.total_sol_deposited = vault
            .total_sol_deposited
            .checked_add(sol_amount)
            .ok_or(CSOLError::Overflow)?;
        vault.csol_supply = vault
            .csol_supply
            .checked_add(csol_to_mint)
            .ok_or(CSOLError::Overflow)?;

        rebalance_buckets(vault)?;

        emit!(Deposited {
            user: ctx.accounts.user.key(),
            sol_amount,
            csol_minted: csol_to_mint,
            nav_per_csol,
        });

        Ok(())
    }

    /// Burn cSOL, receive SOL at current NAV.
    /// sol_to_return = csol_amount * nav_per_csol / NAV_SCALE
    pub fn redeem(ctx: Context<Redeem>, csol_amount: u64) -> Result<()> {
        require!(csol_amount > 0, CSOLError::ZeroAmount);

        let vault = &ctx.accounts.vault_state;

        let sol_to_return = csol_amount
            .checked_mul(vault.nav_per_csol)
            .ok_or(CSOLError::Overflow)?
            .checked_div(NAV_SCALE)
            .ok_or(CSOLError::Overflow)?;

        require!(sol_to_return > 0, CSOLError::ZeroAmount);

        // Check liquidity buffer can cover redemption
        require!(
            vault.liquidity_buffer >= sol_to_return,
            CSOLError::InsufficientLiquidity
        );

        // Burn cSOL from user
        let burn_ctx = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Burn {
                mint: ctx.accounts.csol_mint.to_account_info(),
                from: ctx.accounts.user_csol_account.to_account_info(),
                authority: ctx.accounts.user.to_account_info(),
            },
        );
        token::burn(burn_ctx, csol_amount)?;

        // Transfer SOL from reserve PDA back to user
        let vault_state = &mut ctx.accounts.vault_state;
        let bump = vault_state.sol_reserve_bump;
        let seeds = &[b"sol_reserve".as_ref(), &[bump]];
        let signer = &[&seeds[..]];

        let transfer_ix = anchor_lang::solana_program::system_instruction::transfer(
            &ctx.accounts.sol_reserve.key(),
            &ctx.accounts.user.key(),
            sol_to_return,
        );
        anchor_lang::solana_program::program::invoke_signed(
            &transfer_ix,
            &[
                ctx.accounts.sol_reserve.to_account_info(),
                ctx.accounts.user.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
            signer,
        )?;

        // Update vault state
        vault_state.total_sol_deposited = vault_state
            .total_sol_deposited
            .saturating_sub(sol_to_return);
        vault_state.csol_supply = vault_state.csol_supply.saturating_sub(csol_amount);
        vault_state.liquidity_buffer = vault_state.liquidity_buffer.saturating_sub(sol_to_return);

        rebalance_buckets(vault_state)?;

        emit!(Redeemed {
            user: ctx.accounts.user.key(),
            csol_burned: csol_amount,
            sol_returned: sol_to_return,
            nav_per_csol: vault_state.nav_per_csol,
        });

        Ok(())
    }

    /// Authority updates NAV from accrued yield (base staking + activity revenue).
    /// In Phase 1 this is manual; Phase 3+ replaces with oracle CPI.
    pub fn update_nav(ctx: Context<UpdateNav>, new_nav: u64) -> Result<()> {
        require!(
            ctx.accounts.authority.key() == ctx.accounts.vault_state.authority,
            CSOLError::Unauthorized
        );
        require!(new_nav >= INITIAL_NAV, CSOLError::InvalidNav);
        require!(new_nav > 0, CSOLError::InvalidNav);

        let vault = &mut ctx.accounts.vault_state;
        let old_nav = vault.nav_per_csol;
        vault.nav_per_csol = new_nav;
        vault.last_nav_update = Clock::get()?.unix_timestamp;

        emit!(NavUpdated {
            old_nav,
            new_nav,
            csol_supply: vault.csol_supply,
            timestamp: vault.last_nav_update,
        });

        Ok(())
    }

    /// Casino program deposits activity revenue into vault, triggering NAV accrual.
    /// Only whitelisted casino programs can call this.
    pub fn accrue_activity_revenue(
        ctx: Context<AccrueActivityRevenue>,
        gross_revenue: u64,
    ) -> Result<()> {
        require!(gross_revenue > 0, CSOLError::ZeroAmount);

        let vault = &mut ctx.accounts.vault_state;

        // Verify caller is whitelisted casino program
        require!(
            ctx.accounts.casino_authority.key() == vault.casino_program_authority,
            CSOLError::Unauthorized
        );

        // Phase 1 fixed rates (will become configurable in Phase 3):
        // Net Capture: 45%, cSOL Share: 60%, Release Rate: 70%
        // net_revenue = gross * 45%
        let net_revenue = gross_revenue
            .checked_mul(45)
            .ok_or(CSOLError::Overflow)?
            / 100;

        // csol_holder_allocation = net * 60%
        let csol_allocation = net_revenue
            .checked_mul(60)
            .ok_or(CSOLError::Overflow)?
            / 100;

        // released_to_nav = csol_allocation * 70%
        let released_to_nav = csol_allocation
            .checked_mul(70)
            .ok_or(CSOLError::Overflow)?
            / 100;

        // smoothing_retained = csol_allocation - released_to_nav
        let smoothing = csol_allocation.saturating_sub(released_to_nav);

        vault.reserve_smoothing = vault
            .reserve_smoothing
            .checked_add(smoothing)
            .ok_or(CSOLError::Overflow)?;
        vault.total_activity_revenue = vault
            .total_activity_revenue
            .checked_add(gross_revenue)
            .ok_or(CSOLError::Overflow)?;

        // NAV update: released_to_nav distributed across csol_supply
        if vault.csol_supply > 0 && released_to_nav > 0 {
            let nav_increment = released_to_nav
                .checked_mul(NAV_SCALE)
                .ok_or(CSOLError::Overflow)?
                .checked_div(vault.csol_supply)
                .ok_or(CSOLError::Overflow)?;

            vault.nav_per_csol = vault
                .nav_per_csol
                .checked_add(nav_increment)
                .ok_or(CSOLError::Overflow)?;
            vault.last_nav_update = Clock::get()?.unix_timestamp;
        }

        emit!(ActivityRevenueAccrued {
            gross_revenue,
            net_revenue,
            released_to_nav,
            smoothing_retained: smoothing,
            new_nav: vault.nav_per_csol,
        });

        Ok(())
    }

    /// Set the authorized casino program public key.
    pub fn set_casino_authority(
        ctx: Context<SetCasinoAuthority>,
        casino_authority: Pubkey,
    ) -> Result<()> {
        require!(
            ctx.accounts.authority.key() == ctx.accounts.vault_state.authority,
            CSOLError::Unauthorized
        );
        ctx.accounts.vault_state.casino_program_authority = casino_authority;
        Ok(())
    }

    /// Initialize Marinade-specific fields for the vault
    pub fn init_marinade(ctx: Context<InitMarinade>, vault_msol_account: Pubkey) -> Result<()> {
        let vault = &mut ctx.accounts.vault_state;
        vault.vault_msol_account = vault_msol_account;
        vault.staked_sol_amount = 0;
        Ok(())
    }

    /// Asynchronous crank to sweep Bucket 2 (base yield allocation) into Marinade
    pub fn stake_to_marinade(ctx: Context<StakeToMarinade>) -> Result<()> {
        let vault = &mut ctx.accounts.vault_state;
        
        let target_stake = vault.base_yield_allocation;
        let current_staked = vault.staked_sol_amount;
        
        require!(target_stake > current_staked, CSOLError::NothingToStake);
        let sol_to_stake = target_stake.saturating_sub(current_staked);
        require!(sol_to_stake > 0, CSOLError::ZeroAmount);
        
        // Ensure sol_reserve has enough liquidity (this should be true logically)
        let reserve_balance = ctx.accounts.sol_reserve.lamports();
        require!(reserve_balance >= sol_to_stake, CSOLError::InsufficientLiquidity);

        let bump = vault.sol_reserve_bump;
        let seeds = &[b"sol_reserve".as_ref(), &[bump]];
        let signer = &[&seeds[..]];

        let cpi_program = ctx.accounts.marinade_program.to_account_info();
        let cpi_accounts = marinade_cpi::cpi::accounts::Deposit {
            state: ctx.accounts.marinade_state.to_account_info(),
            msol_mint: ctx.accounts.msol_mint.to_account_info(),
            liq_pool_sol_leg_pda: ctx.accounts.liq_pool_sol_leg_pda.to_account_info(),
            liq_pool_msol_leg: ctx.accounts.liq_pool_msol_leg.to_account_info(),
            liq_pool_msol_leg_authority: ctx.accounts.liq_pool_msol_leg_authority.to_account_info(),
            reserve_pda: ctx.accounts.reserve_pda.to_account_info(),
            transfer_from: ctx.accounts.sol_reserve.to_account_info(),
            mint_to: ctx.accounts.vault_msol_account.to_account_info(),
            msol_mint_authority: ctx.accounts.msol_mint_authority.to_account_info(),
            system_program: ctx.accounts.system_program.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        };
        
        let cpi_ctx = CpiContext::new_with_signer(cpi_program, cpi_accounts, signer);
        marinade_cpi::cpi::deposit(cpi_ctx, sol_to_stake)?;

        vault.staked_sol_amount = vault.staked_sol_amount.checked_add(sol_to_stake).unwrap();

        emit!(MarinadeStaked {
            sol_amount: sol_to_stake,
            total_staked: vault.staked_sol_amount,
        });

        Ok(())
    }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

fn rebalance_buckets(vault: &mut VaultState) -> Result<()> {
    let total = vault.total_sol_deposited;
    vault.liquidity_buffer = total
        .checked_mul(LIQUIDITY_BUFFER_BPS)
        .ok_or(CSOLError::Overflow)?
        / BPS_DENOMINATOR;
    vault.base_yield_allocation = total
        .checked_mul(BASE_YIELD_BPS)
        .ok_or(CSOLError::Overflow)?
        / BPS_DENOMINATOR;
    vault.activity_allocation = total
        .checked_mul(ACTIVITY_BPS)
        .ok_or(CSOLError::Overflow)?
        / BPS_DENOMINATOR;
    vault.reserve_smoothing = total
        .checked_mul(RESERVE_BPS)
        .ok_or(CSOLError::Overflow)?
        / BPS_DENOMINATOR;
    Ok(())
}

// ─── State ──────────────────────────────────────────────────────────────────

#[account]
#[derive(Default)]
pub struct VaultState {
    pub authority: Pubkey,               // 32
    pub csol_mint: Pubkey,               // 32
    pub sol_reserve: Pubkey,             // 32
    pub casino_program_authority: Pubkey,// 32
    pub vault_msol_account: Pubkey,      // 32  — PDA's mSOL token account
    pub nav_per_csol: u64,               // 8  — scaled by NAV_SCALE (1e9)
    pub total_sol_deposited: u64,        // 8
    pub csol_supply: u64,                // 8
    pub liquidity_buffer: u64,           // 8  — target: 15% of TVL
    pub base_yield_allocation: u64,      // 8  — target: 45% → staking
    pub activity_allocation: u64,        // 8  — target: 30% → casino bankroll
    pub reserve_smoothing: u64,          // 8  — target: 10% retained
    pub total_activity_revenue: u64,     // 8  — cumulative gross revenue
    pub staked_sol_amount: u64,          // 8  — total SOL currently staked in Marinade
    pub last_nav_update: i64,            // 8
    pub bump: u8,                        // 1
    pub sol_reserve_bump: u8,            // 1
}

impl VaultState {
    pub const LEN: usize = 8 + 32 * 5 + 8 * 10 + 1 * 2;
}

// ─── Accounts ───────────────────────────────────────────────────────────────

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = VaultState::LEN,
        seeds = [b"vault_state"],
        bump
    )]
    pub vault_state: Account<'info, VaultState>,

    #[account(
        init,
        payer = authority,
        mint::decimals = 9,
        mint::authority = vault_state,
        seeds = [b"csol_mint"],
        bump
    )]
    pub csol_mint: Account<'info, Mint>,

    /// PDA that holds all deposited SOL (lamports)
    #[account(
        seeds = [b"sol_reserve"],
        bump
    )]
    /// CHECK: PDA used only as SOL reserve; validated by seeds
    pub sol_reserve: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        mut,
        seeds = [b"vault_state"],
        bump = vault_state.bump
    )]
    pub vault_state: Account<'info, VaultState>,

    #[account(
        mut,
        seeds = [b"csol_mint"],
        bump
    )]
    pub csol_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [b"sol_reserve"],
        bump = vault_state.sol_reserve_bump
    )]
    /// CHECK: PDA SOL reserve
    pub sol_reserve: UncheckedAccount<'info>,

    #[account(
        init_if_needed,
        payer = user,
        associated_token::mint = csol_mint,
        associated_token::authority = user,
    )]
    pub user_csol_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
    /// CHECK: Associated token program
    pub associated_token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Redeem<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        mut,
        seeds = [b"vault_state"],
        bump = vault_state.bump
    )]
    pub vault_state: Account<'info, VaultState>,

    #[account(
        mut,
        seeds = [b"csol_mint"],
        bump
    )]
    pub csol_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [b"sol_reserve"],
        bump = vault_state.sol_reserve_bump
    )]
    /// CHECK: PDA SOL reserve
    pub sol_reserve: UncheckedAccount<'info>,

    #[account(
        mut,
        associated_token::mint = csol_mint,
        associated_token::authority = user,
    )]
    pub user_csol_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateNav<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [b"vault_state"],
        bump = vault_state.bump
    )]
    pub vault_state: Account<'info, VaultState>,
}

#[derive(Accounts)]
pub struct AccrueActivityRevenue<'info> {
    pub casino_authority: Signer<'info>,

    #[account(
        mut,
        seeds = [b"vault_state"],
        bump = vault_state.bump
    )]
    pub vault_state: Account<'info, VaultState>,
}

#[derive(Accounts)]
pub struct SetCasinoAuthority<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [b"vault_state"],
        bump = vault_state.bump
    )]
    pub vault_state: Account<'info, VaultState>,
}

#[derive(Accounts)]
pub struct InitMarinade<'info> {
    #[account(mut, address = vault_state.authority)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [b"vault_state"],
        bump = vault_state.bump
    )]
    pub vault_state: Account<'info, VaultState>,
}

#[derive(Accounts)]
pub struct StakeToMarinade<'info> {
    #[account(mut)]
    pub crank: Signer<'info>,

    #[account(
        mut,
        seeds = [b"vault_state"],
        bump = vault_state.bump
    )]
    pub vault_state: Account<'info, VaultState>,

    #[account(
        mut,
        seeds = [b"sol_reserve"],
        bump = vault_state.sol_reserve_bump
    )]
    /// CHECK: PDA SOL reserve
    pub sol_reserve: UncheckedAccount<'info>,

    #[account(
        mut,
        address = vault_state.vault_msol_account
    )]
    pub vault_msol_account: Account<'info, TokenAccount>,

    // Marinade Accounts
    /// CHECK: Marinade state
    #[account(mut)]
    pub marinade_state: UncheckedAccount<'info>,

    /// CHECK: mSOL mint
    #[account(mut)]
    pub msol_mint: UncheckedAccount<'info>,

    /// CHECK: Marinade SOL leg
    #[account(mut)]
    pub liq_pool_sol_leg_pda: UncheckedAccount<'info>,

    /// CHECK: Marinade mSOL leg
    #[account(mut)]
    pub liq_pool_msol_leg: UncheckedAccount<'info>,

    /// CHECK: Marinade mSOL leg authority
    pub liq_pool_msol_leg_authority: UncheckedAccount<'info>,

    /// CHECK: Marinade reserve PDA
    #[account(mut)]
    pub reserve_pda: UncheckedAccount<'info>,

    /// CHECK: Marinade mSOL mint authority
    pub msol_mint_authority: UncheckedAccount<'info>,

    pub marinade_program: Program<'info, marinade_cpi::program::MarinadeFinance>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

// ─── Events ─────────────────────────────────────────────────────────────────

#[event]
pub struct VaultInitialized {
    pub authority: Pubkey,
    pub csol_mint: Pubkey,
    pub timestamp: i64,
}

#[event]
pub struct Deposited {
    pub user: Pubkey,
    pub sol_amount: u64,
    pub csol_minted: u64,
    pub nav_per_csol: u64,
}

#[event]
pub struct Redeemed {
    pub user: Pubkey,
    pub csol_burned: u64,
    pub sol_returned: u64,
    pub nav_per_csol: u64,
}

#[event]
pub struct NavUpdated {
    pub old_nav: u64,
    pub new_nav: u64,
    pub csol_supply: u64,
    pub timestamp: i64,
}

#[event]
pub struct ActivityRevenueAccrued {
    pub gross_revenue: u64,
    pub net_revenue: u64,
    pub released_to_nav: u64,
    pub smoothing_retained: u64,
    pub new_nav: u64,
}

#[event]
pub struct MarinadeStaked {
    pub sol_amount: u64,
    pub total_staked: u64,
}

// ─── Errors ─────────────────────────────────────────────────────────────────

#[error_code]
pub enum CSOLError {
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Insufficient liquidity buffer for redemption")]
    InsufficientLiquidity,
    #[msg("Caller is not authorized")]
    Unauthorized,
    #[msg("NAV cannot be less than initial NAV")]
    InvalidNav,
    #[msg("Target stake is less than or equal to current staked amount")]
    NothingToStake,
}
