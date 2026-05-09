import { ethers } from "hardhat";

async function main() {
  const sleepUuid = process.env.SLEEP_UUID;
  if (!sleepUuid) {
    throw new Error("Set SLEEP_UUID env var or pass --sleepUuid");
  }

  const contractAddress = process.env.CONSUMER_CONTRACT;
  if (!contractAddress) {
    throw new Error("Set CONSUMER_CONTRACT env var");
  }

  const [signer] = await ethers.getSigners();
  const contract = await ethers.getContractAt("WhoopOracleConsumer", contractAddress, signer);

  console.log("Requesting sleep score for UUID:", sleepUuid);
  const tx = await contract.requestSleepScore(sleepUuid);
  const receipt = await tx.wait();

  console.log("Transaction hash:", receipt?.hash);
  console.log("Request sent. Wait ~1-2 minutes for fulfillment.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
