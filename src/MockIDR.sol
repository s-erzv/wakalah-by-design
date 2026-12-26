// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockIDR
/// @notice Valueless test token. NOT a means of payment and NOT backed by rupiah. Testnet only.
/// @dev Anyone can mint: this is a faucet by design.
contract MockIDR is ERC20 {
    constructor() ERC20("Mock IDR (testnet, no value)", "mIDR") {}

    function decimals() public pure override returns (uint8) {
        return 2;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
