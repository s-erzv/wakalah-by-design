## Ordinary limits compared with the wakalah terms

`script/limits-only.py` runs the suite on a variant that keeps merchants, limits, period, gas budget and revocation, but
drops the agreed fee, the wakil's acceptance and the ban on the provider as merchant (`results/limits-only.txt`). Everything
about limits behaves the same. What changes: a fee above or below the agreed one is accepted, a payment works although the
wakil never agreed, and the provider can be its own merchant. In the variant the provider took 249,999.97 mIDR as "fee" out
of a total limit of 250,000, where the agreed terms allow at most 5,000. The variant is this repository's own baseline, not
an existing product.

## Coverage of R1 to R8

"Full", "partial" and "none" describe what the contract enforces **on the session key**. None of it binds the
holder of the account's root key.

| Req. | Coverage | Enforced (evidence) | Not enforced |
| --- | --- | --- | --- |
| R1 clear object | Partial | Only listed recipients can be paid (S1, B01-B06, B08) | Whether the address really sells that category, and what was bought |
| R2 limits | Full | Per payment, cumulative, number of payments, gas; also across one bundle (S2a-c, B15, B17, invariant) | - |
| R3 validity period | Full | Not before start, not after expiry (S3a, S3b) | - |
| R4 ujrah | Partial | Exact fee to the exact recipient, one fee per payment (S5a-e, B15, B16) | Off-chain commission between wakil and merchant |
| R5 revocation | Full, once included | Refused after revocation, also later in the same bundle (S4a-c) | A payment ordered before the revocation still executes |
| R6 no sub-delegation | Partial | The key cannot install or authorise another key on-chain (S6a-d, B08, B10, B14) | Handing over the private key itself (S6e) |
| R7 attribution | Partial | Every payment event names mandate, key, merchant, fee and UserOp hash | Which person or AI used the key, and whether the user wanted the payment (S7) |
| R8 offer and acceptance | Partial | No payment before the wakil's own address accepts the exact terms (S9a-d) | Who controls that address, and whether they have legal capacity |

The coverage of R1 to R7 matches the hypothesis in `design.md`, section 4. R8 was added later (section 8). The fatwa and AAOIFI sources are listed there.

## Limits found

1. **Injected payments pass (S7).** An allowed merchant within limits is accepted even if the user never asked for it. The mandate bounds the loss to the remaining total limit; it does not judge intent. The audit log looks the same as for a wanted payment.
2. **The main key of an EIP-7702 account ignores everything (S8a-c).** If the wakil holds it, limits do not apply, revoking the mandate changes nothing, and neither does replacing the account's root validator. The session key on the same account stays bounded (S8.control). A mandate is only meaningful if the wakil never has the main key.
3. **A shared session key is undetectable (S6e).** The chain sees a valid signature, not who made it.
4. **Revocation is only as fast as inclusion.** "Immediate" means from the including transaction onwards. A pending payment can be ordered first.
5. **Refused attempts are usually invisible on-chain.** A bundler drops them, so the audit log shows no attempted breaches. The hashes of refused operations in this report exist only because the scenario script forced them on-chain.
6. **The account owner can emit a false payment event (B19).** The root key can call the policy directly. The event then carries the hash of a root UserOp, so a reader must compare it with the EntryPoint's event. The dashboard does.
7. **A payment that fails in execution still uses up budget (B21).** Budget is reserved in validation. This errs on the safe side for the muwakkil but can block later valid payments.
8. **Categories are labels.** The muwakkil assigns them at grant; the contract cannot verify them.
9. **Terms are fixed.** Changing a merchant or a limit needs a revocation and a new mandate.

## Limits of this evaluation

- The tests were written by the author of the policy. They show the absence of the bypasses that were thought of, not of all bypasses. There has been no external audit.
- Kernel v4.0 is recent. The pinned commit contains no audit report, so the account itself is a trust assumption.
- One token, one account type, one signature scheme (ECDSA). A token with transfer fees or hooks was not tested.
- The agent is a script. S7 shows what the contract does with an injected payment, not how often an AI would produce one.
- Alto 0.0.21 cannot run its safe mode against EntryPoint v0.9 here (it fails to decode the simulation result), so local bundler runs used unsafe mode, with the trace check above covering part of the rules.
- On the Base Sepolia fork (block 76795632, public RPC) the invariant test could not start: Forge 1.8.6 stops with "lack of funds for max fee" while preparing it, before any policy code is judged. It is counted as failed in the raw output. The property was therefore checked on the local EVM only.
- The first Base Sepolia run was aborted and is kept in `results/e2e-84532-run1-aborted.txt`. It shows S7 as rejected and S2b as accepted. Neither was a decision of the contract: the public bundler had answered HTTP 429 (rate limit) to the S7 payment, the script wrongly counted that as a refusal, and because S7 was never paid, the S2b payment was still within the limit. The script now stops or waits on such errors. The expectations were not changed. A second run stopped halfway without an error message, after 11 scenarios as expected (`results/e2e-84532-run2-interrupted.txt`); the cause was not established. The first complete run, of the version without acceptance, is in commit 90d5b86. That third run is also kept in `results/e2e-84532-run3-without-acceptance.json`. The fourth run, the first of the version with acceptance, gave 20 of 20 as expected but was made before the code was committed (`results/e2e-84532-run4-uncommitted.json`). The table shows the fifth run, made from commit 1446748 with nothing uncommitted; it gave the same 20 outcomes. The gas of the offer and of the payment differs by 16 units from the fourth run.
- S9b and S9c were simulated against the live chain and have no transaction hash.
- Local gas figures exclude the L1 data fee that Base charges.
