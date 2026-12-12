"""Browser regression for the DIVE V3 valuation page.

Runs the page from a local server at phone and desktop widths. Every request
that leaves the local server is intercepted: registry (RDAP) and DNS answers
are mocked and any other request is aborted, so the test sends nothing to any
external service. The page itself loads no third-party code; its Content Security
Policy is checked here in a real browser.
"""
import functools
import http.server
import json
import re
import os
import threading
import unittest
from pathlib import Path

try:
    from playwright.sync_api import sync_playwright, expect
except ImportError:
    sync_playwright = None

# The CI browser gate sets VALUATION_BROWSER_REQUIRED=1: there a missing Playwright is a failure,
# never a silent skip.
if sync_playwright is None and os.environ.get("VALUATION_BROWSER_REQUIRED") == "1":
    raise RuntimeError("VALUATION_BROWSER_REQUIRED=1 but Playwright is not installed")

ROOT = Path(__file__).resolve().parents[1]
PROBES = ["voice.com", "healthpilot.com", "münchen.de", "foo.github.io", "2048.io", "аррӏе.com"]
# Probes that the provisional model does not price: foo.github.io is analysed as github.io (a
# recognised commercial identity) and аррӏе.com is a Cyrillic look-alike of a Latin name.
UNPRICED = {"foo.github.io", "аррӏе.com"}


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def rdap_body(name):
    return json.dumps({
        "objectClassName": "domain", "ldhName": name.upper(), "status": ["client transfer prohibited"],
        "events": [{"eventAction": "registration", "eventDate": "2003-04-01T00:00:00Z"},
                   {"eventAction": "expiration", "eventDate": "2027-04-01T00:00:00Z"}],
        "entities": [{"roles": ["registrar"], "vcardArray": ["vcard", [["fn", {}, "text", "Mock Registrar <img src=x onerror=alert(1)>"]]]}],
        "nameservers": [{"ldhName": "ns1.example.net"}],
    })


@unittest.skipUnless(sync_playwright is not None, "Playwright is required for the dedicated browser gate")
class ValuationV3BrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.origin = f"http://127.0.0.1:{cls.server.server_port}"
        cls.pw = sync_playwright().start()
        exe = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE")
        cls.browser = cls.pw.chromium.launch(headless=True, **({"executable_path": exe} if exe else {}))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()

    def new_page(self, width):
        context = self.browser.new_context(viewport={"width": width, "height": 844})
        page = context.new_page()
        external = []
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))

        def route(r):
            url = r.request.url
            if url.startswith(self.origin):
                return r.continue_()
            if "cloudflare-dns.com" in url:
                external.append("doh")
                return r.fulfill(status=200, content_type="application/dns-json", headers={"access-control-allow-origin": "*"},
                                 body=json.dumps({"Status": 0, "Answer": [{"type": 1, "data": "192.0.2.1"}]}))
            if "/domain/" in url and "rdap" in url:
                external.append("rdap")
                name = url.split("/domain/")[1].split("?")[0]
                if name.endswith(".net"):
                    return r.fulfill(status=404, headers={"access-control-allow-origin": "*"}, body="")
                return r.fulfill(status=200, content_type="application/rdap+json", headers={"access-control-allow-origin": "*"}, body=rdap_body(name))
            return r.abort()

        page.route("**/*", route)
        return context, page, external, errors

    def enable_reference_package(self, page):
        """Test double of the server response for the comparable package.

        The public build withholds the package (evidence_package_published is false) and the
        repository holds no sales records. These rendering tests turn the flag on and answer the
        package request with an in-memory TEST DOUBLE: invented prices and sources, never written
        to disk or published. It has to pass the production loader, which rejects packages
        flagged synthetic, so the flag is left unset here and the package id says what it is."""
        cfg = json.loads((ROOT / "data" / "dive" / "config.json").read_text(encoding="utf-8"))
        cfg["evidence_package_published"] = True

        def record(i, domain):
            return {"tx_id": f"TST-TX-{990000 + i:06d}", "domain": domain, "sale_price": 10000 * (i + 1), "currency": "USD",
                    "price_precision": "exact", "sale_date": f"{2010 + i}-01", "marketplace": "broker", "venue_class": "broker",
                    "market_side": "retail", "source_reference": {"title": "browser test double (invented)", "url": "https://example.invalid/test-double"},
                    "transaction_scope": "domain_only", "evidence_status": "VERIFIED", "license_basis": "public_record",
                    "calibration_eligible": False, "display_eligible": True, "resale_of": None, "correction_of": None}

        double = {"schema": "approved-comps.v1", "package_id": "browser-test-double", "export_version": "test",
                  "purpose": "reference_context_only", "synthetic": False,
                  "description": "TEST DOUBLE served only by the browser test route: invented values, not market evidence.",
                  "currency_base": "USD", "fx": {"method": "annual average", "source": None, "rates": {}},
                  "records": [record(i, d) for i, d in enumerate(["lantern.com", "resorts.com", "cider.com"])]}
        page.route(re.compile(r"/data/dive/config\.json(\?|$)"), lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(cfg)))
        page.route(re.compile(r"/data/dive/evidence/approved-comps\.v1\.json(\?|$)"), lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(double)))

    def analyse(self, page, name):
        page.locator("#domainInput").fill(name)
        page.locator("#valBtn").click()
        # Locator waits run in Playwright's isolated world; string predicates would be refused
        # by the page's Content Security Policy, which forbids evaluating strings as code.
        expect(page.locator("#valBtn")).to_be_enabled(timeout=60000)

    def test_public_build_requests_no_comparable_package(self):
        context, page, _external, _errors = self.new_page(1280)
        requested = []
        page.on("request", lambda r: requested.append(r.url))
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, "voice.com")
        self.assertFalse([u for u in requested if "approved-comps" in u or "valuation_comps" in u])
        expect(page.locator("#dv-comparables")).to_contain_text("No approved transaction evidence is available")
        context.close()

    def test_analysis_renders_provisional_price_and_no_lookups(self):
        for width in (390, 1280):
            with self.subTest(width=width):
                context, page, external, errors = self.new_page(width)
                page.goto(self.origin + "/valuation.html", wait_until="load")
                for name in PROBES:
                    self.analyse(page, name)
                    expect(page.locator("#resultCard")).to_have_class("card result-card show")
                    self.assertEqual(page.locator("#errorMsg").text_content().strip(), "", name)
                    expect(page.locator("#dv-valuation")).to_contain_text("Experimental intelligence engine")
                    # The validated wholesale and retail dimensions stay separate and unpriced.
                    expect(page.locator("#dv-valuation")).to_contain_text("No validated estimate")
                    if name in UNPRICED:
                        expect(page.locator("#dv-valuation .dv-dim-provisional")).to_contain_text("Not priced")
                        self.assertEqual(page.locator(".dv-ov-value", has_text="if it sells").count(), 0, name)
                    else:
                        expect(page.locator(".dv-ov-value").first).to_contain_text("if it sells")
                        expect(page.locator("#dv-valuation .dv-dim-provisional")).to_contain_text("Provisional indicative sale price under stated assumptions")
                        expect(page.locator("#dv-valuation .dv-dim-provisional")).to_contain_text("not a confidence interval")
                        self.assertEqual(page.get_by_text("Not available yet").count(), 0, "no legacy no-price line beside a provisional price")
                    overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
                    self.assertLessEqual(overflow, 0, f"horizontal overflow at {width}px for {name}")
                self.assertEqual(external, [], "no external lookup may run before the visitor asks")
                self.assertTrue(page.url.endswith("/valuation.html"), "analysed names must stay out of the page address")
                self.analyse(page, "bad..name")
                expect(page.locator("#errorMsg")).to_contain_text("empty label")
                self.assertEqual(errors, [])
                context.close()

    def test_weak_string_shows_under_100(self):
        context, page, _external, errors = self.new_page(390)
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, "qzvxkt.com")
        expect(page.locator(".dv-ov-value").first).to_have_text("< $100 if it sells")
        self.assertEqual(page.locator(".dv-ov-value", has_text="About $").count(), 0)
        self.assertEqual(errors, [])
        context.close()

    def test_provisional_switch_off_shows_no_figure(self):
        context, page, _external, errors = self.new_page(1280)
        cal = json.loads((ROOT / "data" / "dive" / "calibration.json").read_text(encoding="utf-8"))
        cal["provisional_model"]["release"]["provisional_release_authorized"] = False
        page.route(re.compile(r"/data/dive/calibration\.json(\?|$)"), lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(cal)))
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, "voice.com")
        expect(page.locator(".dv-ov-value").first).to_contain_text("No price figure is stated")
        self.assertEqual(page.locator(".dv-ov-value", has_text="if it sells").count(), 0)
        self.assertEqual(page.locator("#dv-valuation .dv-dim-provisional").count(), 0)
        self.assertEqual(errors, [])
        context.close()

    def enable_synthetic_benchmark(self, page):
        # The real snapshot is private; the page reads a synthetic fixture with the switch forced on.
        fixture = ROOT / "tests" / "fixtures" / "dive" / "benchmark"
        config = json.loads((ROOT / "data" / "dive" / "config.json").read_text(encoding="utf-8"))
        config["benchmarks_published"] = True
        page.route(re.compile(r"/data/dive/config\.json(\?|$)"), lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(config)))
        def serve(route):
            rel = re.search(r"/data/dive/benchmarks/([a-z0-9./-]+\.json)", route.request.url).group(1)
            path = fixture / rel
            route.fulfill(status=200, content_type="application/json", body=path.read_text(encoding="utf-8")) if path.exists() else route.fulfill(status=404, body="")
        page.route(re.compile(r"/data/dive/benchmarks/"), serve)

    def test_benchmark_is_off_by_default(self):
        context, page, _external, errors = self.new_page(1280)
        requested = []
        page.on("request", lambda r: requested.append(r.url))
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, "cloudhosting.com")
        self.assertEqual(page.locator("#dv-benchmark").count(), 0)
        self.assertFalse([u for u in requested if "/data/dive/benchmarks/" in u])
        self.assertEqual(errors, [])
        context.close()

    def test_benchmark_is_attributed_and_separate_from_the_valuation(self):
        context, page, external, errors = self.new_page(1280)
        self.enable_synthetic_benchmark(page)
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, "cloudhosting.com")
        bench = page.locator("#dv-benchmark")
        expect(bench).to_contain_text("not an estimate")
        expect(bench).to_contain_text("Synthetic test data")
        expect(bench).to_contain_text("as the first word of a longer name")
        expect(bench).to_contain_text("fewer than 10 reported sales")
        self.assertEqual(bench.locator('a[href="https://example.org/"]').count(), 1)
        expect(page.locator("#dv-valuation")).to_contain_text("No validated estimate")
        # The benchmark never feeds the provisional figure: the panel cites only its own reference.
        prov = page.locator("#dv-valuation .dv-dim-provisional")
        expect(prov).to_contain_text("URLV Domain Aggregate")
        self.assertEqual(prov.locator('a[href="https://example.org/"]').count(), 0)
        self.assertEqual(external, [], "the benchmark is served from this site")
        self.assertEqual(errors, [])
        context.close()

    def test_direct_comparable_is_explained(self):
        context, page, _external, _errors = self.new_page(1280)
        self.enable_reference_package(page)
        page.goto(self.origin + "/valuation.html", wait_until="load")
        # A sale of another domain with the same word on the same extension is a direct comparable.
        self.analyse(page, "lanterns.com")
        comp = page.locator("#dv-comparables .dv-comp").first
        expect(comp).to_contain_text("lantern.com")
        expect(comp).to_contain_text("Class A")
        expect(comp).to_contain_text("Why selected")
        expect(comp).to_contain_text("not cleared for financial calibration")
        context.close()

    def test_own_sales_history_is_separate_from_comparables(self):
        context, page, _external, _errors = self.new_page(1280)
        self.enable_reference_package(page)
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, "lantern.com")
        section = page.locator("#dv-comparables")
        expect(section).to_contain_text("Documented sales of this domain")
        own = section.locator(".dv-comp").first
        expect(own).to_contain_text("Sale of this domain")
        expect(own).not_to_contain_text("Class A")
        expect(own).not_to_contain_text("Why selected")
        context.close()

    def test_opt_in_lookups_are_escaped_and_never_claim_availability(self):
        context, page, external, errors = self.new_page(1280)
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, "healthpilot.com")
        expect(page.locator(".dv-lookup")).to_contain_text("Nothing is sent until you press the button")
        page.locator("#dvLookupBtn").click()
        expect(page.locator(".dv-lookup")).to_have_count(0, timeout=60000)
        self.assertIn("rdap", external)
        expect(page.locator("#dvRegBody")).to_contain_text("2003-04-01")
        # The default overview shows the registration start, expiry and registrar, escaped, and no raw objects.
        overview = page.locator("#dvOverview")
        expect(overview).to_contain_text("Current registration since")
        expect(overview).to_contain_text("2027-04-01")
        expect(overview).to_contain_text("Mock Registrar")
        expect(overview).not_to_contain_text("Current registration age")
        self.assertEqual(overview.locator("img").count(), 0, "registry text must be escaped in the overview")
        self.assertNotIn("[object Object]", page.locator("#resultCard").text_content())
        self.assertEqual(page.locator("#dvRegBody img").count(), 0, "registry text must be escaped")
        cross = page.locator("#dvCrossBody")
        expect(cross).to_contain_text("never means available")
        states = [t.strip().lower() for t in cross.locator(".dv-level").all_text_contents()]
        self.assertTrue(states)
        self.assertFalse([t for t in states if "available" in t], "no lookup state may be reported as available")
        expect(cross).to_contain_text("does not prove the name is available")
        self.assertEqual(errors, [])
        context.close()

    def test_mobile_default_view_is_concise(self):
        context, page, _external, errors = self.new_page(390)
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, "goddessdo.com")
        overview = page.locator("#dvOverview")
        for heading in ("Value", "What the name is", "Registration", "Historical examples", "Opportunities"):
            expect(overview).to_contain_text(heading)
        expect(overview).to_contain_text("engage in")
        expect(overview).not_to_contain_text("uproarious party")
        # Methodology and detail stay available but closed by default.
        self.assertFalse(page.locator("#dvAdvanced").evaluate("e => e.open"))
        expect(page.locator("#dvAdvanced")).to_contain_text("Six separate dimensions of value")
        self.assertFalse(page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "no horizontal overflow on mobile")
        self.assertEqual(errors, [])
        context.close()

    # Same-origin requests the page may make, as an exact reviewed list: every fixed file the page
    # loads, each with its exact permitted query ("" = no query, "v" = exactly ?v=<engine version>).
    # Dictionary shards are the two-letter files listed in the published index that also ship with
    # the page. A request is permitted only if its path and query match exactly; incidental letters
    # inside a fixed path are not input. No request may carry a complete analysed domain in its
    # address or body. Dictionary prefix exposure (including a shard name equal to a two-letter
    # label) is disclosed in docs/dive/SECURITY.md and the FAQ; sampled tests do not prove privacy
    # for every input.
    DIVE_VERSION = re.search(r"DIVE_VERSION = '([0-9.]+)'", (ROOT / "js/dive/data.js").read_text(encoding="utf-8")).group(1)
    FIXED_PATHS = {
        "/valuation.html": "", "/favicon.svg": "", "/assets/brand/sohadot-mark-header.png": "",
        **{f"/js/dive/{m}.js": "" for m in (
            "benchmark", "calibration", "commercial", "comparables", "confidence", "crosstld", "data",
            "development", "engine", "evidence", "identity", "indicative", "lexical", "liquidity",
            "market", "portfolio", "provisional", "registration", "risk", "semantic", "valuation")},
        "/js/dive/ui.js": "v",
        **{f"/data/dive/{f}.json": "v" for f in (
            "brands", "calibration", "config", "lexicon", "psl", "tld_profiles", "wordnet/index")},
        **{f"/data/{f}.json": "v" for f in ("english_words", "extended_words", "multilingual_words", "names")},
    }
    SHARDS = frozenset(json.loads((ROOT / "data/dive/wordnet/index.json").read_text(encoding="utf-8"))["shards"]) & frozenset(
        p.stem for p in (ROOT / "data/dive/wordnet").glob("*.json") if re.fullmatch(r"[a-z]{2}", p.stem))

    @classmethod
    def classify_same_origin(cls, path):
        """Return 'fixed', 'shard:<xx>' or None (not permitted) for a same-origin request path."""
        if "#" in path:
            return None
        base, _, query = path.partition("?")
        expected = cls.FIXED_PATHS.get(base)
        version = f"v={cls.DIVE_VERSION}"
        if expected is not None:
            return "fixed" if query == ("" if expected == "" else version) and (expected != "" or "?" not in path) else None
        shard = re.fullmatch(r"/data/dive/wordnet/([a-z]{2})\.json", base)
        if shard and shard.group(1) in cls.SHARDS and query == version:
            return f"shard:{shard.group(1)}"
        return None

    def assert_same_origin_requests(self, label, local, names):
        """Named assertions over every same-origin request recorded in one fresh context."""
        shards = []
        for method, path, body in local:
            self.assertEqual(method, "GET", f"{label}: same-origin request is a GET: {path}")
            self.assertIsNone(body, f"{label}: same-origin request has no body: {path}")
            kind = ValuationV3BrowserTest.classify_same_origin(path)
            self.assertIsNotNone(kind, f"{label}: path and query are on the exact reviewed list: {path}")
            if kind.startswith("shard:"):
                shards.append(kind[6:])
            for n in names:
                self.assertNotIn(n.lower(), path.lower(), f"{label}: no complete domain in a request address: {path}")
                self.assertNotIn(n.lower(), (body or "").lower(), f"{label}: no complete domain in a request body: {path}")
        print(f"isolation[{label}]: same_origin={len(local)} shards={len(shards)} distinct_shards={len(set(shards))}")
        return shards

    def run_portfolio_and_exports(self, page, names):
        page.locator("#dvPortfolioText").fill("\n".join(names))
        page.locator("#dvPortfolioBtn").click()
        expect(page.locator("#dvCsv")).to_be_visible(timeout=60000)
        for button in ("#dvCsv", "#dvJson"):
            with page.expect_download() as dl:
                page.locator(button).click()
            self.assertTrue(Path(dl.value.path()).read_text(encoding="utf-8"), f"{button} export is not empty")

    def check_named_case(self, width, single, portfolio):
        """A fresh context (cold cache): analyse one name, run a portfolio and both exports. Nothing
        leaves the page's origin before an explicit lookup; same-origin requests pass the named checks."""
        context, page, external, errors = self.new_page(width)
        offsite, local = [], []
        page.on("request", lambda r: local.append((r.method, r.url[len(self.origin):], r.post_data)) if r.url.startswith(self.origin)
                else (None if r.url.startswith(("data:", "blob:")) else offsite.append(r.url)))
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, single)
        self.run_portfolio_and_exports(page, portfolio)
        self.assertEqual(offsite, [], "no request leaves the page's origin before an explicit lookup")
        self.assertEqual(external, [], "no external request was intercepted")
        label = f"{single}@{width}"
        shards = self.assert_same_origin_requests(label, local, [single, *portfolio])
        self.assertTrue(shards, f"{label}: dictionary shards were loaded from the site itself")
        self.assertEqual(errors, [], f"{label}: no page errors")
        context.close()
        return shards

    def check_isolation(self, width):
        """No third-party code; no request off the page's origin before an explicit lookup while
        typing, analysing, using the menu, running a portfolio and exporting it; same-origin requests
        are GETs of approved static files that carry no complete domain; the Content Security
        Policy is enforced and the page's own code causes no violation."""
        context, page, external, errors = self.new_page(width)
        offsite, local = [], []

        def on_request(r):
            if r.url.startswith(self.origin):
                local.append((r.method, r.url[len(self.origin):], r.post_data))
            elif not r.url.startswith(("data:", "blob:")):
                offsite.append(r.url)
        page.on("request", on_request)
        page.add_init_script("window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push([e.violatedDirective, e.blockedURI]));")
        page.goto(self.origin + "/valuation.html", wait_until="load")
        html = page.content().lower()
        for marker in ("googletagmanager", "gtag(", "adsbygoogle", "googlesyndication", "fonts.googleapis", "fonts.gstatic"):
            self.assertNotIn(marker, html, marker)
        policy = page.locator('meta[http-equiv="Content-Security-Policy"]').get_attribute("content")
        self.assertIn("default-src 'none'", policy)
        self.assertNotIn("'unsafe-inline'", policy.split("script-src")[1].split(";")[0], "no inline script allowance")
        # The navigation menu works under the policy (its inline script is allowed by hash).
        if width < 961:
            page.locator("label.sdn-toggle").click()
        page.locator("summary.sdn-summary", has_text="Intelligence").click()
        expect(page.locator("a.sdn-entry[href='/keywords.html']")).to_be_visible()
        page.keyboard.press("Escape")
        names = ["lanternhub.com", "quietmarket.com", "voice.com"]
        self.analyse(page, names[0])
        self.run_portfolio_and_exports(page, names[1:])
        self.assertEqual(offsite, [], "no request leaves the page's origin before an explicit lookup")
        self.assertEqual(external, [])
        self.assertTrue(local)
        self.assert_same_origin_requests(f"menu+portfolio@{width}", local, names)
        self.assertEqual(page.evaluate("window.__csp"), [], "the page's own code causes no policy violation")
        # The policy is enforced: a connection to a host outside the reviewed lookup services is
        # refused by the browser before it is sent.
        blocked = page.evaluate("fetch('https://example.org/collect?x=1').then(() => 'sent', () => 'blocked')")
        self.assertEqual(blocked, "blocked")
        self.assertEqual(offsite, [], "the refused connection never reached the network")
        self.assertTrue(self.wait_violation(page, lambda v: v[0].startswith("connect-src")))
        self.assertEqual(errors, [])
        context.close()

    @staticmethod
    def wait_violation(page, pred, timeout_ms=5000):
        # securitypolicyviolation events are dispatched asynchronously.
        for _ in range(timeout_ms // 100):
            if any(pred(v) for v in page.evaluate("window.__csp")):
                return True
            page.wait_for_timeout(100)
        return False

    def test_page_isolation_desktop(self):
        self.check_isolation(1280)

    def test_page_isolation_mobile(self):
        self.check_isolation(390)

    # Cold-cache cases on each width: a two-letter name whose label is also a shard name, and a
    # compound name, each followed by a portfolio and both exports.
    SHORT = ("go.io", ["go.io", "qz.com"])
    COMPOUND = ("solarroofing.com", ["solarroofing.com", "petinsurance.net"])

    def test_page_isolation_short_name_desktop(self):
        shards = self.check_named_case(1280, *self.SHORT)
        self.assertIn("go", shards, "the documented shard of a two-letter name is permitted, not rejected")

    def test_page_isolation_short_name_mobile(self):
        shards = self.check_named_case(390, *self.SHORT)
        self.assertIn("go", shards, "the documented shard of a two-letter name is permitted, not rejected")

    def test_page_isolation_compound_name_desktop(self):
        self.check_named_case(1280, *self.COMPOUND)

    def test_page_isolation_compound_name_mobile(self):
        self.check_named_case(390, *self.COMPOUND)

    def test_registry_redirect_to_another_host_is_refused_and_reported(self):
        """A registry answer that redirects to a host outside the policy is refused by the browser;
        the page reports an undetermined state and infers nothing. The archive answer is mocked."""
        context, page, external, errors = self.new_page(1280)
        page.add_init_script("window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push([e.violatedDirective, e.blockedURI]));")
        followed = []
        page.route(re.compile(r"https://redirect-target\.invalid/.*"), lambda r: (followed.append(r.request.url), r.abort()))
        page.route(re.compile(r"https://[^/]*rdap[^/]*/.*domain/.*"), lambda r: r.fulfill(status=302, headers={"location": "https://redirect-target.invalid/domain/x", "access-control-allow-origin": "*"}, body=""))
        page.route(re.compile(r"https://archive\.org/wayback/available.*"), lambda r: r.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"},
                   body=json.dumps({"archived_snapshots": {"closest": {"available": True, "timestamp": "20050101000000", "url": "http://web.archive.org/web/2005/example"}}})))
        page.goto(self.origin + "/valuation.html", wait_until="load")
        self.analyse(page, "healthpilot.com")
        page.locator("#dvLookupBtn").click()
        expect(page.locator(".dv-lookup")).to_have_count(0, timeout=60000)
        self.assertEqual(followed, [], "the redirect target is never contacted")
        # Browsers report a blocked redirect under the original URL, so only the directive is checked.
        self.assertTrue(self.wait_violation(page, lambda v: v[0].startswith("connect-src")))
        reg = page.locator("#dvRegBody").text_content().lower()
        self.assertNotIn("2003-04-01", reg)
        self.assertNotIn("[object object]", reg)
        self.assertIn("lookup failed", reg)
        self.assertEqual(errors, [])
        context.close()

    def test_portfolio_runs_locally_and_exports(self):
        context, page, external, errors = self.new_page(390)
        page.goto(self.origin + "/valuation.html", wait_until="load")
        page.locator("#dvPortfolioText").fill("voice.com\nhealthpilot.com\nbad..name\nvoice.com")
        page.locator("#dvPortfolioBtn").click()
        expect(page.locator("#dvCsv")).to_be_visible(timeout=60000)
        out = page.locator("#dvPortfolioOut")
        expect(out).to_contain_text("2 names analysed")
        expect(out).to_contain_text("1 could not be analysed")
        with page.expect_download() as dl:
            page.locator("#dvCsv").click()
        csv = Path(dl.value.path()).read_text(encoding="utf-8")
        self.assertTrue(csv.startswith("domain,ascii,extension"))
        self.assertNotIn("$", csv, "the portfolio export carries no prices")
        self.assertEqual(external, [], "portfolio analysis must not contact any external service")
        self.assertEqual(errors, [])
        context.close()


class SameOriginAllowlistTest(unittest.TestCase):
    """The request checker used by the browser gate, exercised with controlled fixtures (no browser).
    Positive cases must pass; every negative must be rejected."""
    Gate = ValuationV3BrowserTest
    V = ValuationV3BrowserTest.DIVE_VERSION

    def check(self, requests, names):
        return self.Gate.assert_same_origin_requests(self, "fixture", requests, names)

    def rejects(self, requests, names):
        with self.assertRaises(AssertionError):
            self.check(requests, names)

    def test_incidental_letters_in_fixed_paths_are_not_input(self):
        # "at" occurs inside /data/... and "or" inside /wordnet/...: fixed text, not transmitted input.
        self.check([("GET", f"/data/dive/config.json?v={self.V}", None)], ["at.io"])
        self.check([("GET", f"/data/dive/wordnet/so.json?v={self.V}", None)], ["or.io"])

    def test_documented_shard_equal_to_two_letter_label_is_permitted(self):
        self.assertEqual(self.check([("GET", f"/data/dive/wordnet/go.json?v={self.V}", None)], ["go.io"]), ["go"])

    def test_unapproved_or_malformed_requests_are_rejected(self):
        v = self.V
        for path in (f"/data/dive/never_approved.json?v={v}",       # not on the reviewed list
                     f"/data/go.json?v={v}",                         # label-shaped file outside the shard set
                     f"/data/dive/wordnet/qz.json?v={v}",            # shard not in the published index
                     f"/data/dive/config.json?v={v}&d=go.io",        # extra query carrying a domain
                     f"/data/dive/config.json?v={v}&x=1",            # arbitrary extra query
                     "/data/dive/config.json?v=9.9.9",               # wrong version
                     "/data/dive/config.json",                       # missing version
                     "/js/dive/data.js?v=1",                         # query on a query-less file
                     f"/data/dive/wordnet/go.json?v={v}#go.io"):     # fragment
            with self.subTest(path=path):
                self.rejects([("GET", path, None)], ["go.io"])
        self.rejects([("POST", f"/data/dive/config.json?v={v}", "x")], ["go.io"])
        self.rejects([("GET", f"/data/dive/config.json?v={v}", "domain=go.io")], ["go.io"])


if __name__ == "__main__":
    unittest.main()
