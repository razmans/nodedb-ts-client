import { describe, expect, inject, it } from "vitest";

describe("NodeDB server", () => {
  it("answers SELECT 1 over HTTP with a bootstrapped API key", async () => {
    const res = await fetch(`${inject("nodedbUrl")}/v1/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${inject("nodedbApiKey")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql: "SELECT 1 AS x" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", rows: [{ x: 1 }] });
  });
});
