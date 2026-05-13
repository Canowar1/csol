# cSOL Protocol

**cSOL** is an activity-backed, yield-bearing liquid asset built on Solana. Unlike traditional liquid staking tokens (LSTs) that rely exclusively on validator emissions, cSOL sustainably appreciates its Net Asset Value (NAV) by combining **Base DeFi Yield** with **Protocol Activity Revenue**.

---

## 🏛️ Core Architecture

The protocol is composed of three interconnected layers:

### 1. `csol-vault` (Treasury & Mint Engine)
The central yield-bearing vault program. Users deposit native `SOL` to receive `cSOL` tokens minted at the current prevailing Net Asset Value (NAV). Total Value Locked (TVL) is dynamically managed across distinct target allocations:
- **Liquidity Buffer (15%)**: Readily available native SOL retained to ensure smooth, instant redemptions.
- **Base Yield Allocation (45%)**: Idle reserves automatically deployed to **Marinade Finance** liquid staking via decentralized Anchor CPI cranks to generate continuous foundational yield.
- **Activity Allocation (30%)**: Capital deployed as the initial bankroll for authorized activity protocols (e.g., the decentralized casino).
- **Reserve Smoothing (10%)**: Capital buffer retained to stabilize NAV appreciation during drawdowns.

### 2. `csol-casino` (Activity Layer)
A provably fair on-chain dice casino operating as the primary activity revenue driver for the protocol. 
- **Verifiable Randomness**: Fully upgraded to utilize **Switchboard VRF** (`VrfAccountData`), replacing centralized commit-reveal schemes with trustless hardware-secured entropy.
- **Sustainable Yield Accrual**: Wagers are settled against the house bankroll. Accumulated gross house revenue is periodically swept directly back into the `csol-vault` reserve. This triggers real-time NAV appreciation, directly distributing gaming yield to all `cSOL` token holders.

### 3. `app` (Frontend Interface)
A responsive Next.js application offering streamlined dashboards for users to deposit/redeem SOL, track historical NAV appreciation charts, and seamlessly interact with the decentralized casino games.

---

## 🚀 Recent Feature Integrations

- **Marinade Finance Integration**: Implemented asynchronous `stake_to_marinade` crank instructions within the vault. This enables permissionless deployment of "Bucket 2" allocations directly into Marinade to acquire yield-bearing `mSOL`.
- **Switchboard VRF Upgrade**: Completely refactored the dice game settlement logic. Games now read hardware-secured randomness buffers natively provided by Switchboard V2 VRF oracles, ensuring guaranteed game fairness.

---

## 🛠️ Development & Testing

### Prerequisites
- [Rust](https://www.rust-lang.org/)
- [Solana CLI](https://docs.solana.com/cli/install-solana-cli-tools)
- [Anchor Framework](https://www.anchor-lang.com/) (`v0.32.1`)
- [Node.js](https://nodejs.org/)

### Building Programs
To compile the Anchor smart contracts:
```bash
anchor build
```

### Running Tests
Execute the end-to-end integration test suite:
```bash
anchor test
```

### Running Frontend Locally
Navigate to the frontend application directory and start the dev server:
```bash
cd app
npm install
npm run dev
```

---

## 📄 License
ISC License
