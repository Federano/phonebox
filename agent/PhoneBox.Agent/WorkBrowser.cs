using System.Diagnostics;

namespace PhoneBox.Agent;

/// <summary>Federano: opens a link in the work Chrome profile (Meet rooms, Jira cases); the default browser when none is set.</summary>
public static class WorkBrowser
{
    /// <summary>"Profile 2", "Default"...: a Chrome profile folder name, nothing else (it goes on a command line).</summary>
    public static bool ValidProfile(string? p) => !string.IsNullOrWhiteSpace(p) && p.Length <= 40 && p.All(c => char.IsLetterOrDigit(c) || c == ' ');

    public static string? ChromeExe()
    {
        foreach (var root in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.LocalApplicationData })
        {
            var exe = Path.Combine(Environment.GetFolderPath(root), "Google", "Chrome", "Application", "chrome.exe");
            if (File.Exists(exe)) return exe;
        }
        return null;
    }

    public static void Open(string url, string? profile)
    {
        var chrome = ValidProfile(profile) ? ChromeExe() : null;
        if (chrome is null) { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); return; }
        var psi = new ProcessStartInfo(chrome) { UseShellExecute = false };
        psi.ArgumentList.Add("--profile-directory=" + profile!.Trim());
        psi.ArgumentList.Add(url);
        Process.Start(psi);
    }
}
