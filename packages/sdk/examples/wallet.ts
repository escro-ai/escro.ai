import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

/** A base58 secret key, or a JSON byte array (a Solana CLI keyfile's contents), whitespace around it ignored. */
function decodeSecret(raw: string): Uint8Array {
  const value = raw.trim();
  if (!value.startsWith("[")) return bs58.decode(value);
  const parsed: unknown = JSON.parse(value);
  if (
    !Array.isArray(parsed) ||
    !parsed.every((b): b is number => Number.isInteger(b) && b >= 0 && b <= 255)
  ) {
    throw new Error("the JSON value is not an array of bytes");
  }
  return Uint8Array.from(parsed);
}

/**
 * The wallet whose secret key `raw`, read from the variable `name`, holds. A value it cannot read is refused naming
 * `name` only: neither the value nor the parser's message, which can quote it, is in the refusal; the parser's error
 * is its cause.
 */
export function walletFromSecret(name: string, raw: string): Keypair {
  try {
    return Keypair.fromSecretKey(decodeSecret(raw));
  } catch (err) {
    throw new Error(`${name} could not be parsed as a base58 secret key or JSON byte array`, {
      cause: err,
    });
  }
}
