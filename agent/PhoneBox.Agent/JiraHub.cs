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
            if (_last is not null) NormalizeCases(_last);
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
                var current = (JsonObject)r.DeepClone();
                NormalizeCases(current, _last?["site"]?.ToString() == current["site"]?.ToString() ? _last : null);
                _last = current;
                _at = nowMs;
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

    // These lists have different refresh intervals. Membership belongs to each list, but a case has just one
    // current situation: its newest Jira version, even when an older copy is still in today's/handled cache.
    private static void NormalizeCases(JsonObject report, JsonObject? previousReport = null)
    {
        string[] lists = ["open", "today", "handled"];
        var latest = new Dictionary<string, JsonObject>(StringComparer.Ordinal);
        static long Updated(JsonObject t) => DateTimeOffset.TryParse(t["updated"]?.ToString(), out var at) ? at.ToUnixTimeMilliseconds() : long.MinValue;
        foreach (var name in lists)
            foreach (var t in (report[name] as JsonArray ?? []).OfType<JsonObject>())
            {
                var key = t["key"]?.ToString();
                if (!ValidKey(key)) continue;
                if (!latest.TryGetValue(key!, out var previous) || Updated(t) > Updated(previous)) latest[key!] = t;
            }
        // A later poll can contain only an old cached copy after the case leaves the live board.
        foreach (var name in lists)
            foreach (var t in (previousReport?[name] as JsonArray ?? []).OfType<JsonObject>())
            {
                var key = t["key"]?.ToString();
                if (key is not null && latest.TryGetValue(key, out var current) && Updated(t) > Updated(current)) latest[key] = t;
            }
        foreach (var name in lists)
        {
            if (report[name] is not JsonArray list) continue;
            var seen = new HashSet<string>(StringComparer.Ordinal);
            report[name] = new JsonArray(list.OfType<JsonObject>()
                .Select(t => t["key"]?.ToString()).Where(k => k is not null && latest.ContainsKey(k) && seen.Add(k))
                .Select(k => (JsonNode)latest[k!].DeepClone()).ToArray());
        }
    }

    private static bool Finished(JsonObject t) => t["cat"]?.ToString() == "done"
        || Regex.IsMatch(t["status"]?.ToString() ?? "", "encerrad|closed|fechad|resolvid|conclu", RegexOptions.IgnoreCase);
    private static bool Waiting(JsonObject t) => Regex.IsMatch(t["status"]?.ToString() ?? "", "aguardando (o )?cliente|waiting for (the )?customer", RegexOptions.IgnoreCase);

    /// <summary>Build a group from the agent's current cases, never from arbitrary URLs supplied by the tablet.</summary>
    public string[] TagGroupUrls(string? tag, string? scope = "all", string? project = null)
    {
        if (string.IsNullOrWhiteSpace(tag) || tag.Length > 120 || tag.Any(char.IsControl)) return [];
        if (!string.IsNullOrEmpty(project) && project is not ("SUP" or "OP")) return [];
        lock (_gate)
        {
            if (_last is null || _last["site"]?.ToString() is not { } site) return [];
            IEnumerable<JsonObject> List(string name) => (_last[name] as JsonArray ?? []).OfType<JsonObject>();
            var cases = scope switch
            {
                "all" => List("open").Where(t => !Finished(t)),
                "wait" => List("open").Where(t => !Finished(t) && Waiting(t)),
                "today" => List("today"),
                "handled" => List("handled"),
                "done" => List("open").Concat(List("handled")).Where(Finished),
                _ => [],
            };
            return cases.Where(t => t["status"]?.ToString() == tag).Select(t => t["key"]?.ToString())
                .Where(key => string.IsNullOrEmpty(project) || key?.StartsWith(project + "-", StringComparison.Ordinal) == true)
                .Where(ValidKey).Distinct(StringComparer.Ordinal)
                .Select(key => $"{site}/browse/{key}#federano-tag={Uri.EscapeDataString(tag)}").ToArray();
        }
    }

    /// <summary>Federano: the cases the tablet shows after its filters (keys it sends), opened in one Chrome tab group.
    /// Only valid keys, at most 60, and only on the Jira site the extension reported.</summary>
    public string[] ManyUrls(string? keys, string? name)
    {
        var group = string.IsNullOrWhiteSpace(name) || name.Length > 60 || name.Any(char.IsControl) ? "JIRA" : name.Trim();
        var list = (keys ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Where(ValidKey).Distinct(StringComparer.Ordinal).Take(60).ToArray();
        lock (_gate)
        {
            if (_last is null || _last["site"]?.ToString() is not { } site || !ValidSite(site)) return [];
            return list.Select(key => $"{site}/browse/{key}#federano-tag={Uri.EscapeDataString(group)}").ToArray();
        }
    }

    /// <summary>The cases you worked on today (the Atualizados hoje tab), for the daily meeting.</summary>
    public string[] TodayKeys()
    {
        lock (_gate) return (_last?["today"] as JsonArray ?? []).OfType<JsonObject>().Select(t => t["key"]?.ToString()).Where(ValidKey).Select(k => k!).ToArray();
    }
}
