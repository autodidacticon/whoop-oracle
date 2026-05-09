# Whoop Recovery Score Oracle — Implementation Plan
### Chainlink Functions · Ethereum Sepolia Testnet → Mainnet

---

## 1. Oracle Platform Comparison

Before committing to Chainlink, here is an honest comparison of the leading oracle platforms for this use case (publishing personal health data from a single authenticated API).

| Platform | Approach | Custom Auth APIs | Self-service | Cost model | Best for |
|---|---|---|---|---|---|
| **Chainlink Functions** | Serverless DON; JS code runs on-chain | ✅ Encrypted secrets | ✅ No node required | LINK per call | ✅ **Best fit — this plan** |
| **Chainlink Any API** | Direct request to a node operator | ✅ External adapter | ⚠️ Need node operator | LINK + node fee | Good if Functions unavailable |
| **API3 / dAPIs** | First-party oracle; API provider runs the node | ✅ First-party only | ⚠️ API provider must join | Subscription | Price feeds, not custom health data |
| **Tellor** | Dispute-based; reporters stake TRB | ✅ Any data | ✅ Permissionless | TRB tokens | Infrequent, high-value data |
| **Band Protocol** | BandChain validators aggregate data | ⚠️ Complex setup | ⚠️ Requires BandChain script | BAND + fees | Cross-chain DeFi price feeds |
| **Pyth** | Push model, institutional data providers | ❌ Closed provider set | ❌ Apply to join | Free on-chain | Financial market data only |
| **UMA Optimistic Oracle** | Propose → dispute window | ⚠️ Manual propose | ✅ Permissionless | UMA bond | Prediction markets, events |
| **RedStone** | Data packed in tx calldata | ✅ Custom feeds | ⚠️ Whitelist required | Per feed | DeFi protocols, gas-efficient |

### Recommendation: Chainlink Functions

**Why Chainlink Functions wins for this use case:**

- Runs arbitrary JavaScript in a decentralized off-chain environment (DON) — perfect for an OAuth2 API call to WHOOP.
- Encrypted secrets manager stores your WHOOP OAuth tokens without exposing them on-chain or to node operators.
- No need to operate your own Chainlink node or negotiate with a node operator.
- Combines with **Chainlink Automation** to schedule daily data pushes automatically.
- WHOOP's v2 API uses OAuth 2.0 + webhooks — a perfect match for Functions' HTTP fetch capabilities.
- Mature toolchain: Hardhat plugin, local simulator, Sepolia testnet support.

**When to reconsider:** If you need sub-minute data refresh rates or multi-source aggregation, Chainlink Any API with a custom external adapter and multiple node operators would be more appropriate.

---

## 2. Selected Metric: Sleep Performance Score

**Endpoint:** `GET /v2/activity/sleep/{sleepId}` → `score.sleep_performance_percentage`

**Why this metric:**

- Returns a single integer (0–100) — maps cleanly to `uint256` on-chain with no precision loss.
- Meaningful for downstream smart contracts: wellness DAOs, insurance products, health-gated access.
- Deterministic: a completed sleep session has a fixed score that does not change after calculation.
- Available immediately after WHOOP processes your overnight data (~7–9 AM each day).
- WHOOP exposes a `sleep.updated` webhook, so you can trigger the oracle push the moment data is ready rather than polling.

**On-chain representation:** `sleepScore` stored as `uint256` (0–100), alongside a `uint256 timestamp` and `bytes32 sleepId` for traceability.

---

## 3. Architecture Overview

```
┌──────────────┐     webhook      ┌─────────────────────┐
│  WHOOP App   │ ──────────────▶  │  Webhook Relay       │
│  (sleep.     │                  │  (AWS Lambda /        │
│   updated)   │                  │  Cloudflare Worker)   │
└──────────────┘                  └──────────┬───────────┘
                                             │ triggers
                                             ▼
                                  ┌─────────────────────┐
                                  │ Chainlink Automation │  ◀─── or daily cron
                                  │ (upkeep contract)    │
                                  └──────────┬───────────┘
                                             │ calls
                                             ▼
                                  ┌─────────────────────┐
                                  │  WhoopOracleConsumer │
                                  │  (Solidity contract) │
                                  │  requestSleepScore() │
                                  └──────────┬───────────┘
                                             │ emits OracleRequest
                                             ▼
                                  ┌─────────────────────┐
                                  │  Chainlink Functions │
                                  │  DON (off-chain)     │
                                  │  - Fetch WHOOP token │
                                  │  - GET /v2/sleep/... │
                                  │  - Parse JSON        │
                                  │  - Return uint256    │
                                  └──────────┬───────────┘
                                             │ fulfillRequest()
                                             ▼
                                  ┌─────────────────────┐
                                  │  WhoopOracleConsumer │
                                  │  latestSleepScore    │  ◀─── readable by any contract
                                  │  lastUpdated         │
                                  └─────────────────────┘
```

---

## 4. Repository Structure

```
whoop-oracle/
├── contracts/
│   ├── WhoopOracleConsumer.sol      # Main oracle consumer contract
│   └── WhoopOracleConsumer.test.ts  # Foundry/Hardhat tests
├── functions/
│   └── whoopSleepScore.js           # Chainlink Functions JS source
├── scripts/
│   ├── deploy.ts                    # Hardhat deploy script
│   ├── uploadSecrets.ts             # Encrypt + upload WHOOP token
│   ├── requestSleepScore.ts         # Manual trigger script
│   └── verifyContract.ts            # Etherscan verification
├── webhook-relay/
│   └── handler.ts                   # WHOOP webhook → Automation trigger
├── test/
│   └── unit/
│       └── WhoopOracleConsumer.test.ts
├── hardhat.config.ts
├── .env.example
└── README.md
```

---

## 5. Key Contract: WhoopOracleConsumer.sol

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

import {FunctionsClient} from "@chainlink/contracts/src/v0.8/functions/v1_0_0/FunctionsClient.sol";
import {ConfirmedOwner} from "@chainlink/contracts/src/v0.8/shared/access/ConfirmedOwner.sol";
import {FunctionsRequest} from "@chainlink/contracts/src/v0.8/functions/v1_0_0/libraries/FunctionsRequest.sol";

contract WhoopOracleConsumer is FunctionsClient, ConfirmedOwner {
    using FunctionsRequest for FunctionsRequest.Request;

    // Latest sleep score (0–100)
    uint256 public latestSleepScore;
    uint256 public lastUpdated;
    bytes32 public lastSleepId;

    // Chainlink Functions config
    bytes32 public donId;
    uint64 public subscriptionId;
    uint32 public gasLimit = 300_000;

    // In-flight request tracking
    bytes32 public lastRequestId;

    // JS source (stored on-chain for transparency)
    string public source;

    // Secrets reference (DON-hosted)
    bytes public encryptedSecretsRef;
    uint8  public secretsSlotId;
    uint64 public secretsVersion;

    event SleepScoreUpdated(uint256 score, uint256 timestamp, bytes32 sleepId);
    event RequestSent(bytes32 indexed requestId);
    event RequestFulfilled(bytes32 indexed requestId, uint256 score);

    error UnexpectedRequestID(bytes32 requestId);

    constructor(
        address router,
        bytes32 _donId,
        uint64 _subscriptionId,
        string memory _source
    ) FunctionsClient(router) ConfirmedOwner(msg.sender) {
        donId = _donId;
        subscriptionId = _subscriptionId;
        source = _source;
    }

    /// @notice Request today's sleep performance score from WHOOP
    /// @param sleepUuid  WHOOP v2 UUID for the sleep session
    function requestSleepScore(string calldata sleepUuid) external onlyOwner returns (bytes32 requestId) {
        FunctionsRequest.Request memory req;
        req.initializeRequestForInlineSource(FunctionsRequest.Location.Inline, source);

        // Pass the sleep UUID as an argument to the JS function
        string[] memory args = new string[](1);
        args[0] = sleepUuid;
        req.setArgs(args);

        // Use DON-hosted encrypted secrets
        req.addDONHostedSecrets(secretsSlotId, secretsVersion);

        lastRequestId = _sendRequest(req.encodeCBOR(), subscriptionId, gasLimit, donId);
        emit RequestSent(lastRequestId);
        return lastRequestId;
    }

    /// @notice Chainlink Functions callback
    function fulfillRequest(
        bytes32 requestId,
        bytes memory response,
        bytes memory err
    ) internal override {
        if (requestId != lastRequestId) revert UnexpectedRequestID(requestId);

        if (err.length == 0) {
            // Decode: score (uint256) + sleepId (bytes32) packed
            (uint256 score, bytes32 sleepId) = abi.decode(response, (uint256, bytes32));

            latestSleepScore = score;
            lastUpdated = block.timestamp;
            lastSleepId = sleepId;

            emit SleepScoreUpdated(score, block.timestamp, sleepId);
        }

        emit RequestFulfilled(requestId, latestSleepScore);
    }

    // Admin functions
    function updateSource(string calldata newSource) external onlyOwner { source = newSource; }
    function updateSecrets(uint8 slot, uint64 version, bytes calldata ref) external onlyOwner {
        secretsSlotId = slot;
        secretsVersion = version;
        encryptedSecretsRef = ref;
    }
    function updateSubscription(uint64 _subId) external onlyOwner { subscriptionId = _subId; }
}
```

---

## 6. Chainlink Functions JS Source (whoopSleepScore.js)

```javascript
// whoopSleepScore.js — runs inside Chainlink Functions DON
// Secrets available: WHOOP_ACCESS_TOKEN (OAuth 2.0 bearer token)

const sleepUuid = args[0];

if (!sleepUuid) throw new Error("sleepUuid argument is required");

// Fetch sleep data from WHOOP v2 API
const response = await Functions.makeHttpRequest({
  url: `https://api.prod.whoop.com/developer/v2/activity/sleep/${sleepUuid}`,
  headers: {
    Authorization: `Bearer ${secrets.WHOOP_ACCESS_TOKEN}`,
    "Content-Type": "application/json",
  },
  timeout: 10000,
});

if (response.error) throw new Error(`WHOOP API error: ${response.message}`);
if (response.status !== 200) throw new Error(`HTTP ${response.status}`);

const data = response.data;

// Extract sleep_performance_percentage (0–100)
const score = data?.score?.sleep_performance_percentage;
if (score === undefined || score === null) {
  throw new Error("sleep_performance_percentage not available — sleep may not be scored yet");
}

// Validate range
const scoreInt = Math.round(score);
if (scoreInt < 0 || scoreInt > 100) throw new Error(`Score out of range: ${scoreInt}`);

// Pack: uint256 score + bytes32 sleepId (first 32 bytes of UUID, zero-padded)
const uuidBytes = ethers.utils.toUtf8Bytes(data.id.replace(/-/g, "").substring(0, 32).padEnd(32, "0"));

return Functions.encodeABI(["uint256", "bytes32"], [BigInt(scoreInt), uuidBytes]);
```

---

## 7. Environment Variables (.env.example)

```bash
# Wallet
PRIVATE_KEY=0x...

# Chainlink Functions
CHAINLINK_FUNCTIONS_ROUTER_SEPOLIA=0xb83E47C2bC239B3bf370bc41e1459A34b41238D0
CHAINLINK_DON_ID_SEPOLIA=fun-ethereum-sepolia-1
CHAINLINK_SUBSCRIPTION_ID=          # Created at functions.chain.link

# WHOOP OAuth
WHOOP_CLIENT_ID=
WHOOP_CLIENT_SECRET=
WHOOP_ACCESS_TOKEN=                  # Long-lived token for your personal account
WHOOP_REFRESH_TOKEN=

# RPC
SEPOLIA_RPC_URL=https://sepolia.infura.io/v3/YOUR_KEY
MAINNET_RPC_URL=https://mainnet.infura.io/v3/YOUR_KEY

# Etherscan
ETHERSCAN_API_KEY=

# Webhook relay (Phase 2+)
WEBHOOK_SECRET=
AUTOMATION_REGISTRY=                 # Chainlink Automation registry address
UPKEEP_ID=                           # Your registered upkeep ID
```

---

## 8. Phase 1 — Local Development

### Goals
- Validate WHOOP API integration with your personal OAuth token.
- Simulate Chainlink Functions execution locally.
- Write and test the Solidity contract against a local fork.

### Steps

**Step 1.1 — WHOOP Developer Setup**
1. Register at `developer.whoop.com`. You must own a WHOOP device.
2. Create a new application. Set redirect URI to `http://localhost:3000/callback`.
3. Copy `CLIENT_ID` and `CLIENT_SECRET` to `.env`.
4. Run the OAuth flow manually once:
   ```bash
   # Use the WHOOP OAuth2 authorization code flow
   curl -X POST https://api.prod.whoop.com/oauth/oauth2/token \
     -d "grant_type=authorization_code&code=YOUR_CODE&client_id=...&client_secret=...&redirect_uri=..."
   ```
5. Save the `access_token` and `refresh_token` to `.env`.

**Step 1.2 — Verify WHOOP API Manually**
```bash
# List your recent sleep sessions
curl -H "Authorization: Bearer $WHOOP_ACCESS_TOKEN" \
  https://api.prod.whoop.com/developer/v2/activity/sleep?limit=3

# Fetch a specific sleep session (grab a UUID from above)
curl -H "Authorization: Bearer $WHOOP_ACCESS_TOKEN" \
  https://api.prod.whoop.com/developer/v2/activity/sleep/YOUR_SLEEP_UUID

# Confirm score.sleep_performance_percentage exists and is 0–100
```

**Step 1.3 — Install Toolchain**
```bash
git clone https://github.com/yourorg/whoop-oracle && cd whoop-oracle
npm install
npm install -g @chainlink/functions-toolkit
cp .env.example .env && nano .env
```

**Step 1.4 — Local Functions Simulation**
```bash
# Simulate the JS execution with your real WHOOP token
npx chainlink-functions-simulate \
  --source functions/whoopSleepScore.js \
  --args "YOUR_SLEEP_UUID" \
  --secrets '{"WHOOP_ACCESS_TOKEN":"YOUR_TOKEN"}'
```
Expected output: decoded `(uint256 score, bytes32 sleepId)`.

**Step 1.5 — Local Hardhat Fork + Contract Tests**
```bash
# Fork mainnet or sepolia locally
npx hardhat node --fork $SEPOLIA_RPC_URL

# Run unit tests (mock the Functions callback)
npx hardhat test test/unit/WhoopOracleConsumer.test.ts --network localhost
```

Test cases to cover:
- `requestSleepScore()` emits `RequestSent` with a valid `requestId`.
- `fulfillRequest()` correctly sets `latestSleepScore` and `lastUpdated`.
- `fulfillRequest()` with an empty response (error path) does not overwrite existing score.
- Reverts when called by a non-owner address.
- `UnexpectedRequestID` revert if fulfillment ID doesn't match.
- Score is correctly bounded to 0–100 (JS-side, tested via simulate).

**Step 1.6 — Token Refresh Validation**
WHOOP access tokens expire in 1 hour. For production you'll need a refresh strategy. Test locally:
```bash
# Simulate expired token path — confirm the JS throws a useful error
npx chainlink-functions-simulate \
  --source functions/whoopSleepScore.js \
  --args "YOUR_SLEEP_UUID" \
  --secrets '{"WHOOP_ACCESS_TOKEN":"expired_token_here"}'
# Should throw: "HTTP 401" — confirms error handling path works
```

**Local Checklist**
- [ ] WHOOP OAuth flow completes and tokens are valid
- [ ] `/v2/activity/sleep/{uuid}` returns `score.sleep_performance_percentage`
- [ ] Functions simulation returns encoded `(uint256, bytes32)` correctly
- [ ] All unit tests pass on local fork
- [ ] Owner-only functions reject non-owner callers
- [ ] Error path (null score, bad token) throws a clear error in simulation

---

## 9. Phase 2 — Sepolia Testnet Deployment

### Goals
- Deploy the contract to Ethereum Sepolia.
- Fund a Chainlink Functions subscription with testnet LINK.
- Execute a real end-to-end oracle request using your WHOOP data.
- Set up Chainlink Automation for daily scheduling.

### Steps

**Step 2.1 — Acquire Testnet LINK and ETH**
- Get Sepolia ETH from `sepoliafaucet.com` or `faucets.chain.link`.
- Get testnet LINK from `faucets.chain.link` (select Sepolia).
- Fund your deployer wallet with at least 2 Sepolia ETH and 10 LINK.

**Step 2.2 — Create Chainlink Functions Subscription**
1. Visit `functions.chain.link` → Connect MetaMask → Sepolia network.
2. Create a new subscription. Copy the `SUBSCRIPTION_ID` to `.env`.
3. Fund the subscription with 5 LINK (testnet).

**Step 2.3 — Upload Encrypted Secrets (DON-Hosted)**
```bash
# Encrypts your WHOOP_ACCESS_TOKEN and uploads it to the DON
npx ts-node scripts/uploadSecrets.ts

# Script outputs:
# Slot ID:   1
# Version:   1680000000
# Copy these to .env as SECRETS_SLOT_ID and SECRETS_VERSION
```

The `uploadSecrets.ts` script uses `@chainlink/functions-toolkit`'s `SecretsManager` to encrypt secrets with the DON's public key so no individual node operator can read your token.

**Step 2.4 — Deploy Contract to Sepolia**
```bash
npx hardhat run scripts/deploy.ts --network sepolia

# Output example:
# WhoopOracleConsumer deployed to: 0xABCD...1234
# Add CONSUMER_CONTRACT to .env
```

**Step 2.5 — Add Contract as Subscription Consumer**
```bash
# Register the deployed contract as an authorized consumer
npx ts-node scripts/addConsumer.ts --contract 0xABCD...1234

# Or do it via the functions.chain.link UI under your subscription
```

**Step 2.6 — Send First Test Request**
```bash
# Fetch your most recent sleep UUID from WHOOP
SLEEP_UUID=$(curl -s -H "Authorization: Bearer $WHOOP_ACCESS_TOKEN" \
  "https://api.prod.whoop.com/developer/v2/activity/sleep?limit=1" \
  | jq -r '.records[0].id')

# Trigger the oracle request manually
npx ts-node scripts/requestSleepScore.ts --sleepUuid "$SLEEP_UUID" --network sepolia
```

Wait ~1–2 minutes. Check Sepolia Etherscan for `SleepScoreUpdated` event emission. Verify:
```bash
npx ts-node scripts/readScore.ts --network sepolia
# Output: latestSleepScore: 83, lastUpdated: 2026-03-30T09:12:00Z
```

**Step 2.7 — Set Up Chainlink Automation (Daily Trigger)**
1. Deploy the `WhoopAutomationUpkeep.sol` wrapper contract that implements `checkUpkeep` / `performUpkeep`.
2. In `checkUpkeep`, return `true` if `block.timestamp - lastUpdated > 86400` (24 hours) AND WHOOP has new sleep data (checked via a flag set by the webhook relay).
3. Register the upkeep at `automation.chain.link`:
   - Select "Custom Logic" trigger.
   - Fund the upkeep with 5 LINK (testnet).
4. Copy `UPKEEP_ID` to `.env`.

**Step 2.8 — Webhook Relay Setup (Optional but Recommended)**
Deploy a small webhook relay (AWS Lambda or Cloudflare Worker) that:
- Receives WHOOP `sleep.updated` webhook with signature validation.
- Stores the new `sleepUuid` in a parameter store / KV.
- Signals the Automation upkeep that new data is ready (sets the flag checked in `checkUpkeep`).

This eliminates polling and ensures the oracle fires within minutes of WHOOP processing your sleep.

**Step 2.9 — Sepolia Integration Tests**
```bash
npx hardhat test test/integration/sepolia.test.ts --network sepolia
```

Integration test scenarios:
- Full request → fulfill cycle completes within 3 minutes.
- `latestSleepScore` is between 0 and 100.
- `lastSleepId` matches the UUID passed in.
- Automation upkeep fires correctly after 24 hours.
- Attempting a second request before fulfillment reverts or queues correctly.
- Secrets are not exposed in any event logs or transaction data.

**Sepolia Checklist**
- [ ] Contract deployed and verified on Etherscan
- [ ] Functions subscription funded and consumer registered
- [ ] Encrypted secrets uploaded (slot ID + version confirmed)
- [ ] End-to-end request completes with correct sleep score
- [ ] SleepScoreUpdated event visible on Etherscan
- [ ] Automation upkeep registered and tested
- [ ] Webhook relay receives and validates WHOOP `sleep.updated`
- [ ] 3+ consecutive daily runs succeed without manual intervention
- [ ] Gas costs benchmarked (request tx + fulfill tx)

---

## 10. Phase 3 — Production Mainnet Deployment

### Goals
- Deploy to Ethereum mainnet (or an L2 — see L2 note below).
- Harden security: multi-sig ownership, token refresh handling.
- Establish operational monitoring and alerting.

### L2 Consideration
Chainlink Functions is supported on **Polygon, Avalanche, Arbitrum, and Base** in addition to Ethereum mainnet. For a personal health oracle, **Polygon** or **Base** are recommended to minimize gas costs per daily update (~$0.01–$0.05 vs. $1–$5 on mainnet). Confirm the DON is active on your target chain at `docs.chain.link/chainlink-functions/supported-networks`.

### Steps

**Step 3.1 — Security Audit Preparation**
Before mainnet, review:
- Ensure `onlyOwner` on `requestSleepScore()` — no public call that could drain LINK subscription.
- Verify `UnexpectedRequestID` guard prevents callback spoofing.
- Confirm secrets never appear in calldata, events, or return values.
- Check WHOOP OAuth token rotation strategy (tokens expire in 1 hour; use a refresh service).

If the contract will be used by others or guard financial value, commission a professional audit.

**Step 3.2 — OAuth Token Rotation Infrastructure**
Production requires automated token refresh since WHOOP access tokens expire in 1 hour:

```
┌─────────────────────────────────┐
│  Token Refresh Service          │
│  (AWS Lambda / cron, every 45m) │
│                                 │
│  POST /oauth/oauth2/token       │
│  grant_type=refresh_token       │
│  → new access_token             │
│                                 │
│  → re-upload to Chainlink DON   │
│     SecretsManager.uploadSecrets│
│  → update slot version on-chain │
└─────────────────────────────────┘
```

Deploy this as a Lambda with the WHOOP refresh token and Chainlink admin key stored in AWS Secrets Manager.

**Step 3.3 — Transfer Ownership to Multi-sig**
```bash
# Transfer contract ownership to Gnosis Safe
npx ts-node scripts/transferOwnership.ts \
  --contract $CONSUMER_CONTRACT \
  --newOwner $GNOSIS_SAFE_ADDRESS \
  --network mainnet
```

**Step 3.4 — Fund Production Subscription**
- Create a new Chainlink Functions subscription on mainnet at `functions.chain.link`.
- Fund with real LINK. Estimate: ~0.2 LINK per request × 365 days = ~73 LINK/year.
- Set spending limits on the subscription to cap unexpected costs.

**Step 3.5 — Deploy to Mainnet (or L2)**
```bash
# Dry-run first
npx hardhat run scripts/deploy.ts --network mainnet --dry-run

# Deploy
npx hardhat run scripts/deploy.ts --network mainnet

# Verify
npx hardhat verify --network mainnet $CONSUMER_CONTRACT \
  $ROUTER_ADDRESS $DON_ID $SUBSCRIPTION_ID
```

**Step 3.6 — Register Mainnet Automation Upkeep**
1. Go to `automation.chain.link` → mainnet.
2. Register new upkeep with the `WhoopAutomationUpkeep` contract.
3. Fund with LINK. Estimate: ~0.1 LINK per trigger × 365 = ~37 LINK/year.
4. Set minimum balance alert to prevent upkeep pausing.

**Step 3.7 — Monitoring and Alerting**
Set up the following monitors:

| Monitor | Tool | Alert Condition |
|---|---|---|
| `SleepScoreUpdated` event | Tenderly / Etherscan Watch | No event in 26 hours |
| Subscription LINK balance | Chainlink Dashboard | < 2 LINK remaining |
| Upkeep LINK balance | Automation Dashboard | < 1 LINK remaining |
| WHOOP API health | StatusPage / cron | HTTP non-200 response |
| Token expiry | Lambda CloudWatch | Refresh fails |
| Fulfillment errors | `RequestFulfilled` with err ≠ empty | Any error bytes present |

**Step 3.8 — Post-Deploy Smoke Test**
```bash
# Manually trigger one production request and verify
npx ts-node scripts/requestSleepScore.ts --network mainnet --sleepUuid $LATEST_UUID

# Confirm on-chain state
npx ts-node scripts/readScore.ts --network mainnet
```

**Production Checklist**
- [ ] Contract deployed and Etherscan-verified on mainnet / L2
- [ ] Ownership transferred to multi-sig
- [ ] Production Functions subscription funded (≥10 LINK buffer)
- [ ] DON-hosted secrets uploaded (access token + refresh token)
- [ ] Token refresh Lambda running and tested
- [ ] Automation upkeep funded and healthy
- [ ] Webhook relay deployed with WHOOP HMAC signature validation
- [ ] All monitoring alerts configured
- [ ] At least 7 consecutive daily runs succeed without intervention
- [ ] Runbook documented for: token refresh failure, LINK exhaustion, contract upgrade

---

## 11. Cost Summary

| Item | Testnet | Mainnet (est.) |
|---|---|---|
| Chainlink Functions request | Free (testnet LINK) | ~0.15–0.25 LINK |
| Chainlink Automation trigger | Free | ~0.08–0.12 LINK |
| Token refresh Lambda | Free tier | ~$0/mo |
| Webhook relay | Free tier | ~$0/mo |
| **Annual total (LINK)** | — | ~85–135 LINK/yr |
| **Annual total (USD @ $9 LINK)** | — | ~$765–$1,215/yr |

Cost drops 80–90% if deployed on Polygon or Base instead of Ethereum mainnet.

---

## 12. Future Extensions

- **Recovery Score oracle:** Add a second `requestRecoveryScore()` function using `GET /v2/recovery/{id}` → `score.recovery_score`. Recovery is WHOOP's headline metric (0–100 HRV-based) and is the most valuable health signal for downstream contracts.
- **Multi-user oracle:** Replace `onlyOwner` requests with a mapping of `address → WHOOP userId`, where each user registers their own encrypted token — enabling a shared wellness DAO.
- **zk-proof of health:** Use a zkTLS approach (e.g., TLSN) to produce a cryptographic proof that the data came directly from WHOOP's servers without any intermediary manipulation.
- **Cross-chain via CCIP:** Publish the sleep score to multiple chains simultaneously using Chainlink CCIP, so Polygon DeFi apps and Ethereum NFT contracts can both read the same health attestation.
- **Soulbound health NFT:** Mint a daily SBT containing the sleep score hash, creating an immutable on-chain health record linked to a wallet identity.
