import { BaseError } from "viem";
import { describe, expect, it } from "vitest";
import { errorText, shortAddress } from "./format";

describe("shortAddress", () => {
  it("keeps the two ends", () => {
    expect(shortAddress("0x1234567890abcdef1234567890abcdef12345678")).toBe("0x1234…5678");
  });
});

describe("errorText", () => {
  it("is one line for a wallet error", () => {
    const error = new BaseError("User rejected the request.", { details: "code 4001" });
    expect(errorText(error)).toBe("User rejected the request.");
  });

  it("is the first line of any other error", () => {
    expect(errorText(new Error("no wallet\nat somewhere"))).toBe("no wallet");
    expect(errorText("plain")).toBe("plain");
  });
});
