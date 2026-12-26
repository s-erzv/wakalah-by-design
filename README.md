# Wakalah-by-Design

> **Research prototype, unaudited, testnet only.** Do not use it with real funds. The IDR token here is a test token, not a means of payment.

This prototype translates the conditions of a wakalah (agency) contract into payment controls for an AI agent, enforced by an ERC-4337 smart account. It accompanies a Design Science Research study and asks which conditions a contract can enforce, and which it cannot.

- **Muwakkil** (principal): the user, who owns the smart account.
- **Wakil** (agent): the service provider. It accepts the mandate from its own address and gives its AI a limited session key.
- **The AI** is the wakil's tool. Here it is simulated by a script; no LLM is used.

## Results in short

See [docs/results.md](docs/results.md) for every scenario, revert reason, gas figure and limitation. Two attacks **succeed**, and are reported as limits: an injected payment to an allowed merchant within the limits (S7), and any payment by a wakil who holds the main key of an EIP-7702 account (S8).

## Architecture

```
wakil's own key  -------------> accept ----------+
muwakkil's wallet --root key--> offer / revoke --+
                                                 v
simulated agent --session key--> bundler --> EntryPoint v0.9 --> Kernel v4 account --> mIDR token
                                                                   |
                                                                   +-- WakalahPolicy: checks terms before
                                                                       execution, re-checks revocation and
                                                                       logs the payment during execution
```

Only `src/WakalahPolicy.sol` and `src/MockIDR.sol` are written for this project. The account, validator, signer and EntryPoint are existing contracts, pinned as submodules. [docs/design.md](docs/design.md) explains the choice, the requirement mapping and the bypass paths considered.

| Path | Content |
| --- | --- |
| `src/`, `test/` | Policy, mock token, Foundry tests |
| `app/scripts/` | Deploy, grant (offer), accept, pay, revoke, scenario runner, report |
| `app/src/` | Local dashboard (React, no backend) |
| `results/` | Raw output of the runs reported in `docs/results.md` |

## Reproduce

Needs [Foundry](https://getfoundry.sh) (1.8.6 used), Node.js 24, pnpm and Python 3.

```sh
git clone --recurse-submodules <this repository> && cd wakalah-by-design
(cd app && pnpm install)

# Contract tests
forge test -vvv > results/forge-test-local.txt
python3 script/mutation-test.py > results/mutation.txt   # removes each check in turn
python3 script/limits-only.py > results/limits-only.txt  # same tests, ordinary limits only

# All scenarios on a local chain with a real bundler (about 3 minutes; ports 8545 and 4337 must be free)
cd app
pnpm run local
pnpm collect && pnpm report                              # rewrites docs/results.md
```

### Dashboard

```sh
cd app
pnpm run local --keep --no-scenarios   # terminal 1: chain, bundler and contracts
pnpm dev                               # terminal 2: http://127.0.0.1:5173
```

Add the network `http://127.0.0.1:8545` (chain id 31337) to a browser wallet and use a test-only account. The wallet signs; the dashboard never sees a private key. After offering a mandate, let the wakil accept it and the simulated agent pay:

```sh
pnpm accept --account <smart account> --mandate <id> --terms-hash <terms hash shown after offering>
pnpm pay --account <smart account> --mandate <id> --to <merchant> --amount 50000
```

### Base Sepolia

```sh
# Fork tests. The invariant test cannot start on a fork, see docs/results.md
forge test -vvv --fork-url https://sepolia.base.org --fork-block-number 76795632 > results/forge-test-fork.txt
(cd app && pnpm collect forge-test-fork)

# Real testnet
cp .env.example .env     # RPC, bundler and new keys that are empty on every mainnet
forge build
cd app && pnpm run deploy && pnpm scenarios && pnpm report
```

The scripts refuse any chain other than anvil and Base Sepolia.

## Limitations

The main ones are: intent is not verifiable on-chain, the main key of an EIP-7702 account bypasses every mandate, a shared session key is undetectable, revocation takes effect only on inclusion, and refused attempts leave no on-chain log. The full list is in [docs/results.md](docs/results.md#limits-found).

## Licence

MIT. Dependencies keep their own licences, see [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
