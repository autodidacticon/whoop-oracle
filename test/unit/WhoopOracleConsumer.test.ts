import { expect } from "chai";
import { ethers } from "hardhat";
import { WhoopOracleConsumer } from "../../typechain-types";
import { SignerWithAddress } from "@nomicfoundation/hardhat-ethers/signers";

describe("WhoopOracleConsumer", function () {
  let contract: WhoopOracleConsumer;
  let owner: SignerWithAddress;
  let nonOwner: SignerWithAddress;

  const MOCK_ROUTER = "0x0000000000000000000000000000000000000001";
  const MOCK_DON_ID = ethers.encodeBytes32String("fun-ethereum-sepolia-1");
  const MOCK_SUB_ID = 1n;
  const MOCK_SOURCE = "return Functions.encodeUint256(42);";

  beforeEach(async function () {
    [owner, nonOwner] = await ethers.getSigners();

    const Factory = await ethers.getContractFactory("WhoopOracleConsumer");
    contract = await Factory.deploy(MOCK_ROUTER, MOCK_DON_ID, MOCK_SUB_ID, MOCK_SOURCE);
    await contract.waitForDeployment();
  });

  describe("Deployment", function () {
    it("should set the correct owner", async function () {
      expect(await contract.owner()).to.equal(owner.address);
    });

    it("should set the DON ID", async function () {
      expect(await contract.donId()).to.equal(MOCK_DON_ID);
    });

    it("should set the subscription ID", async function () {
      expect(await contract.subscriptionId()).to.equal(MOCK_SUB_ID);
    });

    it("should store the JS source", async function () {
      expect(await contract.source()).to.equal(MOCK_SOURCE);
    });

    it("should initialize with zero sleep score", async function () {
      expect(await contract.latestSleepScore()).to.equal(0n);
    });

    it("should initialize with zero lastUpdated", async function () {
      expect(await contract.lastUpdated()).to.equal(0n);
    });
  });

  describe("Access Control", function () {
    it("should revert requestSleepScore from non-owner", async function () {
      await expect(
        contract.connect(nonOwner).requestSleepScore("test-uuid")
      ).to.be.reverted;
    });

    it("should revert updateSource from non-owner", async function () {
      await expect(
        contract.connect(nonOwner).updateSource("new source")
      ).to.be.reverted;
    });

    it("should revert updateSecrets from non-owner", async function () {
      await expect(
        contract.connect(nonOwner).updateSecrets(0, 1, "0x")
      ).to.be.reverted;
    });

    it("should revert updateSubscription from non-owner", async function () {
      await expect(
        contract.connect(nonOwner).updateSubscription(2)
      ).to.be.reverted;
    });
  });

  describe("Admin Functions", function () {
    it("should allow owner to update source", async function () {
      await contract.updateSource("new source code");
      expect(await contract.source()).to.equal("new source code");
    });

    it("should allow owner to update secrets", async function () {
      await contract.updateSecrets(1, 100, "0xabcd");
      expect(await contract.secretsSlotId()).to.equal(1);
      expect(await contract.secretsVersion()).to.equal(100);
    });

    it("should allow owner to update subscription", async function () {
      await contract.updateSubscription(42);
      expect(await contract.subscriptionId()).to.equal(42);
    });
  });
});
