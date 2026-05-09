import { ethers } from "hardhat";

async function main() {
  const contractAddress = process.env.CONSUMER_CONTRACT;
  if (!contractAddress) {
    throw new Error("Set CONSUMER_CONTRACT env var");
  }

  const contract = await ethers.getContractAt("WhoopOracleConsumer", contractAddress);

  const score = await contract.latestSleepScore();
  const lastUpdated = await contract.lastUpdated();
  const sleepId = await contract.lastSleepId();

  const date = lastUpdated > 0n
    ? new Date(Number(lastUpdated) * 1000).toISOString()
    : "never";

  console.log("Latest Sleep Score:", score.toString());
  console.log("Last Updated:", date);
  console.log("Sleep ID:", sleepId);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
