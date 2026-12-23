import { expect, it } from "vitest";
import { decrypt, encrypt, keyIdFor, openPendingLogin, sealPendingLogin } from "./crypto";

it("separates pending cookies from stored tokens and reads a rotated key", () => {
  const old = Buffer.alloc(32, 1);
  const current = Buffer.alloc(32, 2);
  const first = { currentKeyId: keyIdFor(old), keys: new Map([[keyIdFor(old), old]]) };
  const rotated = { currentKeyId: keyIdFor(current), keys: new Map([[keyIdFor(current), current], [keyIdFor(old), old]]) };
  const pending = sealPendingLogin("proof", first);
  expect(openPendingLogin(pending, rotated)).toBe("proof");
  expect(() => decrypt(pending, rotated)).toThrow();
  expect(() => openPendingLogin(encrypt("proof", first).ciphertext, rotated)).toThrow();
});
