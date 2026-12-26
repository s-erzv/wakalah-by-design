// Encoding for Kernel v4 mandates. Used by both the command-line scripts and the dashboard.
// Sources: Kernel README ("Data Encoding") and src/WakalahPolicy.sol, at the commits pinned in lib/.
import {
  type Address, type Hex, concat, encodeAbiParameters, encodeFunctionData, encodePacked, erc20Abi, keccak256,
  pad, parseAbi, parseAbiParameters, size, slice, toHex,
} from "viem";

export const ENTRY_POINT: Address = "0x433709009B8330FDa32311DF1C2AFA402eD8D009"; // ERC-4337 v0.9.0
export const ALLOWED_CHAINS = [31337, 84532]; // anvil, Base Sepolia. Never a mainnet.

export type Deployment = {
  chainId: number;
  entryPoint: Address;
  kernelFactory: Address;
  kernel7702: Address;
  rootValidator: Address;
  sessionSigner: Address;
  policy: Address;
  token: Address;
  fromBlock: number;
};

export type Terms = {
  token: Address;
  wakil: Address;
  sessionKey: Address;
  feeRecipient: Address;
  feePerPayment: bigint;
  perTxLimit: bigint;
  totalLimit: bigint;
  maxPayments: number;
  validAfter: number;
  validUntil: number;
  gasBudget: bigint;
  merchants: { account: Address; category: Hex }[];
};

const TERMS =
  "(address token,address wakil,address sessionKey,address feeRecipient,uint128 feePerPayment,uint128 perTxLimit,uint128 totalLimit,uint32 maxPayments,uint48 validAfter,uint48 validUntil,uint128 gasBudget,(address account,bytes32 category)[] merchants)";

export const policyAbi = parseAbi([
  "struct Merchant { address account; bytes32 category; }",
  "struct Terms { address token; address wakil; address sessionKey; address feeRecipient; uint128 feePerPayment; uint128 perTxLimit; uint128 totalLimit; uint32 maxPayments; uint48 validAfter; uint48 validUntil; uint128 gasBudget; Merchant[] merchants; }",
  "struct Mandate { address token; uint8 status; uint48 validAfter; uint32 maxPayments; address sessionKey; uint48 validUntil; uint32 paymentCount; address feeRecipient; uint128 feePerPayment; uint128 perTxLimit; uint128 totalLimit; uint128 spent; uint128 gasBudget; uint128 gasCommitted; address wakil; bytes32 termsHash; }",
  "function revoke(bytes32 mandateId)",
  "function getMandate(address account, bytes32 mandateId) view returns (Mandate)",
  "event MandateGranted(address indexed account, bytes32 indexed mandateId, address indexed sessionKey, bytes32 termsHash, Terms terms)",
  "function accept(address account, bytes32 mandateId, bytes32 termsHash)",
  "event MandateOffered(address indexed account, bytes32 indexed mandateId, address indexed wakil, bytes32 termsHash)",
  "event MandateAccepted(address indexed account, bytes32 indexed mandateId, address indexed wakil, bytes32 termsHash)",
  "event MandateRevoked(address indexed account, bytes32 indexed mandateId, address indexed sessionKey)",
  "event MandatePayment(address indexed account, bytes32 indexed mandateId, address indexed merchant, address sessionKey, bytes32 category, address token, uint256 amount, address feeRecipient, uint256 fee, bytes32 userOpHash)",
]);

// Every error the scenarios can surface: the policy's, Kernel's, the EntryPoint's and the token's.
export const errorsAbi = parseAbi([
  "error MandateNotActive(bytes32 mandateId, uint8 status)",
  "error MandateNotOffered(bytes32 mandateId, uint8 status)",
  "error NotWakil(address expected, address actual)",
  "error TermsMismatch(bytes32 expected, bytes32 actual)",
  "error ValidationModeNotAllowed(bytes1 mode)",
  "error AccountFunctionNotAllowed(bytes4 outer, bytes4 inner)",
  "error ExecutionModeNotAllowed(bytes32 mode)",
  "error UnexpectedCallCount(uint256 expected, uint256 actual)",
  "error TargetNotAllowed(address target)",
  "error NativeValueNotAllowed(uint256 value)",
  "error TokenFunctionNotAllowed(bytes4 selector)",
  "error MalformedTransfer()",
  "error MerchantNotAllowed(address recipient)",
  "error ZeroAmount()",
  "error PerTxLimitExceeded(uint256 amount, uint256 limit)",
  "error TotalLimitExceeded(uint256 requested, uint256 remaining)",
  "error PaymentCountExceeded(uint256 limit)",
  "error GasBudgetExceeded(uint256 requested, uint256 remaining)",
  "error FeeMismatch(address expectedRecipient, uint256 expectedFee, address actualRecipient, uint256 actualFee)",
  "error InvalidVid(bytes21 vId)",
  "error UnauthorizedCallData()",
  "error Unauthorized()",
  "error InstallSignatureVerificationFailed()",
  "error ModuleInstallFailed()",
  "error FailedOp(uint256 opIndex, string reason)",
  "error FailedOpWithRevert(uint256 opIndex, string reason, bytes inner)",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
]);

export const kernelAbi = parseAbi([
  "struct Install { uint256 moduleType; address module; bytes moduleData; bytes internalData; }",
  "function execute(bytes32 mode, bytes executionData) payable",
  "function installModule(Install[] packages) payable",
  "function executeUserOp((address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,bytes signature) userOp, bytes32 userOpHash) payable",
]);

export const factoryAbi = parseAbi([
  "struct Install { uint256 moduleType; address module; bytes moduleData; bytes internalData; }",
  "function deploy(Install[] initialPackages, uint256 nonce) payable returns (address)",
  "function getAddress(Install[] initialPackages, uint256 nonce) view returns (address)",
]);

export const tokenAbi = [...erc20Abi, ...parseAbi(["function mint(address to, uint256 amount)"])] as const;

export type Call = { to: Address; value?: bigint; data: Hex };
export type Install = { moduleType: bigint; module: Address; moduleData: Hex; internalData: Hex };

const BATCH_MODE = pad("0x01", { dir: "right", size: 32 });
const SINGLE_MODE = pad("0x", { size: 32 });
const EXECUTE_SELECTOR: Hex = "0xe9ae5c53";
const EXECUTE_USER_OP_SELECTOR: Hex = "0x8dd7712f";

export const padId = (id: Hex): Hex => pad(id, { dir: "right", size: 32 });
const permissionVid = (id: Hex): Hex => pad(concat(["0x02", id]), { dir: "right", size: 21 });

/** WakalahPolicy.Status, in contract order. */
export const STATUS = ["None", "Granted", "Offered", "Active", "Revoked"] as const;

/** What the wakil accepts: must equal the hash in MandateOffered. */
export const termsHash = (terms: Terms): Hex => keccak256(encodeAbiParameters(parseAbiParameters(TERMS), [terms]));

/** Mandate ids are the first 4 bytes of a hash over the terms and a random salt. */
export function newMandateId(terms: Terms): Hex {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
  return slice(keccak256(concat([encodeAbiParameters(parseAbiParameters(TERMS), [terms]), salt])), 0, 4);
}

export function rootPackages(d: Deployment, owner: Address): Install[] {
  return [{ moduleType: 1n, module: d.rootValidator, moduleData: owner, internalData: "0x" }];
}

export function mandatePackages(d: Deployment, id: Hex, terms: Terms): Install[] {
  const padded = padId(id);
  const termsData = encodeAbiParameters(parseAbiParameters(TERMS), [terms]);
  const signerData = encodeAbiParameters([{ type: "address" }], [d.sessionSigner]);
  return [
    { moduleType: 5n, module: d.policy, moduleData: concat([padded, "0x05", termsData]), internalData: id },
    {
      moduleType: 6n, module: d.sessionSigner, moduleData: concat([padded, terms.sessionKey]),
      internalData: concat([id, EXECUTE_SELECTOR]),
    },
    {
      moduleType: 11n, module: d.policy, moduleData: concat([padded, "0x0b", signerData]),
      internalData: concat(["0x01", permissionVid(id)]),
    },
  ];
}

export const grantCallData = (d: Deployment, id: Hex, terms: Terms): Hex =>
  encodeFunctionData({ abi: kernelAbi, functionName: "installModule", args: [mandatePackages(d, id, terms)] });

export const executeOne = (call: Call): Hex =>
  encodeFunctionData({
    abi: kernelAbi, functionName: "execute",
    args: [SINGLE_MODE, encodePacked(["address", "uint256", "bytes"], [call.to, call.value ?? 0n, call.data])],
  });

export const executeBatch = (calls: Call[]): Hex =>
  encodeFunctionData({
    abi: kernelAbi, functionName: "execute",
    args: [
      BATCH_MODE,
      encodeAbiParameters(parseAbiParameters("(address to, uint256 value, bytes data)[]"), [
        calls.map((c) => ({ to: c.to, value: c.value ?? 0n, data: c.data })),
      ]),
    ],
  });

export const revokeCallData = (d: Deployment, id: Hex): Hex =>
  executeOne({ to: d.policy, data: encodeFunctionData({ abi: policyAbi, functionName: "revoke", args: [padId(id)] }) });

export const transferCall = (token: Address, to: Address, amount: bigint): Call => ({
  to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
});

/** Prefix that makes Kernel run the mandate's execution hook. Required for every session UserOp. */
export const withHook = (inner: Hex): Hex => concat([EXECUTE_USER_OP_SELECTOR, inner]);

export function payCallData(terms: Pick<Terms, "token" | "feeRecipient" | "feePerPayment">, merchant: Address, amount: bigint): Hex {
  const calls = [transferCall(terms.token, merchant, amount)];
  if (terms.feePerPayment > 0n) calls.push(transferCall(terms.token, terms.feeRecipient, terms.feePerPayment));
  return withHook(executeBatch(calls));
}

/** Nonce key (192 bit): validation mode, type 0x02 (permission), mandate id, zeros, 2-byte lane. */
export const sessionNonceKey = (id: Hex, lane = 0): bigint =>
  BigInt(concat(["0x0002", id, pad("0x", { size: 16 }), toHex(lane, { size: 2 })]));

/** Reads the mandate id back from a UserOp nonce, or null for a root UserOp (audit, R7). */
export function mandateIdFromNonce(nonce: bigint): Hex | null {
  const bytes = toHex(nonce, { size: 32 });
  return slice(bytes, 1, 2) === "0x02" ? slice(bytes, 2, 6) : null;
}

/** Kernel expects one signature per policy, then the signer's. The policy needs none. */
export const wrapSessionSignature = (signature: Hex): Hex =>
  encodeAbiParameters([{ type: "bytes[]" }], [["0x", signature]]);

export const category = (name: string): Hex => {
  const hex = toHex(name);
  if (size(hex) > 32 || name.length === 0) throw new Error("Category must be 1-32 bytes");
  return pad(hex, { dir: "right", size: 32 });
};
