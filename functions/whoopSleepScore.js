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
