const brokerOrigin =
  process.env.CREDENTIAL_BROKER_URL ?? "http://localhost:8080";

export async function proxyBroker(request: Request) {
  const headers = new Headers();
  for (const name of ["authorization", "content-type", "cookie", "origin"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    if (Number(request.headers.get("content-length")) > 4096) {
      return new Response("Request is too large", { status: 413 });
    }
    const upstream = await fetch(
      new URL(new URL(request.url).pathname, brokerOrigin),
      {
        method: request.method,
        headers,
        body: request.body,
        redirect: "manual",
        signal: AbortSignal.timeout(12_000),
      },
    );
    const responseHeaders = new Headers({ "Cache-Control": "no-store" });
    const contentType = upstream.headers.get("content-type");
    if (contentType) responseHeaders.set("content-type", contentType);
    for (const name of ["x-goog-generation", "x-goog-hash"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    for (const cookie of upstream.headers.getSetCookie()) {
      responseHeaders.append("set-cookie", cookie);
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return new Response("Credential broker is unavailable", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
