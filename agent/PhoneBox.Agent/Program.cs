using System.Globalization;
using System.Net;
using System.Text.Json;
using PhoneBox.Agent;

var endpoint = AgentEndpoint.FromArgs(args);
var Port = endpoint.Port;
string[] SameOrigins = [$"http://127.0.0.1:{Port}", $"http://localhost:{Port}"];

// Install scripts ask where the agent belongs (it differs per OS), then copy it there.
if (args.Contains("--print-install-dir")) { Console.WriteLine(AppPaths.InstallDir); return; }

// Single instance: a second launch opens the running instance's settings page and exits.
// After a restart the previous instance may still be shutting down, so wait for it briefly.
var single = new Mutex(false, endpoint.MutexName);
var waitMs = args.Contains("--restart") ? 15_000 : 0;
bool firstInstance;
try { firstInstance = single.WaitOne(waitMs); }
catch (AbandonedMutexException) { firstInstance = true; }
if (!firstInstance)
{
    try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo($"http://127.0.0.1:{Port}/") { UseShellExecute = true }); } catch { }
    return;
}

if (!args.Contains("--config")) AppPaths.EnsureConfig();
// absolute from here on: a bare file name ("--config profile.json") has no folder, and the files kept next to the
// config (the Spotify login, backups) need one
var configPath = Path.GetFullPath(args.SkipWhile(a => a != "--config").Skip(1).FirstOrDefault() ?? AppPaths.ConfigPath);
var configDir = Path.GetDirectoryName(configPath) ?? AppPaths.ConfigDir;
AppPaths.RestrictConfig(configPath);
var configStore = new ConfigStore(configPath);
configStore.PersistGenerated(); // keep the Wi-Fi token stable across restarts
var lanCfg = configStore.Get().Lan;
var lanCert = lanCfg.Enabled && lanCfg.Port != Port ? Lan.Certificate(configDir) : null;

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = AppContext.BaseDirectory,
});
builder.WebHost.ConfigureKestrel(k =>
{
    // a dictation travels in the query (the phone's transport sends no request bodies): 1000 characters of any script,
    // percent-encoded, fit in 16 KB
    k.Limits.MaxRequestLineSize = 16 * 1024;
    k.Listen(IPAddress.Loopback, Port);
    // Wi-Fi / Tailscale: HTTPS with a pinned self-signed certificate, token required (see Lan.cs).
    if (lanCert is not null) k.Listen(IPAddress.Any, lanCfg.Port, l => l.UseHttps(lanCert));
});
builder.Logging.ClearProviders();
builder.Logging.AddFilter("Microsoft", LogLevel.Warning);
builder.Logging.AddProvider(new FileLoggerProvider());
builder.Logging.AddSimpleConsole(o => { o.SingleLine = true; o.TimestampFormat = "HH:mm:ss "; });
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase);

builder.Services.AddSingleton(configStore);
builder.Services.AddSingleton(endpoint);
builder.Services.AddSingleton<AudioControl>();
builder.Services.AddSingleton<AppCatalog>();
builder.Services.AddSingleton(_ => new ShortcutIconUploads(Path.Combine(configDir, "icons")));
builder.Services.AddSingleton<PairingCodes>();
builder.Services.AddSingleton<SpotifyControl>();
builder.Services.AddSingleton<ControlDeck>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<ControlDeck>());
builder.Services.AddSingleton<PushStore>();
builder.Services.AddSingleton<CommandRunner>();
builder.Services.AddSingleton<ApprovalStore>();
builder.Services.AddSingleton<HomeAssistant>();
builder.Services.AddSingleton<AppConsole>();
builder.Services.AddSingleton<Dictation>();
builder.Services.AddSingleton<SpectrumAnalyzer>();
AddMonitor<SystemMonitor>(builder.Services);
AddMonitor<MediaMonitor>(builder.Services);
builder.Services.AddSingleton<SkillEngine>();
builder.Services.AddSingleton<LyricsService>();
builder.Services.AddSingleton<YouTubeTracker>();
builder.Services.AddSingleton<MeetHub>();
builder.Services.AddSingleton(new JiraHub(Path.Combine(AppPaths.LocalDir, "jira.json")));
builder.Services.AddSingleton<GoogleCalendar>();
builder.Services.AddSingleton<MirrorCapture>();
builder.Services.AddSingleton<MirrorOffers>();
AddMonitor<QuotaMonitor>(builder.Services);
AddMonitor<ProcessMonitor>(builder.Services);
AddMonitor<SessionMonitor>(builder.Services);
AddMonitor<FeedMonitor>(builder.Services);
builder.Services.AddSingleton<PhotoFrame>();
builder.Services.AddSingleton<CameraFeeds>();
AddMonitor<GitHubMonitor>(builder.Services);
AddMonitor<PingMonitor>(builder.Services);
AddMonitor<AdbReverse>(builder.Services);
AddMonitor<SessionLockMonitor>(builder.Services);
AddMonitor<UpdateService>(builder.Services);
AddMonitor<PrivacyMonitor>(builder.Services);
AddMonitor<CalendarMonitor>(builder.Services);
AddMonitor<DockerMonitor>(builder.Services);
AddMonitor<ObsMonitor>(builder.Services);
AddMonitor<DiscordMonitor>(builder.Services);
AddMonitor<BatteryMonitor>(builder.Services);
AddMonitor<RuleEngine>(builder.Services);
AddMonitor<ChargeGuard>(builder.Services);
builder.Services.AddHostedService<Tray>();

var app = builder.Build();

app.MapGet("/api/controls/state", async (ControlDeck deck, CancellationToken ct) => Results.Json(await deck.Snapshot(ct)));
app.MapPost("/api/controls/command/{kind}", async (string kind, string? id, string? op, int? value, bool? muted,
    string? lease, ControlDeck deck, CancellationToken ct) => Results.Json(await deck.Act(kind, id, op, value, muted, lease, ct)));
app.MapGet("/api/controls/listen", async (HttpResponse response, ControlDeck deck, CancellationToken ct) => await deck.Listen(response, ct));
app.MapPost("/api/controls/capture", (ControlDeck deck) => Results.Json(deck.CaptureProfile()));
app.MapGet("/api/controls/task-output/{id}", (string id, ControlDeck deck) => Results.Text(deck.TaskOutput(id), "text/plain"));
app.MapGet("/api/controls/radio-logo", async (string? id, ControlDeck deck, HttpContext ctx, CancellationToken ct) =>
{
    if (string.IsNullOrWhiteSpace(id)) return Results.NotFound();
    var logo = await deck.RadioLogoAsync(id, ct);
    if (logo is null) return Results.NotFound();
    ctx.Response.Headers.CacheControl = logo.Value.IsFallback ? "no-store" : "public, max-age=3600";
    ctx.Response.Headers.XContentTypeOptions = "nosniff";
    ctx.Response.Headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'";
    return Results.Bytes(logo.Value.Bytes, logo.Value.Mime);
});
app.MapGet("/api/controls/spotify/state", async (SpotifyControl spotify, CancellationToken ct) => Results.Json(await spotify.Snapshot(ct)));
app.MapPost("/api/controls/spotify/action/{action}", async (string action, string? id, SpotifyControl spotify, ControlDeck deck, CancellationToken ct) =>
{
    var res = action is "play-queued" or "playlist" or "play-playlist"
        ? await deck.RunWithMediaFocusAsync(async token =>
        {
            var result = await spotify.Act(action, id, token);
            if (result.Ok) deck.StopAllRadios();
            return result;
        }, ct)
        : await spotify.Act(action, id, ct);
    return Results.Json(res);
});
// Federano: shuffle / repeat / liked (lyrics page) and the account's playlists (playlist picker)
app.MapGet("/api/controls/spotify/player", async (SpotifyControl spotify, CancellationToken ct) => Results.Json(await spotify.PlayerState(ct)));
app.MapGet("/api/controls/spotify/playlists", async (SpotifyControl spotify, CancellationToken ct) => Results.Json(await spotify.Playlists(ct)));
app.MapGet("/api/controls/spotify/connect", (SpotifyControl spotify) =>
{ try { return Results.Json(new { url = spotify.Begin(), redirectUri = spotify.RedirectUri }); } catch (InvalidOperationException ex) { return Results.BadRequest(new { error = ex.Message }); } });
app.MapPost("/api/controls/spotify/disconnect", async (SpotifyControl spotify, CancellationToken ct) => { await spotify.Disconnect(ct); return Results.Ok(); });
app.MapGet("/api/controls/spotify/callback", async (string? state, string? code, SpotifyControl spotify, CancellationToken ct) =>
{
    try { return state is not null && code is not null && await spotify.Complete(state, code, ct)
        ? Results.Text("Spotify connected. Return to PhoneBox settings; this tab can be closed.", "text/plain")
        : Results.BadRequest("Spotify sign-in expired or was refused. Start again from desktop settings."); }
    catch { return Results.BadRequest("Spotify sign-in failed. Start again from desktop settings."); }
});
app.MapGet("/api/controls/obs", async (ObsMonitor obs, CancellationToken ct) => Results.Json(await obs.DeckSnapshot(ct)));
app.MapPost("/api/controls/obs/{action}", async (string action, string? id, int? value, bool? enabled, ObsMonitor obs, CancellationToken ct) =>
    Results.Json(await obs.DeckAct(action, id, value, enabled, ct)));
app.MapGet("/api/controls/radio-directory/countries", async (CancellationToken ct) =>
{
    try { return Results.Json(new { countries = await RadioBrowserDirectory.GetCountriesAsync(ct) }); }
    catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
    catch (Exception ex) { return Results.Json(new { ok = false, error = ex is RadioDirectoryUnavailableException ? ex.Message : "Radio directory is temporarily unavailable." }, statusCode: StatusCodes.Status502BadGateway); }
});
app.MapGet("/api/controls/radio-directory/stations", async (string? country, int? limit, CancellationToken ct) =>
{
    try { return Results.Json(new { stations = await RadioBrowserDirectory.GetStationsByCountryAsync(country ?? "", limit ?? 40, ct) }); }
    catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
    catch (Exception ex) { return Results.Json(new { ok = false, error = ex is RadioDirectoryUnavailableException ? ex.Message : "Radio directory is temporarily unavailable." }, statusCode: StatusCodes.Status502BadGateway); }
});
app.MapPost("/api/controls/radio-directory/check", async (HttpRequest req, CancellationToken ct) =>
{
    var body = await req.ReadFromJsonAsync<RadioCheckRequest>(new JsonSerializerOptions(JsonSerializerDefaults.Web), ct);
    var results = await RadioBrowserDirectory.CheckStreamsAsync(body?.Stations ?? [], ct);
    return Results.Json(new { results });
});

// The panel in a desktop browser (the layout editor's live preview, /panel/) calls the API as /agent/api/..., the same
// path the phone uses; on the local port that is simply /api/... Routing runs after this, so it sees the new path.
app.Use((ctx, next) =>
{
    if (ctx.Connection.LocalPort == Port && ctx.Request.Path.StartsWithSegments("/agent/api", out var rest))
        ctx.Request.Path = "/api" + rest;
    return next(ctx);
});

// How long each kind of request takes (GET /api/latency, local only), and a log line for the slow ones: tells a slow
// control action (osascript on a busy computer...) from a slow phone or network. The live stream is long by design.
var timings = new RequestTimings();
app.Use(async (ctx, next) =>
{
    if (!ctx.Request.Path.StartsWithSegments("/api") || ctx.Request.Path.StartsWithSegments("/api/stream")) { await next(ctx); return; }
    var started = System.Diagnostics.Stopwatch.GetTimestamp();
    try { await next(ctx); }
    finally
    {
        var ms = (long)System.Diagnostics.Stopwatch.GetElapsedTime(started).TotalMilliseconds;
        // only a request that matched an endpoint (routing has run by now), so unknown paths cannot add rows
        if (RequestTimings.RouteOf(ctx.GetEndpoint(), ctx.Request.Method) is { } route)
        {
            timings.Add(route, ms);
            if (ms >= RequestTimings.SlowMs && ctx.Request.Method != "GET") app.Logger.LogInformation("slow request: {Route} took {Ms} ms", route, ms);
        }
    }
});
app.MapGet("/api/latency", () => Results.Json(timings.Summary()));

// Security:
//  - Local port 8765 listens on 127.0.0.1 only; the Host check blocks DNS rebinding. The phone's USB proxy sends
//    no Origin header; from browsers only the settings page itself (same origin) is accepted (no CSRF).
//  - The optional Wi-Fi port only serves the phone API, only over TLS, and only with the paired token.
app.UseWebSockets();
app.UseRouting();
app.Use(async (ctx, next) =>
{
    var origin = ctx.Request.Headers.Origin.ToString();
    if (lanCert is not null && ctx.Connection.LocalPort == lanCfg.Port && ctx.Request.IsHttps)
    {
        // The phone's key opens the panel API; the separate webhook key opens only the webhook endpoints, in a header
        // or, for senders that cannot set headers, in ?token= (URLs end up in logs, so it must not be the phone's key).
        var lan = configStore.Get().Lan;
        var access = Lan.AuthorizeRequest(lan, ctx.Request.Method, ctx.Request.Path, origin,
            ctx.Request.Headers.Authorization, ctx.Request.Query["token"]);
        if (access == Lan.LanAccess.Denied)
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        if (access is Lan.LanAccess.PairingClaim or Lan.LanAccess.Webhook)
        {
            // pairing claims and webhooks must not touch phone registry, app version or "phone connected" updates
            if (access == Lan.LanAccess.PairingClaim)
                ctx.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>()!.MaxRequestBodySize = 1024;
            ctx.Response.Headers.CacheControl = "no-store";
            await next();
            return;
        }
    }
    else
    {
        var host = ctx.Request.Host.Host;
        // Federano: Google sends the browser back to /api/google/callback after the sign-in (a cross-site GET, checked by its state)
        var googleCallback = ctx.Request.Method == "GET" && ctx.Request.Path == "/api/google/callback"
            && app.Services.GetRequiredService<GoogleCalendar>().HasPendingState(ctx.Request.Query["state"]);
        var spotifyCallback = googleCallback || ctx.Request.Method == "GET" && ctx.Request.Path == "/api/controls/spotify/callback"
            && app.Services.GetRequiredService<SpotifyControl>().HasPendingState(ctx.Request.Query["state"]);
        // Federano: the Chrome extension (extras/chrome-federano) reports the YouTube video open on the PC; only
        // that one endpoint takes a chrome-extension:// origin, and it only stores a video id and a time.
        var extensionReport = ctx.Request.Method == "POST" && (ctx.Request.Path == "/api/browser/youtube" || ctx.Request.Path == "/api/mirror/push" || ctx.Request.Path == "/api/mirror/start" || ctx.Request.Path == "/api/meet/state" || ctx.Request.Path == "/api/jira/report")
            && origin.StartsWith("chrome-extension://", StringComparison.Ordinal) && (host == "127.0.0.1" || host == "localhost");
        // Federano: the extension sends the Jira cases as JSON, so Chrome may ask first (CORS preflight): allow only that
        if (ctx.Request.Method == "OPTIONS" && ctx.Request.Path == "/api/jira/report" && origin.StartsWith("chrome-extension://", StringComparison.Ordinal) && (host == "127.0.0.1" || host == "localhost"))
        {
            ctx.Response.Headers.AccessControlAllowOrigin = origin;
            ctx.Response.Headers.AccessControlAllowMethods = "POST";
            ctx.Response.Headers.AccessControlAllowHeaders = "content-type";
            ctx.Response.StatusCode = StatusCodes.Status204NoContent;
            return;
        }
        if (extensionReport) { if (ctx.Request.Path == "/api/jira/report") ctx.Response.Headers.AccessControlAllowOrigin = origin; await next(); return; }
        if ((host != "127.0.0.1" && host != "localhost") || (origin != "" && !SameOrigins.Contains(origin))
            || (!spotifyCallback && BrowserGuard.IsForeign(ctx.Request.Headers["Sec-Fetch-Site"], ctx.Request.Headers["Sec-Fetch-Mode"], ctx.Request.Method, ctx.Request.Path)))
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
    }
    if (ctx.Request.Path.StartsWithSegments("/api/state") && ctx.Request.Headers.ContainsKey("X-PhoneBox-App"))
        Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    if (ctx.Request.Headers.TryGetValue("X-PhoneBox-Device", out var device))
    {
        var problem = PhoneRegistry.Touch(device.ToString(), ctx.Request.Headers["X-PhoneBox-Model"].ToString(),
            ctx.Connection.LocalPort == Port ? "USB" : "Wi-Fi", ctx.Request.Headers["X-PhoneBox-WebView"].ToString());
        if (problem is not null) app.Logger.LogWarning("WebView: {Problem}", problem);
    }
    if (ctx.Request.Headers.TryGetValue("X-PhoneBox-App", out var appVersion) && appVersion.ToString().Length is > 0 and < 32)
        UpdateService.AppVersion = appVersion.ToString();
    ctx.Response.Headers.CacheControl = "no-store";
    // only the panel may be framed, and only by the settings page itself (the live preview)
    ctx.Response.Headers["X-Frame-Options"] = ctx.Request.Path.StartsWithSegments("/panel") ? "SAMEORIGIN" : "DENY";
    await next();
});

app.Map("/api/trackpad", TrackpadHandler.HandleEndpoint);

// ---------------------------------------------------------------- Wi-Fi pairing (local / USB only)
// The phone calls this through the USB tunnel and stores everything it needs to connect over Wi-Fi.
app.MapGet("/api/pair", (ConfigStore cfg) =>
{
    var lan = cfg.Get().Lan;
    if (!lan.Enabled || lanCert is null) return Results.Json(new { enabled = false, pc = Environment.MachineName });
    return Results.Json(new
    {
        enabled = true,
        pc = Environment.MachineName,
        port = lanCfg.Port,
        token = lan.Token,
        fingerprint = Lan.Fingerprint(lanCert),
        hosts = Lan.Addresses(),
    });
});

// Pairing without USB (see PairingCodes). Start and cancel are local only (settings page); the phone claims over Wi-Fi.
app.MapPost("/api/pair/start", (ConfigStore cfg, PairingCodes codes) =>
{
    if (!cfg.Get().Lan.Enabled || lanCert is null)
        return Results.Json(new { enabled = false, configured = cfg.Get().Lan.Enabled });
    var (code, expiresAt, attempt) = codes.Start(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    var hosts = Lan.Addresses();
    var fingerprint = Lan.Fingerprint(lanCert);
    var link = PairingCodes.Link(Environment.MachineName, fingerprint, lanCfg.Port, hosts, code);
    var apk = $"https://github.com/ersinkoc/phonebox/releases/download/v{AppPaths.Version}/PhoneBox-{AppPaths.Version}.apk";
    return Results.Json(new
    {
        enabled = true,
        pc = Environment.MachineName,
        hosts,
        port = lanCfg.Port,
        expiresAt,
        claims = codes.Claims,
        attempt,
        check = PairingCodes.Check(fingerprint),
        link,
        qr = PairingCodes.Svg(link),
        app = apk,
        appQr = PairingCodes.Svg(apk),
    });
});
app.MapPost("/api/pair/cancel", (long attempt, PairingCodes codes) => { codes.Cancel(attempt); return Results.Ok(); });
app.MapGet("/api/pair/status", (PairingCodes codes) => Results.Json(new { claims = codes.Claims }));
app.MapPost("/api/pair/claim", (HttpRequest req, ConfigStore cfg, PairingCodes codes) =>
    ClaimPairingAsync(req, cfg, codes, lanCert, lanCfg.Port, app.Logger));

app.MapGet("/api/lan", (ConfigStore cfg) => Results.Json(new
{
    configured = cfg.Get().Lan.Enabled,
    active = lanCert is not null,
    port = lanCfg.Port,
    restartNeeded = cfg.Get().Lan.Enabled != (lanCert is not null) || (lanCert is not null && cfg.Get().Lan.Port != lanCfg.Port),
    hosts = Lan.Addresses(),
    fingerprint = lanCert is null ? null : Lan.Fingerprint(lanCert),
}));

app.MapGet("/api/update", (UpdateService upd, ConfigStore cfg) => Results.Json(new { status = upd.Status(), auto = cfg.Get().Updates.Auto, installed = UpdateService.RunningInstalled }));
// Settings › General: install the phone app on a phone that does not have it yet (local only).
app.MapPost("/api/phone/install", async (UpdateService upd) =>
    await upd.InstallAppAsync() is { } error ? Results.BadRequest(new { error }) : Results.Ok(new { ok = true }));
app.MapPost("/api/update/check", async (UpdateService upd) => { await upd.CheckAsync(); return Results.Json(upd.Status()); });
app.MapPost("/api/update/apply", (UpdateService upd) => { _ = Task.Run(() => upd.ApplyAsync()); return Results.Accepted(); });

app.MapPost("/api/restart", (IHostApplicationLifetime life) =>
{
    AppRestart.Requested = true;
    life.StopApplication();
    return Results.Ok();
});

// ---------------------------------------------------------------- settings UI (browser)
app.MapGet("/", () =>
{
    using var s = AppPaths.Resource("settings.html")!;
    using var r = new StreamReader(s);
    return Results.Content(r.ReadToEnd(), "text/html; charset=utf-8");
});
// The phone's panel (embedded at build time) for the live preview in the layout editor; local port only.
app.MapGet("/panel/{*file}", (string? file, HttpRequest req) =>
{
    if (string.IsNullOrEmpty(file) && !req.Path.Value!.EndsWith('/')) return Results.Redirect("/panel/" + req.QueryString);
    file = string.IsNullOrEmpty(file) ? "index.html" : file;
    // index.html, main.js, style.css… and the widget modules in widgets/
    if (!System.Text.RegularExpressions.Regex.IsMatch(file, @"^(widgets/)?[A-Za-z0-9_.-]+$") || file.Contains("..")) return Results.NotFound();
    var type = Path.GetExtension(file) switch
    {
        ".html" => "text/html; charset=utf-8",
        ".js" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        _ => "application/octet-stream",
    };
    return AppPaths.Resource("www/" + file) is { } s ? Results.Stream(s, type) : Results.NotFound();
});
app.MapGet("/favicon.ico", () => AppPaths.Resource("phonebox.ico") is { } s ? Results.Stream(s, "image/x-icon") : Results.NotFound());

// The version lets the settings page save only over what it loaded (X-Config-Version, see ConfigStore.Save).
app.MapGet("/api/settings", (ConfigStore cfg, HttpResponse res) =>
{
    var json = JsonSerializer.Serialize(cfg.Get(), ConfigStore.WriteOpts);
    res.Headers["X-Config-Version"] = cfg.Version.ToString();
    return Results.Text(json, "application/json; charset=utf-8");
});

app.MapPut("/api/settings", async (HttpRequest req, ConfigStore cfg, ControlDeck deck, PhotoFrame photos, CameraFeeds cameras, ShortcutIconUploads icons, ILogger<Program> log) =>
{
    if (req.ContentType?.StartsWith("application/json") != true) return Results.StatusCode(415);
    using var r = new StreamReader(req.Body);
    long? expected = long.TryParse(req.Headers["X-Config-Version"], out var v) ? v : null; // scripts may leave it out
    var body = await r.ReadToEndAsync();
    if (LanPortCollidesWithLocal(body, Port))
        return Results.BadRequest(new { error = $"Wi-Fi port cannot be the same as the local port ({Port})" });
    if (LanKeysShared(body))
        return Results.BadRequest(new { error = "The Wi-Fi key and the webhook key must be different: make a new key for one of them" });
    string? err;
    long savedVersion;
    lock (IconCommit) err = cfg.Save(body, expected, out savedVersion);
    if (err == ConfigStore.Conflict) return Results.Json(new { error = err }, statusCode: StatusCodes.Status409Conflict);
    if (err is not null) return Results.BadRequest(new { error = err });
    deck.StopDisabledControls();
    photos.SettingsSaved();
    cameras.SettingsSaved();
    deck.ReconcileRadios(waitForGate: true);
    icons.Cleanup(() => cfg.Get().Shortcuts.Select(s => s.Id)); // drop uploads for shortcuts that got deleted
    ShortcutIcons.ClearHasIconCache();
    log.LogInformation("settings saved");
    return Results.Ok(new { version = savedVersion.ToString(CultureInfo.InvariantCulture) });
});

// Narrow write path for the phone: only the text of a Note widget may be changed.
// The text travels in the query string: the Android proxy forwards no request body.
app.MapPost("/api/widget/{pageId}/{widgetId}/note", (string pageId, string widgetId, string? text, string? version, ConfigStore cfg) =>
{
    long? expected = long.TryParse(version, out var v) ? v : null;
    // the same lock as the settings save and the icon commits, so an icon upload can't report a version that
    // already holds a Note edit it never checked
    NoteEdit.Result r;
    lock (IconCommit) r = NoteEdit.Apply(cfg, pageId, widgetId, text, expected);
    return r.Status switch
    {
        200 => Results.Ok(new { version = r.Version }),
        404 => Results.NotFound(new { error = r.Error }),
        409 => Results.Json(new { error = r.Error }, statusCode: StatusCodes.Status409Conflict),
        _ => Results.BadRequest(new { error = r.Error }),
    };
});

app.MapPost("/api/shortcuts/test", async (HttpRequest req, ConfigStore cfg, PushStore push, AudioControl audio, ILogger<Program> log) =>
{
    if (req.ContentType?.StartsWith("application/json") != true) return Results.StatusCode(415);
    var sc = await req.ReadFromJsonAsync<PhoneBox.Agent.Shortcut>(new JsonSerializerOptions(JsonSerializerDefaults.Web));
    if (sc is null || string.IsNullOrWhiteSpace(sc.Cmd)) return Results.BadRequest(new { error = "command is empty" });
    // the same pushed values and audio state as a phone run, so a macro's nested toggles pick the same command
    var err = Shortcuts.Execute(sc, log, cfg.Get(), push: push, audio: audio);
    return err is null ? Results.Ok() : Results.BadRequest(new { error = err });
});

app.MapGet("/api/info", (AdbReverse adb, ConfigStore cfg) => Results.Json(new
{
    version = AppPaths.Version,
    os = AppPaths.Os,
    configPath = cfg.Path,
    logPath = AppPaths.LogPath,
    adb = AdbReverse.FindAdb(cfg.Get().AdbPath),
    // USB (adb) or a live stream from the phone in the last few seconds, which covers Wi-Fi / Tailscale too
    connected = adb.Connected || ApprovalStore.PhoneConnected,
    via = adb.Connected ? "USB" : ApprovalStore.PhoneConnected ? "Wi-Fi" : null,
    devices = adb.AllDevices,
    appMissing = adb.MissingApp,
    usbProblem = adb.UsbProblem,
    webviewProblem = WebViewDoctor.DiagnoseRecent(PhoneRegistry.All(), DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()),
}));

app.MapPost("/api/phone/open", async (AdbReverse adb) => { await adb.OpenPanelAsync(); return Results.Ok(); });

// Widget types and page templates for the settings page's layout editor.
app.MapGet("/api/catalog", () => Results.Text($"{{\"cols\":{Catalog.Cols},\"rows\":{Catalog.Rows},\"widgets\":{Catalog.WidgetsJson},\"templates\":{Catalog.TemplatesJson}}}",
    "application/json; charset=utf-8"));

// Federano: the tablet's page editor. What it may change (simple options; PC-only widgets) and the save of one page;
// a dated copy of the settings is kept before the first tablet save in every 10 minutes.
app.MapGet("/api/panel/editable", (ConfigStore cfg) =>
{
    var types = System.Text.Json.Nodes.JsonNode.Parse(Catalog.WidgetsJson)!.AsArray().Select(w => w?["type"]?.GetValue<string>()).OfType<string>().ToList();
    return Results.Json(new
    {
        pcId = PanelEdit.ComputerId(cfg.Path),
        pcOnly = types.Where(PanelEdit.PcOnly),
        editable = types.Where(t => !PanelEdit.PcOnly(t)).ToDictionary(t => t, t => PanelEdit.EditableKeys(t).ToArray()),
    });
});
DateTime lastTabletBackup = DateTime.MinValue;
app.MapPost("/api/panel/page/{id}", async (string id, HttpRequest req, ConfigStore cfg, ILogger<Program> log) =>
{
    PanelEdit.PageEdit? edit;
    try { edit = await JsonSerializer.DeserializeAsync<PanelEdit.PageEdit>(req.Body, new JsonSerializerOptions(JsonSerializerDefaults.Web)); }
    catch (JsonException) { return Results.BadRequest(new { error = "Pedido inválido" }); }
    if (edit is null) return Results.BadRequest(new { error = "Pedido inválido" });
    if (edit.PcId is not null && edit.PcId != PanelEdit.ComputerId(cfg.Path))
        return Results.Json(new { error = "Esta edição pertence a outro PC e continua guardada no tablet." }, statusCode: 409);
    lock (IconCommit)
    {
        var expectedVersion = cfg.Version;
        string current;
        try { current = File.ReadAllText(cfg.Path); } catch (IOException ex) { return Results.Problem(ex.Message); }
        var (json, err) = PanelEdit.Apply(current, id, edit);
        if (err is not null) return Results.Json(new { error = err }, statusCode: err == PanelEdit.Conflict ? 409 : 400);
        if (DateTime.UtcNow - lastTabletBackup > TimeSpan.FromMinutes(10))
        {
            try
            {
                File.Copy(cfg.Path, cfg.Path + ".antes-tablet-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"), overwrite: false);
                lastTabletBackup = DateTime.UtcNow;
            }
            catch (IOException) { }
        }
        var saveErr = cfg.Save(json!, expectedVersion, out var savedVersion);
        if (saveErr is not null) return Results.Json(new { error = saveErr }, statusCode: saveErr == ConfigStore.Conflict ? 409 : 400);
        var savedPage = cfg.Get().Pages.First(p => p.Id == id);
        log.LogInformation("page {Page} edited on the tablet ({Count} widgets)", id, edit.Widgets.Count);
        StateSignal.Poke();
        return Results.Json(new { ok = true, version = savedVersion.ToString(), revision = savedPage.TabletEditRevision ?? PanelEdit.Revision(savedPage) });
    }
});

// ---------------------------------------------------------------- webhook API: push data and events into the panel
// POST /api/push/{key}       body: JSON or plain text (or ?value=); optional ?ttl=seconds. Shown by "push" widgets.
// DELETE /api/push/{key}     removes a value; GET /api/push lists them.
// POST /api/notify           {"title","text","level":"info|ok|warn|error","vibrate":true,"page":"<page id>","seconds":5} or plain text
// POST /api/goto/{page}      switches the phone to a page (id, or 1-based number)
// POST /api/refresh          refreshes quotas/GitHub now and makes the phone reload its settings and data; ?reload=1 reloads the whole panel
app.MapGet("/api/push", (PushStore push) => Results.Json(new { version = push.Version, items = push.Snapshot() }));
app.MapGet("/api/push/{key}", (string key, PushStore push) => push.Get(key) is { } item ? Results.Json(item) : Results.NotFound());
app.MapMethods("/api/push/{key}", ["POST", "PUT"], async (string key, int? ttl, HttpRequest req, PushStore push) =>
{
    var (data, error) = await PushStore.ReadBody(req);
    if (error is not null) return Results.BadRequest(new { error });
    error = push.Set(key, data!.Value, ttl);
    return error is null ? Results.Json(new { ok = true, key, version = push.Version }) : Results.BadRequest(new { error });
});
app.MapDelete("/api/push/{key}", (string key, PushStore push) => push.Remove(key) ? Results.Ok() : Results.NotFound());
app.MapDelete("/api/push", (PushStore push) => { push.Clear(); return Results.Ok(); });

app.MapPost("/api/notify", async (HttpRequest req, PushStore push) =>
{
    var (data, error) = await PushStore.ReadBody(req);
    if (error is not null) return Results.BadRequest(new { error });
    var d = data!.Value;
    var payload = d.ValueKind == JsonValueKind.Object ? d : JsonSerializer.SerializeToElement(new { text = d.ToString() });
    if (!payload.TryGetProperty("text", out _) && !payload.TryGetProperty("title", out _)) return Results.BadRequest(new { error = "give a text or a title" });
    return Results.Json(push.Emit("notify", payload));
});

// ?countdown=0 switches at once; otherwise the phone counts down like for a rule.
app.MapPost("/api/goto/{page}", (string page, int? countdown, PushStore push) =>
    Results.Json(push.Emit("goto", JsonSerializer.SerializeToElement(new { page, countdown = countdown is { } c ? Math.Clamp(c, 0, 30) : (int?)null }))));

app.MapPost("/api/refresh", (bool? reload, PushStore push) =>
{
    Wake.Now();
    return Results.Json(push.Emit(reload == true ? "reload" : "refresh"));
});

// ---------------------------------------------------------------- phone panel API
object State(IServiceProvider sp, long? ev)
{
    var upd = sp.GetRequiredService<UpdateService>();
    var push = sp.GetRequiredService<PushStore>();
    return new
    {
        update = upd.Status() is { } u && (u.AppUpdate || u.AgentUpdate) ? new { latest = u.Latest, app = u.AppUpdate, agent = u.AgentUpdate } : null,
        ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
        host = Environment.MachineName,
        cfgVersion = sp.GetRequiredService<ConfigStore>().Version.ToString(),
        pushVersion = push.Version,
        evSeq = push.Seq,
        events = ev is { } since ? push.Since(since) : [],
        pc = sp.GetRequiredService<SystemMonitor>().Snapshot(),
        media = sp.GetRequiredService<ControlDeck>().EffectiveMedia(sp.GetRequiredService<MediaMonitor>().Snapshot()),
        audio = sp.GetRequiredService<AudioControl>().Snapshot(),
        ping = sp.GetRequiredService<PingMonitor>().Snapshot(),
        rules = sp.GetRequiredService<RuleEngine>().Active(),
        rulesPaused = sp.GetRequiredService<RuleEngine>().PausedUntil(),
        privacy = sp.GetRequiredService<PrivacyMonitor>().Snapshot(),
        obs = sp.GetRequiredService<ObsMonitor>().Snapshot() is { Connected: true } o ? new { o.Streaming, o.Recording, o.RecordPaused } : null,
        toggles = Shortcuts.States(sp.GetRequiredService<ConfigStore>().Get(), push, sp.GetRequiredService<AudioControl>()),
    };
}

// Upcoming calendar events (Agenda widget); the feed URLs stay here.
app.MapGet("/api/calendar", (CalendarMonitor cal) => Results.Json(cal.Snapshot()));

// ---- Federano "Reuniões": today's meetings, the Meet tab's state, its buttons, opening a room and showing it on the tablet
app.MapGet("/api/meet", async (string? cal, CalendarMonitor cal2, MeetHub meet, ConfigStore cfg, GoogleCalendar google, CancellationToken ct) =>
{
    var now = DateTimeOffset.Now;
    var dayStart = new DateTimeOffset(now.Date, now.Offset).ToUnixTimeMilliseconds();
    var dayEnd = dayStart + 86_400_000;
    var snap = cal2.Snapshot();
    if (google.Connected)
    {
        var (gEvents, gError) = await google.Today(ct);
        snap = new CalendarSnapshot(gEvents.Concat(snap.Events.Where(e => e.Calendar != "Trabalho")).ToList(), snap.Updated, gError is null ? snap.Errors : [.. snap.Errors, gError]);
    }
    // only the chosen calendar (the work account), when the page names one
    var today = snap.Events.Where(e => !e.AllDay && e.End > dayStart && e.Start < dayEnd && (string.IsNullOrWhiteSpace(cal) || string.Equals(e.Calendar, cal.Trim(), StringComparison.OrdinalIgnoreCase))).OrderBy(e => e.Start)
        .Select(e => new { e.Title, e.Start, e.End, e.Location, e.Meet, e.People, e.Color });
    var s = meet.Current;
    return Results.Json(new { today, calendars = cfg.Get().Calendars.Count > 0 || google.Connected, google = google.Email, errors = snap.Errors,
        call = s is null ? null : new { s.InCall, s.Mic, s.Cam, s.Hand, s.Code } });
});
// from the extension (Meet tab): its state; the answer carries a button pressed on the tablet
app.MapPost("/api/meet/state", (int? tab, bool? call, bool? mic, bool? cam, bool? hand, string? code, MeetHub meet) =>
{
    var c = code is { Length: > 0 and <= 20 } && System.Text.RegularExpressions.Regex.IsMatch(code, "^[a-z-]+$") ? code : "";
    var cmd = meet.Report(new(tab ?? -1, call == true, mic, cam, hand, c, 0));
    return Results.Json(new { cmd });
});
// Federano: sign in to Google Calendar (desktop settings): start, Google's return, state, sign out
app.MapPost("/api/google/connect", async (HttpRequest req, GoogleCalendar google) =>
{
    var j = await System.Text.Json.Nodes.JsonNode.ParseAsync(req.Body);
    try { return Results.Json(new { ok = true, url = google.Begin(j?["clientId"]?.GetValue<string>() ?? "", j?["clientSecret"]?.GetValue<string>() ?? ""), redirectUri = google.RedirectUri }); }
    catch (InvalidOperationException ex) { return Results.Json(new { ok = false, error = ex.Message }); }
});
app.MapGet("/api/google/callback", async (string? state, string? code, string? error, GoogleCalendar google, CancellationToken ct) =>
{
    if (error is not null || state is null || code is null)
        return Results.Content("<meta charset=utf-8><p style='font:18px system-ui'>O Google não autorizou (" + System.Net.WebUtility.HtmlEncode(error ?? "sem código") + "). Volte às configurações do Federano e tente de novo.</p>", "text/html; charset=utf-8");
    var err = await google.Complete(state, code, ct);
    return Results.Content("<meta charset=utf-8><p style='font:18px system-ui'>" + (err is null ? "Google Agenda conectado ao Federano. Pode fechar esta aba." : System.Net.WebUtility.HtmlEncode(err)) + "</p>", "text/html; charset=utf-8");
});
app.MapGet("/api/google/state", (GoogleCalendar google) => Results.Json(new { connected = google.Connected, email = google.Email, redirectUri = google.RedirectUri }));
app.MapPost("/api/google/disconnect", (GoogleCalendar google) => { google.Disconnect(); return Results.Json(new { ok = true }); });
app.MapPost("/api/meet/press/{cmd}", (string cmd, MeetHub meet) =>
    meet.Press(cmd) ? Results.Json(new { ok = true }) : Results.Json(new { ok = false, error = "Nenhuma chamada do Meet aberta no Chrome do PC." }));
app.MapPost("/api/meet/open", (string? url, string? account, ConfigStore cfg, ILogger<Program> log) =>
{
    if (!MeetHub.ValidRoom(url)) return Results.BadRequest(new { ok = false, error = "Endereço do Meet inválido" });
    // the Google account to join with (the work one): Meet picks it with authuser
    if (!string.IsNullOrWhiteSpace(account) && !MeetHub.ValidAccount(account)) return Results.BadRequest(new { ok = false, error = "Conta do Google inválida" });
    var open = string.IsNullOrWhiteSpace(account) ? url! : url + "?authuser=" + Uri.EscapeDataString(account.Trim());
    try { WorkBrowser.Open(open, cfg.Get().Federano.WorkChromeProfile); }
    catch (Exception ex) { log.LogWarning("meet: could not open {Url}: {Msg}", url, ex.Message); return Results.Json(new { ok = false, error = "Não consegui abrir o navegador do PC." }); }
    log.LogInformation("meet: opened a room from the tablet");
    return Results.Json(new { ok = true });
});
// Federano: Jira cases (the extension reads them every 5 min, read only; the tablet shows them; a tap opens one on the PC)
app.MapPost("/api/jira/report", async (HttpRequest req, JiraHub jira) =>
{
    if (req.ContentLength is > 1_000_000) return Results.BadRequest();
    try { if (await System.Text.Json.Nodes.JsonNode.ParseAsync(req.Body) is System.Text.Json.Nodes.JsonObject o) jira.Report(o, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()); }
    catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
    return Results.Json(new { ok = true });
});
app.MapGet("/api/jira", (JiraHub jira) => Results.Content(jira.Snapshot(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()).ToJsonString(), "application/json"));
app.MapPost("/api/jira/open", (string? key, JiraHub jira, ConfigStore cfg, ILogger<Program> log) =>
{
    if (!JiraHub.ValidKey(key) || jira.Site is not { } site) return Results.Json(new { ok = false, error = "Chamado inválido." });
    try { WorkBrowser.Open($"{site}/browse/{key}", cfg.Get().Federano.WorkChromeProfile); }
    catch (Exception ex) { log.LogWarning("jira: could not open {Key}: {Msg}", key, ex.Message); return Results.Json(new { ok = false, error = "Não consegui abrir o navegador do PC." }); }
    return Results.Json(new { ok = true });
});
app.MapPost("/api/jira/daily", (JiraHub jira, ConfigStore cfg, ILogger<Program> log) =>
{
    var keys = jira.TodayKeys();
    if (keys.Length == 0 || jira.Site is not { } site) return Results.Json(new { ok = false, error = "Nenhum chamado atualizado hoje." });
    try { foreach (var k in keys) WorkBrowser.Open($"{site}/browse/{k}#federano-daily", cfg.Get().Federano.WorkChromeProfile); }
    catch (Exception ex) { log.LogWarning("jira: could not open the daily cases: {Msg}", ex.Message); return Results.Json(new { ok = false, error = "Não consegui abrir o navegador do PC." }); }
    return Results.Json(new { ok = true, count = keys.Length });
});
app.MapPost("/api/jira/group", (string? tag, string? scope, string? project, JiraHub jira, ConfigStore cfg, ILogger<Program> log) =>
{
    var urls = jira.TagGroupUrls(tag, scope ?? "all", project);
    if (urls.Length == 0) return Results.Json(new { ok = false, error = "Nenhum chamado com essa tag nesta aba." });
    try { foreach (var url in urls) WorkBrowser.Open(url, cfg.Get().Federano.WorkChromeProfile); }
    catch (Exception ex) { log.LogWarning("jira: could not open a tag group: {Msg}", ex.Message); return Results.Json(new { ok = false, error = "Não consegui abrir o navegador do PC." }); }
    return Results.Json(new { ok = true, count = urls.Length, group = tag });
});
// Federano: "abrir todos os filtrados": the cases the tablet lists right now, in one Chrome group named after the filter
app.MapPost("/api/jira/many", (string? keys, string? name, JiraHub jira, ConfigStore cfg, ILogger<Program> log) =>
{
    var urls = jira.ManyUrls(keys, name);
    if (urls.Length == 0) return Results.Json(new { ok = false, error = "Nenhum chamado para abrir." });
    try { foreach (var url in urls) WorkBrowser.Open(url, cfg.Get().Federano.WorkChromeProfile); }
    catch (Exception ex) { log.LogWarning("jira: could not open the filtered cases: {Msg}", ex.Message); return Results.Json(new { ok = false, error = "Não consegui abrir o navegador do PC." }); }
    return Results.Json(new { ok = true, count = urls.Length });
});
// show the Meet tab on the tablet (the same mirroring as videos: the extension sends the tab's main video)
app.MapPost("/api/meet/mirror", (MeetHub meet, MirrorCapture mirror) =>
{
    if (meet.Current is not { InCall: true } s || s.Tab < 0) return Results.Json(new { ok = false, error = "Nenhuma chamada do Meet aberta no Chrome do PC." });
    return mirror.Start(s.Tab) is { } error ? Results.Json(new { ok = false, error }) : Results.Json(new { ok = true, mirror = true });
});

// Headlines for the Feeds widget; the feed and article addresses stay here, the phone opens an article by its id.
app.MapGet("/api/feeds", (FeedMonitor feeds) =>
{
    var s = feeds.Snapshot();
    return Results.Json(new { s.Items, s.Updated, s.Errors, canOpen = feeds.OpenAllowed() });
});
// Photo frame: ids of the photos in the chosen folder, then one (scaled-down) photo at a time by id.
app.MapGet("/api/photos", (PhotoFrame photos) =>
{
    var (ids, error, scanning) = photos.List();
    return Results.Json(new { ids, error, scanning });
});
app.MapGet("/api/photos/{id}", async (string id, PhotoFrame photos, HttpResponse res, CancellationToken ct) =>
{
    var (bytes, type, error) = await photos.Get(id, ct);
    if (bytes is null) return Results.Json(new { error }, statusCode: 404);
    res.Headers.CacheControl = "private, max-age=86400";
    return Results.File(bytes, type!);
});
// Camera widget: the latest picture of the camera a widget shows, as a JPEG. Pulling a camera starts with these requests
// and stops a few seconds after the last one; without a fresh picture the answer is a state, never an older picture.
// "fresh" is read as text, not bound as a bool: a value the bool binder can't parse ("1") would answer 400 instead
app.MapGet("/api/camera", (string? widget, string? fresh, HttpRequest req, HttpResponse res, CameraFeeds cameras) =>
{
    var (status, jpeg, state) = cameras.Frame(req.Headers["X-PhoneBox-Device"].ToString(), widget, fresh is "true" or "1");
    res.Headers.CacheControl = "no-store";
    res.Headers["X-Content-Type-Options"] = "nosniff";
    if (status == 204) return Results.NoContent(); // no newer picture than the one this widget has
    return jpeg is null ? Results.Json(new { state }, statusCode: status) : Results.Bytes(jpeg, "image/jpeg");
});
app.MapPost("/api/feeds/open", (string? id, FeedMonitor feeds) =>
    feeds.Open(id) is { } error ? Results.BadRequest(new { error }) : Results.Ok(new { ok = true }));

// Docker / Podman containers (Docker widget); start / stop / restart only if a widget allows it.
app.MapGet("/api/docker", async (DockerMonitor docker, CancellationToken ct) =>
    Results.Json(new { snapshot = await docker.SnapshotAsync(ct), control = docker.ControlAllowed() }));
app.MapPost("/api/docker/{id}/{action}", async (string id, string action, DockerMonitor docker) =>
    await docker.ActAsync(id, action) is { } error ? Results.BadRequest(new { error }) : Results.Ok(new { ok = true }));

// Home Assistant (widget): states of the entities the widgets list, and switching those a widget allows.
app.MapGet("/api/ha/states", async (string? ids, HomeAssistant ha) =>
    Results.Json(await ha.StatesAsync((ids ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))));
app.MapPost("/api/ha/toggle/{id}", async (string id, HomeAssistant ha) =>
    await ha.ToggleAsync(id) is { } error ? Results.BadRequest(new { error }) : Results.Ok(new { ok = true }));
// Settings › General › Ping & network: the connected adapters to pick from (local only, not on the Wi-Fi list)
app.MapGet("/api/network/adapters", (ConfigStore cfg) => Results.Json(SystemMonitor.Adapters(cfg.Get().Ping.Adapters)));

// Settings › widget › Home Assistant entities: the picker's list (local only, not on the Wi-Fi allow-list)
app.MapGet("/api/ha/entities", async (HomeAssistant ha) => Results.Json(await ha.ListEntitiesAsync()));
// Settings › General › Home Assistant › Test (local only)
app.MapPost("/api/ha/test", async (HomeAssistantConfig body) =>
    Results.Json(new { result = await HomeAssistant.TestAsync(body.Url ?? "", body.Token ?? "") }));

// Dictation (widget): text the phone recognized, typed into the app in front (only if that widget allows it).
// The text is in the query: the phone's WebView sees no request bodies, so its transport (USB and Wi-Fi) sends POSTs
// without one, like every other panel request. Kestrel's request line (16 KB) bounds it; request URLs aren't logged.
app.MapPost("/api/dictate", async (string? widget, string? text, HttpRequest req, Dictation dictation, CancellationToken ct) =>
{
    var (status, error) = await dictation.TypeAsync(req.Headers["X-PhoneBox-Device"].ToString(), widget, text, ct);
    return error is null ? Results.Ok(new { ok = true }) : Results.Json(new { error }, statusCode: status);
});

// App console (widget): the focused app's profile (labels only) and its keys, by profile id and slot.
app.MapGet("/api/console", (string? widget, HttpRequest req, AppConsole console) =>
{
    var (status, body) = console.State(req.Headers["X-PhoneBox-Device"].ToString(), widget);
    return Results.Json(body, statusCode: status);
});
app.MapPost("/api/console/{profile}/{slot}", async (string profile, string slot, string? widget, int? times, HttpRequest req, AppConsole console, CancellationToken ct) =>
{
    var (status, error) = await console.Act(req.Headers["X-PhoneBox-Device"].ToString(), widget, profile, slot, times ?? 1, ct);
    return error is null ? Results.Ok(new { ok = true }) : Results.Json(new { error }, statusCode: status);
});

// OBS Studio (widget): state, scenes and the widget's buttons (only if a widget allows control).
app.MapGet("/api/obs", (ObsMonitor obs, ConfigStore cfg) => Results.Json(new
{
    enabled = cfg.Get().Obs.Enabled,
    snapshot = obs.Snapshot(),
    control = cfg.Get().Widgets(enabledPagesOnly: true).Any(w => (w.Type == "obs" || w.Type.StartsWith("obs-")) && w.Bool("control") == true),
}));
app.MapPost("/api/obs/{action}", async (string action, string? scene, ObsMonitor obs) =>
    await obs.ActAsync(action, scene) is { } error ? Results.BadRequest(new { error }) : Results.Ok(new { ok = true }));
// Settings › General › OBS › Test (local only: deliberately not under /api/obs, which the phone may reach over Wi-Fi)
app.MapPost("/api/obs-test", async (ObsConfig body) => Results.Json(new { result = await ObsMonitor.TestAsync(body.Url, body.Password) }));

// Discord (widget): voice channel, mute / deafen, joinable voice channels, notifications; buttons only if a widget allows control.
app.MapGet("/api/discord", (DiscordMonitor dc, ConfigStore cfg) => Results.Json(new
{
    enabled = cfg.Get().Discord.Enabled,
    snapshot = dc.Snapshot(),
    control = DiscordMonitor.ControlAllowed(cfg.Get()),
}));
// Ids go in the query string: the Android app lets image requests through by exact path (READ_ONLY_IMAGES).
app.MapGet("/api/discord/img", async (string kind, string id, string hash, DiscordMonitor dc, CancellationToken ct) =>
    await dc.ImageAsync(kind, id, hash, ct) is { } img
        ? Results.File(img.Data, img.Type, lastModified: null, entityTag: null, enableRangeProcessing: false) : Results.NotFound());
app.MapPost("/api/discord/{action}", async (string action, string? channel, DiscordMonitor dc) =>
    await dc.ActAsync(action, channel) is { } error ? Results.BadRequest(new { error }) : Results.Ok(new { ok = true }));

// Battery levels of wireless devices (headphones, mice, keyboards…), for the Device batteries widget.
app.MapGet("/api/batteries", (BatteryMonitor b) => Results.Json(new { devices = b.Snapshot() }));

// Settings › Rules › Test: runs a rule's action once (the rule may be unsaved).
app.MapPost("/api/rules/test", (RuleConfig rule, RuleEngine rules) =>
{
    if (!RuleConfig.Actions.Contains(rule.Then)) return Results.BadRequest(new { error = "unknown action" });
    if (string.IsNullOrWhiteSpace(rule.Id)) rule.Id = "test";
    rules.Test(rule);
    return Results.Ok(new { ok = true });
});

// The phone reports its battery (charge guard); the settings show the guard's state and can switch the power to test it.
app.MapPost("/api/phone/battery", (int level, bool plugged, double? temp, string? source, string? usb) => { ChargeGuard.Report(level, plugged, temp, source, usb); return Results.Ok(); });
app.MapGet("/api/charge", (ChargeGuard guard) => Results.Json(guard.Status()));
app.MapPost("/api/charge/test", async (string action, ChargeGuard guard, ConfigStore cfg) =>
{
    if (action is not ("on" or "off")) return Results.BadRequest(new { error = "unknown action" });
    return await guard.Switch(cfg.Get().Charge, action) is { } error ? Results.BadRequest(new { error }) : Results.Ok(new { ok = true });
});

// Pause all rules for a while (the phone's overview, the settings); minutes=0 resumes.
app.MapPost("/api/rules/pause", (int? minutes, RuleEngine rules) =>
{
    rules.Pause(minutes ?? 60);
    return Results.Ok(new { pausedUntil = rules.PausedUntil() });
});

app.MapGet("/api/state", (long? ev, HttpContext ctx) => Results.Json(State(ctx.RequestServices, ev)));

// Live stream (server-sent events) for the phone: "state" every second, "event" as soon as one happens, "work" when it
// changes. The Android shell keeps one connection open instead of polling; the panel falls back to polling without it.
// One "state" frame for all open streams: they wake on the same second (below), so the state is built and serialized once
// per tick, not once per phone. Everything State() reads is a singleton, so the root provider will do.
var stateFrames = new StateFrameCache(() => State(app.Services, null), new JsonSerializerOptions(JsonSerializerDefaults.Web));
app.MapGet("/api/stream", async (HttpContext ctx, PushStore push, SessionMonitor sessions, GitHubMonitor gh, SpectrumAnalyzer spectrum, ILogger<Program> log) =>
{
    var ct = ctx.RequestAborted;
    var isPhone = ctx.Request.Headers.ContainsKey("X-PhoneBox-App");
    var via = ctx.Connection.LocalPort == Port ? "USB/local" : "Wi-Fi";
    log.LogInformation("live stream opened ({Who}, {Via})", isPhone ? "phone" : "other client", via);
    ctx.Response.ContentType = "text/event-stream";
    ctx.Response.Headers["X-Accel-Buffering"] = "no";
    var opts = new JsonSerializerOptions(JsonSerializerDefaults.Web);
    async Task Send(string name, object data)
    {
        await ctx.Response.WriteAsync($"event: {name}\ndata: {JsonSerializer.Serialize(data, opts)}\n\n", ct);
        await ctx.Response.Body.FlushAsync(ct);
    }
    using var wake = new SemaphoreSlim(0);
    var poked = 0;
    void OnEmit() { try { wake.Release(); } catch (ObjectDisposedException) { } }
    // something the phone shows just changed (see StateSignal): send a state now, not at the next whole second
    void OnPoke() { Volatile.Write(ref poked, 1); OnEmit(); }
    push.Emitted += OnEmit;
    StateSignal.Changed += OnPoke;
    try
    {
        var seq = push.Seq;
        var lastWork = "";
        var next = 0L;
        var lastSpec = 0L;
        var lastState = 0L;
        var tick = 0;
        while (!ct.IsCancellationRequested)
        {
            foreach (var e in push.Since(seq)) { await Send("event", e); seq = e.Seq; }
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var tickDue = now >= next;
            var pokeDue = Volatile.Read(ref poked) == 1 && now - lastState >= 100;
            if (tickDue || pokeDue)
            {
                Volatile.Write(ref poked, 0); // before the frame is built: a change during the build is answered by the next pass
                if (isPhone) Interlocked.Exchange(ref ApprovalStore.PhoneLastSeen, now);
                await ctx.Response.WriteAsync(stateFrames.Get(push.Seq, StateSignal.Version), ct);
                await ctx.Response.Body.FlushAsync(ct);
                lastState = now;
            }
            if (tickDue)
            {
                if (tick++ % 2 == 0)
                {
                    var work = WorkFeed.Build(sessions, gh);
                    var json = JsonSerializer.Serialize(work, opts);
                    if (json != lastWork) { lastWork = json; await Send("work", work); }
                }
                next = (now / 1000 + 1) * 1000; // the next whole second, the same for every stream (see stateFrames)
            }
            // spectrum frames for a visualizer on screen (SpectrumAnalyzer runs only while a panel asks for it). While
            // capture runs, every open stream gets them, also a second phone without a visualizer: the stream is opened
            // by the app shell and /api/spectrum by the panel, and nothing ties the two together (over USB both phones
            // are 127.0.0.1). The frames are small (48 numbers) and capture stops ~5 s after the last visible widget.
            var specActive = spectrum.Active;
            if (specActive && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - lastSpec >= 1000 / SpectrumAnalyzer.Fps - 3)
            {
                lastSpec = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                if (spectrum.Frame() is { } bands) await Send("spectrum", new { b = bands });
            }
            var waitMs = next - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            // a change that arrived within 100 ms of the last state waits out the rest of that gap
            if (Volatile.Read(ref poked) == 1) waitMs = Math.Min(waitMs, lastState + 100 - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            if (specActive) waitMs = Math.Min(waitMs, lastSpec + 1000 / SpectrumAnalyzer.Fps - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            await wake.WaitAsync(TimeSpan.FromMilliseconds(Math.Max(5, waitMs)), ct);
        }
    }
    catch (OperationCanceledException) { }
    catch (IOException) { }
    finally
    {
        push.Emitted -= OnEmit;
        StateSignal.Changed -= OnPoke;
        log.LogInformation("live stream closed ({Via})", via);
    }
});

// Claude Code PermissionRequest hook (local only): waits for Allow / Deny from the phone, prints nothing otherwise.
app.MapPost(ClaudeHook.Endpoint, async (HttpRequest req, ConfigStore cfg, ApprovalStore approvals, SessionMonitor sessions) =>
{
    JsonElement input;
    try { input = (await JsonDocument.ParseAsync(req.Body)).RootElement.Clone(); }
    catch (JsonException) { return Results.Text(""); }
    var output = await ClaudeHook.HandleAsync(input, cfg, approvals, sessions, req.HttpContext.RequestAborted);
    return output is null ? Results.Text("") : Results.Json(output);
});
app.MapGet("/api/claude/hook", () => Results.Json(new { installed = ClaudeHook.Installed(), path = ClaudeHook.SettingsPath }));
app.MapPost("/api/claude/hook", (ConfigStore cfg) => ClaudeHook.Configure(true, Port, cfg.Get().Claude.TimeoutSec) is { } err ? Results.BadRequest(new { error = err }) : Results.Ok());
app.MapDelete("/api/claude/hook", (ConfigStore cfg) => ClaudeHook.Configure(false, Port, cfg.Get().Claude.TimeoutSec) is { } err ? Results.BadRequest(new { error = err }) : Results.Ok());

// The recent messages and steps of one running Claude Code session, for the phone's session details. Off until the user
// turns on Settings › Claude Code › "Show the conversation on the phone"; only a session the monitor currently sees.
app.MapGet("/api/work/conversation", (string id, ConfigStore cfg, SessionMonitor sessions) =>
{
    return Results.Json(ClaudeTranscript.ForPhone(cfg.Get().Claude.ShareConversation, sessions.Snapshot(), id));
});

// Permission prompts waiting for the phone (posted by the Claude Code hook, see ClaudeHook.cs).
app.MapGet("/api/approvals", (ApprovalStore a) => Results.Json(new { items = a.Snapshot() }));
app.MapPost("/api/approvals/{id}", (string id, string decision, ApprovalStore a) => a.Decide(id, decision) ? Results.Ok() : Results.NotFound());

// Spectrum bars widget: each call keeps audio capture running for a few seconds and returns the latest bands
// (the live stream also sends them as "spectrum" events; panels without the stream poll this instead).
// Only band levels leave the agent, never audio; nothing is captured unless an enabled page has the widget.
app.MapGet("/api/spectrum", (SpectrumAnalyzer spectrum) =>
{
    var shown = spectrum.Want();
    return Results.Json(new { shown, active = spectrum.Active, fps = SpectrumAnalyzer.Fps, b = shown ? spectrum.Frame() : null });
});

// Output of a command widget (the command itself stays here).
app.MapGet("/api/widget/{page}/{widget}", (string page, string widget, bool? force, CommandRunner runner) =>
    runner.Get(page, widget, force == true) is { } r ? Results.Json(r) : Results.NotFound());

app.MapGet("/api/config", (ConfigStore cfg, HttpRequest req, ShortcutIconUploads icons) =>
    Results.Json(new { version = cfg.Version.ToString(), editorPcId = PanelEdit.ComputerId(cfg.Path), config = cfg.Get().ToPublic(req.Headers["X-PhoneBox-Device"].ToString(),
        s => icons.Revision(s.Id) is { } up ? (up, true) : (ShortcutIcons.Revision(s), false)) }));

// Phones that have talked to this agent, with their settings (Settings › Phones).
app.MapGet("/api/phones", (ConfigStore cfg) =>
{
    var c = cfg.Get();
    var seen = PhoneRegistry.All().ToDictionary(p => p.Id);
    var ids = seen.Keys.Union(c.Phones.Select(p => p.Id));
    return Results.Json(ids.Select(id => new
    {
        id,
        model = seen.TryGetValue(id, out var s) ? s.Model : null,
        lastSeen = s?.LastSeen,
        via = s?.Via,
        webView = s?.WebView,
        webviewProblem = s is null ? null : WebViewDoctor.Diagnose(s.WebView, s.Model),
        name = c.Phones.FirstOrDefault(p => p.Id == id)?.Name,
        pages = c.Phones.FirstOrDefault(p => p.Id == id)?.Pages,
    }).OrderByDescending(p => p.lastSeen ?? 0));
});

// Federano skills: GET lists them, POST runs the one whose trigger matches what was said/typed.
app.MapGet("/api/skills", (SkillEngine skills) => Results.Json(skills.Load()));
// text in the query: the phone app's Wi-Fi transport sends no request bodies
app.MapPost("/api/skills/run", async (string? text, SkillEngine skills) =>
    string.IsNullOrWhiteSpace(text) || text.Length > 500 ? Results.BadRequest() : Results.Json(await skills.RunAsync(text)));

// Federano Chrome extension: the YouTube video open on the PC. The answer tells it to pause when the video was
// taken to the tablet.
app.MapPost("/api/browser/youtube", (string? v, double? t, bool? playing, string? title, int? x, int? y, int? w, int? h, int? tab, string? queue,
    double? rfx, double? rfy, double? rfw, double? rfh, double? rar, double? rate, bool? advancing, bool? ad, YouTubeTracker yt, MirrorCapture mirror) =>
{
    if (tab is { } rt && rfx is { } a && rfy is { } b && rfw is { } c && rfh is { } d && rar is { } e) yt.UpdatePageRect(rt, new(a, b, c, d, e));
    // Federano: a video starting in another tab while one is shown on the tablet pauses the tablet's one (no two sounds at once)
    if (tab is { } tb && yt.ReportTab(tb, playing == true) && mirror.BrowserTab is { } shown && shown != tb) yt.RequestPauseTab(shown);
    // the playing video's rectangle in the browser window, for mirroring (any site); nothing else is kept
    if (playing == true && x is { } rx && y is { } ry && w is { } rw && h is { } rh) yt.UpdateRect(rx, ry, rw, rh);
    var pause = (YouTubeTracker.ValidId(v) && t is { } time && yt.Update(v!, time, playing == true, title, rate: rate, advancing: advancing, isAd: ad == true)) | (tab is { } pt && yt.TakePauseTab(pt) && playing == true);
    // the YouTube page also tells which videos come next (its playlist); the tablet's pick goes back to that page
    string? play = null;
    if (YouTubeTracker.ValidId(v)) { if (queue is not null) yt.UpdateQueue(YouTubeTracker.ParseQueue(queue)); play = yt.TakePlay(); }
    return Results.Json(new { pause, mirror = tab is { } mt && mirror.WantsTab(mt), play });
});
// Federano "Só ouvir": the tablet picked a video of the YouTube playlist; the YouTube page plays it at its next report
app.MapPost("/api/browser/playlist/play", (string? v, YouTubeTracker yt) =>
{
    if (!YouTubeTracker.ValidId(v) || !yt.Queue().Any(q => q.Id == v)) return Results.Json(new { ok = false, error = "Esse vídeo não está mais na lista." });
    yt.RequestPlay(v!);
    return Results.Json(new { ok = true });
});

// Federano mirroring: the tablet starts it, then pulls JPEG frames (long poll: waits for a frame newer than "after").
app.MapPost("/api/mirror/start", (int? tab, bool? resume, MirrorCapture mirror) =>
    mirror.Start(tab, resume == true) is { } error ? Results.Json(new { ok = false, error }) : Results.Json(new { ok = true, title = mirror.Title }));
// Federano extension: a JPEG frame of the locked tab's video (body, at most 3 MB).
app.MapPost("/api/mirror/push", async (int? tab, long? ts, bool? probe, HttpRequest req, MirrorCapture mirror, YouTubeTracker yt, CancellationToken ct) =>
{
    if (tab is not { } tb || !mirror.WantsTab(tb)) return Results.Json(new { mirror = false });
    // the answer carries the video's rectangle in that tab, so the tab capture crops to just the video
    var pr = yt.PageRectOf(tb);
    object? rect = pr is null ? null : new { fx = pr.Fx, fy = pr.Fy, fw = pr.Fw, fh = pr.Fh, ar = pr.Ar };
    if (probe == true) return Results.Json(new { mirror = true, rect, eco = mirror.Eco });
    if (req.Query.ContainsKey("src")) app.Logger.LogInformation("mirror stats: {Stats}", req.QueryString.Value);
    using var ms = new MemoryStream();
    await req.Body.CopyToAsync(ms, ct);
    if (ms.Length > 3_000_000) return Results.BadRequest();
    var ok = mirror.PushFrame(tb, ms.ToArray(), ts ?? 0);
    if (mirror.Latency.TakeSummary(TimeSpan.FromSeconds(3)) is { } lat) app.Logger.LogInformation("mirror latency: {Latency}", lat);
    return Results.Json(new { mirror = ok, rect, eco = mirror.Eco });
});
// Federano: the mirror's economy mode, switched on the tablet (fewer and smaller frames: less work for the PC)
app.MapPost("/api/mirror/eco", (bool? on, MirrorCapture mirror) => { mirror.Eco = on == true; return Results.Json(new { ok = true, eco = mirror.Eco }); });
// Federano: "ver no tablet?" pop-up. The tablet polls the offer and answers it.
app.MapGet("/api/mirror/offer", (MirrorOffers offers, MirrorCapture mirror) =>
    Results.Json(new { offer = offers.Current(), open = mirror.TakeOpenRequest(), title = mirror.Title }));
app.MapPost("/api/mirror/offer/answer", (string? id, bool? yes, MirrorOffers offers, MirrorCapture mirror) =>
{
    if (string.IsNullOrEmpty(id)) return Results.BadRequest();
    var error = offers.Answer(id, yes == true);
    return Results.Json(new { ok = error is null, error, mirror = yes == true && error is null, title = mirror.Title });
});
// the tablet's side of the latency: how long a frame takes to arrive and be shown there (ms)
app.MapPost("/api/mirror/tabletstats", (double? fetch, double? fps, MirrorCapture mirror) =>
{
    if (fetch is { } f) mirror.Latency.Add("tablet-download", (long)f);
    if (fps is { } p) app.Logger.LogInformation("mirror tablet: {Fps:0.0} fps", p);
    return Results.Json(new { ok = true });
});
// Federano: what the mirror's controls on the tablet show (play state, position, PC volume)
app.MapGet("/api/mirror/controls", (MediaMonitor media, AudioControl audio) =>
    Results.Json(new { media = media.Snapshot(), audio = audio.Current() }));
app.MapPost("/api/mirror/stop", (MirrorCapture mirror) => { mirror.Stop(); return Results.Json(new { ok = true }); });
app.MapGet("/api/mirror/frame", async (long? after, HttpResponse res, MirrorCapture mirror, CancellationToken ct) =>
{
    var f = await mirror.NextFrameAsync(after ?? 0, TimeSpan.FromSeconds(2), ct);
    // no new frame yet (a playlist loading the next video): a small JSON answer, so the tablet just asks again
    if (f is not { } frame) return mirror.Active ? Results.Json(new { wait = true }) : Results.StatusCode(410);
    res.Headers["X-Seq"] = frame.Seq.ToString(System.Globalization.CultureInfo.InvariantCulture);
    res.Headers.CacheControl = "no-store";
    return Results.Bytes(frame.Jpeg, "image/jpeg");
});

// Federano "Letra" page: what is playing, the artist's photo (Spotify) and the timed lyrics (LRCLIB). The lyrics are left
// out when the panel already has them ("have" = the song's key).
app.MapGet("/api/lyrics/now", async (string? have, bool? any, MediaMonitor media, LyricsService lyrics, SpotifyControl spotify, YouTubeTracker yt, CancellationToken ct) =>
{
    var m = media.Snapshot();
    // Federano "Só ouvir" (the video pop-up's third answer): a video on the PC shown as sound only, like a podcast
    if (any == true && m is { Title.Length: > 0 } && m.App != "Spotify")
    {
        var videoClock = yt.PositionFor(m.Title);
        var vkey = $"video|{m.App}|{m.Title}|{m.Artist}|{(m.DurMs + 500) / 1000}|{videoClock?.VideoId ?? "system"}";
        // the song's lyrics, found from the video's title; the YouTube picture in high quality when it is a YouTube video
        var (song, singer) = LyricsService.FromVideo(m.Title, m.Artist);
        object? vwords = null;
        var vpending = false;
        if (have != vkey && song.Length > 0)
        {
            var task = lyrics.GetVideoAsync(m.Title, m.Artist, m.DurMs);
            if (task.IsCompleted || await Task.WhenAny(task, Task.Delay(400, ct)) == task)
            {
                var r = await task;
                vwords = new { lines = r.Lines.Select(l => new { t = l.T, text = l.Text }), plain = r.Plain, instrumental = r.Instrumental, found = r.Found, trans = r.Trans, lang = r.Lang };
            }
            else vpending = true;
        }
        // Re-read after a lyric lookup: the reported clock should be as close as possible to this response.
        videoClock = yt.PositionFor(m.Title);
        var currentKey = $"video|{m.App}|{m.Title}|{m.Artist}|{(m.DurMs + 500) / 1000}|{videoClock?.VideoId ?? "system"}";
        if (currentKey != vkey) { vkey = currentKey; if (vwords is null) vpending = true; }
        if (videoClock is { } position) m = m with { PosMs = position.PosMs, Playing = position.Playing, SampledAt = System.Diagnostics.Stopwatch.GetTimestamp() };
        var image = yt.Current() is { } v && !string.IsNullOrEmpty(v.Title) && (m.Title.Contains(v.Title, StringComparison.OrdinalIgnoreCase) || v.Title.Contains(m.Title, StringComparison.OrdinalIgnoreCase))
            ? $"https://i.ytimg.com/vi/{v.VideoId}/maxresdefault.jpg" : null;
        return Results.Json(new { playing = true, key = vkey, kind = "video", media = m, image, song, singer,
            lyrics = vwords, pending = vpending, posOffsetMs = 0, clockSource = videoClock is null ? "system" : "youtube", extension = yt.ExtensionAlive || m.App != "Chrome" || !m.Playing,
            clockRate = videoClock?.PlaybackRate ?? 1, clockAdvancing = videoClock?.Advancing ?? m.Playing,
            clockAd = videoClock?.IsAd ?? false, clockVideoId = videoClock?.VideoId,
            queue = yt.Queue().Select(q => new { id = q.Id, name = q.Title, artist = q.Channel, yt = true }) });
    }
    // only Spotify: a video in the browser or another player leaves this page alone
    if (m is null || m.Title.Length == 0 || m.App != "Spotify") return Results.Json(new { playing = false, other = m?.App });
    var key = LyricsService.KeyOf(m.Title, m.Artist);
    // Federano: a podcast episode playing on Spotify gets its own screen (no lyrics to look for)
    if (m.App == "Spotify")
    {
        await Task.WhenAny(spotify.PlayingArtistImage(m.Title, ct), Task.Delay(250, ct));
        if (spotify.NowEpisode is { } ep && string.Equals(ep.Name, m.Title, StringComparison.OrdinalIgnoreCase))
            return Results.Json(new { playing = true, key, kind = "episode", media = m, episode = ep,
                lyrics = new { lines = Array.Empty<object>(), plain = "", instrumental = false, found = false }, pending = false, posOffsetMs = 0 });
    }
    if (lyrics.LastKey != key) { lyrics.LastKey = key; spotify.ForgetSnapshot(); }
    // Spotify's artist photo and queue are asked in parallel and waited for only briefly: a new song is answered at once,
    // and the photo and queue follow on the next call ("artistPending")
    string? artistImage = null;
    var artistPending = false;
    object[]? queue = null;
    if (m.App == "Spotify")
    {
        var imgTask = spotify.PlayingArtistImage(m.Title, ct);
        var snapTask = spotify.Snapshot(ct);
        await Task.WhenAny(Task.WhenAll(imgTask, snapTask), Task.Delay(250, ct));
        if (imgTask.IsCompletedSuccessfully) artistImage = imgTask.Result; else artistPending = true;
        var snap = snapTask.IsCompletedSuccessfully ? snapTask.Result : new System.Text.Json.Nodes.JsonObject();
        var next = (snap["queue"] as System.Text.Json.Nodes.JsonArray ?? []).Take(4)
            .Select(q => (Id: q?["id"]?.GetValue<string>(), Name: q?["name"]?.GetValue<string>() ?? "", Artist: q?["artist"]?.GetValue<string>() ?? ""))
            .ToArray();
        queue = next.Select(q => (object)new { id = q.Id, name = q.Name, artist = q.Artist }).ToArray();
        // the next two songs' lyrics and translation are fetched now, so a skip shows them at once
        foreach (var q in next.Take(2).Where(q => q.Name.Length > 0)) _ = lyrics.GetAsync(q.Name, q.Artist, "", 0);
    }
    // a new song answers at once (title, time, queue); its lyrics and translation follow on a later call ("pending")
    object? words = null;
    var pending = false;
    if (have != key)
    {
        var task = lyrics.GetAsync(m.Title, m.Artist, m.Album, m.DurMs);
        if (task.IsCompleted || await Task.WhenAny(task, Task.Delay(400, ct)) == task)
        {
            var r = await task;
            words = new { lines = r.Lines.Select(l => new { t = l.T, text = l.Text }), plain = r.Plain, instrumental = r.Instrumental, found = r.Found, trans = r.Trans, lang = r.Lang };
        }
        else pending = true;
    }
    // Windows reports some players' position late: the lyrics are timed by the player's own clock where we have it
    long? sample = null;
    if (m.App == "Spotify" && m.Playing && spotify.ProgressNow(m.Title) is { } sp) sample = sp - (m.PosMs + m.AgeMs);
    var posOffsetMs = m.App == "Spotify" ? lyrics.Offset(key, sample) : 0;
    return Results.Json(new { playing = true, key, kind = "track", media = m, artistImage, artistPending, queue, lyrics = words, pending, posOffsetMs });
});

app.MapGet("/api/art", (MediaMonitor media) =>
    media.Art is { } art ? Results.File(art.Bytes, art.Mime) : Results.NotFound());

app.MapPost("/api/media/{action}", async (string action, long? ms, MediaMonitor media, ControlDeck deck, CancellationToken ct) =>
{
    var outcome = await deck.RunWithMediaFocusAsync(async token =>
    {
        var sysSnapshot = media.Snapshot();
        if (await deck.TryControlRadioMediaCoreAsync(action, sysSnapshot, token) is { } radioHandled)
            return (Ok: radioHandled, Media: deck.EffectiveMedia(media.Snapshot()));
        var starting = action is "next" or "prev" || (action == "playpause" && sysSnapshot?.Playing != true);
        var ok = await media.Control(action, ms);
        if (ok && starting) deck.StopAllRadios();
        return (Ok: ok, Media: deck.EffectiveMedia(media.Snapshot()));
    }, ct);
    StateSignal.Poke();
    return outcome.Ok ? Results.Json(new { ok = true, media = outcome.Media }) : Results.BadRequest();
});

app.MapPost("/api/volume", (int? level, string? op, AudioControl audio) =>
{
    var ok = op switch
    {
        "mute" => audio.ToggleMute(),
        "up" => audio.Step(+5),
        "down" => audio.Step(-5),
        _ when level is { } l => audio.SetVolume(l),
        _ => false,
    };
    if (ok) StateSignal.Poke(); // the phone's other screens and widgets see it now, not at the next second
    return ok ? Results.Json(audio.Current()) : Results.BadRequest();
});

app.MapGet("/api/quotas", (QuotaMonitor q) => Results.Json(new { providers = q.Snapshot(), overview = q.Overview() }));

app.MapGet("/api/work", (SessionMonitor s, GitHubMonitor gh) => Results.Json(WorkFeed.Build(s, gh)));

app.MapGet("/api/proxy", (string? url, CancellationToken ct) => WidgetFeedProxy.FetchAsync(url, ct));

app.MapGet("/api/procs", (ProcessMonitor procs, int? top) =>
{
    var all = procs.Snapshot();
    return Results.Json(new { total = all.Sum(g => g.Count), groupCount = all.Count, groups = all.Take(Math.Clamp(top ?? 40, 1, 200)) });
});

app.MapGet("/api/procs/icon", (string name, ProcessMonitor procs) =>
    procs.Icon(name) is { } png ? Results.File(png, "image/png") : Results.NotFound());

app.MapGet("/api/procs/detail", (string name, ProcessMonitor procs) => Results.Json(procs.Detail(name)));

// All apps widget: the installed applications, their icons, and opening one by id (never by path).
app.MapGet("/api/apps", (AppCatalog apps) => Results.Json(new
{
    supported = AppCatalog.Supported,
    canOpen = AppCatalog.Supported && apps.OpenAllowed(),
    apps = apps.List().Select(a => new { id = a.Id, name = a.Name }),
}));
app.MapGet("/api/apps/icon", async (string id, AppCatalog apps, HttpResponse res, CancellationToken ct) =>
{
    if (await apps.IconAsync(id, ct) is not { } png) return Results.NotFound();
    res.Headers.CacheControl = "private, max-age=86400"; // icons do not change; the phone may keep them
    return Results.File(png, "image/png");
});
app.MapPost("/api/apps/open", (string id, AppCatalog apps) =>
    apps.Open(id) is { } error ? Results.BadRequest(new { error }) : Results.Ok(new { ok = true }));

// ?name=X ends every instance of X; ?pid=N ends one process together with its children.
app.MapPost("/api/procs/kill", (string? name, int? pid, ProcessMonitor procs, ConfigStore cfg) =>
{
    if (!cfg.Get().AllowKill())
        return Results.Json(new KillResult(0, 0, "Terminating processes is disabled in the settings"), statusCode: 403);
    var r = pid is { } id ? procs.KillPid(id) : procs.Kill(name ?? "");
    return r.Killed > 0 ? Results.Json(r) : Results.Json(r, statusCode: 409);
});

app.MapPost("/api/run/{id}", (string id, ConfigStore cfg, PushStore push, AudioControl audio, ILogger<Program> log) =>
    RunShortcutForPhone(cfg.Get(), id, log, push, audio));

// Real icon for a shortcut: an image the user uploaded (settings page) takes priority; otherwise its program's own
// icon, when its command is an actual file on disk. 404 when neither exists (shell addresses, protocol handlers,
// URLs, builtin: commands, and App Execution Alias stubs with no icon of their own), so the phone shows the emoji.
// upload=true: the upload only (see ShortcutIcons.Picture).
app.MapGet("/api/shortcuts/icon", (string id, bool? upload, ConfigStore cfg, ShortcutIconUploads icons, HttpResponse res) =>
{
    if (cfg.Get().Shortcuts.FirstOrDefault(s => s.Id == id) is not { } sc) return Results.NotFound();
    if (ShortcutIcons.Picture(sc, icons, upload == true) is not { } found) return Results.NotFound();
    res.Headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    res.Headers["X-Content-Type-Options"] = "nosniff";
    return Results.File(found.Bytes, found.ContentType);
});

// Uploads a custom icon for a shortcut (PNG, WEBP or SVG, 512 KB max); replaces any previous upload for it.
// Under /api/settings, not /api/shortcuts: local-only like the rest of the settings API, since over Wi-Fi the
// phone only ever needs to read an icon (GET /api/shortcuts/icon, above), never write one.
app.MapPost("/api/settings/shortcut-icon", (string id, HttpRequest req, ConfigStore cfg, ShortcutIconUploads icons) =>
    UploadShortcutIconAsync(id, req.Headers["X-Config-Version"], req.Body, req.ContentType, cfg, icons));

// Removes a shortcut's uploaded icon; it falls back to its auto-detected program icon, or the emoji.
app.MapDelete("/api/settings/shortcut-icon", (string id, HttpRequest req, ConfigStore cfg, ShortcutIconUploads icons) =>
{
    lock (IconCommit)
    {
        if (!cfg.Get().Shortcuts.Any(s => s.Id == id)) return Results.NotFound();
        if (cfg.VersionConflict(req.Headers["X-Config-Version"])) return Results.Json(new { error = ConfigStore.Conflict }, statusCode: StatusCodes.Status409Conflict);
        icons.Remove(id);
        cfg.Touch();
        return Results.Ok(new { version = cfg.VersionText });
    }
});

app.Lifetime.ApplicationStarted.Register(() =>
    app.Logger.LogInformation("PhoneBox agent {Version} ready on http://127.0.0.1:{Port} (config: {Path})", AppPaths.Version, Port, configPath));

app.Run();

// Restart requested from the settings page (e.g. Wi-Fi turned on): hand over to a fresh instance.
single.ReleaseMutex();
single.Dispose();
if (AppRestart.Requested && Environment.ProcessPath is { } exe)
{
    if (AppRestart.ServiceManaged(Environment.GetEnvironmentVariable, Environment.ProcessId, AppRestart.ParentName)) Environment.ExitCode = AppRestart.ServiceRestartCode;
    else System.Diagnostics.Process.Start(AppRestart.StartInfo(exe, args));
}

static void AddMonitor<T>(IServiceCollection s) where T : class, IHostedService
{
    s.AddSingleton<T>();
    s.AddHostedService(sp => sp.GetRequiredService<T>());
}

/// <summary>Body of POST /api/pair/claim.</summary>
internal sealed record PairClaim(string? Code);

public partial class Program
{
    internal static bool LanPortCollidesWithLocal(string json, int localPort)
    {
        try
        {
            using var doc = JsonDocument.Parse(json, new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true });
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return false;
            // ConfigStore.Save deserializes a repeated member (in any letter case) last-wins, so the last "lan" is the
            // one that gets saved; a last one that is not an object leaves Wi-Fi off
            var collides = false;
            foreach (var prop in doc.RootElement.EnumerateObject())
            {
                if (!prop.Name.Equals("lan", StringComparison.OrdinalIgnoreCase)) continue;
                collides = false;
                if (prop.Value.ValueKind != JsonValueKind.Object) continue;
                var enabled = false;
                var port = 8776;
                foreach (var lp in prop.Value.EnumerateObject())
                {
                    if (lp.Name.Equals("enabled", StringComparison.OrdinalIgnoreCase) && lp.Value.ValueKind is JsonValueKind.True or JsonValueKind.False)
                        enabled = lp.Value.GetBoolean();
                    else if (lp.Name.Equals("port", StringComparison.OrdinalIgnoreCase) && lp.Value.ValueKind == JsonValueKind.Number && lp.Value.TryGetInt32(out var p))
                        port = Math.Clamp(p, 1024, 65535);
                }
                collides = enabled && port == localPort;
            }
            return collides;
        }
        catch (JsonException) { }
        return false;
    }

    /// <summary>
    /// True when settings JSON gives the phone key and the webhook key the same value: every webhook sender would then
    /// hold the phone's key (Lan.AuthorizeRequest no longer trusts it as one). Checked on the settings page's save
    /// only, so other writes (a Note from the phone) still go through on a config that was edited by hand.
    /// </summary>
    internal static bool LanKeysShared(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json, new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true });
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return false;
            string? token = null, webhook = null;
            // last-wins for repeated members, like ConfigStore.Save; blank keys are replaced by new ones there
            foreach (var prop in doc.RootElement.EnumerateObject())
            {
                if (!prop.Name.Equals("lan", StringComparison.OrdinalIgnoreCase)) continue;
                token = webhook = null;
                if (prop.Value.ValueKind != JsonValueKind.Object) continue;
                foreach (var lp in prop.Value.EnumerateObject())
                {
                    var text = lp.Value.ValueKind == JsonValueKind.String ? lp.Value.GetString() : null;
                    if (lp.Name.Equals("token", StringComparison.OrdinalIgnoreCase)) token = text;
                    else if (lp.Name.Equals("webhookToken", StringComparison.OrdinalIgnoreCase)) webhook = text;
                }
            }
            return !string.IsNullOrWhiteSpace(token) && string.Equals(token, webhook, StringComparison.Ordinal);
        }
        catch (JsonException) { }
        return false;
    }

    internal static async Task<IResult> UploadShortcutIconAsync(
        string id, string? configVersion, Stream body, string? contentType, ConfigStore cfg, ShortcutIconUploads icons)
    {
        if (!cfg.Get().Shortcuts.Any(s => s.Id == id)) return Results.NotFound(new { error = "Unknown shortcut (save it once first)" });
        if (cfg.VersionConflict(configVersion)) return Results.Json(new { error = ConfigStore.Conflict }, statusCode: StatusCodes.Status409Conflict);
        var bytes = await ShortcutIconUploads.ReadBounded(body);
        // The body is read outside the lock; the checks, the write and the version bump are one step, so of two
        // uploads that started from the same version the second gets 409 instead of replacing the first one's icon.
        lock (IconCommit)
        {
            if (cfg.VersionConflict(configVersion)) return Results.Json(new { error = ConfigStore.Conflict }, statusCode: StatusCodes.Status409Conflict);
            if (!cfg.Get().Shortcuts.Any(s => s.Id == id)) return Results.NotFound(new { error = "Unknown shortcut (save it once first)" });
            var err = icons.Save(id, contentType, bytes);
            if (err is not null) return Results.BadRequest(new { error = err });
            if (!cfg.Get().Shortcuts.Any(s => s.Id == id))
            {
                icons.Cleanup(() => cfg.Get().Shortcuts.Select(s => s.Id));
                return cfg.VersionConflict(configVersion)
                    ? Results.Json(new { error = ConfigStore.Conflict }, statusCode: StatusCodes.Status409Conflict)
                    : Results.NotFound(new { error = "Unknown shortcut (save it once first)" });
            }
            cfg.Touch();
            return Results.Ok(new { version = cfg.VersionText });
        }
    }

    /// <summary>
    /// Serializes the writes that move <see cref="ConfigStore.Version"/> for shortcut icons (upload, removal) with the
    /// settings save. Taken before the icon store's own lock, never inside it (its cleanup reads the settings).
    /// </summary>
    internal static readonly Lock IconCommit = new();

    /// <summary>
    /// POST /api/pair/claim. Wi-Fi is checked again once the body has arrived, with the settings that answer the claim:
    /// a claim still waiting for its body when Wi-Fi is turned off is refused and does not use up the code.
    /// </summary>
    internal static async Task<IResult> ClaimPairingAsync(HttpRequest req, ConfigStore cfg, PairingCodes codes,
        System.Security.Cryptography.X509Certificates.X509Certificate2? lanCert, int lanPort, ILogger log)
    {
        if (!cfg.Get().Lan.Enabled || lanCert is null || req.ContentLength is > 1024) return Results.StatusCode(StatusCodes.Status403Forbidden);
        var code = await PairingCodes.ReadClaimCodeAsync(req);
        var lan = cfg.Get().Lan;
        if (!lan.Enabled || code is null || !codes.Claim(code, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()))
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        log.LogInformation("phone paired over Wi-Fi ({Model})", req.Headers["X-PhoneBox-Model"].ToString());
        return Results.Json(new
        {
            enabled = true,
            pc = Environment.MachineName,
            port = lanPort,
            token = lan.Token,
            fingerprint = Lan.Fingerprint(lanCert),
            hosts = Lan.Addresses(),
        });
    }

    /// <summary>
    /// POST /api/run/{id}. Why a shortcut failed stays in the agent log: an exception text can carry the configured
    /// command, its arguments, a key sequence or a working folder (Process.Start names the program and the folder).
    /// </summary>
    internal static IResult RunShortcutForPhone(AgentConfig cfg, string id, ILogger log, PushStore push, AudioControl audio) =>
        Shortcuts.Run(cfg, id, log, push, audio) is { } error ? Results.Problem(HintOrGeneric(error)) : Results.Ok();

    /// <summary>
    /// What the phone may see of a failed shortcut: an error can carry configured command text, so only the agent's own
    /// fixed hint (it tells the user what to do) goes through as it is; anything else becomes a generic message.
    /// </summary>
    internal static string HintOrGeneric(string error) =>
        error.Contains(KeySender.AccessibilityHint, StringComparison.Ordinal)
            ? KeySender.AccessibilityHint
            : "The shortcut failed. The agent log on the computer has the details.";
}

