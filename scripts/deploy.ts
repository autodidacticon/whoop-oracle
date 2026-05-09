import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying with account:", deployer.address);
  console.log("Balance:", ethers.formatEther(await ethers.provider.getBalance(deployer.address)), "ETH");

  // Read the Chainlink Functions JS source
  const source = fs.readFileSync(path.join(__dirname, "../functions/whoopSleepScore.js"), "utf8");

  // Network-specific config
  const router = process.env.CHAINLINK_FUNCTIONS_ROUTER_SEPOLIA!;
  const donId = ethers.encodeBytes32String(process.env.CHAINLINK_DON_ID_SEPOLIA || "fun-ethereum-sepolia-1");
  const subscriptionId = BigInt(process.env.CHAINLINK_SUBSCRIPTION_ID || "0");

  console.log("Router:", router);
  console.log("DON ID:", process.env.CHAINLINK_DON_ID_SEPOLIA);
  console.log("Subscription ID:", subscriptionId.toString());

  const WhoopOracleConsumer = await ethers.getContractFactory("WhoopOracleConsumer");
  const contract = await WhoopOracleConsumer.deploy(router, donId, subscriptionId, source);
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  console.log("WhoopOracleConsumer deployed to:", address);
  console.log("\nAdd to .env: CONSUMER_CONTRACT=" + address);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
