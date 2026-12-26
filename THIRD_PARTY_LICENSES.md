# Third-party licences

This repository's own code is MIT (see `LICENSE`). Dependencies are git submodules or npm packages and are not copied in.

## Solidity (pinned submodules)

| Project | Commit | Licence | Use |
| --- | --- | --- | --- |
| [zerodevapp/kernel](https://github.com/zerodevapp/kernel) | `c960b42` | MIT by SPDX header; the repository has no licence file at this commit | Smart account |
| [zerodevapp/kernel-7579-plugins](https://github.com/zerodevapp/kernel-7579-plugins) | `4622836` | MIT | Root validator, session signer |
| [eth-infinitism/account-abstraction](https://github.com/eth-infinitism/account-abstraction) | `b36a1ed` | `EntryPoint.sol` GPL-3.0; the interfaces and libraries imported here MIT | ERC-4337 EntryPoint v0.9 |
| [Vectorized/solady](https://github.com/Vectorized/solady) | `acd959a` | MIT | Used by Kernel |
| [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) | `c64a1ed` | MIT | ERC-20 |
| [foundry-rs/forge-std](https://github.com/foundry-rs/forge-std) | `8e40513` | MIT or Apache-2.0 | Tests |

`WakalahPolicy.sol` does not import GPL code. The EntryPoint is called at its deployed address; local runs deploy its published bytecode.

## npm (direct dependencies)

| Package | Licence | Use |
| --- | --- | --- |
| viem, react, react-dom | MIT | Scripts, dashboard |
| vite, @vitejs/plugin-react, tailwindcss, @tailwindcss/vite, tsx, @types/* | MIT | Development |
| typescript | Apache-2.0 | Development |
| @pimlico/alto | GPL-3.0-or-later | Local bundler, run as a separate process; not linked or distributed |

For transitive packages run `pnpm licenses list` in `app/`. On 2026-12-26 these were MIT, ISC, BSD, 0BSD, Apache-2.0, BlueOak-1.0.0, CC0/MIT and MPL-2.0 (lightningcss, a build tool).
