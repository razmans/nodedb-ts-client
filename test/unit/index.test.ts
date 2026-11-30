import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "../../src/index.js";

describe("package entry point", () => {
  it("exposes the published package name", () => {
    expect(PACKAGE_NAME).toBe("@razman/nodedb-ts-client");
  });
});
