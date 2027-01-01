import http from "node:http";

const PORT = Number(process.env.PORT || 10000);
const SECRET = process.env.PROXY_SECRET || "";
const server = http.createServer(async (req, res) => {
  try {
    if (req.url === "/healthz") {
      res.writeHead(200, {"content-type":"text/plain"});
      return res.end("ok");
    }
    if (!SECRET || req.headers["x-proxy-secret"] !== SECRET) {
      res.writeHead(403, {"content-type":"text/plain"});
      return res.end("Forbidden");
    }

    const incoming = new URL(req.url, "http://proxy.local");
    const isGstatic = incoming.pathname.startsWith("/__gstatic/");
    const host = isGstatic ? "www.gstatic.com" : "www.google.com";
    const path = isGstatic ? incoming.pathname.slice(10) : incoming.pathname;
    const upstream = new URL("https://" + host + (path.startsWith("/") ? path : "/" + path) + incoming.search);

    const headers = new Headers();
    for (const h of ["user-agent","accept","accept-language","referer","content-type","origin","cookie"]) {
      const v = req.headers[h];
      if (v) headers.set(h, Array.isArray(v) ? v.join("; ") : v);
    }
    const bodyAllowed = !["GET","HEAD"].includes(req.method);
    let body;
    if (bodyAllowed) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = Buffer.concat(chunks);
    }

    const upstreamRes = await fetch(upstream, {
      method: req.method,
      headers,
      body,
      redirect: "manual"
    });
    const out = new Headers(upstreamRes.headers);
    out.delete("content-length");
    out.delete("content-security-policy");
    out.delete("content-security-policy-report-only");
    out.delete("x-frame-options");

    const cookies = upstreamRes.headers.getSetCookie?.() || [];
    out.delete("set-cookie");
    for (const cookie of cookies) {
      out.append("set-cookie", cookie.replace(/Domain=[^;]+/ig, "Domain=" + (process.env.PUBLIC_HOST || "farkia-google.koroshfaka.workers.dev")));
    }

    const location = out.get("location");
    if (location) {
      try {
        const u = new URL(location, upstream);
        if (u.hostname === "www.google.com" || u.hostname === "google.com") {
          out.set("location", (process.env.PUBLIC_ORIGIN || "https://farkia-google.koroshfaka.workers.dev") + u.pathname + u.search + u.hash);
        } else if (u.hostname === "www.gstatic.com") {
          out.set("location", (process.env.PUBLIC_ORIGIN || "https://farkia-google.koroshfaka.workers.dev") + "/__gstatic/" + u.pathname.replace(/^\//,"") + u.search + u.hash);
        }
      } catch {}
    }

    const ct = out.get("content-type") || "";
    if (ct.includes("text/html") && req.method !== "HEAD") {
      let html = await upstreamRes.text();
      const origin = process.env.PUBLIC_ORIGIN || "https://farkia-google.koroshfaka.workers.dev";
      html = html
        .replaceAll("https://www.google.com", origin)
        .replaceAll("http://www.google.com", origin)
        .replaceAll("https://google.com", origin)
        .replaceAll("//www.google.com", origin)
        .replaceAll("https://www.gstatic.com/", origin + "/__gstatic/")
        .replaceAll("//www.gstatic.com/", origin + "/__gstatic/");
      out.set("cache-control", "no-store");
      res.writeHead(upstreamRes.status, Object.fromEntries(out.entries()));
      return res.end(html);
    }

    res.writeHead(upstreamRes.status, Object.fromEntries(out.entries()));
    if (req.method === "HEAD" || !upstreamRes.body) return res.end();
    const data = Buffer.from(await upstreamRes.arrayBuffer());
    return res.end(data);
  } catch (e) {
    res.writeHead(502, {"content-type":"text/plain; charset=utf-8"});
    res.end("Upstream connection failed");
  }
});
server.listen(PORT, "0.0.0.0");
