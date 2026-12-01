using PhoneBox.Agent;
using Xunit;

namespace PhoneBox.Agent.Tests;

/// <summary>Federano: the work Chrome profile name goes on a command line, so only plain folder names pass.</summary>
public class WorkBrowserTests
{
    [Theory]
    [InlineData("Profile 2", true)]
    [InlineData("Default", true)]
    [InlineData("", false)]
    [InlineData(null, false)]
    [InlineData("Profile 2\" --evil", false)]
    [InlineData("../x", false)]
    public void OnlyPlainProfileNames(string? p, bool ok) => Assert.Equal(ok, WorkBrowser.ValidProfile(p));
}
