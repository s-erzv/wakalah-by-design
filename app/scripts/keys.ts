// Prints four fresh keys in .env format. Nothing is written to disk or sent anywhere.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

for (const name of ["RELAYER", "MUWAKKIL", "WAKIL", "WAKIL_SESSION"]) {
  const key = generatePrivateKey();
  console.log(`# ${privateKeyToAccount(key).address}\n${name}_PRIVATE_KEY=${key}`);
}
