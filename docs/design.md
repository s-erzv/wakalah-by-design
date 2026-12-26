# Design: Wakalah-by-Design

Status: **initial hypothesis**, written before any contract code. Measured outcomes live in
[`results.md`](results.md). If the two disagree, `results.md` is right and this file is kept
as the record of what was expected.

## 1. Actors

| Role | On-chain identity |
|---|---|
| Muwakkil (principal, the user) | Owner of the smart account; holds the root key |
| Wakil (agent service provider) | Holds the session key |
| AI | A tool of the wakil. It has no on-chain identity of its own |

## 2. Stack decision

| Component | Choice | Pin |
|---|---|---|
| Smart account | ZeroDev Kernel v4.0 | commit `c960b42d2ed4adb0d5328f6e762962debdf8e57a` (tag `v4.0`) |
| Root validator, session signer | `ECDSAValidator`, `ECDSASigner` from kernel-7579-plugins | commit `4622836feb84f941ec359daf32bb1a51e1be3bff` |
| EntryPoint | ERC-4337 v0.9.0 | commit `b36a1ed52ae00da6f8a4c8d50181e2877e4fa410`, `0x433709009B8330FDa32311DF1C2AFA402eD8D009` |
| Written here | `WakalahPolicy`, `MockIDR` | this repo |

### Candidates compared

| | Smart Sessions | Kernel v4 permissions | Safe7579 |
|---|---|---|---|
| What it is | Session-key validator module | Account with built-in permissions (1 signer + N policies) | Adapter that makes a Safe ERC-7579 compatible |
| Policy sees | Each call separately, or the whole UserOp through a UserOp policy | The whole UserOp | Not a session-key system; still needs Smart Sessions |
| Execution-phase hook bound to one key | No | Yes (scoped execution hook, module type 11) | Account-wide or per-selector hooks |
| EIP-7702 variant (needed for S8) | Depends on the account | `Kernel7702` | None found in the repo |
| Licence | Core AGPL-3.0-only | MIT source headers | MIT |

Kernel v4 was chosen because:

1. **R4 needs the whole operation.** Payment and ujrah are two transfers that must be judged
   together. A Kernel policy receives the full UserOp.
2. **R5 and R7 benefit from an execution-phase hook.** It allows a second revocation check after
   validation, and it emits the audit event only if the payment executed.
3. **S8 can use the same code base** through `Kernel7702`.
4. **MIT** is compatible with publishing this repository under MIT.

Costs accepted with this choice:

- v4.0 was released in October 2026, so it has far less production exposure than v3.x.
- The repo refers to a Trail of Bits review (`TOB-KERNEL-*`), but the report is not in the repo at
  the pinned commit. We therefore do not claim "audited".
- `@zerodev/sdk` 5.5.12 shows no EntryPoint v0.9 address, so UserOps are encoded by this repo's own
  TypeScript.
- Policy (5) and signer (6) module types come from ERC-7780, an extension of ERC-7579. The
  type 11 hook is specific to Kernel.

## 3. Flow

```
GRANT   muwakkil --root UserOp--> Kernel.installModule([policy, signer, hook])
          policy: stores the terms                      -> MandateGranted
          signer: stores the session key
          hook:   checks policy key == signer key       -> MandateActivated

PAY     wakil --session UserOp--> EntryPoint
          validation: Kernel -> WakalahPolicy.checkUserOpPolicy   (R1-R4, R6; consumes budget)
                             -> ECDSASigner                       (session key signature)
                      EntryPoint checks validAfter / validUntil   (R3)
          execution:  WakalahPolicy.preCheck  re-checks status    (R5), emits MandatePayment (R7)
                      Kernel executes [transfer(merchant, amount), transfer(feeRecipient, fee)]

REVOKE  muwakkil --root UserOp--> WakalahPolicy.revoke(mandateId)  -> MandateRevoked
        (or uninstalls the modules from Kernel, which has the same effect)
```

A session UserOp is accepted only in one shape:

`executeUserOp ‖ execute(mode = batch/default, [transfer(merchant, amount), transfer(feeRecipient, fee)])`

The second call is absent when the agreed fee is zero. Everything else is rejected. This is an
allowlist of one shape, not a blocklist of known bad calls.

## 4. Requirement mapping (hypothesis)

The "Source" column was filled in after testing, from Table 2 of the paper; the other columns are as written before testing.
Fifth (6) of Fatwa No. 113 supports both R2 and R7. With R8 (section 8) the sources are 40 distinct provisions.

| Req | Condition | Control | Expected enforcement | Reason | Source |
|---|---|---|---|---|---|
| R1 | Clear object | Allowlist on the `transfer` **recipient**; address -> category map fixed at grant | Partial | The address is enforced. Whether the address really sells that category, and what was bought, is not visible on-chain | DSN-MUI No. 113, Fifth (2); No. 10, Second (3)(a); AAOIFI SS 23: 3/3/1 |
| R2 | Limits of authority | Per-payment limit; cumulative limit (payment + ujrah); payment count; gas budget | Full, for the session key | Counters are written during validation, so several UserOps in one bundle accumulate | Derived from DSN-MUI No. 113, First (8), Fifth (6); AAOIFI SS 23: 2/2/4, 4/1/1, 4/1/2, 6/3/1-6/3/2 |
| R3 | Time limit | `validAfter` / `validUntil` returned to the EntryPoint | Full | The EntryPoint compares them to block time; the policy never reads `block.timestamp` | DSN-MUI No. 113, Fifth (4) (optional); AAOIFI SS 23: 4/4/1-4/4/3, 7/1/6 (optional) |
| R4 | Clear ujrah | Recipient and flat fee fixed at grant; fee leg must match exactly | Partial | On-chain fees are enforced. Off-chain kickbacks from a merchant are not visible | DSN-MUI No. 113, Sixth (2); AAOIFI SS 23: 4/2/1, 4/2/3, 5/1/2; SS 31: 6/3 |
| R5 | Revocation | `revoke()` or module uninstall by the root key; re-check at execution | Full once included in a block | A payment ordered before the revocation still goes through | Restricted by DSN-MUI No. 10, First (2); AAOIFI SS 23: 2/1/2, 4/3, 7/1/2; restricted by 4/2/7, 4/3/1-4/3/4 |
| R6 | Sub-delegation | The session key cannot reach any account or module function; ERC-1271 signatures are refused | Partial | On-chain delegation is blocked. Handing the private key to someone else cannot be detected | DSN-MUI No. 113, Fifth (5); AAOIFI SS 23: 6/4 |
| R7 | Accountability | `MandatePayment` event with mandate, key, merchant and fee; mandate id is also in the UserOp nonce | Partial | Attribution reaches the key, not the person or AI behind it, nor the intent | DSN-MUI No. 10, Second (2)(c); derived from No. 113, Fifth (6); AAOIFI SS 23: 5/2, 6/2 |

## 5. Bypass paths considered

| Path | Closed by |
|---|---|
| Token address checked but not the recipient | The recipient is decoded from the `transfer` arguments |
| `approve`, `transferFrom` | Selector must be `transfer` |
| Extra calls hidden in a batch | Exact call count |
| Delegatecall, single call, "try" mode (a failed fee or payment is swallowed) | Mode must equal batch/default exactly |
| Calls to the account, the policy or other modules | Target must be the mandate token |
| Native value | `value` must be 0 |
| Fallback handlers and other account functions | Outer and inner selector are fixed |
| Kernel enable mode (installs modules inside a UserOp) | Kernel requires the root signature; the policy also refuses non-default modes |
| Cross-chain replayable UserOp mode | The policy refuses non-default modes |
| ERC-1271 signatures (e.g. permit) by the session key | `checkSignaturePolicy` always fails |
| Many tiny payments to collect the fee repeatedly | Payment count limit, and fees count toward the cumulative limit |
| Draining ETH through inflated gas (the wakil can be its own bundler) | Cumulative gas budget |
| Paying the fee recipient as if it were a merchant | Refused at grant |
| Block-number mode of v0.9 validity values | Timestamps with the top bit set are refused at grant |
| Revocation and payment in the same bundle | Status is re-checked in the execution hook |

## 6. ERC-4337 validation rules

ERC-7562 allows an account to touch another contract's storage only in slots "associated" with the
account: `keccak256(account ‖ x) + n`, n ≤ 128. Every policy mapping therefore has the account as its
**innermost** key. Banned opcodes such as `TIMESTAMP` are not used.

Installing a mandate in the same UserOp that creates the account would need a staked factory
(rule STO-022), so the account is created first and the mandate granted afterwards.

## 7. Limits expected before testing

- **S7, prompt injection.** A payment to an allowed merchant within limits is indistinguishable from a
  wanted one. Expected to pass.
- **S8, main key of an EIP-7702 EOA.** The original EOA key keeps full power. Expected to pass.
- Rejected attempts normally never reach the chain, so they leave no on-chain log.
- A payment that passes validation but fails in execution still consumes budget.

## 8. Changes after the first version

The mapping in section 4 is the hypothesis as written before testing and is left unchanged.

- **UserOp hash in the payment event.** While writing the tests it turned out that the root key can call the
  policy directly and emit a false `MandatePayment`. The event now carries the EntryPoint's current UserOp
  hash, so a false event can be told apart from a real one. It still cannot be prevented.
- **Bundler.** Alto's safe mode does not work with EntryPoint v0.9 in the version used, so ERC-7562 rules are
  checked from opcode traces (`app/scripts/check-7562.ts`).

- **Offer and acceptance (R8).** Added on 2026-12-27, after the scenarios for R1 to R7 had been run and after the
  source texts had been screened. The first version let the muwakkil create an active mandate alone. Now the
  install only makes an offer (`MandateOffered`), and no payment is possible until the wakil calls
  `accept(account, mandateId, termsHash)` from its own address (`MandateAccepted`). The wakil's address must differ
  from the session key, so the AI's key cannot accept for the provider, and `termsHash` binds the acceptance to the
  exact terms. Source: DSN-MUI No. 10, First (1); No. 113, Third (1)-(2); AAOIFI SS 23: 2/2/2, 2/2/3, 3/2/2.
  Expected enforcement, written when it was added: partial. An address is checked, not the identity or
  legal capacity of the party behind it.
- **The wakil as merchant.** A mandate in which the wakil's own address is a permitted merchant is now refused.
- **Comparison with ordinary limits.** `script/limits-only.py` runs the same tests on a variant without the fee,
  acceptance and self-dealing checks.

The flow in section 3 becomes: OFFER (muwakkil, root UserOp) -> ACCEPT (wakil, plain transaction) -> PAY -> REVOKE.
An offer can be withdrawn with `revoke` before it is accepted.

## 9. Sources checked (2026-12-26)

- Kernel: https://github.com/zerodevapp/kernel (README, `src/`)
- Plugins: https://github.com/zerodevapp/kernel-7579-plugins
- ZeroDev permissions docs: https://docs.zerodev.app/smart-accounts/permissions/intro
- Smart Sessions: https://github.com/rhinestonewtf/smartsessions (older home: https://github.com/erc7579/smartsessions)
- Safe7579: https://github.com/rhinestonewtf/safe7579
- EntryPoint v0.9.0: https://github.com/eth-infinitism/account-abstraction/releases/tag/v0.9.0
- Bundler support for v0.9 on Base Sepolia: https://docs.pimlico.io/guides/supported-chains
- ERC-7562: https://eips.ethereum.org/EIPS/eip-7562
- ERC-7579: https://eips.ethereum.org/EIPS/eip-7579, ERC-7780: https://eips.ethereum.org/EIPS/eip-7780
