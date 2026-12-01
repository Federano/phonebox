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
}
