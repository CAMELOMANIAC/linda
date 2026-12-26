import nacl from "tweetnacl";
import { blake2b } from "blakejs";

/**
 * Pure JavaScript implementation of libsodium's crypto_box_seal
 * for encrypting GitHub Actions secrets with the repository's Curve25519 public key.
 */
export function sealGitHubSecret(
  secretValue: string,
  base64PublicKey: string
): string {
  const recipientPk = new Uint8Array(Buffer.from(base64PublicKey, "base64"));
  if (recipientPk.length !== nacl.box.publicKeyLength) {
    throw new Error("Invalid GitHub secret public key length");
  }

  const message = new Uint8Array(Buffer.from(secretValue, "utf8"));
  const ephemeral = nacl.box.keyPair();

  const nonceInput = new Uint8Array(
    ephemeral.publicKey.length + recipientPk.length
  );
  nonceInput.set(ephemeral.publicKey, 0);
  nonceInput.set(recipientPk, ephemeral.publicKey.length);

  const nonce = blake2b(nonceInput, null, nacl.box.nonceLength);
  const cipher = nacl.box(message, nonce, recipientPk, ephemeral.secretKey);

  const sealed = new Uint8Array(ephemeral.publicKey.length + cipher.length);
  sealed.set(ephemeral.publicKey, 0);
  sealed.set(cipher, ephemeral.publicKey.length);

  return Buffer.from(sealed).toString("base64");
}
