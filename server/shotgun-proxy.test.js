const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildSafeShotgunUrl,
  proxyShotgunRequest,
  parseUploadedSpreadsheet
} = require("./shotgun-proxy.js");

test("buildSafeShotgunUrl allows Smartboard endpoints and rejects SSRF / traversal attempts", () => {
  const ok = buildSafeShotgunUrl({
    baseUrl: "https://smartboard-api.shotgun.live",
    path: "/api/shotgun/organizers/262145/events",
    query: { past_events: "true" },
    apiKey: "tok_123"
  });
  assert.equal(ok.ok, true);
  assert.equal(
    ok.url,
    "https://smartboard-api.shotgun.live/api/shotgun/organizers/262145/events?past_events=true&key=tok_123"
  );

  // Auto-routes /api/shotgun/... from api.shotgun.live to smartboard-api.shotgun.live
  const routed = buildSafeShotgunUrl({
    baseUrl: "https://api.shotgun.live",
    path: "/api/shotgun/organizers/99/events",
    apiKey: "k"
  });
  assert.equal(routed.ok, true);
  assert.ok(routed.url.startsWith("https://smartboard-api.shotgun.live/api/shotgun/organizers/99/events"));

  // SSRF blocked
  assert.equal(buildSafeShotgunUrl({ baseUrl: "http://127.0.0.1:3000", path: "/api/health" }).ok, false);
  assert.equal(buildSafeShotgunUrl({ baseUrl: "http://169.254.169.254", path: "/latest/meta-data" }).ok, false);
  assert.equal(buildSafeShotgunUrl({ baseUrl: "https://evil.example.com", path: "/api/shotgun/x" }).ok, false);
  assert.equal(buildSafeShotgunUrl({ baseUrl: "https://smartboard-api.shotgun.live", path: "//evil.com/x" }).ok, false);
  assert.equal(buildSafeShotgunUrl({ baseUrl: "https://smartboard-api.shotgun.live", path: "/../secret" }).ok, false);
});

test("proxyShotgunRequest enforces GET-only and relays transport response", async () => {
  const denied = await proxyShotgunRequest({ method: "POST", path: "/api/shotgun/organizers/1/events" });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 405);

  let calledUrl = "";
  const res = await proxyShotgunRequest(
    {
      path: "/api/shotgun/organizers/262145/events",
      query: { past_events: "true" },
      apiKey: "secret-key"
    },
    async (url) => {
      calledUrl = url;
      return { ok: true, status: 200, data: { data: [{ id: 101, name: "Baile" }] }, error: null };
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.data.data[0].name, "Baile");
  assert.ok(calledUrl.includes("key=secret-key"));
});

test("parseUploadedSpreadsheet parses semicolon CSV text and rejects invalid XLSX", () => {
  const csv = "Deal Title;Price;Buyer Email\n1º Lote;60,00;ana@test.com";
  const parsed = parseUploadedSpreadsheet({ name: "shotgun.csv", text: csv });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.format, "csv");
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[1][0], "1º Lote");

  const badXlsx = parseUploadedSpreadsheet({
    name: "broken.xlsx",
    dataBase64: Buffer.from("not a zip").toString("base64")
  });
  assert.equal(badXlsx.ok, false);
});
