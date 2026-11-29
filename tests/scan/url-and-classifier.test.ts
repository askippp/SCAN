import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyInput, extractUrls } from "../../src/lib/scan/input-classifier.ts";
import { analyzeUrlHeuristics, parseUserUrl } from "../../src/lib/scan/url-analyzer.ts";
import { ScanError } from "../../src/lib/scan/errors.ts";

const categoriesFor = (url: string): string[] => analyzeUrlHeuristics(parseUserUrl(url)).map((item) => item.category);

describe("classifyInput", () => {
  it("detects URLs", () => {
    for (const value of ["https://example.com/a?b=1", "example.com", "bca-klik.xyz/login", "http://192.168.1.10/login", "  https://a.id  "]) {
      assert.equal(classifyInput(value).type, "url", value);
    }
  });

  it("detects text", () => {
    for (const value of ["halo apa kabar", "Klik https://example.com sekarang", "OTP", "hello"]) {
      assert.equal(classifyInput(value).type, "text", value);
    }
  });

  it("sends non-http schemes to the URL path so they can be rejected", () => {
    assert.equal(classifyInput("javascript:alert(1)").type, "url");
  });
});

describe("extractUrls", () => {
  it("finds links with and without a scheme and drops trailing punctuation", () => {
    const urls = extractUrls("Buka https://bca-klik.xyz/login. atau bit.ly/abc123, dan www.example.com!");
    assert.deepEqual(urls, ["https://bca-klik.xyz/login", "bit.ly/abc123", "www.example.com"]);
  });

  it("ignores plain text and abbreviations", () => {
    assert.deepEqual(extractUrls("e.g. kirim sekarang, i.e. segera"), []);
  });
});

describe("parseUserUrl", () => {
  it("rejects dangerous or invalid inputs", () => {
    for (const value of ["javascript:alert(1)", "data:text/html,hi", "http://", "https://localhost", "https://exa mple.com"]) {
      assert.throws(() => parseUserUrl(value), (error) => error instanceof ScanError && error.code === "INVALID_URL", value);
    }
  });

  it("accepts a scheme-less domain and a host with a port", () => {
    assert.equal(parseUserUrl("bca.co.id").registrableDomain, "bca.co.id");
    assert.equal(parseUserUrl("example.com:8080/x").hostname, "example.com");
  });

  it("handles second-level suffixes", () => {
    const parsed = parseUserUrl("https://a.b.c.example.co.id/x");
    assert.equal(parsed.registrableDomain, "example.co.id");
    assert.equal(parsed.subdomainCount, 3);
  });
});

describe("analyzeUrlHeuristics", () => {
  it("does not flag official brand domains", () => {
    for (const url of ["https://www.klikbca.com", "https://www.bca.co.id/id/individu", "https://paypal.com"]) {
      assert.deepEqual(categoriesFor(url), [], url);
    }
  });

  it("flags a look-alike banking URL", () => {
    const categories = categoriesFor("http://bca-klik-verifikasi.xyz/login");
    for (const expected of ["lookalike_domain", "suspicious_tld", "insecure_protocol", "sensitive_keywords_in_url"]) {
      assert.ok(categories.includes(expected), expected);
    }
  });

  it("flags typosquatting", () => {
    assert.ok(categoriesFor("https://paypa1.com/signin").includes("lookalike_domain"));
    assert.ok(categoriesFor("https://tokopedla.com").includes("lookalike_domain"));
  });

  it("flags IP hosts, punycode, embedded credentials, shorteners and subdomain chains", () => {
    assert.ok(categoriesFor("http://203.0.113.9/pay").includes("ip_address_host"));
    assert.ok(categoriesFor("https://xn--pypal-4ve.com").includes("punycode_domain"));
    assert.ok(categoriesFor("https://www.bca.co.id@evil.example.com/").includes("credentials_in_url"));
    assert.ok(categoriesFor("https://bit.ly/3abcde").includes("url_shortener"));
    assert.ok(categoriesFor("https://secure.login.account.verify.example.com").includes("excessive_subdomains"));
  });
});

describe("URL hardening: encoding, redirects, ports, control characters", () => {
  const cats = (url: string): string[] => categoriesFor(url);

  it("rejects control characters and whitespace that a URL parser would silently strip", () => {
    for (const value of ["https://exa\tmple.com", "https://example.com/\npath", "https://example.com/a b", "https://example\u0000.com"]) {
      assert.throws(() => parseUserUrl(value), (error) => error instanceof ScanError && error.code === "INVALID_URL", JSON.stringify(value));
    }
  });

  it("flags unusual URL encoding", () => {
    assert.ok(cats("https://example.com/%68%74%74%70%73/login").includes("unusual_encoding"));
    assert.ok(cats("https://example.com/a%252e%252e/b").includes("unusual_encoding"));
    assert.ok(cats("https://example.com/a%2fb%5cc").includes("unusual_encoding"));
    assert.ok(cats("https://ex%61mple.com/").includes("unusual_encoding"));
    assert.ok(cats("http://example.com\\@evil.example.net/").includes("unusual_encoding"));
  });

  it("does not flag ordinary encoding such as spaces or non-ASCII", () => {
    assert.ok(!cats("https://example.com/cari?q=halo%20dunia&lang=id").includes("unusual_encoding"));
    assert.ok(!cats("https://example.com/%E2%9C%93").includes("unusual_encoding"));
  });

  it("flags a redirect parameter that leaves the site, but not one that stays on it", () => {
    assert.ok(cats("https://track.example.com/go?url=https%3A%2F%2Fevil.example.net%2Flogin").includes("redirect_parameter"));
    assert.ok(cats("https://example.com/out?redirect=//evil.example.net").includes("redirect_parameter"));
    assert.ok(!cats("https://example.com/login?next=https://www.example.com/home").includes("redirect_parameter"));
    assert.ok(!cats("https://example.com/search?q=https://evil.example.net").includes("redirect_parameter"));
  });

  it("flags unusual ports but not default ones", () => {
    assert.ok(cats("http://example.com:8080/pay").includes("nonstandard_port"));
    assert.ok(!cats("https://example.com:443/pay").includes("nonstandard_port"));
  });

  it("treats a legitimate URL as having no indicators", () => {
    assert.deepEqual(cats("https://www.bankmandiri.co.id/"), []);
    assert.deepEqual(cats("https://id.wikipedia.org/wiki/Penipuan"), []);
  });
});
