/** A single HTTP request the client asks a Transport to perform. */
export interface TransportRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
  /** Aborts the request, including reading the response body. */
  signal?: AbortSignal;
}

/** The raw HTTP response handed back to the client; the body is unparsed text. */
export interface TransportResponse {
  status: number;
  /** Response headers with lower-case names. When omitted, the client skips header-based checks. */
  headers?: Record<string, string>;
  body: string;
}

/** The seam between the client and the network. Replaceable for tests or other runtimes. */
export interface Transport {
  send(request: TransportRequest): Promise<TransportResponse>;
}

/**
 * Default Transport built on the standard `fetch` (present in Node 20+, browsers and edge runtimes).
 * Redirects are never followed, so `Authorization` cannot be forwarded to another origin.
 */
export function createFetchTransport(): Transport {
  return {
    async send(request) {
      const res = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: "manual",
        ...(request.signal ? { signal: request.signal } : {}),
      });
      const headers: Record<string, string> = {};
      res.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value;
      });
      // Browsers hide a manual redirect as an "opaqueredirect" with status 0.
      const status = res.type === "opaqueredirect" ? 302 : res.status;
      return { status, headers, body: await res.text() };
    },
  };
}
