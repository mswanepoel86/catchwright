package org.jsoup.helper;

import org.jsoup.Connection;
import org.jsoup.Jsoup;
import org.jsoup.integration.TestServer;
import org.jsoup.integration.routes.RedirectRoute;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.MalformedURLException;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;

import static org.jsoup.integration.TestServer.origin;
import static org.junit.jupiter.api.Assertions.*;

/**
 Integration tests (through the local test server) that explicit credentials - the Authorization header, Cookie /
 Cookie2 headers, and request keyval cookies - are not forwarded when a redirect crosses origins, but are kept when
 the redirect stays on the same origin (scheme, host, effective port). Plus direct checks of the origin comparison.
 */
public class ZzCwRedirectOriginCredentialsTest {
    private static final String Auth = "Bearer s3cret-token";

    @BeforeAll
    static void startServer() {
        TestServer.start();
    }

    /** The echo route on the same server, addressed by 127.0.0.1 instead of localhost: same scheme and port, other host. */
    private static String otherHostEchoUrl() throws MalformedURLException {
        URL echo = new URL(origin().echo.url());
        assertEquals("localhost", echo.getHost());
        return "http://127.0.0.1:" + echo.getPort() + echo.getPath();
    }

    /** All echoed values for a row whose header cell exactly matches the key (case-insensitive). */
    private static List<String> echoed(Document doc, String key) {
        List<String> vals = new ArrayList<>();
        for (Element th : doc.select("th")) {
            if (th.text().equalsIgnoreCase(key)) {
                Element td = th.nextElementSibling();
                vals.add(td != null ? td.text() : "");
            }
        }
        return vals;
    }

    private static Connection withCredentials(Connection con) {
        return con
            .header("Authorization", Auth)
            .header("Cookie2", "$Version=\"1\"")
            .header("X-Not-Sensitive", "kept")
            .cookie("LetMeIn", "True")
            .cookie("DoesItWork", "Yes");
    }

    private static void assertNoCredentialsSent(Document doc) {
        assertEquals(0, echoed(doc, "Authorization").size(), "Authorization header must not cross origins");
        assertEquals(0, echoed(doc, "Cookie").size(), "Cookie header must not cross origins");
        assertEquals(0, echoed(doc, "Cookie2").size(), "Cookie2 header must not cross origins");
        assertEquals(0, echoed(doc, "Cookie: LetMeIn").size());
        assertEquals(0, echoed(doc, "Cookie: DoesItWork").size());
        // unrelated headers still follow the redirect
        assertEquals(listOf("kept"), echoed(doc, "X-Not-Sensitive"));
    }

    private static void assertNoCredentialsOnRequest(Connection con) {
        Connection.Request req = con.request();
        assertNull(req.header("Authorization"));
        assertNull(req.header("Cookie2"));
        assertTrue(req.cookies().isEmpty(), "request keyval cookies should be cleared on cross-origin redirect");
    }

    private static List<String> listOf(String... vals) {
        List<String> list = new ArrayList<>();
        for (String v : vals) list.add(v);
        return list;
    }

    @Test
    void crossHostRedirectDropsAuthorizationAndRequestCookies() throws IOException {
        String target = otherHostEchoUrl();
        Connection con = withCredentials(Jsoup.connect(origin().redirect.url())
            .data(RedirectRoute.LocationParam, target));

        Connection.Response res = con.execute();
        assertEquals(200, res.statusCode());
        assertEquals("127.0.0.1", res.url().getHost());
        Document doc = res.parse();
        assertEquals("GET", echoed(doc, "Method").get(0));
        assertEquals("/Echo", echoed(doc, "Request URI").get(0));

        assertNoCredentialsSent(doc);
        assertNoCredentialsOnRequest(con);
    }

    @Test
    void crossHostRedirectDropsExplicitCookieHeader() throws IOException {
        Connection con = Jsoup.connect(origin().redirect.url())
            .data(RedirectRoute.LocationParam, otherHostEchoUrl())
            .header("Cookie", "sid=abc123");

        Document doc = con.get();
        assertEquals("127.0.0.1", new URL(doc.location()).getHost());
        assertEquals(0, echoed(doc, "Cookie").size());
        assertEquals(0, echoed(doc, "Cookie: sid").size());
        assertNull(con.request().header("Cookie"));
    }

    @Test
    void sameOriginRedirectKeepsExplicitCookieHeader() throws IOException {
        Connection con = Jsoup.connect(origin().redirect.url())
            .data(RedirectRoute.LocationParam, origin().echo.url())
            .header("Cookie", "sid=abc123");

        Document doc = con.get();
        assertEquals(listOf("abc123"), echoed(doc, "Cookie: sid"));
    }

    @Test
    void schemeChangeHttpToHttpsDropsCredentials() throws IOException {
        // same host (localhost), but the scheme (and port) changes
        Connection con = withCredentials(Jsoup.connect(origin().redirect.url())
            .data(RedirectRoute.LocationParam, origin().echo.tlsUrl()));

        Connection.Response res = con.execute();
        assertEquals("https", res.url().getProtocol());
        assertEquals("localhost", res.url().getHost());
        Document doc = res.parse();
        assertNoCredentialsSent(doc);
        assertNoCredentialsOnRequest(con);
    }

    @Test
    void schemeDowngradeHttpsToHttpDropsCredentials() throws IOException {
        Connection con = withCredentials(Jsoup.connect(origin().redirect.tlsUrl())
            .data(RedirectRoute.LocationParam, origin().echo.url()));

        Connection.Response res = con.execute();
        assertEquals("http", res.url().getProtocol());
        assertEquals("localhost", res.url().getHost());
        Document doc = res.parse();
        assertNoCredentialsSent(doc);
        assertNoCredentialsOnRequest(con);
    }

    @Test
    void sameOriginRedirectKeepsAuthorizationAndRequestCookies() throws IOException {
        Connection con = withCredentials(Jsoup.connect(origin().redirect.url())
            .data(RedirectRoute.LocationParam, origin().echo.url()));

        Connection.Response res = con.execute();
        assertEquals(origin().echo.url(), res.url().toExternalForm());
        Document doc = res.parse();
        assertEquals(listOf(Auth), echoed(doc, "Authorization"));
        assertEquals(listOf("$Version=\"1\""), echoed(doc, "Cookie2"));
        assertEquals(listOf("True"), echoed(doc, "Cookie: LetMeIn"));
        assertEquals(listOf("Yes"), echoed(doc, "Cookie: DoesItWork"));
        assertEquals(listOf("kept"), echoed(doc, "X-Not-Sensitive"));

        assertEquals(Auth, con.request().header("Authorization"));
        assertEquals("True", con.request().cookie("LetMeIn"));
        assertEquals("Yes", con.request().cookie("DoesItWork"));
    }

    @Test
    void sameOriginRedirectWithRelativeLocationKeepsCredentials() throws IOException {
        Connection con = withCredentials(Jsoup.connect(origin().redirect.url())
            .data(RedirectRoute.LocationParam, origin().echo.path()));

        Document doc = con.get();
        assertEquals(origin().echo.url(), doc.location());
        assertEquals(listOf(Auth), echoed(doc, "Authorization"));
        assertEquals(listOf("True"), echoed(doc, "Cookie: LetMeIn"));
    }

    @Test
    void sameOriginOverTlsKeepsCredentials() throws IOException {
        Connection con = withCredentials(Jsoup.connect(origin().redirect.tlsUrl())
            .data(RedirectRoute.LocationParam, origin().echo.tlsUrl()));

        Document doc = con.get();
        assertEquals(origin().echo.tlsUrl(), doc.location());
        assertEquals(listOf(Auth), echoed(doc, "Authorization"));
        assertEquals(listOf("Yes"), echoed(doc, "Cookie: DoesItWork"));
    }

    @Test
    void hostCaseDifferenceIsStillSameOrigin() throws IOException {
        URL echo = new URL(origin().echo.url());
        String upperHost = "http://LOCALHOST:" + echo.getPort() + echo.getPath();
        Connection con = withCredentials(Jsoup.connect(origin().redirect.url())
            .data(RedirectRoute.LocationParam, upperHost));

        Document doc = con.get();
        assertEquals(listOf(Auth), echoed(doc, "Authorization"));
        assertEquals(listOf("True"), echoed(doc, "Cookie: LetMeIn"));
    }

    @Test
    void cookieStoreCookiesKeepTheirScopeAcrossCrossOriginRedirect() throws IOException {
        Connection session = Jsoup.newSession();
        // the redirect sets store cookies for localhost, then sends us to 127.0.0.1
        Document doc = session.newRequest(origin().redirect.url())
            .data(RedirectRoute.SetCookiesParam, "true")
            .data(RedirectRoute.LocationParam, otherHostEchoUrl())
            .get();
        assertEquals("127.0.0.1", new URL(doc.location()).getHost());

        // the store still holds the localhost cookies, and sends them back to localhost
        Document back = session.newRequest(origin().echo.url()).get();
        assertEquals(listOf("asdfg123"), echoed(back, "Cookie: token"));
        assertEquals(listOf("jhy"), echoed(back, "Cookie: uid"));
    }

    // Origin comparison, per RFC 9110 4.3.1: scheme, host, effective port

    private static boolean same(String a, String b) throws MalformedURLException {
        return HttpConnection.Response.sameOrigin(new URL(a), new URL(b));
    }

    @Test
    void implicitDefaultPortEqualsExplicitDefaultPort() throws MalformedURLException {
        assertTrue(same("http://example.com/a", "http://example.com:80/b"));
        assertTrue(same("http://example.com:80/a", "http://example.com/b"));
        assertTrue(same("https://example.com/", "https://example.com:443/x"));
        assertTrue(same("https://example.com:443/", "https://example.com/x"));
    }

    @Test
    void identicalOriginsAreSame() throws MalformedURLException {
        assertTrue(same("http://example.com/a", "http://example.com/b?q=1"));
        assertTrue(same("http://example.com:8080/a", "http://example.com:8080/b"));
        assertTrue(same("HTTP://Example.COM/a", "http://example.com/b"));
    }

    @Test
    void differentSchemeIsCrossOriginEvenWithSamePort() throws MalformedURLException {
        assertFalse(same("http://example.com:443/", "https://example.com/"));
        assertFalse(same("https://example.com/", "http://example.com:443/"));
        assertFalse(same("http://example.com/", "https://example.com/"));
    }

    @Test
    void differentHostIsCrossOrigin() throws MalformedURLException {
        assertFalse(same("http://example.com/", "http://evil.example/"));
        assertFalse(same("http://example.com/", "http://sub.example.com/"));
    }

    @Test
    void differentPortIsCrossOrigin() throws MalformedURLException {
        assertFalse(same("http://example.com:8080/", "http://example.com:8081/"));
        assertFalse(same("http://example.com/", "http://example.com:8080/"));
        assertFalse(same("http://example.com:8080/", "http://example.com/"));
        assertFalse(same("https://example.com/", "https://example.com:8443/"));
    }
}
