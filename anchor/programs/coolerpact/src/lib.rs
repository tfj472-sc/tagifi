use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

declare_id!("6wrggccGbiCrdRV96UY1xZzkK2sYuUeVt1nN9Y6Eg37k");

pub const CAMPAIGN_SEED: &[u8] = b"campaign";
pub const VAULT_SEED: &[u8] = b"vault";
pub const OUTLET_SEED: &[u8] = b"outlet";
pub const CLAIM_SEED: &[u8] = b"claim";
pub const PHOTO_SEED: &[u8] = b"photo";

/// Native Ed25519 signature verification program.
pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");

pub const SLOT_HASHES_ID: Pubkey = pubkey!("SysvarS1otHashes111111111111111111111111111");
pub const INSTRUCTIONS_ID: Pubkey = pubkey!("Sysvar1nstructions1111111111111111111111111");

pub const MSG_LEN: usize = 150;
pub const MSG_PREFIX: &[u8; 6] = b"CPACT1";
/// After this long a Disputed claim that the auditor never resolved can be
/// released by anyone (in the duka's favour), so an unresponsive auditor cannot
/// hold funds hostage.
pub const DISPUTE_TIMEOUT_SECS: i64 = 7 * 24 * 60 * 60;
pub const CODE_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

#[program]
pub mod coolerpact {
    use super::*;

    pub fn create_campaign(
        ctx: Context<CreateCampaign>,
        campaign_id: u64,
        name: String,
        spec_hash: [u8; 32],
        verifiers: [Pubkey; 3],
        threshold: u8,
        reward_per_claim: u64,
        min_rival_share_bps: u16,
        start_ts: i64,
        period_secs: i64,
        num_periods: u32,
        challenge_secs: i64,
        capture_ttl_slots: u64,
    ) -> Result<()> {
        require!((1..=3).contains(&threshold), CoolerError::InvalidThreshold);
        require!(
            verifiers[0] != verifiers[1]
                && verifiers[0] != verifiers[2]
                && verifiers[1] != verifiers[2],
            CoolerError::DuplicateVerifierConfig
        );
        require!(
            period_secs > 0
                && num_periods > 0
                && min_rival_share_bps <= 10_000
                && challenge_secs >= 0
                && start_ts >= 0
                && reward_per_claim > 0
                && capture_ttl_slots >= 1
                && name.len() <= 32,
            CoolerError::InvalidParams
        );
        require!(
            period_secs.checked_mul(num_periods as i64).is_some()
                && start_ts.checked_add(period_secs * num_periods as i64).is_some(),
            CoolerError::InvalidParams
        );
        let c = &mut ctx.accounts.campaign;
        c.sponsor = ctx.accounts.sponsor.key();
        c.campaign_id = campaign_id;
        c.mint = ctx.accounts.mint.key();
        c.vault = ctx.accounts.vault.key();
        c.name = name;
        c.spec_hash = spec_hash;
        c.verifiers = verifiers;
        c.threshold = threshold;
        c.reward_per_claim = reward_per_claim;
        c.min_rival_share_bps = min_rival_share_bps;
        c.start_ts = start_ts;
        c.period_secs = period_secs;
        c.num_periods = num_periods;
        c.challenge_secs = challenge_secs;
        c.capture_ttl_slots = capture_ttl_slots;
        c.outlets = 0;
        c.claims_paid = 0;
        c.total_paid = 0;
        c.pending_claims = 0;
        c.bump = ctx.bumps.campaign;
        c.vault_bump = ctx.bumps.vault;
        Ok(())
    }

    pub fn fund(ctx: Context<Fund>, amount: u64) -> Result<()> {
        transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.sponsor_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.sponsor.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.mint.decimals,
        )
    }

    pub fn enroll_outlet(ctx: Context<EnrollOutlet>, cooler_id: [u8; 32]) -> Result<()> {
        let o = &mut ctx.accounts.outlet;
        o.campaign = ctx.accounts.campaign.key();
        o.owner = ctx.accounts.owner.key();
        o.cooler_id = cooler_id;
        o.paid_count = 0;
        o.failed_count = 0;
        o.bump = ctx.bumps.outlet;
        let c = &mut ctx.accounts.campaign;
        c.outlets = c.outlets.checked_add(1).ok_or(CoolerError::InvalidParams)?;
        Ok(())
    }

    pub fn start_capture(ctx: Context<StartCapture>, period: u32) -> Result<()> {
        let c = &ctx.accounts.campaign;
        let now = Clock::get()?.unix_timestamp;
        require!(now >= c.start_ts, CoolerError::CampaignNotStarted);
        let cur = (now - c.start_ts) / c.period_secs;
        require!(cur < c.num_periods as i64, CoolerError::CampaignEnded);
        require!(period as i64 == cur, CoolerError::WrongPeriod);

        let claim = &mut ctx.accounts.claim;
        let is_new = claim.outlet == Pubkey::default();
        if !is_new {
            require!(
                claim.state == ClaimState::Captured || claim.state == ClaimState::Failed,
                CoolerError::InvalidState
            );
        } else {
            claim.campaign = c.key();
            claim.outlet = ctx.accounts.outlet.key();
            claim.owner = ctx.accounts.owner.key();
            claim.period = period;
            claim.bump = ctx.bumps.claim;
        }

        let (slot, code) = read_slot_code(&ctx.accounts.slot_hashes)?;
        claim.state = ClaimState::Captured;
        claim.code = code;
        claim.capture_slot = slot;
        claim.capture_ts = now;
        claim.photo_hash = [0u8; 32];
        claim.rival_share_bps = 0;
        claim.approvals = 0;
        claim.rejections = 0;
        claim.attested_ts = 0;
        emit!(CaptureStarted {
            claim: claim.key(),
            code,
            capture_slot: slot,
        });
        Ok(())
    }

    pub fn submit_attestations(ctx: Context<SubmitAttestations>, photo_hash: [u8; 32]) -> Result<()> {
        let campaign = &ctx.accounts.campaign;
        let claim = &mut ctx.accounts.claim;
        let clock = Clock::get()?;
        require!(claim.state == ClaimState::Captured, CoolerError::InvalidState);
        // No new liabilities once the campaign is over (the sponsor may withdraw).
        let end = campaign
            .start_ts
            .saturating_add(campaign.period_secs.saturating_mul(campaign.num_periods as i64));
        require!(clock.unix_timestamp < end, CoolerError::CampaignEnded);
        require!(
            clock.slot <= claim.capture_slot.saturating_add(campaign.capture_ttl_slots),
            CoolerError::CaptureExpired
        );

        let ix_data = ctx.accounts.instructions.try_borrow_data()?;
        let current = current_index(&ix_data)?;

        let mut approvals: u8 = 0;
        let mut rejections: u8 = 0;
        let mut min_share: Option<u16> = None;

        for i in 0..current {
            let (program_id, d) = instruction_at(&ix_data, i)?;
            if program_id != ED25519_PROGRAM_ID {
                continue;
            }
            require!(d.len() >= 16, CoolerError::BadEd25519Instruction);
            require!(d[0] == 1, CoolerError::BadEd25519Instruction);
            let rd = |o: usize| u16::from_le_bytes([d[o], d[o + 1]]);
            let sig_off = rd(2) as usize;
            let sig_ix = rd(4);
            let pk_off = rd(6) as usize;
            let pk_ix = rd(8);
            let msg_off = rd(10) as usize;
            let msg_size = rd(12) as usize;
            let msg_ix = rd(14);
            // Known exploit: offsets pointing at other instructions' data.
            require!(
                sig_ix == u16::MAX && pk_ix == u16::MAX && msg_ix == u16::MAX,
                CoolerError::BadEd25519Instruction
            );
            require!(msg_size == MSG_LEN, CoolerError::BadEd25519Instruction);
            require!(
                sig_off.checked_add(64).map_or(false, |e| e <= d.len())
                    && pk_off.checked_add(32).map_or(false, |e| e <= d.len())
                    && msg_off.checked_add(MSG_LEN).map_or(false, |e| e <= d.len()),
                CoolerError::BadEd25519Instruction
            );
            let pk = Pubkey::try_from(&d[pk_off..pk_off + 32])
                .map_err(|_| error!(CoolerError::BadEd25519Instruction))?;
            let m = &d[msg_off..msg_off + MSG_LEN];

            require!(&m[0..6] == MSG_PREFIX, CoolerError::BadAttestation);
            require!(m[6..38] == campaign.key().to_bytes(), CoolerError::BadAttestation);
            require!(m[38..70] == claim.key().to_bytes(), CoolerError::BadAttestation);
            require!(m[70..102] == photo_hash, CoolerError::BadAttestation);
            require!(m[102..107] == claim.code, CoolerError::BadAttestation);
            require!(
                m[107..115] == claim.capture_slot.to_le_bytes(),
                CoolerError::BadAttestation
            );
            let share = u16::from_le_bytes([m[115], m[116]]);
            let pass = m[117];
            require!(pass <= 1, CoolerError::BadAttestation);
            require!(m[118..150] == campaign.spec_hash, CoolerError::BadAttestation);

            let idx = campaign
                .verifiers
                .iter()
                .position(|v| *v == pk)
                .ok_or(CoolerError::UnknownVerifier)?;
            let bit = 1u8 << idx;
            require!((approvals | rejections) & bit == 0, CoolerError::DuplicateVerifier);
            if pass == 1 {
                approvals |= bit;
                min_share = Some(min_share.map_or(share, |s| s.min(share)));
            } else {
                rejections |= bit;
            }
        }

        let signers = (approvals | rejections).count_ones() as u8;
        require!(signers >= campaign.threshold, CoolerError::QuorumNotMet);

        let share = min_share.unwrap_or(0);
        let passed = approvals.count_ones() as u8 >= campaign.threshold
            && share >= campaign.min_rival_share_bps;

        claim.photo_hash = photo_hash;
        claim.approvals = approvals;
        claim.rejections = rejections;
        claim.rival_share_bps = share;
        claim.attested_ts = clock.unix_timestamp;
        ctx.accounts.photo_seen.claim = claim.key();
        ctx.accounts.photo_seen.bump = ctx.bumps.photo_seen;

        if passed {
            claim.state = ClaimState::Passed;
            let c = &mut ctx.accounts.campaign;
            c.pending_claims = c.pending_claims.saturating_add(1);
            emit!(ClaimPassed {
                claim: claim.key(),
                rival_share_bps: share,
                approvals,
            });
        } else {
            claim.state = ClaimState::Failed;
            let o = &mut ctx.accounts.outlet;
            o.failed_count = o.failed_count.saturating_add(1);
            emit!(ClaimFailed {
                claim: claim.key(),
                rival_share_bps: share,
                approvals,
                rejections,
            });
        }
        Ok(())
    }

    pub fn dispute(ctx: Context<Dispute>) -> Result<()> {
        let claim = &mut ctx.accounts.claim;
        require!(claim.state == ClaimState::Passed, CoolerError::InvalidState);
        let now = Clock::get()?.unix_timestamp;
        require!(
            now < claim.attested_ts.saturating_add(ctx.accounts.campaign.challenge_secs),
            CoolerError::ChallengeWindowClosed
        );
        claim.state = ClaimState::Disputed;
        // attested_ts now records when the dispute was raised (for the timeout).
        claim.attested_ts = now;
        Ok(())
    }

    /// Permissionless: release a dispute the auditor left unresolved for
    /// DISPUTE_TIMEOUT_SECS, in the duka's favour (claim becomes settleable).
    pub fn expire_dispute(ctx: Context<ExpireDispute>) -> Result<()> {
        let claim = &mut ctx.accounts.claim;
        require!(claim.state == ClaimState::Disputed, CoolerError::InvalidState);
        let now = Clock::get()?.unix_timestamp;
        require!(
            now >= claim.attested_ts.saturating_add(DISPUTE_TIMEOUT_SECS),
            CoolerError::DisputeNotExpired
        );
        claim.state = ClaimState::Passed;
        claim.attested_ts = now.saturating_sub(ctx.accounts.campaign.challenge_secs);
        Ok(())
    }

    pub fn resolve_dispute(ctx: Context<ResolveDispute>, uphold: bool) -> Result<()> {
        let claim = &mut ctx.accounts.claim;
        require!(claim.state == ClaimState::Disputed, CoolerError::InvalidState);
        if uphold {
            let now = Clock::get()?.unix_timestamp;
            claim.state = ClaimState::Passed;
            claim.attested_ts = now.saturating_sub(ctx.accounts.campaign.challenge_secs);
        } else {
            claim.state = ClaimState::Failed;
            let o = &mut ctx.accounts.outlet;
            o.failed_count = o.failed_count.saturating_add(1);
            let c = &mut ctx.accounts.campaign;
            c.pending_claims = c.pending_claims.saturating_sub(1);
        }
        Ok(())
    }

    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let reward = ctx.accounts.campaign.reward_per_claim;
        require!(
            ctx.accounts.claim.state == ClaimState::Passed,
            CoolerError::InvalidState
        );
        let now = Clock::get()?.unix_timestamp;
        require!(
            now >= ctx
                .accounts
                .claim
                .attested_ts
                .saturating_add(ctx.accounts.campaign.challenge_secs),
            CoolerError::ChallengeWindowOpen
        );
        require!(ctx.accounts.vault.amount >= reward, CoolerError::InsufficientFunds);

        let sponsor = ctx.accounts.campaign.sponsor;
        let id = ctx.accounts.campaign.campaign_id.to_le_bytes();
        let bump = [ctx.accounts.campaign.bump];
        let seeds: &[&[u8]] = &[CAMPAIGN_SEED, sponsor.as_ref(), &id, &bump];
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.owner_token.to_account_info(),
                    authority: ctx.accounts.campaign.to_account_info(),
                },
                &[seeds],
            ),
            reward,
            ctx.accounts.mint.decimals,
        )?;

        ctx.accounts.claim.state = ClaimState::Paid;
        let o = &mut ctx.accounts.outlet;
        o.paid_count = o.paid_count.saturating_add(1);
        let c = &mut ctx.accounts.campaign;
        c.claims_paid = c.claims_paid.saturating_add(1);
        c.pending_claims = c.pending_claims.saturating_sub(1);
        c.total_paid = c.total_paid.saturating_add(reward);
        emit!(ClaimPaid {
            claim: ctx.accounts.claim.key(),
            owner: ctx.accounts.claim.owner,
            amount: reward,
        });
        Ok(())
    }

    pub fn withdraw_remaining(ctx: Context<WithdrawRemaining>, amount: u64) -> Result<()> {
        let c = &ctx.accounts.campaign;
        let now = Clock::get()?.unix_timestamp;
        let end = c.start_ts.saturating_add(c.period_secs.saturating_mul(c.num_periods as i64));
        require!(now >= end, CoolerError::CampaignActive);
        // Keep enough in the vault to pay every Passed/Disputed claim.
        let reserved = (c.pending_claims as u64).saturating_mul(c.reward_per_claim);
        require!(
            ctx.accounts.vault.amount.saturating_sub(reserved) >= amount,
            CoolerError::InsufficientFunds
        );

        let sponsor = c.sponsor;
        let id = c.campaign_id.to_le_bytes();
        let bump = [c.bump];
        let seeds: &[&[u8]] = &[CAMPAIGN_SEED, sponsor.as_ref(), &id, &bump];
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.sponsor_token.to_account_info(),
                    authority: ctx.accounts.campaign.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.mint.decimals,
        )
    }
}

fn rd_u16(d: &[u8], o: usize) -> Result<usize> {
    let b = d.get(o..o + 2).ok_or(error!(CoolerError::BadEd25519Instruction))?;
    Ok(u16::from_le_bytes([b[0], b[1]]) as usize)
}

/// Index of the currently executing instruction (last 2 bytes of the
/// instructions sysvar).
fn current_index(d: &[u8]) -> Result<usize> {
    require!(d.len() >= 2, CoolerError::BadEd25519Instruction);
    rd_u16(d, d.len() - 2)
}

/// Parses (program_id, data) of instruction `i` from the raw instructions sysvar.
fn instruction_at(d: &[u8], i: usize) -> Result<(Pubkey, &[u8])> {
    let n = rd_u16(d, 0)?;
    require!(i < n, CoolerError::BadEd25519Instruction);
    let mut o = rd_u16(d, 2 + 2 * i)?;
    let n_accts = rd_u16(d, o)?;
    o += 2 + n_accts * 33;
    let pid = d.get(o..o + 32).ok_or(error!(CoolerError::BadEd25519Instruction))?;
    let program_id = Pubkey::try_from(pid).unwrap();
    o += 32;
    let len = rd_u16(d, o)?;
    o += 2;
    let data = d.get(o..o + len).ok_or(error!(CoolerError::BadEd25519Instruction))?;
    Ok((program_id, data))
}

/// Reads the most recent SlotHashes entry (slot, hash) from the raw sysvar
/// account bytes and derives the 5-char freshness code.
fn read_slot_code(slot_hashes: &UncheckedAccount) -> Result<(u64, [u8; 5])> {
    let data = slot_hashes
        .try_borrow_data()
        .map_err(|_| error!(CoolerError::SlotHashesUnavailable))?;
    require!(data.len() >= 48, CoolerError::SlotHashesUnavailable);
    let len = u64::from_le_bytes(data[0..8].try_into().unwrap());
    require!(len > 0, CoolerError::SlotHashesUnavailable);
    let slot = u64::from_le_bytes(data[8..16].try_into().unwrap());
    let v = u32::from_be_bytes(data[16..20].try_into().unwrap());
    let mut code = [0u8; 5];
    for (i, c) in code.iter_mut().enumerate() {
        *c = CODE_ALPHABET[((v >> (27 - 5 * i as u32)) & 31) as usize];
    }
    Ok((slot, code))
}

// ---------------------------------------------------------------- accounts

#[derive(Accounts)]
#[instruction(campaign_id: u64)]
pub struct CreateCampaign<'info> {
    #[account(mut)]
    pub sponsor: Signer<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        init,
        payer = sponsor,
        space = 8 + Campaign::INIT_SPACE,
        seeds = [CAMPAIGN_SEED, sponsor.key().as_ref(), &campaign_id.to_le_bytes()],
        bump
    )]
    pub campaign: Account<'info, Campaign>,
    #[account(
        init,
        payer = sponsor,
        seeds = [VAULT_SEED, campaign.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = campaign,
        token::token_program = token_program
    )]
    pub vault: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Fund<'info> {
    #[account(mut)]
    pub sponsor: Signer<'info>,
    #[account(has_one = sponsor @ CoolerError::Unauthorized, has_one = mint, has_one = vault)]
    pub campaign: Account<'info, Campaign>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = sponsor)]
    pub sponsor_token: InterfaceAccount<'info, TokenAccount>,
    #[account(mut)]
    pub vault: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct EnrollOutlet<'info> {
    #[account(mut)]
    pub sponsor: Signer<'info>,
    #[account(mut, has_one = sponsor @ CoolerError::Unauthorized)]
    pub campaign: Account<'info, Campaign>,
    /// CHECK: the shop owner; only its key is stored.
    pub owner: UncheckedAccount<'info>,
    #[account(
        init,
        payer = sponsor,
        space = 8 + Outlet::INIT_SPACE,
        seeds = [OUTLET_SEED, campaign.key().as_ref(), owner.key().as_ref()],
        bump
    )]
    pub outlet: Account<'info, Outlet>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(period: u32)]
pub struct StartCapture<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    pub campaign: Account<'info, Campaign>,
    #[account(
        seeds = [OUTLET_SEED, campaign.key().as_ref(), owner.key().as_ref()],
        bump = outlet.bump,
        has_one = campaign,
        has_one = owner @ CoolerError::Unauthorized
    )]
    pub outlet: Account<'info, Outlet>,
    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + Claim::INIT_SPACE,
        seeds = [CLAIM_SEED, outlet.key().as_ref(), &period.to_le_bytes()],
        bump
    )]
    pub claim: Account<'info, Claim>,
    /// CHECK: SlotHashes sysvar, read as raw bytes.
    #[account(address = SLOT_HASHES_ID)]
    pub slot_hashes: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(photo_hash: [u8; 32])]
pub struct SubmitAttestations<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut)]
    pub campaign: Account<'info, Campaign>,
    #[account(
        mut,
        seeds = [OUTLET_SEED, campaign.key().as_ref(), owner.key().as_ref()],
        bump = outlet.bump,
        has_one = campaign
    )]
    pub outlet: Account<'info, Outlet>,
    #[account(
        mut,
        seeds = [CLAIM_SEED, outlet.key().as_ref(), &claim.period.to_le_bytes()],
        bump = claim.bump,
        has_one = campaign,
        has_one = outlet,
        has_one = owner @ CoolerError::Unauthorized
    )]
    pub claim: Account<'info, Claim>,
    #[account(
        init,
        payer = owner,
        space = 8 + PhotoSeen::INIT_SPACE,
        seeds = [PHOTO_SEED, photo_hash.as_ref()],
        bump
    )]
    pub photo_seen: Account<'info, PhotoSeen>,
    /// CHECK: Instructions sysvar.
    #[account(address = INSTRUCTIONS_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Dispute<'info> {
    pub sponsor: Signer<'info>,
    #[account(has_one = sponsor @ CoolerError::Unauthorized)]
    pub campaign: Account<'info, Campaign>,
    #[account(mut, has_one = campaign)]
    pub claim: Account<'info, Claim>,
}

#[derive(Accounts)]
pub struct ResolveDispute<'info> {
    #[account(constraint = auditor.key() == campaign.verifiers[2] @ CoolerError::Unauthorized)]
    pub auditor: Signer<'info>,
    #[account(mut)]
    pub campaign: Account<'info, Campaign>,
    #[account(mut, has_one = campaign, has_one = outlet)]
    pub claim: Account<'info, Claim>,
    #[account(mut, has_one = campaign)]
    pub outlet: Account<'info, Outlet>,
}

#[derive(Accounts)]
pub struct ExpireDispute<'info> {
    pub signer: Signer<'info>,
    pub campaign: Account<'info, Campaign>,
    #[account(mut, has_one = campaign)]
    pub claim: Account<'info, Claim>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    pub signer: Signer<'info>,
    #[account(mut, has_one = mint, has_one = vault)]
    pub campaign: Account<'info, Campaign>,
    #[account(mut, has_one = campaign)]
    pub outlet: Account<'info, Outlet>,
    #[account(mut, has_one = campaign, has_one = outlet)]
    pub claim: Account<'info, Claim>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut)]
    pub vault: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = claim.owner)]
    pub owner_token: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct WithdrawRemaining<'info> {
    pub sponsor: Signer<'info>,
    #[account(has_one = sponsor @ CoolerError::Unauthorized, has_one = mint, has_one = vault)]
    pub campaign: Account<'info, Campaign>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut)]
    pub vault: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = sponsor)]
    pub sponsor_token: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

// ------------------------------------------------------------------- state

#[account]
#[derive(InitSpace)]
pub struct Campaign {
    pub sponsor: Pubkey,
    pub campaign_id: u64,
    pub mint: Pubkey,
    pub vault: Pubkey,
    #[max_len(32)]
    pub name: String,
    pub spec_hash: [u8; 32],
    /// 0 = model A, 1 = model B, 2 = human auditor
    pub verifiers: [Pubkey; 3],
    pub threshold: u8,
    pub reward_per_claim: u64,
    pub min_rival_share_bps: u16,
    pub start_ts: i64,
    pub period_secs: i64,
    pub num_periods: u32,
    pub challenge_secs: i64,
    pub capture_ttl_slots: u64,
    pub outlets: u32,
    pub claims_paid: u32,
    pub total_paid: u64,
    /// Claims in Passed or Disputed state, i.e. rewards owed from the vault.
    pub pending_claims: u32,
    pub bump: u8,
    pub vault_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Outlet {
    pub campaign: Pubkey,
    pub owner: Pubkey,
    pub cooler_id: [u8; 32],
    pub paid_count: u32,
    pub failed_count: u32,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Default, InitSpace)]
pub enum ClaimState {
    #[default]
    Captured,
    Passed,
    Failed,
    Disputed,
    Paid,
}

#[account]
#[derive(InitSpace)]
pub struct Claim {
    pub campaign: Pubkey,
    pub outlet: Pubkey,
    pub owner: Pubkey,
    pub period: u32,
    pub state: ClaimState,
    pub code: [u8; 5],
    pub capture_slot: u64,
    pub capture_ts: i64,
    pub photo_hash: [u8; 32],
    pub rival_share_bps: u16,
    pub approvals: u8,
    pub rejections: u8,
    pub attested_ts: i64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct PhotoSeen {
    pub claim: Pubkey,
    pub bump: u8,
}

// ------------------------------------------------------------------ events

#[event]
pub struct CaptureStarted {
    pub claim: Pubkey,
    pub code: [u8; 5],
    pub capture_slot: u64,
}

#[event]
pub struct ClaimPassed {
    pub claim: Pubkey,
    pub rival_share_bps: u16,
    pub approvals: u8,
}

#[event]
pub struct ClaimFailed {
    pub claim: Pubkey,
    pub rival_share_bps: u16,
    pub approvals: u8,
    pub rejections: u8,
}

#[event]
pub struct ClaimPaid {
    pub claim: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
}

// ------------------------------------------------------------------ errors

#[error_code]
pub enum CoolerError {
    #[msg("Threshold must be between 1 and 3")]
    InvalidThreshold,
    #[msg("Verifier keys must be distinct")]
    DuplicateVerifierConfig,
    #[msg("Invalid campaign parameters")]
    InvalidParams,
    #[msg("Period does not match the current period")]
    WrongPeriod,
    #[msg("Campaign has not started")]
    CampaignNotStarted,
    #[msg("Campaign has ended")]
    CampaignEnded,
    #[msg("Campaign is still active")]
    CampaignActive,
    #[msg("Claim is in the wrong state")]
    InvalidState,
    #[msg("Capture code expired; start a new capture")]
    CaptureExpired,
    #[msg("Malformed Ed25519 instruction")]
    BadEd25519Instruction,
    #[msg("Attestation does not match this claim")]
    BadAttestation,
    #[msg("Signer is not a registered verifier")]
    UnknownVerifier,
    #[msg("Verifier signed more than once")]
    DuplicateVerifier,
    #[msg("Not enough distinct verifier signatures")]
    QuorumNotMet,
    #[msg("Challenge window is still open")]
    ChallengeWindowOpen,
    #[msg("Challenge window has closed")]
    ChallengeWindowClosed,
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Vault has insufficient funds")]
    InsufficientFunds,
    #[msg("Dispute has not timed out yet")]
    DisputeNotExpired,
    #[msg("SlotHashes sysvar unavailable")]
    SlotHashesUnavailable,
}
