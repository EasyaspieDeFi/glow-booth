// Pairs (bonds) a GoPro with Windows over Bluetooth LE. GoPro cameras only accept remote-control
// commands over an encrypted link, so Web Bluetooth's GATT writes fail with an authentication error
// until Windows has paired with the camera. Built with the .NET Framework compiler (see build.cmd).
//
//   gopro-pair scan   [seconds]          list GoPros in range (and already-paired ones)
//   gopro-pair pair   [name] [seconds]   pair the first GoPro in pairing mode (or the one named)
//   gopro-pair repair [name] [seconds]   forget the camera in Windows, then pair it again
//   gopro-pair unpair [name]             forget paired GoPros
// Every result is one JSON object per line on stdout.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading;
using Windows.Devices.Bluetooth;
using Windows.Devices.Enumeration;

static class GoProPair
{
    const string BleProtocol = "System.Devices.Aep.ProtocolId:=\"{bb7bb05e-5972-42b5-94fc-76eaa7084d49}\"";
    static readonly string[] Props = { "System.Devices.Aep.IsPaired", "System.Devices.Aep.DeviceAddress", "System.Devices.Aep.SignalStrength", "System.Devices.Aep.IsPresent", "System.Devices.Aep.CanPair" };

    static string Q(string s)
    {
        if (s == null) return "null";
        var b = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < 32) b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }
    // Blocks on a WinRT async call (the .NET Framework compiler can't await WinRT types without the SDK).
    static T Wait<T>(Windows.Foundation.IAsyncOperation<T> op)
    {
        while (op.Status == Windows.Foundation.AsyncStatus.Started) Thread.Sleep(20);
        if (op.Status != Windows.Foundation.AsyncStatus.Completed) throw op.ErrorCode ?? new OperationCanceledException();
        return op.GetResults();
    }
    static void Out(string json) { Console.Out.WriteLine(json); Console.Out.Flush(); }
    static object Prop(DeviceInformation d, string k) { object v; return d.Properties.TryGetValue(k, out v) ? v : null; }
    static bool IsPresent(DeviceInformation d) { var v = Prop(d, "System.Devices.Aep.IsPresent"); return v is bool && (bool)v; }
    static int Rssi(DeviceInformation d) { var v = Prop(d, "System.Devices.Aep.SignalStrength"); return v == null ? -200 : Convert.ToInt32(v); }
    static bool IsGoPro(string name) { return name != null && name.IndexOf("gopro", StringComparison.OrdinalIgnoreCase) >= 0; }
    static bool Matches(DeviceInformation d, string filter)
    {
        if (!IsGoPro(d.Name)) return false;
        return string.IsNullOrEmpty(filter) || d.Name.IndexOf(filter, StringComparison.OrdinalIgnoreCase) >= 0;
    }
    static string Describe(DeviceInformation d)
    {
        return "{\"id\":" + Q(d.Id) + ",\"name\":" + Q(d.Name) + ",\"address\":" + Q(Convert.ToString(Prop(d, "System.Devices.Aep.DeviceAddress")))
            + ",\"paired\":" + (d.Pairing.IsPaired ? "true" : "false") + ",\"rssi\":" + (Prop(d, "System.Devices.Aep.SignalStrength") ?? "null") + "}";
    }

    // Watches Bluetooth LE advertisements (and paired devices) for the given time.
    static List<DeviceInformation> Watch(string filter, int seconds, bool stopOnUnpaired)
    {
        var found = new Dictionary<string, DeviceInformation>();
        var gate = new object();
        var done = new ManualResetEventSlim(false);
        var w = DeviceInformation.CreateWatcher(BleProtocol, Props, DeviceInformationKind.AssociationEndpoint);
        w.Added += (s, d) =>
        {
            lock (gate)
            {
                found[d.Id] = d;
                if (stopOnUnpaired && Matches(d, filter) && !d.Pairing.IsPaired) done.Set();
            }
        };
        w.Updated += (s, u) =>
        {
            lock (gate)
            {
                DeviceInformation d;
                if (found.TryGetValue(u.Id, out d))
                {
                    d.Update(u);
                    if (stopOnUnpaired && Matches(d, filter) && !d.Pairing.IsPaired) done.Set();
                }
            }
        };
        w.EnumerationCompleted += (s, o) => { };
        w.Start();
        // Stop early once a camera in pairing range shows up, or (after a few seconds) an already-paired one that is on.
        var until = DateTime.UtcNow.AddSeconds(seconds);
        var grace = DateTime.UtcNow.AddSeconds(6);
        while (DateTime.UtcNow < until && !done.IsSet)
        {
            Thread.Sleep(250);
            if (stopOnUnpaired && DateTime.UtcNow > grace)
                lock (gate) if (found.Values.Any(d => Matches(d, filter) && d.Pairing.IsPaired && IsPresent(d))) break;
        }
        try { w.Stop(); } catch { }
        lock (gate) return found.Values.Where(d => Matches(d, filter)).ToList();
    }

    static string PairOne(DeviceInformation d)
    {
        var custom = d.Pairing.Custom;
        custom.PairingRequested += (s, a) =>
        {
            // GoPro uses "Just Works" pairing; accept whatever Windows offers that needs no PIN typing.
            Console.Error.WriteLine("pairing kind: " + a.PairingKind);
            if (a.PairingKind == DevicePairingKinds.ProvidePin) a.Accept("0000");
            else a.Accept();
        };
        var kinds = DevicePairingKinds.ConfirmOnly | DevicePairingKinds.ConfirmPinMatch | DevicePairingKinds.DisplayPin | DevicePairingKinds.ProvidePin;
        // Some firmware refuses one protection level but bonds at another, so try them in turn.
        var levels = new[] { DevicePairingProtectionLevel.Encryption, DevicePairingProtectionLevel.Default, DevicePairingProtectionLevel.None };
        string status = "Failed";
        foreach (var level in levels)
        {
            DevicePairingResult r = Wait(custom.PairAsync(kinds, level));
            status = r.Status.ToString();
            Console.Error.WriteLine("level " + level + ": " + status);
            if (r.Status == DevicePairingResultStatus.Paired || r.Status == DevicePairingResultStatus.AlreadyPaired) return status;
        }
        return status;
    }

    static int Unpair(string filter)
    {
        var sel = BluetoothLEDevice.GetDeviceSelectorFromPairingState(true);
        var list = Wait(DeviceInformation.FindAllAsync(sel));
        int n = 0;
        foreach (var d in list)
        {
            if (!Matches(d, filter)) continue;
            var r = Wait(d.Pairing.UnpairAsync());
            Out("{\"unpaired\":" + Q(d.Name) + ",\"status\":" + Q(r.Status.ToString()) + "}");
            n++;
        }
        return n;
    }

    static int Run(string[] args)
    {
        string cmd = args.Length > 0 ? args[0].ToLowerInvariant() : "scan";
        string filter = args.Length > 1 && args[1] != "*" ? args[1] : "";
        int seconds = 20;
        if (args.Length > 2) int.TryParse(args[2], out seconds);
        if (cmd == "scan" && args.Length > 1) { int.TryParse(args[1], out seconds); filter = ""; if (seconds <= 0) seconds = 8; }

        if (cmd == "scan")
        {
            var all = Watch(filter, seconds, false);
            Out("{\"ok\":true,\"devices\":[" + string.Join(",", all.Select(Describe)) + "]}");
            return 0;
        }
        if (cmd == "unpair")
        {
            int n = Unpair(filter);
            Out("{\"ok\":true,\"count\":" + n + "}");
            return 0;
        }
        if (cmd == "pair" || cmd == "repair")
        {
            if (cmd == "repair") Unpair(filter);
            var list = Watch(filter, seconds, true);
            var target = list.Where(d => !d.Pairing.IsPaired).OrderByDescending(Rssi).FirstOrDefault();
            var paired = list.Where(d => d.Pairing.IsPaired).OrderByDescending(d => IsPresent(d) ? 1 : 0).ThenByDescending(Rssi).FirstOrDefault();
            if (target == null)
            {
                if (paired != null) { Out("{\"ok\":true,\"status\":\"AlreadyPaired\",\"device\":" + Describe(paired) + "}"); return 0; }
                Out("{\"ok\":false,\"status\":\"NotFound\",\"error\":\"No GoPro in pairing mode was found nearby.\"}");
                return 2;
            }
            string status = PairOne(target);
            bool ok = status == "Paired" || status == "AlreadyPaired";
            // A camera that is on but not in pairing mode refuses; fall back to one Windows already knows.
            if (!ok && paired != null && IsPresent(paired)) { Out("{\"ok\":true,\"status\":\"AlreadyPaired\",\"device\":" + Describe(paired) + ",\"refused\":" + Describe(target) + "}"); return 0; }
            Out("{\"ok\":" + (ok ? "true" : "false") + ",\"status\":" + Q(status) + ",\"device\":" + Describe(target) + "}");
            return ok ? 0 : 3;
        }
        Out("{\"ok\":false,\"error\":\"Unknown command\"}");
        return 1;
    }

    static int Main(string[] args)
    {
        try { return Run(args); }
        catch (Exception e)
        {
            Out("{\"ok\":false,\"error\":" + Q(e.GetType().Name + ": " + e.Message) + "}");
            return 1;
        }
    }
}
