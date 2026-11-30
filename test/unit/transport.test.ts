import { describe, expect, it } from "vitest";
import { createClient, type Transport, type TransportRequest } from "../../src/index.js";

function fakeTransport(): { transport: Transport; requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  const transport: Transport = {
    async send(req) {
      requests.push(req);
      return { status: 200, body: JSON.stringify({ status: "ok", rows: [{ x: 1 }] }) };
    },
  };
  return { transport, requests };
}

describe("client over an injected Transport", () => {
  it("sends the request the Server expects", async () => {
    const { transport, requests } = fakeTransport();
    const db = createClient({
      url: "http://h:6480/",
      credential: "ndb_k",
      allowInsecure: true,
      database: "d1",
      transport,
    });
    await db.sql("SELECT 1 AS x", { readConsistency: "bounded_staleness:3" });
    const req = requests[0];
    expect(req?.url).toBe("http://h:6480/v1/query");
    expect(req?.headers.Authorization).toBe("Bearer ndb_k");
    expect(req?.headers["X-NodeDB-Database"]).toBe("d1");
    expect(JSON.parse(req?.body ?? "")).toEqual({
      sql: "SELECT 1 AS x",
      read_consistency: "bounded_staleness:3",
    });
  });

  it("omits Database header and read_consistency when unset, and the per-call Database wins", async () => {
    const { transport, requests } = fakeTransport();
    const db = createClient({
      url: "http://h:6480",
      credential: "k",
      allowInsecure: true,
      transport,
    });
    await db.sql("SELECT 1");
    await db.sql("SELECT 1", { database: "o" });
    expect(requests[0]?.headers["X-NodeDB-Database"]).toBeUndefined();
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({ sql: "SELECT 1" });
    expect(requests[1]?.headers["X-NodeDB-Database"]).toBe("o");
  });

  it("never caches the Credential", async () => {
    const { transport, requests } = fakeTransport();
    let n = 0;
    const db = createClient({
      url: "http://h",
      credential: async () => `t${++n}`,
      allowInsecure: true,
      transport,
    });
    await db.sql("SELECT 1");
    await db.sql("SELECT 1");
    expect(requests.map((r) => r.headers.Authorization)).toEqual(["Bearer t1", "Bearer t2"]);
  });

  it("throws with the Server's message on a non-2xx response", async () => {
    const transport: Transport = {
      send: async () => ({ status: 404, body: '{"error":"collection \\"x\\" does not exist"}' }),
    };
    const db = createClient({
      url: "http://h",
      credential: "k",
      allowInsecure: true,
      transport,
    });
    await expect(db.sql("SELECT * FROM x")).rejects.toThrow(/404.*does not exist/);
  });
});
