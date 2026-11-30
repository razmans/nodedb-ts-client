import { describe, expect, it } from "vitest";
import {
  AuthenticationError,
  createClient,
  type Transport,
  type TransportRequest,
  ValidationError,
} from "../../src/index.js";

function spy(): { transport: Transport; requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  return {
    requests,
    transport: {
      async send(req) {
        requests.push(req);
        return { status: 200, body: JSON.stringify({ rows: [] }) };
      },
    },
  };
}

const base = { url: "http://localhost:6480" } as const;

describe("timeoutMs", () => {
  it.each([
    1.5,
    0.5,
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2 ** 31, // the runtime would silently shorten it to 1 ms
    2 ** 32,
    Number.MAX_SAFE_INTEGER,
    "5" as unknown as number,
    null as unknown as number,
  ])("createClient rejects %s with a ValidationError", (timeoutMs) => {
    expect(() => createClient({ ...base, credential: "k", timeoutMs })).toThrow(ValidationError);
  });

  it("accepts the largest value the runtime honours", async () => {
    const { transport } = spy();
    const db = createClient({ ...base, credential: "k", timeoutMs: 2 ** 31 - 1, transport });
    await expect(db.sql("SELECT 1")).resolves.toEqual([]);
  });
});

describe("credential", () => {
  it.each([undefined, null, "", 5, {}])("rejects a static %s at createClient", (credential) => {
    expect(() => createClient({ ...base, credential: credential as never })).toThrow(
      ValidationError,
    );
  });

  it.each([undefined, null, "", 5, "bad\r\ntoken", "has space", "ünï"])(
    "rejects a function returning %j before any request",
    async (value) => {
      const { transport, requests } = spy();
      const db = createClient({ ...base, credential: () => value as never, transport });
      const err = await db.sql("SELECT 1").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ValidationError);
      expect(err).not.toBeInstanceOf(AuthenticationError);
      expect(requests).toHaveLength(0);
      if (typeof value === "string" && value.length > 0) {
        expect((err as Error).message).not.toContain(value);
      }
    },
  );

  it("rejects an async function resolving to undefined", async () => {
    const { transport } = spy();
    const db = createClient({ ...base, credential: async () => undefined as never, transport });
    await expect(db.sql("SELECT 1")).rejects.toThrow(ValidationError);
  });

  it("does not echo a malformed static credential", () => {
    const secret = "sec ret\nvalue";
    try {
      createClient({ ...base, credential: secret });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as Error).message).not.toContain("sec ret");
    }
  });
});

describe("database", () => {
  it.each(["a\nb", "a\r\nX-Evil: 1", "", " lead", "tab\tname", "日本"])(
    "rejects %j as a ValidationError before sending (as client default and per call)",
    async (database) => {
      const { transport, requests } = spy();
      expect(() => createClient({ ...base, credential: "k", database, transport })).toThrow(
        ValidationError,
      );
      const plain = createClient({ ...base, credential: "k", transport });
      await expect(plain.sql("SELECT 1", { database })).rejects.toThrow(ValidationError);
      expect(requests).toHaveLength(0);
    },
  );

  it("still sends an ordinary name", async () => {
    const { transport, requests } = spy();
    await createClient({ ...base, credential: "k", database: "my_db-1", transport }).sql(
      "SELECT 1",
    );
    expect(requests[0]?.headers["X-NodeDB-Database"]).toBe("my_db-1");
  });
});
