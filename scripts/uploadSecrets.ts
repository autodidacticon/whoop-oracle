import { SecretsManager } from "@chainlink/functions-toolkit";
import { ethers } from "hardhat";

async function main() {
  const [signer] = await ethers.getSigners();

  const routerAddress = process.env.CHAINLINK_FUNCTIONS_ROUTER_SEPOLIA!;
  const donId = process.env.CHAINLINK_DON_ID_SEPOLIA || "fun-ethereum-sepolia-1";

  const secretsManager = new SecretsManager({
    signer,
    functionsRouterAddress: routerAddress,
    donId,
  });
  await secretsManager.initialize();

  const secrets = {
    WHOOP_ACCESS_TOKEN: process.env.WHOOP_ACCESS_TOKEN!,
  };

  if (!secrets.WHOOP_ACCESS_TOKEN) {
    throw new Error("Set WHOOP_ACCESS_TOKEN in .env");
  }

  // Encrypt secrets
  const encryptedSecretsObj = await secretsManager.encryptSecrets(secrets);

  // Upload DON-hosted secrets (slot 0, expiration 60 minutes)
  const slotId = 0;
  const expirationTimeMinutes = 60;

  console.log("Uploading encrypted secrets to DON...");
  const { version } = await secretsManager.uploadEncryptedSecretsToDON({
    encryptedSecretsHexstring: encryptedSecretsObj.encryptedSecrets,
    gatewayUrls: [`https://01.functions-gateway.testnet.chain.link/`],
    slotId,
    minutesUntilExpiration: expirationTimeMinutes,
  });

  console.log("Secrets uploaded successfully!");
  console.log("Slot ID:", slotId);
  console.log("Version:", version);
  console.log("\nUpdate .env:");
  console.log(`SECRETS_SLOT_ID=${slotId}`);
  console.log(`SECRETS_VERSION=${version}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
