/** A single HTTP request the client asks a Transport to perform. */
export interface TransportRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

/** The raw HTTP response handed back to the client; the body is unparsed text. */
export interface TransportResponse {
  status: number;
  body: string;
}

/** The seam between the client and the network. Replaceable for tests or other runtimes. */
export interface Transport {
  send(request: TransportRequest): Promise<TransportResponse>;
}

/** Default Transport built on the standard `fetch` (present in Node 20+, browsers and edge runtimes). */
export function createFetchTransport(): Transport {
  return {
    async send(request) {
      const res = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
      });
      return { status: res.status, body: await res.text() };
    },
  };
}
