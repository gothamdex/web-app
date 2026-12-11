import { describe, expect, it } from "vitest";
import { FORMAT_VERSION } from "./index";

describe("sdk", () => {
  it("speaks the initial format version", () => {
    expect(FORMAT_VERSION).toBe(0);
  });
});
