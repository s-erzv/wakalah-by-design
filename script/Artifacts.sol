// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

// Makes `forge build` produce artifacts for the third-party contracts that app/scripts/deploy.ts deploys.
import {KernelUUPS} from "kernel/src/KernelUUPS.sol";
import {KernelImmutableECDSA} from "kernel/src/KernelImmutableECDSA.sol";
import {KernelFactory} from "kernel/src/KernelFactory.sol";
import {Kernel7702} from "kernel/src/Kernel7702.sol";
import {ECDSAValidator} from "plugins/validators/ECDSAValidator.sol";
import {ECDSASigner} from "plugins/signers/ECDSASigner.sol";
