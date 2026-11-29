use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

declare_id!("BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq");

pub const CONFIG_SEED: &[u8] = b"config";
pub const ISSUER_SEED: &[u8] = b"issuer";
pub const ITEM_SEED: &[u8] = b"item";
pub const XFER_SEED: &[u8] = b"xfer";
pub const SALE_SEED: &[u8] = b"sale";
pub const RECEIPT_SEED: &[u8] = b"receipt";

/// Native Ed25519 signature verification program.
pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");
pub const INSTRUCTIONS_ID: Pubkey = pubkey!("Sysvar1nstructions1111111111111111111111111");

pub const TAP_PREFIX: &[u8; 7] = b"HLS1TAP";
pub const PAY_PREFIX: &[u8; 7] = b"HLS1PAY";
pub const TAP_LEN: usize = 116;
pub const PAY_LEN: usize = 119;

pub const ACTION_REGISTER: u8 = 0;
pub const ACTION_TRANSFER: u8 = 1;
pub const ACTION_BUY: u8 = 2;
// 3 is Check (the API's read-only tap; no instruction accepts it).
/// The seller's tap that arms a sale (`list_for_sale`): proves the owner holds the item.
pub const ACTION_SELL: u8 = 4;

/// In-person tap-to-pay window: a listing armed with this window can be paid only within this many
/// seconds of `list_for_sale` (`Sale.created_ts`, chain clock). After that the owner reopens it with
/// `cancel_sale` + `list_for_sale` (and a fresh Sell tap) in one transaction, which restarts the window.
#[constant]
pub const SALE_WINDOW_SECS: i64 = 600;
/// Delivery window: a listing armed with this window (the item travels to the buyer, who scans the
/// chip and pays on handover) can be paid within this many seconds of `list_for_sale`.
#[constant]
pub const DELIVERY_WINDOW_SECS: i64 = 86_400;
/// `complete_mpesa_sale` may land up to this long after the window closes: the API starts an M-Pesa
/// payment (STK push) only inside the window, and the buyer needs time to approve it on the phone.
#[constant]
pub const MPESA_GRACE_SECS: i64 = 300;

/// True while `now` is at most `window_secs` after `created_ts` (inclusive bound, no overflow).
pub fn sale_window_open(created_ts: i64, now: i64, window_secs: i64) -> bool {
    now <= created_ts.saturating_add(window_secs)
}

#[program]
pub mod halisi {
    use super::*;

    /// Creates the singleton Config. Only the program's upgrade authority (the deployer) may call it,
    /// so nobody can front-run the deployment and install their own keys.
    pub fn init_config(
        ctx: Context<InitConfig>,
        tap_verifier: Pubkey,
        payment_oracle: Pubkey,
        usdc_mint: Pubkey,
        max_attestation_age_slots: u64,
    ) -> Result<()> {
        require!(max_attestation_age_slots > 0, HalisiError::InvalidParams);
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.tap_verifier = tap_verifier;
        c.payment_oracle = payment_oracle;
        c.usdc_mint = usdc_mint;
        c.max_attestation_age_slots = max_attestation_age_slots;
        c.bump = ctx.bumps.config;
        emit!(ConfigInitialized {
            admin: c.admin,
            tap_verifier,
            payment_oracle,
            usdc_mint,
        });
        Ok(())
    }

    /// Admin-only key rotation. `new_admin` must co-sign (it may be the current admin), so the admin
    /// role can never be handed to a key nobody controls.
    pub fn update_config(
        ctx: Context<UpdateConfig>,
        tap_verifier: Pubkey,
        payment_oracle: Pubkey,
        usdc_mint: Pubkey,
        max_attestation_age_slots: u64,
    ) -> Result<()> {
        require!(max_attestation_age_slots > 0, HalisiError::InvalidParams);
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.new_admin.key();
        c.tap_verifier = tap_verifier;
        c.payment_oracle = payment_oracle;
        c.usdc_mint = usdc_mint;
        c.max_attestation_age_slots = max_attestation_age_slots;
        emit!(ConfigUpdated {
            admin: c.admin,
            tap_verifier,
            payment_oracle,
            usdc_mint,
            max_attestation_age_slots,
        });
        Ok(())
    }

    pub fn register_issuer(ctx: Context<RegisterIssuer>, name: String) -> Result<()> {
        require!(!name.is_empty() && name.len() <= 32, HalisiError::InvalidParams);
        let i = &mut ctx.accounts.issuer;
        i.authority = ctx.accounts.authority.key();
        i.name = name.clone();
        i.approved = false;
        i.items = 0;
        i.bump = ctx.bumps.issuer;
        emit!(IssuerRegistered { authority: i.authority, name });
        Ok(())
    }

    pub fn approve_issuer(ctx: Context<ApproveIssuer>, approved: bool) -> Result<()> {
        let i = &mut ctx.accounts.issuer;
        i.approved = approved;
        emit!(IssuerApproval { authority: i.authority, approved });
        Ok(())
    }

    pub fn register_item(
        ctx: Context<RegisterItem>,
        chip_hash: [u8; 32],
        name: String,
        category: String,
        serial_hash: [u8; 32],
        initial_owner: Pubkey,
    ) -> Result<()> {
        require!(!name.is_empty() && name.len() <= 40, HalisiError::InvalidParams);
        require!(category.len() <= 16, HalisiError::InvalidParams);
        require!(ctx.accounts.issuer.approved, HalisiError::IssuerNotApproved);

        let clock = Clock::get()?;
        let counter = verify_tap(
            &ctx.accounts.instructions,
            &ctx.accounts.config,
            ACTION_REGISTER,
            &ctx.accounts.item.key(),
            &chip_hash,
            &initial_owner,
            clock.slot,
        )?;

        let it = &mut ctx.accounts.item;
        it.chip_hash = chip_hash;
        it.issuer = ctx.accounts.authority.key();
        it.owner = initial_owner;
        it.status = ItemStatus::Active;
        it.name = name.clone();
        it.category = category.clone();
        it.serial_hash = serial_hash;
        it.last_counter = counter;
        it.transfer_count = 1;
        it.registered_ts = clock.unix_timestamp;
        it.stolen_ts = 0;
        it.stolen_report_hash = [0u8; 32];
        it.bump = ctx.bumps.item;

        let r = &mut ctx.accounts.record;
        r.item = it.key();
        r.index = 0;
        r.from = ctx.accounts.authority.key();
        r.to = initial_owner;
        r.kind = TransferKind::Register;
        r.price_usdc = 0;
        r.price_kes = 0;
        r.ts = clock.unix_timestamp;
        r.slot = clock.slot;
        r.bump = ctx.bumps.record;

        let iss = &mut ctx.accounts.issuer;
        iss.items = iss.items.checked_add(1).ok_or(HalisiError::InvalidParams)?;

        emit!(ItemRegistered {
            item: it.key(),
            chip_hash,
            issuer: it.issuer,
            owner: initial_owner,
            name,
            category,
        });
        Ok(())
    }

    pub fn transfer_item(ctx: Context<TransferItem>, new_owner: Pubkey) -> Result<()> {
        let item_key = ctx.accounts.item.key();
        require!(ctx.accounts.item.status == ItemStatus::Active, HalisiError::ItemStolen);
        require!(!sale_exists(&ctx.accounts.sale), HalisiError::SaleActive);
        require!(new_owner != ctx.accounts.item.owner, HalisiError::InvalidParams);

        let clock = Clock::get()?;
        let counter = verify_tap(
            &ctx.accounts.instructions,
            &ctx.accounts.config,
            ACTION_TRANSFER,
            &item_key,
            &ctx.accounts.item.chip_hash,
            &new_owner,
            clock.slot,
        )?;
        require!(counter > ctx.accounts.item.last_counter, HalisiError::StaleCounter);

        let from = ctx.accounts.item.owner;
        let it = &mut ctx.accounts.item;
        let index = it.transfer_count;
        it.owner = new_owner;
        it.last_counter = counter;
        it.transfer_count = index.checked_add(1).ok_or(HalisiError::InvalidParams)?;

        let r = &mut ctx.accounts.record;
        r.item = item_key;
        r.index = index;
        r.from = from;
        r.to = new_owner;
        r.kind = TransferKind::Gift;
        r.price_usdc = 0;
        r.price_kes = 0;
        r.ts = clock.unix_timestamp;
        r.slot = clock.slot;
        r.bump = ctx.bumps.record;

        emit!(ItemTransferred {
            item: item_key,
            index,
            from,
            to: new_owner,
            kind: TransferKind::Gift,
            price_usdc: 0,
            price_kes: 0,
        });
        Ok(())
    }

    pub fn report_stolen(ctx: Context<ReportStolen>, report_hash: [u8; 32]) -> Result<()> {
        require!(ctx.accounts.item.status == ItemStatus::Active, HalisiError::ItemStolen);
        let clock = Clock::get()?;
        let it = &mut ctx.accounts.item;
        it.status = ItemStatus::Stolen;
        it.stolen_ts = clock.unix_timestamp;
        it.stolen_report_hash = report_hash;
        let item_key = it.key();

        // Close any open sale, refunding rent to the owner.
        if sale_exists(&ctx.accounts.sale) {
            close_program_account(
                ctx.accounts.sale.as_ref(),
                ctx.accounts.owner.as_ref(),
            )?;
            emit!(SaleCancelled { item: item_key });
        }
        emit!(ItemStolenReported {
            item: item_key,
            owner: ctx.accounts.owner.key(),
            report_hash,
        });
        Ok(())
    }

    pub fn mark_recovered(ctx: Context<MarkRecovered>) -> Result<()> {
        let it = &mut ctx.accounts.item;
        require!(it.status == ItemStatus::Stolen, HalisiError::InvalidParams);
        it.status = ItemStatus::Active;
        emit!(ItemRecovered { item: it.key(), owner: ctx.accounts.owner.key() });
        Ok(())
    }

    /// The seller arms a sale: needs a fresh Sell tap attestation (actor = the owner, counter newer than
    /// `last_counter`, which it consumes) earlier in the same transaction, so only someone holding the item
    /// can list it. Opens a tap-to-pay window of `window_secs` (SALE_WINDOW_SECS in person, or
    /// DELIVERY_WINDOW_SECS for a delivery) from `created_ts`. `reserved_buyer` = Pubkey::default() lets
    /// anyone pay; otherwise only that wallet can. An expired listing is reopened with `cancel_sale` +
    /// `list_for_sale` in one transaction, with a new Sell tap (the Sale PDA is closed, then created again).
    pub fn list_for_sale(
        ctx: Context<ListForSale>,
        price_usdc: u64,
        price_kes: u64,
        window_secs: i64,
        reserved_buyer: Pubkey,
    ) -> Result<()> {
        let item_key = ctx.accounts.item.key();
        let owner = ctx.accounts.owner.key();
        require!(ctx.accounts.item.status == ItemStatus::Active, HalisiError::ItemStolen);
        require!(price_usdc > 0 || price_kes > 0, HalisiError::InvalidParams);
        require!(
            window_secs == SALE_WINDOW_SECS || window_secs == DELIVERY_WINDOW_SECS,
            HalisiError::InvalidWindow
        );
        require!(reserved_buyer != owner, HalisiError::InvalidParams);

        let clock = Clock::get()?;
        let counter = verify_tap(
            &ctx.accounts.instructions,
            &ctx.accounts.config,
            ACTION_SELL,
            &item_key,
            &ctx.accounts.item.chip_hash,
            &owner,
            clock.slot,
        )?;
        require!(counter > ctx.accounts.item.last_counter, HalisiError::StaleCounter);
        ctx.accounts.item.last_counter = counter;

        let s = &mut ctx.accounts.sale;
        s.item = item_key;
        s.seller = owner;
        s.price_usdc = price_usdc;
        s.price_kes = price_kes;
        s.created_ts = clock.unix_timestamp;
        s.bump = ctx.bumps.sale;
        s.window_secs = window_secs;
        s.reserved_buyer = reserved_buyer;
        emit!(SaleListed { item: s.item, seller: s.seller, price_usdc, price_kes });
        Ok(())
    }

    pub fn cancel_sale(ctx: Context<CancelSale>) -> Result<()> {
        emit!(SaleCancelled { item: ctx.accounts.sale.item });
        Ok(())
    }

    /// `expected_price_usdc` is the price the buyer saw. It must equal the listing, so a seller cannot
    /// cancel and relist at a higher price ahead of an already signed purchase.
    /// Only within `sale.window_secs` of `list_for_sale`, and only by `sale.reserved_buyer` when one is set.
    pub fn buy_with_usdc(ctx: Context<BuyWithUsdc>, expected_price_usdc: u64) -> Result<()> {
        let item_key = ctx.accounts.item.key();
        require!(ctx.accounts.item.status == ItemStatus::Active, HalisiError::ItemStolen);
        let clock = Clock::get()?;
        require!(
            sale_window_open(
                ctx.accounts.sale.created_ts,
                clock.unix_timestamp,
                ctx.accounts.sale.window_secs
            ),
            HalisiError::SaleExpired
        );
        require!(
            buyer_allowed(&ctx.accounts.sale.reserved_buyer, &ctx.accounts.buyer.key()),
            HalisiError::NotReservedBuyer
        );
        let price = ctx.accounts.sale.price_usdc;
        require!(price > 0 && price == expected_price_usdc, HalisiError::PriceMismatch);
        require!(
            ctx.accounts.buyer.key() != ctx.accounts.item.owner,
            HalisiError::InvalidParams
        );

        let counter = verify_tap(
            &ctx.accounts.instructions,
            &ctx.accounts.config,
            ACTION_BUY,
            &item_key,
            &ctx.accounts.item.chip_hash,
            &ctx.accounts.buyer.key(),
            clock.slot,
        )?;
        require!(counter > ctx.accounts.item.last_counter, HalisiError::StaleCounter);

        transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.buyer_usdc.to_account_info(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.seller_usdc.to_account_info(),
                    authority: ctx.accounts.buyer.to_account_info(),
                },
            ),
            price,
            ctx.accounts.usdc_mint.decimals,
        )?;

        let buyer = ctx.accounts.buyer.key();
        let from = ctx.accounts.item.owner;
        let it = &mut ctx.accounts.item;
        let index = it.transfer_count;
        it.owner = buyer;
        it.last_counter = counter;
        it.transfer_count = index.checked_add(1).ok_or(HalisiError::InvalidParams)?;

        let r = &mut ctx.accounts.record;
        r.item = item_key;
        r.index = index;
        r.from = from;
        r.to = buyer;
        r.kind = TransferKind::SaleUsdc;
        r.price_usdc = price;
        r.price_kes = 0;
        r.ts = clock.unix_timestamp;
        r.slot = clock.slot;
        r.bump = ctx.bumps.record;

        emit!(ItemTransferred {
            item: item_key,
            index,
            from,
            to: buyer,
            kind: TransferKind::SaleUsdc,
            price_usdc: price,
            price_kes: 0,
        });
        Ok(())
    }

    /// Only within `sale.window_secs` + MPESA_GRACE_SECS of `list_for_sale`, and only by
    /// `sale.reserved_buyer` when one is set.
    pub fn complete_mpesa_sale(ctx: Context<CompleteMpesaSale>, receipt_hash: [u8; 32]) -> Result<()> {
        let item_key = ctx.accounts.item.key();
        require!(ctx.accounts.item.status == ItemStatus::Active, HalisiError::ItemStolen);
        let clock = Clock::get()?;
        require!(
            sale_window_open(
                ctx.accounts.sale.created_ts,
                clock.unix_timestamp,
                ctx.accounts.sale.window_secs.saturating_add(MPESA_GRACE_SECS)
            ),
            HalisiError::SaleExpired
        );
        require!(
            buyer_allowed(&ctx.accounts.sale.reserved_buyer, &ctx.accounts.buyer.key()),
            HalisiError::NotReservedBuyer
        );
        let price_kes = ctx.accounts.sale.price_kes;
        require!(price_kes > 0, HalisiError::PriceMismatch);
        require!(
            ctx.accounts.buyer.key() != ctx.accounts.item.owner,
            HalisiError::InvalidParams
        );

        let buyer = ctx.accounts.buyer.key();
        verify_payment(
            &ctx.accounts.instructions,
            &ctx.accounts.config,
            &ctx.accounts.sale.key(),
            price_kes,
            &receipt_hash,
            &buyer,
            clock.slot,
        )?;
        let counter = verify_tap(
            &ctx.accounts.instructions,
            &ctx.accounts.config,
            ACTION_BUY,
            &item_key,
            &ctx.accounts.item.chip_hash,
            &buyer,
            clock.slot,
        )?;
        require!(counter > ctx.accounts.item.last_counter, HalisiError::StaleCounter);

        ctx.accounts.receipt.buyer = buyer;
        ctx.accounts.receipt.sale_item = item_key;
        ctx.accounts.receipt.bump = ctx.bumps.receipt;

        let from = ctx.accounts.item.owner;
        let it = &mut ctx.accounts.item;
        let index = it.transfer_count;
        it.owner = buyer;
        it.last_counter = counter;
        it.transfer_count = index.checked_add(1).ok_or(HalisiError::InvalidParams)?;

        let r = &mut ctx.accounts.record;
        r.item = item_key;
        r.index = index;
        r.from = from;
        r.to = buyer;
        r.kind = TransferKind::SaleMpesa;
        r.price_usdc = 0;
        r.price_kes = price_kes;
        r.ts = clock.unix_timestamp;
        r.slot = clock.slot;
        r.bump = ctx.bumps.record;

        emit!(ItemTransferred {
            item: item_key,
            index,
            from,
            to: buyer,
            kind: TransferKind::SaleMpesa,
            price_usdc: 0,
            price_kes,
        });
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Attestation verification (Ed25519 program + Instructions sysvar, raw bytes)
// ---------------------------------------------------------------------------

fn sale_exists(sale: &UncheckedAccount) -> bool {
    sale.owner == &crate::ID && !sale.data_is_empty()
}

/// `reserved` is Pubkey::default() (anyone may pay) or the only buyer allowed to pay.
pub fn buyer_allowed(reserved: &Pubkey, buyer: &Pubkey) -> bool {
    *reserved == Pubkey::default() || reserved == buyer
}

/// Closes a program-owned account, refunding all lamports to `dest`.
fn close_program_account(acct: &AccountInfo, dest: &AccountInfo) -> Result<()> {
    let lamports = acct.lamports();
    **dest.try_borrow_mut_lamports()? = dest
        .lamports()
        .checked_add(lamports)
        .ok_or(HalisiError::InvalidParams)?;
    **acct.try_borrow_mut_lamports()? = 0;
    acct.try_borrow_mut_data()?.fill(0);
    acct.assign(&anchor_lang::system_program::ID);
    acct.resize(0)?;
    Ok(())
}

fn rd_u16(d: &[u8], o: usize) -> Result<usize> {
    let b = d.get(o..o + 2).ok_or(error!(HalisiError::BadEd25519Instruction))?;
    Ok(u16::from_le_bytes([b[0], b[1]]) as usize)
}

/// Index of the currently executing instruction (last 2 bytes of the sysvar).
fn current_index(d: &[u8]) -> Result<usize> {
    require!(d.len() >= 2, HalisiError::BadEd25519Instruction);
    rd_u16(d, d.len() - 2)
}

/// Parses (program_id, data) of instruction `i` from the raw instructions sysvar.
fn instruction_at(d: &[u8], i: usize) -> Result<(Pubkey, &[u8])> {
    let n = rd_u16(d, 0)?;
    require!(i < n, HalisiError::BadEd25519Instruction);
    let mut o = rd_u16(d, 2 + 2 * i)?;
    let n_accts = rd_u16(d, o)?;
    o += 2 + n_accts * 33;
    let pid = d.get(o..o + 32).ok_or(error!(HalisiError::BadEd25519Instruction))?;
    let program_id = Pubkey::try_from(pid).unwrap();
    o += 32;
    let len = rd_u16(d, o)?;
    o += 2;
    let data = d.get(o..o + len).ok_or(error!(HalisiError::BadEd25519Instruction))?;
    Ok((program_id, data))
}

/// Finds an Ed25519-program instruction before the current one that carries a
/// message of length N starting with `prefix`, signed by `signer`. Every Ed25519
/// instruction encountered must be self-contained (all instruction_index fields
/// u16::MAX) or the whole transaction is rejected.
fn find_attestation<const N: usize>(
    ixsys: &AccountInfo,
    signer: &Pubkey,
    prefix: &[u8; 7],
) -> Result<[u8; N]> {
    let ix_data = ixsys.try_borrow_data()?;
    let current = current_index(&ix_data)?;
    // Defense in depth: only accept a top-level call to this program. Under CPI the "current" index
    // would be the caller's instruction.
    require!(instruction_at(&ix_data, current)?.0 == crate::ID, HalisiError::Unauthorized);
    let mut seen_prefix = false;
    for i in 0..current {
        let (program_id, d) = instruction_at(&ix_data, i)?;
        if program_id != ED25519_PROGRAM_ID {
            continue;
        }
        require!(d.len() >= 16, HalisiError::BadEd25519Instruction);
        require!(d[0] == 1, HalisiError::BadEd25519Instruction);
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
            HalisiError::BadEd25519Instruction
        );
        require!(
            sig_off.checked_add(64).map_or(false, |e| e <= d.len())
                && pk_off.checked_add(32).map_or(false, |e| e <= d.len())
                && msg_off.checked_add(msg_size).map_or(false, |e| e <= d.len()),
            HalisiError::BadEd25519Instruction
        );
        if msg_size < 7 || &d[msg_off..msg_off + 7] != prefix {
            continue;
        }
        require!(msg_size == N, HalisiError::BadAttestation);
        seen_prefix = true;
        if &d[pk_off..pk_off + 32] == signer.as_ref() {
            let mut out = [0u8; N];
            out.copy_from_slice(&d[msg_off..msg_off + N]);
            return Ok(out);
        }
    }
    if seen_prefix {
        err!(HalisiError::UnknownVerifier)
    } else {
        err!(HalisiError::MissingAttestation)
    }
}

fn check_fresh(att_slot: u64, now: u64, max_age: u64) -> Result<()> {
    require!(att_slot <= now && now - att_slot <= max_age, HalisiError::StaleAttestation);
    Ok(())
}

/// Verifies a 116-byte tap attestation; returns the chip counter it carries.
fn verify_tap(
    ixsys: &AccountInfo,
    config: &Config,
    action: u8,
    item: &Pubkey,
    chip_hash: &[u8; 32],
    actor: &Pubkey,
    now_slot: u64,
) -> Result<u32> {
    let m: [u8; TAP_LEN] = find_attestation(ixsys, &config.tap_verifier, TAP_PREFIX)?;
    require!(m[7] == action, HalisiError::BadAttestation);
    require!(m[8..40] == item.to_bytes(), HalisiError::BadAttestation);
    require!(m[40..72] == *chip_hash, HalisiError::BadAttestation);
    require!(m[76..108] == actor.to_bytes(), HalisiError::BadAttestation);
    let att_slot = u64::from_le_bytes(m[108..116].try_into().unwrap());
    check_fresh(att_slot, now_slot, config.max_attestation_age_slots)?;
    Ok(u32::from_le_bytes(m[72..76].try_into().unwrap()))
}

/// Verifies a 119-byte M-Pesa payment attestation.
fn verify_payment(
    ixsys: &AccountInfo,
    config: &Config,
    sale: &Pubkey,
    price_kes: u64,
    receipt_hash: &[u8; 32],
    buyer: &Pubkey,
    now_slot: u64,
) -> Result<()> {
    let m: [u8; PAY_LEN] = find_attestation(ixsys, &config.payment_oracle, PAY_PREFIX)?;
    require!(m[7..39] == sale.to_bytes(), HalisiError::BadAttestation);
    let amount = u64::from_le_bytes(m[39..47].try_into().unwrap());
    require!(amount == price_kes, HalisiError::PriceMismatch);
    require!(m[47..79] == *receipt_hash, HalisiError::BadAttestation);
    require!(m[79..111] == buyer.to_bytes(), HalisiError::BadAttestation);
    let att_slot = u64::from_le_bytes(m[111..119].try_into().unwrap());
    check_fresh(att_slot, now_slot, config.max_attestation_age_slots)
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub tap_verifier: Pubkey,
    pub payment_oracle: Pubkey,
    pub usdc_mint: Pubkey,
    pub max_attestation_age_slots: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Issuer {
    pub authority: Pubkey,
    #[max_len(32)]
    pub name: String,
    pub approved: bool,
    pub items: u32,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum ItemStatus {
    Active,
    Stolen,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum TransferKind {
    Register,
    Gift,
    SaleUsdc,
    SaleMpesa,
}

#[account]
#[derive(InitSpace)]
pub struct Item {
    pub chip_hash: [u8; 32],
    pub issuer: Pubkey,
    pub owner: Pubkey,
    pub status: ItemStatus,
    #[max_len(40)]
    pub name: String,
    #[max_len(16)]
    pub category: String,
    pub serial_hash: [u8; 32],
    pub last_counter: u32,
    pub transfer_count: u32,
    pub registered_ts: i64,
    pub stolen_ts: i64,
    pub stolen_report_hash: [u8; 32],
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct TransferRecord {
    pub item: Pubkey,
    pub index: u32,
    pub from: Pubkey,
    pub to: Pubkey,
    pub kind: TransferKind,
    pub price_usdc: u64,
    pub price_kes: u64,
    pub ts: i64,
    pub slot: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Sale {
    pub item: Pubkey,
    pub seller: Pubkey,
    pub price_usdc: u64,
    pub price_kes: u64,
    pub created_ts: i64,
    pub bump: u8,
    // Appended (layout change of a short-lived account): the payment window chosen at listing time
    // (SALE_WINDOW_SECS or DELIVERY_WINDOW_SECS) and the only buyer allowed to pay
    // (Pubkey::default() = anyone).
    pub window_secs: i64,
    pub reserved_buyer: Pubkey,
}

#[account]
#[derive(InitSpace)]
pub struct ReceiptUsed {
    pub buyer: Pubkey,
    pub sale_item: Pubkey,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    /// This program's ProgramData account (upgradeable loader); its upgrade authority must sign.
    #[account(
        seeds = [crate::ID.as_ref()], bump, seeds::program = bpf_loader_upgradeable::ID,
        constraint = program_data.upgrade_authority_address == Some(admin.key()) @ HalisiError::Unauthorized
    )]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    #[account(constraint = admin.key() == config.admin @ HalisiError::Unauthorized)]
    pub admin: Signer<'info>,
    /// The admin after this call; equal to `admin` for a plain key rotation.
    pub new_admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct RegisterIssuer<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        init, payer = authority, space = 8 + Issuer::INIT_SPACE,
        seeds = [ISSUER_SEED, authority.key().as_ref()], bump
    )]
    pub issuer: Account<'info, Issuer>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ApproveIssuer<'info> {
    #[account(constraint = admin.key() == config.admin @ HalisiError::Unauthorized)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ISSUER_SEED, issuer.authority.as_ref()], bump = issuer.bump)]
    pub issuer: Account<'info, Issuer>,
}

#[derive(Accounts)]
#[instruction(chip_hash: [u8; 32])]
pub struct RegisterItem<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ISSUER_SEED, authority.key().as_ref()], bump = issuer.bump)]
    pub issuer: Account<'info, Issuer>,
    #[account(
        init, payer = authority, space = 8 + Item::INIT_SPACE,
        seeds = [ITEM_SEED, chip_hash.as_ref()], bump
    )]
    pub item: Box<Account<'info, Item>>,
    #[account(
        init, payer = authority, space = 8 + TransferRecord::INIT_SPACE,
        seeds = [XFER_SEED, item.key().as_ref(), &0u32.to_le_bytes()], bump
    )]
    pub record: Account<'info, TransferRecord>,
    /// CHECK: Instructions sysvar.
    #[account(address = INSTRUCTIONS_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct TransferItem<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        mut, seeds = [ITEM_SEED, item.chip_hash.as_ref()], bump = item.bump,
        constraint = item.owner == owner.key() @ HalisiError::NotOwner
    )]
    pub item: Box<Account<'info, Item>>,
    /// CHECK: the Sale PDA for this item; must not exist.
    #[account(seeds = [SALE_SEED, item.key().as_ref()], bump)]
    pub sale: UncheckedAccount<'info>,
    #[account(
        init, payer = owner, space = 8 + TransferRecord::INIT_SPACE,
        seeds = [XFER_SEED, item.key().as_ref(), &item.transfer_count.to_le_bytes()], bump
    )]
    pub record: Account<'info, TransferRecord>,
    /// CHECK: Instructions sysvar.
    #[account(address = INSTRUCTIONS_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ReportStolen<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut, seeds = [ITEM_SEED, item.chip_hash.as_ref()], bump = item.bump,
        constraint = item.owner == owner.key() @ HalisiError::NotOwner
    )]
    pub item: Account<'info, Item>,
    /// CHECK: the Sale PDA for this item; closed if it exists.
    #[account(mut, seeds = [SALE_SEED, item.key().as_ref()], bump)]
    pub sale: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct MarkRecovered<'info> {
    pub owner: Signer<'info>,
    #[account(
        mut, seeds = [ITEM_SEED, item.chip_hash.as_ref()], bump = item.bump,
        constraint = item.owner == owner.key() @ HalisiError::NotOwner
    )]
    pub item: Account<'info, Item>,
}

#[derive(Accounts)]
pub struct ListForSale<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// Mutable: the Sell tap's counter becomes `last_counter`.
    #[account(
        mut, seeds = [ITEM_SEED, item.chip_hash.as_ref()], bump = item.bump,
        constraint = item.owner == owner.key() @ HalisiError::NotOwner
    )]
    pub item: Box<Account<'info, Item>>,
    #[account(
        init, payer = owner, space = 8 + Sale::INIT_SPACE,
        seeds = [SALE_SEED, item.key().as_ref()], bump
    )]
    pub sale: Account<'info, Sale>,
    /// CHECK: Instructions sysvar.
    #[account(address = INSTRUCTIONS_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CancelSale<'info> {
    #[account(mut)]
    pub seller: Signer<'info>,
    #[account(
        mut, close = seller, seeds = [SALE_SEED, sale.item.as_ref()], bump = sale.bump,
        constraint = sale.seller == seller.key() @ HalisiError::NotOwner
    )]
    pub sale: Account<'info, Sale>,
}

#[derive(Accounts)]
pub struct BuyWithUsdc<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ITEM_SEED, item.chip_hash.as_ref()], bump = item.bump)]
    pub item: Box<Account<'info, Item>>,
    #[account(
        mut, close = seller, seeds = [SALE_SEED, item.key().as_ref()], bump = sale.bump,
        constraint = sale.item == item.key() @ HalisiError::NoSale,
        constraint = sale.seller == item.owner @ HalisiError::NoSale
    )]
    pub sale: Account<'info, Sale>,
    /// CHECK: the seller wallet (receives the Sale rent); equals sale.seller.
    #[account(mut, address = sale.seller)]
    pub seller: UncheckedAccount<'info>,
    #[account(address = config.usdc_mint)]
    pub usdc_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut, token::mint = usdc_mint, token::authority = buyer,
        token::token_program = token_program
    )]
    pub buyer_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut, token::mint = usdc_mint, token::authority = seller,
        token::token_program = token_program
    )]
    pub seller_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = buyer, space = 8 + TransferRecord::INIT_SPACE,
        seeds = [XFER_SEED, item.key().as_ref(), &item.transfer_count.to_le_bytes()], bump
    )]
    pub record: Account<'info, TransferRecord>,
    /// CHECK: Instructions sysvar.
    #[account(address = INSTRUCTIONS_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(receipt_hash: [u8; 32])]
pub struct CompleteMpesaSale<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ITEM_SEED, item.chip_hash.as_ref()], bump = item.bump)]
    pub item: Box<Account<'info, Item>>,
    #[account(
        mut, close = seller, seeds = [SALE_SEED, item.key().as_ref()], bump = sale.bump,
        constraint = sale.item == item.key() @ HalisiError::NoSale,
        constraint = sale.seller == item.owner @ HalisiError::NoSale
    )]
    pub sale: Account<'info, Sale>,
    /// CHECK: the seller wallet (receives the Sale rent); equals sale.seller.
    #[account(mut, address = sale.seller)]
    pub seller: UncheckedAccount<'info>,
    #[account(
        init, payer = buyer, space = 8 + ReceiptUsed::INIT_SPACE,
        seeds = [RECEIPT_SEED, receipt_hash.as_ref()], bump
    )]
    pub receipt: Account<'info, ReceiptUsed>,
    #[account(
        init, payer = buyer, space = 8 + TransferRecord::INIT_SPACE,
        seeds = [XFER_SEED, item.key().as_ref(), &item.transfer_count.to_le_bytes()], bump
    )]
    pub record: Account<'info, TransferRecord>,
    /// CHECK: Instructions sysvar.
    #[account(address = INSTRUCTIONS_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

#[event]
pub struct ConfigInitialized {
    pub admin: Pubkey,
    pub tap_verifier: Pubkey,
    pub payment_oracle: Pubkey,
    pub usdc_mint: Pubkey,
}

#[event]
pub struct ConfigUpdated {
    pub admin: Pubkey,
    pub tap_verifier: Pubkey,
    pub payment_oracle: Pubkey,
    pub usdc_mint: Pubkey,
    pub max_attestation_age_slots: u64,
}

#[event]
pub struct IssuerRegistered {
    pub authority: Pubkey,
    pub name: String,
}

#[event]
pub struct IssuerApproval {
    pub authority: Pubkey,
    pub approved: bool,
}

#[event]
pub struct ItemRegistered {
    pub item: Pubkey,
    pub chip_hash: [u8; 32],
    pub issuer: Pubkey,
    pub owner: Pubkey,
    pub name: String,
    pub category: String,
}

#[event]
pub struct ItemTransferred {
    pub item: Pubkey,
    pub index: u32,
    pub from: Pubkey,
    pub to: Pubkey,
    pub kind: TransferKind,
    pub price_usdc: u64,
    pub price_kes: u64,
}

#[event]
pub struct ItemStolenReported {
    pub item: Pubkey,
    pub owner: Pubkey,
    pub report_hash: [u8; 32],
}

#[event]
pub struct ItemRecovered {
    pub item: Pubkey,
    pub owner: Pubkey,
}

#[event]
pub struct SaleListed {
    pub item: Pubkey,
    pub seller: Pubkey,
    pub price_usdc: u64,
    pub price_kes: u64,
}

#[event]
pub struct SaleCancelled {
    pub item: Pubkey,
}

#[error_code]
pub enum HalisiError {
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Issuer is not approved")]
    IssuerNotApproved,
    #[msg("Item is reported stolen")]
    ItemStolen,
    #[msg("Signer is not the owner")]
    NotOwner,
    #[msg("An active sale exists for this item")]
    SaleActive,
    #[msg("No sale for this item")]
    NoSale,
    #[msg("Chip counter is not newer than the last seen counter")]
    StaleCounter,
    #[msg("Attestation is too old")]
    StaleAttestation,
    #[msg("Malformed Ed25519 instruction")]
    BadEd25519Instruction,
    #[msg("Attestation does not match this request")]
    BadAttestation,
    #[msg("Attestation was not signed by the configured key")]
    UnknownVerifier,
    #[msg("Required attestation is missing")]
    MissingAttestation,
    #[msg("Payment does not match the listed price")]
    PriceMismatch,
    #[msg("Invalid parameters")]
    InvalidParams,
    // New codes go last: existing error numbers must not shift.
    #[msg("The payment window has closed; the seller must reopen the sale")]
    SaleExpired,
    #[msg("The sale window must be SALE_WINDOW_SECS (in person) or DELIVERY_WINDOW_SECS (delivery)")]
    InvalidWindow,
    #[msg("This sale is reserved for another buyer")]
    NotReservedBuyer,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sale_window_boundaries() {
        let t = 1_700_000_000;
        assert!(sale_window_open(t, t, SALE_WINDOW_SECS));
        assert!(sale_window_open(t, t + SALE_WINDOW_SECS, SALE_WINDOW_SECS));
        assert!(!sale_window_open(t, t + SALE_WINDOW_SECS + 1, SALE_WINDOW_SECS));
        let mpesa = SALE_WINDOW_SECS + MPESA_GRACE_SECS;
        assert!(sale_window_open(t, t + mpesa, mpesa));
        assert!(!sale_window_open(t, t + mpesa + 1, mpesa));
        assert!(sale_window_open(i64::MAX - 1, i64::MAX, SALE_WINDOW_SECS));
        assert!(sale_window_open(t, t + DELIVERY_WINDOW_SECS, DELIVERY_WINDOW_SECS));
        assert!(!sale_window_open(t, t + DELIVERY_WINDOW_SECS + 1, DELIVERY_WINDOW_SECS));
    }

    #[test]
    fn reserved_buyer_rule() {
        let a = Pubkey::new_unique();
        let b = Pubkey::new_unique();
        assert!(buyer_allowed(&Pubkey::default(), &a));
        assert!(buyer_allowed(&a, &a));
        assert!(!buyer_allowed(&a, &b));
    }
}
