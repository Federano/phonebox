using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace PhoneBox.Agent;

/// <summary>Federano: your Jira cases, as the Chrome extension last read them (read only, with the browser's own login),
/// and the updates it found, for the tablet's Chamados page and its alerts.</summary>
public sealed partial class JiraHub
{
    private readonly Lock _gate = new();
    private JsonObject? _last;
    private long _at;
    private readonly List<JsonObject> _events = [];
    private readonly string? _file;   // the last read, kept on disk so a restart of the agent shows the cases at once

    public JiraHub(string? file = null)
    {
        _file = file;
        try
        {
            if (file is null || !File.Exists(file) || JsonNode.Parse(File.ReadAllText(file)) is not JsonObject o) return;
            if (o["last"] is JsonObject last && ValidSite(last["site"]?.GetValue<string>())) _last = (JsonObject)last.DeepClone();
            _at = o["at"]?.GetValue<long>() ?? 0;
            _events.AddRange((o["events"] as JsonArray ?? []).OfType<JsonObject>().Select(e => (JsonObject)e.DeepClone()));
        }
        catch (Exception) { _last = null; _events.Clear(); }   // a damaged file: start empty
    }

    private void SaveLocked()
    {
        if (_file is null || _last is null) return;
        try
        {
            var o = new JsonObject { ["last"] = _last.DeepClone(), ["at"] = _at, ["events"] = new JsonArray(_events.Select(e => (JsonNode)e.DeepClone()).ToArray()) };
            File.WriteAllText(_file + ".tmp", o.ToJsonString());
            File.Move(_file + ".tmp", _file, true);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    [GeneratedRegex(@"^https://([a-z0-9-]+\.atlassian\.net|jira\.polibrasnet\.com\.br)$")] private static partial Regex SiteRx();
    [GeneratedRegex(@"^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$")] private static partial Regex KeyRx();
    public static bool ValidSite(string? s) => s is not null && SiteRx().IsMatch(s);
    public static bool ValidKey(string? k) => k is not null && KeyRx().IsMatch(k);

    /// <summary>From the extension. A failed read (not logged in) keeps the last cases but says so.</summary>
    public void Report(JsonObject r, long nowMs)
    {
        if (!ValidSite(r["site"]?.GetValue<string>())) return;
        lock (_gate)
        {
            if (r["ok"]?.GetValue<bool>() == true)
            {
                _last = r; _at = nowMs;
                foreach (var e in (r["events"] as JsonArray ?? []).OfType<JsonObject>())
                    if (!_events.Any(x => x["id"]?.ToString() == e["id"]?.ToString())) _events.Add((JsonObject)e.DeepClone());
                if (_events.Count > 50) _events.RemoveRange(0, _events.Count - 50);
                SaveLocked();
            }
            else if (_last is not null) _last["error"] = r["error"]?.DeepClone();
            else { _last = r; _at = 0; }
        }
    }

    public JsonObject Snapshot(long nowMs)
    {
        lock (_gate)
        {
            if (_last is null) return new JsonObject { ["ok"] = false, ["error"] = "none" };
            var o = (JsonObject)_last.DeepClone();
            o.Remove("events");
            o["at"] = _at;
            o["stale"] = _at == 0 || nowMs - _at > 5 * 60_000;   // two missed reads (one every 2 min, more with Gmail): Chrome closed or logged out
            o["events"] = new JsonArray(_events.Select(e => (JsonNode)e.DeepClone()).ToArray());
            return o;
        }
    }

    public string? Site { get { lock (_gate) return _last?["site"]?.GetValue<string>(); } }

    /// <summary>The cases you worked on today (the Atualizados hoje tab), for the daily meeting.</summary>
    public string[] TodayKeys()
    {
        lock (_gate) return (_last?["today"] as JsonArray ?? []).OfType<JsonObject>().Select(t => t["key"]?.ToString()).Where(ValidKey).Select(k => k!).ToArray();
    }
}
