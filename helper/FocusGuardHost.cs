// Focus Mode local helper for OpenChamber.
// One windowless executable with five jobs:
//   start     - begin the fixed 8-hour lock (idempotent), wake guards, schedule end
//   finalize  - end the lock if its time has come (idempotent)
//   register  - register the native-messaging host for Chrome and Edge (HKCU)
//   native    - stay connected to a browser guard and push state changes
//   status    - print current state and paths (diagnostics/tests)
// Built with the .NET Framework compiler that ships with Windows; no runtime install.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace OpenChamber.FocusMode
{
    internal static class Program
    {
        internal const string NativeHostName = "com.openchamber.focus_mode";
        internal const string ExtensionId = "nmohacpfhmojiodgiaefnhcmpipljgim";
        internal const string HostVersion = "1.0.0";
        internal const long DefaultDurationMs = 8L * 60L * 60L * 1000L;

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool MoveFileEx(string existingFile, string newFile, int flags);

        private const int MOVEFILE_REPLACE_EXISTING = 0x1;
        private const int MOVEFILE_WRITE_THROUGH = 0x8;

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                string mode = args.Length > 0 ? args[0].Trim().ToLowerInvariant() : "native";
                if (mode == "native" || mode.StartsWith("chrome-extension://", StringComparison.Ordinal))
                {
                    return NativeHost.Run();
                }
                if (mode == "start")
                {
                    WriteJson(Ops.Start());
                    return 0;
                }
                if (mode == "finalize")
                {
                    WriteJson(Ops.FinalizeDue());
                    return 0;
                }
                if (mode == "register")
                {
                    WriteJson(Ops.Register());
                    return 0;
                }
                if (mode == "unregister")
                {
                    WriteJson(Ops.Unregister());
                    return 0;
                }
                if (mode == "status")
                {
                    WriteJson(Ops.Status());
                    return 0;
                }
                WriteJson(Ops.Error("Unknown mode: " + mode));
                return 0;
            }
            catch (Exception ex)
            {
                WriteJson(Ops.Error(ex.Message));
                return 1;
            }
        }

        // Used by CLI modes only. NativeHost keeps its stdout stream open for its lifetime.
        internal static void WriteJson(object value)
        {
            try
            {
                string json = new JavaScriptSerializer().Serialize(value);
                byte[] bytes = new UTF8Encoding(false).GetBytes(json + "\n");
                using (Stream stdout = Console.OpenStandardOutput())
                {
                    stdout.Write(bytes, 0, bytes.Length);
                    stdout.Flush();
                }
            }
            catch
            {
                // A windowless process may have no stdout when launched by Task Scheduler.
            }
        }

        internal static void AtomicWrite(string path, byte[] bytes)
        {
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }
            string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllBytes(tmp, bytes);
            if (!MoveFileEx(tmp, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
            {
                try
                {
                    File.Copy(tmp, path, true);
                }
                finally
                {
                    try { File.Delete(tmp); } catch { }
                }
            }
        }
    }

    internal sealed class ProcessResult
    {
        public int ExitCode;
        public string StdOut;
        public string StdErr;
    }

    internal static class Ops
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        public static Dictionary<string, object> Error(string message)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = false;
            result["error"] = message ?? "Unknown error";
            return result;
        }

        public static string DataDir()
        {
            string over = Environment.GetEnvironmentVariable("FOCUS_MODE_DATA_DIR");
            string dir;
            if (!string.IsNullOrWhiteSpace(over))
            {
                dir = over.Trim();
            }
            else
            {
                dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FocusMode");
            }
            dir = Path.GetFullPath(dir);
            Directory.CreateDirectory(dir);
            return dir;
        }

        public static long Now()
        {
            return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        }

        private static string Sha(string text)
        {
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(text));
                return BitConverter.ToString(hash).Replace("-", "").ToLowerInvariant();
            }
        }

        private static string KernelBase()
        {
            string dir = Path.GetFullPath(DataDir()).TrimEnd('\\', '/').ToLowerInvariant();
            return "Local\\OpenChamberFocusMode_" + Sha(dir).Substring(0, 12);
        }

        public static string StateFilePath()
        {
            return Path.Combine(DataDir(), "state.json");
        }

        private static string GuardFilePath(string browser)
        {
            return Path.Combine(DataDir(), "guards", browser + ".json");
        }

        private static long DurationMs()
        {
            string over = Environment.GetEnvironmentVariable("FOCUS_MODE_DURATION_MS");
            long value;
            if (!string.IsNullOrWhiteSpace(over) && long.TryParse(over.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out value) && value > 0)
            {
                return value;
            }
            return Program.DefaultDurationMs;
        }

        private static bool NoTask()
        {
            return Environment.GetEnvironmentVariable("FOCUS_MODE_NO_TASK") == "1";
        }

        private static string TaskName()
        {
            string over = Environment.GetEnvironmentVariable("FOCUS_MODE_TASK_NAME");
            return string.IsNullOrWhiteSpace(over) ? "OpenChamber Focus Mode End" : over.Trim();
        }

        public static long? ToNullableLong(object value)
        {
            if (value == null) return null;
            if (value is long) return (long)value;
            if (value is int) return (long)(int)value;
            if (value is double) return (long)Math.Round((double)value);
            long parsed;
            if (long.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed))
            {
                return parsed;
            }
            return null;
        }

        public static bool ToBool(object value)
        {
            if (value == null) return false;
            if (value is bool) return (bool)value;
            bool parsed;
            return bool.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), out parsed) && parsed;
        }

        public static Dictionary<string, object> EmptyState()
        {
            Dictionary<string, object> state = new Dictionary<string, object>();
            state["version"] = 1;
            state["active"] = false;
            state["startedAt"] = null;
            state["endsAt"] = null;
            state["endedAt"] = null;
            state["durationMs"] = Program.DefaultDurationMs;
            state["sessionId"] = null;
            return state;
        }

        public static Dictionary<string, object> NormalizeState(object raw)
        {
            Dictionary<string, object> source = raw as Dictionary<string, object>;
            if (source == null)
            {
                return EmptyState();
            }
            Dictionary<string, object> state = new Dictionary<string, object>();
            state["version"] = 1;
            state["active"] = GetBool(source, "active");
            state["startedAt"] = GetLong(source, "startedAt");
            state["endsAt"] = GetLong(source, "endsAt");
            state["endedAt"] = GetLong(source, "endedAt");
            long duration = GetLong(source, "durationMs") ?? Program.DefaultDurationMs;
            if (duration <= 0) duration = Program.DefaultDurationMs;
            state["durationMs"] = duration;
            object sid;
            state["sessionId"] = source.TryGetValue("sessionId", out sid) && sid != null ? Convert.ToString(sid, CultureInfo.InvariantCulture) : null;
            return state;
        }

        private static bool GetBool(Dictionary<string, object> source, string key)
        {
            object value;
            return source.TryGetValue(key, out value) && ToBool(value);
        }

        private static long? GetLong(Dictionary<string, object> source, string key)
        {
            object value;
            if (!source.TryGetValue(key, out value)) return null;
            return ToNullableLong(value);
        }

        public static bool IsActiveAt(Dictionary<string, object> state, long now)
        {
            if (!ToBool(state["active"])) return false;
            long? endsAt = ToNullableLong(state["endsAt"]);
            return endsAt.HasValue && endsAt.Value > now;
        }

        public static string StateKey(Dictionary<string, object> state)
        {
            return string.Join("|", new string[]
            {
                Convert.ToString(state["active"], CultureInfo.InvariantCulture),
                Convert.ToString(state["startedAt"] ?? "", CultureInfo.InvariantCulture),
                Convert.ToString(state["endsAt"] ?? "", CultureInfo.InvariantCulture),
                Convert.ToString(state["endedAt"] ?? "", CultureInfo.InvariantCulture),
                Convert.ToString(state["durationMs"] ?? "", CultureInfo.InvariantCulture),
                Convert.ToString(state["sessionId"] ?? "", CultureInfo.InvariantCulture)
            });
        }

        public static Dictionary<string, object> ReadState()
        {
            string path = StateFilePath();
            try
            {
                if (File.Exists(path))
                {
                    string text = File.ReadAllText(path, Encoding.UTF8);
                    object raw = Json.DeserializeObject(text);
                    return NormalizeState(raw);
                }
            }
            catch
            {
                // A torn or unreadable file is treated as "off"; writes are atomic.
            }
            return EmptyState();
        }

        public static void WriteState(Dictionary<string, object> state)
        {
            byte[] bytes = new UTF8Encoding(false).GetBytes(Json.Serialize(state));
            Program.AtomicWrite(StateFilePath(), bytes);
        }

        private static Mutex CreateStateMutex()
        {
            return new Mutex(false, KernelBase() + "_State");
        }

        public static void SignalWake()
        {
            try
            {
                using (Semaphore sem = new Semaphore(0, int.MaxValue, KernelBase() + "_Wake"))
                {
                    try { sem.Release(64); }
                    catch (SemaphoreFullException) { }
                }
            }
            catch
            {
                // Waking is best effort; guards also re-read state on hello and at end time.
            }
        }

        public static Semaphore OpenWakeSemaphore()
        {
            return new Semaphore(0, int.MaxValue, KernelBase() + "_Wake");
        }

        private static Dictionary<string, object> StartResult(Dictionary<string, object> state, bool changed, bool? scheduled, string scheduleError)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["changed"] = changed;
            result["state"] = state;
            if (scheduled.HasValue) result["scheduledTask"] = scheduled.Value;
            if (!string.IsNullOrEmpty(scheduleError)) result["scheduleError"] = scheduleError;
            return result;
        }

        public static Dictionary<string, object> Start()
        {
            using (Mutex mutex = CreateStateMutex())
            {
                bool owned = false;
                try
                {
                    try { owned = mutex.WaitOne(10000); }
                    catch (AbandonedMutexException) { owned = true; }
                    if (!owned) return Error("Timed out waiting for Focus Mode state.");

                    long now = Now();
                    Dictionary<string, object> current = ReadState();
                    if (IsActiveAt(current, now))
                    {
                        // Already locked: never reset, extend or shorten the running session.
                        return StartResult(current, false, null, null);
                    }

                    long duration = DurationMs();
                    long endsAt = now + duration;
                    Dictionary<string, object> next = new Dictionary<string, object>();
                    next["version"] = 1;
                    next["active"] = true;
                    next["startedAt"] = now;
                    next["endsAt"] = endsAt;
                    next["endedAt"] = null;
                    next["durationMs"] = duration;
                    next["sessionId"] = Guid.NewGuid().ToString("N");
                    WriteState(next);

                    bool scheduled = false;
                    string scheduleError = null;
                    if (!NoTask())
                    {
                        try
                        {
                            EnsureEndTask(endsAt);
                            scheduled = true;
                        }
                        catch (Exception ex)
                        {
                            scheduleError = ex.Message;
                        }
                    }
                    SignalWake();
                    return StartResult(next, true, scheduled, scheduleError);
                }
                finally
                {
                    if (owned)
                    {
                        try { mutex.ReleaseMutex(); } catch { }
                    }
                }
            }
        }

        public static Dictionary<string, object> FinalizeDue()
        {
            bool changed = false;
            Dictionary<string, object> state;
            using (Mutex mutex = CreateStateMutex())
            {
                bool owned = false;
                try
                {
                    try { owned = mutex.WaitOne(10000); }
                    catch (AbandonedMutexException) { owned = true; }
                    if (!owned) return Error("Timed out waiting for Focus Mode state.");

                    long now = Now();
                    state = ReadState();
                    if (ToBool(state["active"]) && !IsActiveAt(state, now))
                    {
                        state["active"] = false;
                        state["endedAt"] = now;
                        WriteState(state);
                        changed = true;
                        if (!NoTask())
                        {
                            try { DeleteEndTask(); } catch { }
                        }
                    }
                }
                finally
                {
                    if (owned)
                    {
                        try { mutex.ReleaseMutex(); } catch { }
                    }
                }
            }
            if (changed)
            {
                SignalWake();
            }
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["changed"] = changed;
            result["state"] = state;
            return result;
        }

        private static ProcessResult RunProcess(string fileName, string arguments)
        {
            ProcessStartInfo info = new ProcessStartInfo(fileName, arguments);
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.WindowStyle = ProcessWindowStyle.Hidden;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            using (Process process = new Process())
            {
                process.StartInfo = info;
                process.Start();
                string stdout = process.StandardOutput.ReadToEnd();
                string stderr = process.StandardError.ReadToEnd();
                if (!process.WaitForExit(15000))
                {
                    try { process.Kill(); } catch { }
                    throw new Exception("schtasks timed out");
                }
                ProcessResult result = new ProcessResult();
                result.ExitCode = process.ExitCode;
                result.StdOut = stdout;
                result.StdErr = stderr;
                return result;
            }
        }

        private static string TaskXml(long endsAt)
        {
            DateTime local = DateTimeOffset.FromUnixTimeMilliseconds(endsAt).LocalDateTime;
            string boundary = local.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture);
            string exe = Assembly.GetExecutingAssembly().Location;
            string sid = WindowsIdentity.GetCurrent().User.Value;
            StringBuilder xml = new StringBuilder();
            xml.Append("<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n");
            xml.Append("<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">\r\n");
            xml.Append("  <RegistrationInfo><Description>Ends the OpenChamber Focus Mode lock.</Description></RegistrationInfo>\r\n");
            xml.Append("  <Triggers><TimeTrigger><StartBoundary>" + boundary + "</StartBoundary><Enabled>true</Enabled></TimeTrigger></Triggers>\r\n");
            xml.Append("  <Principals><Principal id=\"Author\"><UserId>" + SecurityElement.Escape(sid) + "</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>\r\n");
            xml.Append("  <Settings>\r\n");
            xml.Append("    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\r\n");
            xml.Append("    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\r\n");
            xml.Append("    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\r\n");
            xml.Append("    <AllowHardTerminate>true</AllowHardTerminate>\r\n");
            xml.Append("    <StartWhenAvailable>true</StartWhenAvailable>\r\n");
            xml.Append("    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>\r\n");
            xml.Append("    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>\r\n");
            xml.Append("    <AllowStartOnDemand>true</AllowStartOnDemand>\r\n");
            xml.Append("    <Enabled>true</Enabled>\r\n");
            xml.Append("    <Hidden>true</Hidden>\r\n");
            xml.Append("    <RunOnlyIfIdle>false</RunOnlyIfIdle>\r\n");
            xml.Append("    <WakeToRun>false</WakeToRun>\r\n");
            xml.Append("    <ExecutionTimeLimit>PT5M</ExecutionTimeLimit>\r\n");
            xml.Append("    <Priority>7</Priority>\r\n");
            xml.Append("  </Settings>\r\n");
            xml.Append("  <Actions Context=\"Author\"><Exec><Command>" + SecurityElement.Escape(exe) + "</Command><Arguments>finalize</Arguments></Exec></Actions>\r\n");
            xml.Append("</Task>\r\n");
            return xml.ToString();
        }

        private static void EnsureEndTask(long endsAt)
        {
            string dataDir = DataDir();
            string xmlPath = Path.Combine(dataDir, "end-task.xml");
            File.WriteAllText(xmlPath, TaskXml(endsAt), Encoding.Unicode);
            string args = string.Format(CultureInfo.InvariantCulture, "/Create /TN \"{0}\" /XML \"{1}\" /F", TaskName(), xmlPath);
            ProcessResult result = RunProcess("schtasks.exe", args);
            try { File.Delete(xmlPath); } catch { }
            if (result.ExitCode != 0)
            {
                string detail = (result.StdErr ?? "").Trim();
                if (detail.Length == 0) detail = (result.StdOut ?? "").Trim();
                throw new Exception("Could not schedule the automatic end (" + result.ExitCode + ")" + (detail.Length > 0 ? ": " + detail : "."));
            }
        }

        private static void DeleteEndTask()
        {
            string args = string.Format(CultureInfo.InvariantCulture, "/Delete /TN \"{0}\" /F", TaskName());
            RunProcess("schtasks.exe", args);
        }

        private static bool NoRegistry()
        {
            return Environment.GetEnvironmentVariable("FOCUS_MODE_NO_REGISTRY") == "1";
        }

        public static Dictionary<string, object> Register()
        {
            string dataDir = DataDir();
            string exe = Assembly.GetExecutingAssembly().Location;
            string manifestPath = Path.Combine(dataDir, Program.NativeHostName + ".json");
            Dictionary<string, object> manifest = new Dictionary<string, object>();
            manifest["name"] = Program.NativeHostName;
            manifest["description"] = "OpenChamber Focus Mode local helper";
            manifest["path"] = exe;
            manifest["type"] = "stdio";
            manifest["allowed_origins"] = new string[] { "chrome-extension://" + Program.ExtensionId + "/" };
            byte[] json = new UTF8Encoding(false).GetBytes(Json.Serialize(manifest));
            Program.AtomicWrite(manifestPath, json);

            bool writeRegistry = !NoRegistry();
            if (writeRegistry)
            {
                using (RegistryKey chrome = Registry.CurrentUser.CreateSubKey(@"Software\Google\Chrome\NativeMessagingHosts\" + Program.NativeHostName))
                {
                    chrome.SetValue("", manifestPath, RegistryValueKind.String);
                }
                using (RegistryKey edge = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Edge\NativeMessagingHosts\" + Program.NativeHostName))
                {
                    edge.SetValue("", manifestPath, RegistryValueKind.String);
                }
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["manifestPath"] = manifestPath;
            result["helperPath"] = exe;
            result["extensionId"] = Program.ExtensionId;
            result["chrome"] = writeRegistry;
            result["edge"] = writeRegistry;
            result["registrySkipped"] = !writeRegistry;
            return result;
        }

        private static bool RegistryPointsTo(string keyPath, string manifestPath)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(keyPath, false))
                {
                    if (key == null) return false;
                    object value = key.GetValue("");
                    return value is string && string.Equals((string)value, manifestPath, StringComparison.OrdinalIgnoreCase);
                }
            }
            catch
            {
                return false;
            }
        }

        public static Dictionary<string, object> Unregister()
        {
            string dataDir = DataDir();
            string manifestPath = Path.Combine(dataDir, Program.NativeHostName + ".json");
            string[] keys = new string[]
            {
                @"Software\Google\Chrome\NativeMessagingHosts\" + Program.NativeHostName,
                @"Software\Microsoft\Edge\NativeMessagingHosts\" + Program.NativeHostName
            };
            if (!NoRegistry())
            {
                // Only remove registrations that point at this data folder. This keeps
                // test or temporary data folders from ever unregistering a real setup.
                foreach (string keyPath in keys)
                {
                    if (RegistryPointsTo(keyPath, manifestPath))
                    {
                        Registry.CurrentUser.DeleteSubKeyTree(keyPath, false);
                    }
                }
            }
            try { if (File.Exists(manifestPath)) File.Delete(manifestPath); } catch { }
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["removed"] = true;
            return result;
        }

        public static Dictionary<string, object> Status()
        {
            string dataDir = DataDir();
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["dataDir"] = dataDir;
            result["helperPath"] = Assembly.GetExecutingAssembly().Location;
            result["taskName"] = TaskName();
            result["now"] = Now();
            result["state"] = ReadState();
            return result;
        }

        public static void UpdateGuard(string browser, string extVersion)
        {
            if (browser != "chrome" && browser != "edge") return;
            try
            {
                string path = GuardFilePath(browser);
                Dictionary<string, object> existing = null;
                try
                {
                    if (File.Exists(path))
                    {
                        existing = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(path, Encoding.UTF8));
                    }
                }
                catch
                {
                    existing = null;
                }
                long now = Now();
                object firstSeen = existing != null && existing.ContainsKey("firstSeenAt") ? ToNullableLong(existing["firstSeenAt"]) : null;
                if (firstSeen == null) firstSeen = now;
                Dictionary<string, object> marker = new Dictionary<string, object>();
                marker["browser"] = browser;
                marker["hostVersion"] = Program.HostVersion;
                marker["extVersion"] = extVersion ?? "";
                marker["firstSeenAt"] = firstSeen;
                marker["lastSeenAt"] = now;
                Program.AtomicWrite(path, new UTF8Encoding(false).GetBytes(Json.Serialize(marker)));
            }
            catch
            {
                // A marker is only setup bookkeeping; never break blocking because of it.
            }
        }
    }

    internal static class NativeHost
    {
        private static Stream _stdin;
        private static Stream _stdout;
        private static readonly object WriteLock = new object();
        private static readonly object StateLock = new object();
        private static readonly AutoResetEvent Inbox = new AutoResetEvent(false);
        private static readonly ManualResetEvent Stop = new ManualResetEvent(false);
        private static string _browser = "unknown";
        private static string _extVersion = "";
        private static bool _hello = false;

        public static int Run()
        {
            _stdin = Console.OpenStandardInput();
            _stdout = Console.OpenStandardOutput();

            Thread reader = new Thread(ReaderLoop);
            reader.IsBackground = true;
            reader.Start();

            using (Semaphore wake = Ops.OpenWakeSemaphore())
            {
                string lastKey = null;
                while (true)
                {
                    Dictionary<string, object> state = Ops.ReadState();
                    long now = Ops.Now();
                    if (Ops.ToBool(state["active"]) && !Ops.IsActiveAt(state, now))
                    {
                        Ops.FinalizeDue();
                        state = Ops.ReadState();
                        now = Ops.Now();
                    }

                    bool hello;
                    string browser;
                    string extVersion;
                    lock (StateLock)
                    {
                        hello = _hello;
                        browser = _browser;
                        extVersion = _extVersion;
                    }

                    if (hello)
                    {
                        string key = Ops.StateKey(state);
                        if (key != lastKey)
                        {
                            // Write the setup marker before handing the state to the guard,
                            // so the strip can see the guard as soon as the browser does.
                            Ops.UpdateGuard(browser, extVersion);
                            Dictionary<string, object> message = new Dictionary<string, object>();
                            message["type"] = "state";
                            message["state"] = state;
                            message["now"] = now;
                            SendMessage(message);
                            lastKey = key;
                        }
                    }

                    int timeout = Timeout.Infinite;
                    if (hello && Ops.IsActiveAt(state, now))
                    {
                        long remaining = (Ops.ToNullableLong(state["endsAt"]) ?? now) - now + 25;
                        if (remaining < 0) remaining = 0;
                        if (remaining > int.MaxValue) remaining = int.MaxValue;
                        timeout = (int)remaining;
                    }

                    int index = WaitHandle.WaitAny(new WaitHandle[] { wake, Inbox, Stop }, timeout);
                    if (index == 2)
                    {
                        break;
                    }
                    // index 0: wake semaphore, 1: hello/sync message, WaitTimeout: re-check end time.
                }
            }
            return 0;
        }

        private static void ReaderLoop()
        {
            try
            {
                while (true)
                {
                    byte[] prefix = ReadExactly(_stdin, 4);
                    if (prefix == null) break;
                    int length = BitConverter.ToInt32(prefix, 0);
                    if (length <= 0 || length > 1024 * 1024) break;
                    byte[] payload = ReadExactly(_stdin, length);
                    if (payload == null) break;
                    string text = Encoding.UTF8.GetString(payload);
                    Dictionary<string, object> message = null;
                    try
                    {
                        message = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
                    }
                    catch
                    {
                        message = null;
                    }
                    if (message != null)
                    {
                        HandleMessage(message);
                    }
                }
            }
            catch
            {
                // Browser closed the port.
            }
            finally
            {
                Stop.Set();
            }
        }

        private static byte[] ReadExactly(Stream stream, int count)
        {
            byte[] buffer = new byte[count];
            int offset = 0;
            while (offset < count)
            {
                int read = stream.Read(buffer, offset, count - offset);
                if (read <= 0) return null;
                offset += read;
            }
            return buffer;
        }

        private static void HandleMessage(Dictionary<string, object> message)
        {
            object rawType;
            string type = message.TryGetValue("type", out rawType) && rawType != null ? Convert.ToString(rawType, CultureInfo.InvariantCulture) : "";
            if (type == "hello")
            {
                object rawBrowser;
                string browser = message.TryGetValue("browser", out rawBrowser) && rawBrowser != null ? Convert.ToString(rawBrowser, CultureInfo.InvariantCulture).ToLowerInvariant() : "unknown";
                if (browser != "chrome" && browser != "edge") browser = "unknown";
                object rawExt;
                string extVersion = message.TryGetValue("extVersion", out rawExt) && rawExt != null ? Convert.ToString(rawExt, CultureInfo.InvariantCulture) : "";
                lock (StateLock)
                {
                    _browser = browser;
                    _extVersion = extVersion;
                    _hello = true;
                }
                Inbox.Set();
            }
            else if (type == "sync" || type == "ping")
            {
                Inbox.Set();
            }
        }

        private static void SendMessage(object message)
        {
            try
            {
                string json = new JavaScriptSerializer().Serialize(message);
                byte[] payload = new UTF8Encoding(false).GetBytes(json);
                byte[] prefix = BitConverter.GetBytes(payload.Length);
                lock (WriteLock)
                {
                    _stdout.Write(prefix, 0, 4);
                    _stdout.Write(payload, 0, payload.Length);
                    _stdout.Flush();
                }
            }
            catch
            {
                Stop.Set();
            }
        }
    }
}
