import assert from "node:assert/strict";
import test from "node:test";
import { checkCloudUrl, checkExternalURL, checkQuotaFeedUrl, isTrustedAddress } from "../server/network";

test("checkExternalURL accepts empty string and https URLs", () => {
  const empty = checkExternalURL("   ");
  assert.equal(empty.ok, true);
  assert.equal(empty.empty, true);

  const https = checkExternalURL("https://usage.example.com/");
  assert.equal(https.ok, true);
  if (https.ok && !https.empty) {
    assert.equal(https.url, "https://usage.example.com");
    assert.equal(https.secure, true);
    assert.equal(https.port, 443);
  }
});

test("checkExternalURL allows plaintext HTTP only on Tailscale or private addresses", () => {
  const tailscale = checkExternalURL("http://100.83.33.80:8792/");
  assert.equal(tailscale.ok, true);
  if (tailscale.ok && !tailscale.empty) {
    assert.equal(tailscale.url, "http://100.83.33.80:8792");
    assert.equal(tailscale.port, 8792);
  }

  const magicDns = checkExternalURL("http://workstation.tail1234.ts.net:8792");
  assert.equal(magicDns.ok, true);

  const lan = checkExternalURL("http://192.168.1.42:8792");
  assert.equal(lan.ok, true);

  const publicHttp = checkExternalURL("http://example.com:8792");
  assert.equal(publicHttp.ok, false);
});

test("checkExternalURL rejects embedded credentials, paths, query strings, and non-http schemes", () => {
  assert.equal(checkExternalURL("https://user:pass@example.com").ok, false);
  assert.equal(checkExternalURL("https://example.com/subpath").ok, false);
  assert.equal(checkExternalURL("https://example.com?foo=bar").ok, false);
  assert.equal(checkExternalURL("ftp://192.168.1.2").ok, false);
});

test("checkCloudUrl enforces HTTPS except loopback", () => {
  const gist = checkCloudUrl("https://worker.example.com/snapshot?token=1");
  assert.equal(gist.ok, true);

  const localTest = checkCloudUrl("http://127.0.0.1:9999/hook");
  assert.equal(localTest.ok, true);

  const publicPlaintext = checkCloudUrl("http://worker.example.com/snapshot");
  assert.equal(publicPlaintext.ok, false);

  const lanPlaintext = checkCloudUrl("http://192.168.1.10/snapshot");
  assert.equal(lanPlaintext.ok, false);
});

test("isTrustedAddress recognizes tailnet CGNAT, RFC1918, loopback, and MagicDNS", () => {
  assert.equal(isTrustedAddress("100.64.0.1"), true);
  assert.equal(isTrustedAddress("100.127.255.254"), true);
  assert.equal(isTrustedAddress("10.0.0.5"), true);
  assert.equal(isTrustedAddress("172.20.1.5"), true);
  assert.equal(isTrustedAddress("my-pc.ts.net"), true);
  assert.equal(isTrustedAddress("8.8.8.8"), false);
  assert.equal(isTrustedAddress("example.com"), false);
});

test("checkQuotaFeedUrl allows local/private HTTP with paths and HTTPS anywhere, rejects public HTTP", () => {
  const empty = checkQuotaFeedUrl(" ");
  assert.equal(empty.ok, true);
  if (empty.ok) assert.equal(empty.empty, true);

  const localGateway = checkQuotaFeedUrl("http://127.0.0.1:3425/v1/quotas?view=all");
  assert.equal(localGateway.ok, true);

  const tailnetFeed = checkQuotaFeedUrl("http://100.83.33.80:8790/api/quotas");
  assert.equal(tailnetFeed.ok, true);

  const httpsFeed = checkQuotaFeedUrl("https://quota.example.com/feed.json");
  assert.equal(httpsFeed.ok, true);

  assert.equal(checkQuotaFeedUrl("http://public.example.com/quotas").ok, false);
  assert.equal(checkQuotaFeedUrl("https://user:pass@quota.example.com/feed").ok, false);
});
