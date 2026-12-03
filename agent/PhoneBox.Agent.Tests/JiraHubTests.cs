using System.Text.Json.Nodes;
using PhoneBox.Agent;
using Xunit;

namespace PhoneBox.Agent.Tests;

/// <summary>Federano: the Jira cases the extension reads, kept for the tablet.</summary>
public class JiraHubTests
{
    private static JsonObject Rep(bool ok, params string[] events) => new()
    {
        ["ok"] = ok, ["site"] = "https://polibras.atlassian.net", ["error"] = ok ? null : "login",
        ["open"] = new JsonArray(new JsonObject { ["key"] = "SUP-1" }),
        ["today"] = new JsonArray(new JsonObject { ["key"] = "SUP-1" }, new JsonObject { ["key"] = "bad key" }),
        ["events"] = new JsonArray(events.Select(id => (JsonNode)new JsonObject { ["id"] = id }).ToArray()),
    };

    [Fact]
    public void KeepsCasesAndEventsOnceAndFlagsAFailedRead()
    {
        var j = new JiraHub();
        Assert.False(j.Snapshot(0)["ok"]!.GetValue<bool>());
        j.Report(Rep(true, "a", "b"), 1000);
        j.Report(Rep(true, "b", "c"), 2000);
        var s = j.Snapshot(2000);
        Assert.Equal(3, s["events"]!.AsArray().Count);
        Assert.False(s["stale"]!.GetValue<bool>());
        Assert.Equal(["SUP-1"], j.TodayKeys());
        j.Report(Rep(false), 3000);
        s = j.Snapshot(3000);
        Assert.Equal("login", s["error"]!.ToString());
        Assert.Single(s["open"]!.AsArray());            // the last cases stay
        Assert.True(j.Snapshot(2000 + 12 * 60_000)["stale"]!.GetValue<bool>());
    }

    [Fact]
    public void ARestartKeepsTheLastRead()
    {
        var f = Path.Combine(Path.GetTempPath(), "jira-" + Guid.NewGuid() + ".json");
        try
        {
            new JiraHub(f).Report(Rep(true, "a"), 1000);
            var j = new JiraHub(f);
            Assert.Equal("https://polibras.atlassian.net", j.Site);
            Assert.Single(j.Snapshot(1000)["events"]!.AsArray());
            File.WriteAllText(f, "{oops");
            Assert.Null(new JiraHub(f).Site);           // a damaged file: empty, no crash
        }
        finally { File.Delete(f); }
    }

    [Fact]
    public void ManyOpensOnlyValidKeysOnTheJiraSite()
    {
        var j = new JiraHub();
        Assert.Empty(j.ManyUrls("SUP-1", "X"));                 // no Jira read yet: no site
        j.Report(Rep(true), 1);
        var urls = j.ManyUrls("SUP-1, bad key,OP-22,SUP-1,../x", "TODOS");
        Assert.Equal(["https://polibras.atlassian.net/browse/SUP-1#federano-tag=TODOS", "https://polibras.atlassian.net/browse/OP-22#federano-tag=TODOS"], urls);
        Assert.Equal(60, j.ManyUrls(string.Join(',', Enumerable.Range(1, 99).Select(i => $"SUP-{i}")), "X").Length);
    }

    [Theory]
    [InlineData("https://polibras.atlassian.net", true)]
    [InlineData("https://jira.polibrasnet.com.br", true)]
    [InlineData("https://evil.com", false)]
    [InlineData("https://x.atlassian.net.evil.com", false)]
    public void OnlyJiraCloudSites(string s, bool ok) => Assert.Equal(ok, JiraHub.ValidSite(s));

    [Fact]
    public void IgnoresReportsFromOtherSites()
    {
        var j = new JiraHub();
        var r = Rep(true); r["site"] = "https://evil.com";
        j.Report(r, 1);
        Assert.Null(j.Site);
    }

    private static JsonObject Case(string key, string status, string updated, string cat = "indeterminate") => new()
    {
        ["key"] = key, ["status"] = status, ["updated"] = updated, ["cat"] = cat,
    };

    [Fact]
    public void OneCurrentSituationAcrossLiveAndCachedListsWithoutDuplicateCases()
    {
        var j = new JiraHub();
        var r = Rep(true);
        r["open"] = new JsonArray(Case("SUP-10", "AGUARDANDO MEET", "2026-12-01T15:00:00-03:00"));
        r["today"] = new JsonArray(Case("SUP-10", "AGUARDANDO PRODUTO", "2026-12-01T14:00:00-03:00"));
        r["handled"] = new JsonArray(Case("SUP-10", "AGUARDANDO PRODUTO", "2026-12-01T14:00:00-03:00"),
            Case("SUP-10", "AGUARDANDO PRODUTO", "2026-12-01T14:00:00-03:00"));
        j.Report(r, 1000);
        foreach (var name in new[] { "open", "today", "handled" })
        {
            var t = Assert.Single(j.Snapshot(1000)[name]!.AsArray());
            Assert.Equal("AGUARDANDO MEET", t!["status"]!.ToString());
        }
        Assert.Empty(j.TagGroupUrls("AGUARDANDO PRODUTO", "handled"));
        Assert.Single(j.TagGroupUrls("AGUARDANDO MEET", "handled"));
        // The extension's input object is not mutated by normalization or a later caller.
        Assert.Equal("AGUARDANDO PRODUTO", r["today"]![0]!["status"]!.ToString());
        r["open"]![0]!["status"] = "OUTRA";
        Assert.Equal("AGUARDANDO MEET", j.Snapshot(1000)["open"]![0]!["status"]!.ToString());
        r["open"] = new JsonArray();
        j.Report(r, 2000); // live membership disappeared, and the cached copy still has the older status
        Assert.Equal("AGUARDANDO MEET", j.Snapshot(2000)["today"]![0]!["status"]!.ToString());
        Assert.Empty(j.Snapshot(2000)["open"]!.AsArray());
    }

    [Fact]
    public void NewestVersionWinsRegardlessOfListAndAReopenedCaseLeavesDone()
    {
        var j = new JiraHub();
        var r = Rep(true);
        r["open"] = new JsonArray(Case("SUP-10", "ENCERRADO", "2026-12-01T17:00:00Z", "done"));
        r["today"] = new JsonArray(Case("SUP-10", "AGUARDANDO MEET", "2026-12-01T15:00:00-03:00"));
        r["handled"] = new JsonArray(Case("SUP-10", "ENCERRADO", "inválida", "done"));
        j.Report(r, 1000);
        Assert.Empty(j.TagGroupUrls("ENCERRADO", "done"));
        Assert.Single(j.TagGroupUrls("AGUARDANDO MEET", "all"));
        Assert.Equal("indeterminate", j.Snapshot(1000)["handled"]![0]!["cat"]!.ToString());
    }

    [Fact]
    public void TagGroupsRespectMembershipCurrentStatusAndSafeUniqueUrls()
    {
        var j = new JiraHub();
        var r = Rep(true);
        const string tag = "AGUARDANDO PRODUTO / REVISÃO & QA";
        r["open"] = new JsonArray(Case("SUP-10", tag, ""), Case("SUP-10", tag, ""), Case("SUP-11", "AGUARDANDO MEET", ""));
        r["today"] = new JsonArray(Case("SUP-20", tag, ""));
        r["handled"] = new JsonArray(Case("OP-30", "CLOSED", "", "done"));
        j.Report(r, 1000);
        Assert.Equal([$"https://polibras.atlassian.net/browse/SUP-10#federano-tag={Uri.EscapeDataString(tag)}"], j.TagGroupUrls(tag));
        Assert.Contains("/SUP-20#", Assert.Single(j.TagGroupUrls(tag, "today")));
        Assert.Contains("/OP-30#", Assert.Single(j.TagGroupUrls("CLOSED", "done")));
        Assert.Empty(j.TagGroupUrls("CLOSED"));
        Assert.Empty(j.TagGroupUrls(tag, "wait"));
        Assert.Empty(j.TagGroupUrls(tag, "unknown"));
        Assert.Empty(j.TagGroupUrls("CLOSED", "done", "SUP"));
        Assert.Single(j.TagGroupUrls("CLOSED", "done", "OP"));
        Assert.Empty(j.TagGroupUrls(tag, "all", "bad"));
        Assert.Empty(j.TagGroupUrls("missing"));
        Assert.Empty(j.TagGroupUrls(new string('a', 121)));
        Assert.Empty(j.TagGroupUrls("x\ny"));
        Assert.True(Lan.AllowedOverLan("/api/jira/group"));
        Assert.False(Lan.AllowedOverLan("/api/jira/report"));
    }

    [Fact]
    public void OldPersistedCachesAreNormalizedOnRestart()
    {
        var f = Path.Combine(Path.GetTempPath(), "jira-" + Guid.NewGuid() + ".json");
        try
        {
            var r = Rep(true);
            r["open"] = new JsonArray(Case("SUP-10", "AGUARDANDO MEET", "2026-12-01T18:00:00Z"));
            r["today"] = new JsonArray(Case("SUP-10", "AGUARDANDO PRODUTO", "2026-12-01T17:00:00Z"));
            File.WriteAllText(f, new JsonObject { ["last"] = r, ["at"] = 1000 }.ToJsonString());
            var j = new JiraHub(f);
            Assert.Equal("AGUARDANDO MEET", j.Snapshot(1000)["today"]![0]!["status"]!.ToString());
            j.Report(Rep(false), 2000);
            Assert.Single(j.TagGroupUrls("AGUARDANDO MEET", "today"));
        }
        finally { File.Delete(f); }
    }
}
