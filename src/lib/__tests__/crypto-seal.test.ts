import { describe, expect, it } from "vitest";
import nacl from "tweetnacl";
import { blake2b } from "blakejs";
import { sealGitHubSecret } from "../crypto-seal";

describe("sealGitHubSecret", () => {
  it("encrypts secret compatibly with libsodium crypto_box_seal", () => {
    const recipient = nacl.box.keyPair();
    const pubB64 = Buffer.from(recipient.publicKey).toString("base64");
    const plaintext = "sk-test-linda-secret-value-12345";

    const sealedB64 = sealGitHubSecret(plaintext, pubB64);
    const sealed = new Uint8Array(Buffer.from(sealedB64, "base64"));

    const ephPk = sealed.slice(0, nacl.box.publicKeyLength);
    const cipher = sealed.slice(nacl.box.publicKeyLength);

    const nonceInput = new Uint8Array(ephPk.length + recipient.publicKey.length);
    nonceInput.set(ephPk, 0);
    nonceInput.set(recipient.publicKey, ephPk.length);
    const nonce = blake2b(nonceInput, null, nacl.box.nonceLength);

    const opened = nacl.box.open(cipher, nonce, ephPk, recipient.secretKey);
    expect(opened).not.toBeNull();
    expect(Buffer.from(opened!).toString("utf8")).toBe(plaintext);
  });
});
