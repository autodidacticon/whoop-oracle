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
    uint8 public secretsSlotId;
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
    /// @param sleepUuid WHOOP v2 UUID for the sleep session
    function requestSleepScore(string calldata sleepUuid) external onlyOwner returns (bytes32 requestId) {
        FunctionsRequest.Request memory req;
        req.initializeRequestForInlineSource(source);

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
    function updateSource(string calldata newSource) external onlyOwner {
        source = newSource;
    }

    function updateSecrets(uint8 slot, uint64 version, bytes calldata ref) external onlyOwner {
        secretsSlotId = slot;
        secretsVersion = version;
        encryptedSecretsRef = ref;
    }

    function updateSubscription(uint64 _subId) external onlyOwner {
        subscriptionId = _subId;
    }
}
