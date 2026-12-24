using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

// Native window host for "Zalo PC" instances.
//
// Zalo PC (Electron 36) blocks remote-debugging/inspect switches with its own
// anti-debug guard, so the tool cannot attach CDP to its renderer. Instead this
// small helper:
//   - keeps each portable Zalo PC main window alive inside a hidden offscreen
//     "portal host" window (so it keeps painting and can be captured);
//   - reparents the instance currently shown in the admin tool into the main
//     tool window using SetParent and positions it in the React viewport;
//   - captures a visible Zalo PC window with PrintWindow and sends JPEG frames
//     for the LAN portal;
//   - forwards mouse / keyboard / text input from the portal via PostMessage.
//
// Protocol (UTF-8, tab-separated, line based):
//   stdin : SYNC <parentHwnd> <stageInstance|-> <visible 0|1> <x> <y> <w> <h> <id:pid,id:pid,...>
//           CAPTURE <instanceId> <seq> <maxWidth> <quality>
//           INPUT <instanceId> <MOUSEMOVE|MOUSEDOWN|MOUSEUP|WHEEL|KEYDOWN|KEYUP|TEXT> ...
//   stdout: STATUS <instanceId> <embedded 0|1> <code|->
//           FRAME <instanceId> <seq> <origWidth> <origHeight> <base64Jpeg>
//           CAPERR <instanceId> <seq> <code>
// The helper exits when stdin closes and restores any still-alive Zalo window
// back to a normal top-level window so it never remains stuck as a hidden child.

static class ZaloPcWindowHost
{
    private const int GWL_STYLE = -16;
    private const int GWL_EXSTYLE = -20;
    private const uint GW_OWNER = 4;

    private const uint WS_POPUP = 0x80000000u;
    private const uint WS_CHILD = 0x40000000u;
    private const uint WS_VISIBLE = 0x10000000u;
    private const uint WS_CAPTION = 0x00C00000u;
    private const uint WS_THICKFRAME = 0x00040000u;
    private const uint WS_MINIMIZEBOX = 0x00020000u;
    private const uint WS_MAXIMIZEBOX = 0x00010000u;
    private const uint WS_SYSMENU = 0x00080000u;
    private const uint WS_EX_APPWINDOW = 0x00040000u;
    private const uint WS_EX_TOOLWINDOW = 0x00000080u;
    private const uint WS_EX_TOPMOST = 0x00000008u;
    private const uint WS_EX_NOACTIVATE = 0x08000000u;

    private const uint SWP_NOSIZE = 0x0001u;
    private const uint SWP_NOMOVE = 0x0002u;
    private const uint SWP_NOZORDER = 0x0004u;
    private const uint SWP_NOACTIVATE = 0x0010u;
    private const uint SWP_FRAMECHANGED = 0x0020u;
    private const uint SWP_SHOWWINDOW = 0x0040u;

    private const int SW_HIDE = 0;
    private const int SW_SHOW = 5;
    private const int SW_SHOWNA = 8;

    private const uint TH32CS_SNAPPROCESS = 0x00000002u;
    private const uint INVALID_HANDLE_VALUE = 0xFFFFFFFFu;

    private const uint WM_APP = 0x8000u;
    private const uint WM_HOST_CREATE = WM_APP + 1u;
    private const uint WM_HOST_DESTROY = WM_APP + 2u;
    private const uint WM_HOST_STOP = WM_APP + 3u;

    private const int HOST_WIDTH = 1200;
    private const int HOST_HEIGHT = 800;

    private const uint WM_MOUSEMOVE = 0x0200u;
    private const uint WM_LBUTTONDOWN = 0x0201u;
    private const uint WM_LBUTTONUP = 0x0202u;
    private const uint WM_RBUTTONDOWN = 0x0204u;
    private const uint WM_RBUTTONUP = 0x0205u;
    private const uint WM_MBUTTONDOWN = 0x0207u;
    private const uint WM_MBUTTONUP = 0x0208u;
    private const uint WM_MOUSEWHEEL = 0x020Au;
    private const uint WM_KEYDOWN = 0x0100u;
    private const uint WM_KEYUP = 0x0101u;
    private const uint WM_CHAR = 0x0102u;

    private static readonly IntPtr HWND_TOP = IntPtr.Zero;
    private static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);
    private static readonly object OutputLock = new object();
    private static ImageCodecInfo JpegEncoder;
    private static WndProcDelegate HostControllerProcDelegate;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PROCESSENTRY32
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WNDCLASSEX
    {
        public uint cbSize;
        public uint style;
        public IntPtr lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string lpszMenuName;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string lpszClassName;
        public IntPtr hIconSm;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    private delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);

    [DllImport("user32.dll")]
    private static extern IntPtr GetParent(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowPos(
        IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    private static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateWindowEx(
        uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle,
        int x, int y, int nWidth, int nHeight,
        IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyWindow(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr DefWindowProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern ushort RegisterClassEx(ref WNDCLASSEX lpwcx);

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern sbyte GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern void PostQuitMessage(int nExitCode);

    [DllImport("user32.dll")]
    private static extern uint MapVirtualKey(uint uCode, uint uMapType);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll")]
    private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool Process32First(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool Process32Next(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr hObject);

    private sealed class DesiredInstance
    {
        public string Id;
        public int Pid;
    }

    private sealed class DesiredState
    {
        public long ParentHwnd;
        public string StageInstance = "-";
        public bool Visible;
        public RECT Rect;
        public List<DesiredInstance> Instances = new List<DesiredInstance>();
    }

    private sealed class CaptureRequest
    {
        public string InstanceId;
        public int Seq;
        public int MaxWidth;
        public int Quality;
    }

    private sealed class Attachment
    {
        public string Id;
        public int Pid;
        public IntPtr Hwnd = IntPtr.Zero;
        public bool Embedded;
        public bool AppliedVisible;
        public RECT AppliedRect;
        public bool HasAppliedRect;
        public uint OriginalStyle;
        public uint OriginalExStyle;
        public IntPtr OriginalParent = IntPtr.Zero;
        public RECT OriginalRect;
        public DateTime MissingSince = DateTime.MinValue;
        public string LastCode = "";
        public bool HasReported;
        public IntPtr HostHwnd = IntPtr.Zero;
        public int HostSlot = -1;
    }

    private sealed class SharedState
    {
        public readonly object Lock = new object();
        public DesiredState Desired = new DesiredState();
        public bool Exiting;
        public bool HasSync;
        public int SyncVersion;
        public readonly List<string> InputQueue = new List<string>();
        public readonly Dictionary<string, CaptureRequest> Captures =
            new Dictionary<string, CaptureRequest>(StringComparer.Ordinal);
        public IntPtr ControllerHwnd = IntPtr.Zero;
        public readonly ManualResetEvent HostReady = new ManualResetEvent(false);
        public readonly Dictionary<string, IntPtr> MainHwnds = new Dictionary<string, IntPtr>(StringComparer.Ordinal);
    }

    private sealed class NotiRoutineState
    {
        public IntPtr Hwnd = IntPtr.Zero;
        public string LastSignature = "";
        public DateTime EmptySince = DateTime.MinValue;
        public bool GenericEmitted;
    }

    private static readonly SharedState Shared = new SharedState();
    private static readonly Dictionary<string, Attachment> Attachments =
        new Dictionary<string, Attachment>(StringComparer.Ordinal);

    private static int Main(string[] args)
    {
        try
        {
            if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
            {
                SetProcessDPIAware();
            }
        }
        catch
        {
            // Older Windows: keep going, embedding still works.
        }

        try
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
        }
        catch
        {
            // Ignore console encoding issues.
        }

        try
        {
            JpegEncoder = FindJpegEncoder();
        }
        catch
        {
            JpegEncoder = null;
        }

        Thread hostThread = new Thread(HostThreadMain);
        hostThread.IsBackground = true;
        hostThread.Start();

        Thread reader = new Thread(ReadLoop);
        reader.IsBackground = true;
        reader.Start();

        Thread notiWatcher = new Thread(NotificationWatcherMain);
        notiWatcher.IsBackground = true;
        notiWatcher.Start();

        int lastVersion = -1;
        DateTime lastTick = DateTime.MinValue;

        while (true)
        {
            bool exit;
            DesiredState desired = null;
            lock (Shared.Lock)
            {
                exit = Shared.Exiting;
                if (!exit && Shared.HasSync)
                {
                    bool versionChanged = Shared.SyncVersion != lastVersion;
                    bool due = (DateTime.UtcNow - lastTick).TotalMilliseconds >= 80;
                    if (versionChanged || due)
                    {
                        desired = CloneDesired(Shared.Desired);
                        lastVersion = Shared.SyncVersion;
                        lastTick = DateTime.UtcNow;
                    }
                }
            }
            if (exit) break;

            if (desired != null)
            {
                try
                {
                    Tick(desired);
                }
                catch (Exception ex)
                {
                    Log("tick error: " + ex.Message);
                }
            }

            try
            {
                ProcessInputs();
            }
            catch (Exception ex)
            {
                Log("input error: " + ex.Message);
            }

            try
            {
                ProcessCapture();
            }
            catch (Exception ex)
            {
                Log("capture error: " + ex.Message);
            }

            Thread.Sleep(15);
        }

        // Restore any still-alive window to a normal top-level window.
        foreach (KeyValuePair<string, Attachment> pair in new List<KeyValuePair<string, Attachment>>(Attachments))
        {
            try
            {
                RestoreWindow(pair.Value, true);
                ReleaseHost(pair.Value);
            }
            catch
            {
                // Ignore cleanup errors.
            }
        }
        Attachments.Clear();
        try
        {
            if (Shared.ControllerHwnd != IntPtr.Zero)
            {
                SendMessage(Shared.ControllerHwnd, WM_HOST_STOP, IntPtr.Zero, IntPtr.Zero);
            }
        }
        catch
        {
            // Ignore.
        }
        return 0;
    }

    private static DesiredState CloneDesired(DesiredState source)
    {
        DesiredState copy = new DesiredState();
        copy.ParentHwnd = source.ParentHwnd;
        copy.StageInstance = source.StageInstance;
        copy.Visible = source.Visible;
        copy.Rect = source.Rect;
        copy.Instances = new List<DesiredInstance>();
        for (int i = 0; i < source.Instances.Count; i++)
        {
            DesiredInstance item = new DesiredInstance();
            item.Id = source.Instances[i].Id;
            item.Pid = source.Instances[i].Pid;
            copy.Instances.Add(item);
        }
        return copy;
    }

    private static void ReadLoop()
    {
        try
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                string trimmed = line.Trim();
                if (trimmed.Length == 0) continue;
                if (trimmed.StartsWith("SYNC\t", StringComparison.Ordinal))
                {
                    ParseSync(trimmed);
                }
                else if (trimmed.StartsWith("CAPTURE\t", StringComparison.Ordinal))
                {
                    ParseCapture(trimmed);
                }
                else if (trimmed.StartsWith("INPUT\t", StringComparison.Ordinal))
                {
                    lock (Shared.Lock)
                    {
                        if (Shared.InputQueue.Count < 2000)
                        {
                            Shared.InputQueue.Add(trimmed);
                        }
                    }
                }
            }
        }
        catch
        {
            // Treat read failures as exit.
        }
        lock (Shared.Lock)
        {
            Shared.Exiting = true;
        }
    }

    private static void ParseSync(string line)
    {
        string[] parts = line.Split('\t');
        if (parts.Length < 9) return;

        DesiredState next = new DesiredState();
        long parentHwnd;
        if (!long.TryParse(parts[1], out parentHwnd) || parentHwnd == 0) return;
        next.ParentHwnd = parentHwnd;
        next.StageInstance = string.IsNullOrEmpty(parts[2]) ? "-" : parts[2];
        next.Visible = parts[3] == "1";

        int x, y, w, h;
        if (!int.TryParse(parts[4], out x)) x = 0;
        if (!int.TryParse(parts[5], out y)) y = 0;
        if (!int.TryParse(parts[6], out w)) w = 0;
        if (!int.TryParse(parts[7], out h)) h = 0;
        if (x < 0) x = 0;
        if (y < 0) y = 0;
        if (w < 1) w = 1;
        if (h < 1) h = 1;
        next.Rect = new RECT { Left = x, Top = y, Right = x + w, Bottom = y + h };

        if (!string.IsNullOrEmpty(parts[8]) && parts[8] != "-")
        {
            string[] entries = parts[8].Split(',');
            for (int i = 0; i < entries.Length; i++)
            {
                string entry = entries[i];
                int sep = entry.LastIndexOf(':');
                if (sep <= 0) continue;
                string id = entry.Substring(0, sep);
                int pid;
                if (!int.TryParse(entry.Substring(sep + 1), out pid) || pid <= 0) continue;
                DesiredInstance item = new DesiredInstance();
                item.Id = id;
                item.Pid = pid;
                next.Instances.Add(item);
            }
        }

        lock (Shared.Lock)
        {
            Shared.Desired = next;
            Shared.HasSync = true;
            Shared.SyncVersion++;
        }
    }

    private static void ParseCapture(string line)
    {
        string[] parts = line.Split('\t');
        if (parts.Length < 5) return;
        string id = parts[1];
        if (string.IsNullOrEmpty(id)) return;
        int seq, maxWidth, quality;
        if (!int.TryParse(parts[2], out seq)) return;
        if (!int.TryParse(parts[3], out maxWidth)) maxWidth = 1100;
        if (!int.TryParse(parts[4], out quality)) quality = 72;
        if (maxWidth < 320) maxWidth = 320;
        if (maxWidth > 1920) maxWidth = 1920;
        if (quality < 30) quality = 30;
        if (quality > 92) quality = 92;
        CaptureRequest req = new CaptureRequest();
        req.InstanceId = id;
        req.Seq = seq;
        req.MaxWidth = maxWidth;
        req.Quality = quality;
        lock (Shared.Lock)
        {
            Shared.Captures[id] = req;
        }
    }

    private static void ProcessInputs()
    {
        List<string> batch = null;
        lock (Shared.Lock)
        {
            if (Shared.InputQueue.Count > 0)
            {
                batch = new List<string>(Shared.InputQueue);
                Shared.InputQueue.Clear();
            }
        }
        if (batch == null) return;
        for (int i = 0; i < batch.Count; i++)
        {
            ProcessInputLine(batch[i]);
        }
    }

    private static void ProcessCapture()
    {
        CaptureRequest req = null;
        lock (Shared.Lock)
        {
            if (Shared.Captures.Count > 0)
            {
                foreach (KeyValuePair<string, CaptureRequest> pair in Shared.Captures)
                {
                    req = pair.Value;
                    Shared.Captures.Remove(pair.Key);
                    break;
                }
            }
        }
        if (req == null) return;

        Attachment att;
        if (!Attachments.TryGetValue(req.InstanceId, out att) ||
            att.Hwnd == IntPtr.Zero || !IsWindow(att.Hwnd))
        {
            WriteLine("CAPERR\t" + req.InstanceId + "\t" + req.Seq + "\tnot_found");
            return;
        }

        try
        {
            CaptureAndSend(att, req);
        }
        catch (Exception ex)
        {
            Log("capture failed: " + ex.Message);
            WriteLine("CAPERR\t" + req.InstanceId + "\t" + req.Seq + "\tcapture_failed");
        }
    }

    private static void CaptureAndSend(Attachment att, CaptureRequest req)
    {
        RECT cr;
        if (!GetClientRect(att.Hwnd, out cr))
        {
            WriteLine("CAPERR\t" + req.InstanceId + "\t" + req.Seq + "\tno_rect");
            return;
        }
        int w = cr.Right - cr.Left;
        int h = cr.Bottom - cr.Top;
        if (w <= 0 || h <= 0)
        {
            WriteLine("CAPERR\t" + req.InstanceId + "\t" + req.Seq + "\tempty_rect");
            return;
        }

        byte[] jpeg = null;
        using (Bitmap raw = new Bitmap(w, h, PixelFormat.Format32bppArgb))
        {
            using (Graphics g = Graphics.FromImage(raw))
            {
                IntPtr hdc = g.GetHdc();
                bool ok;
                try
                {
                    ok = PrintWindow(att.Hwnd, hdc, 2u);
                }
                finally
                {
                    g.ReleaseHdc(hdc);
                }
                if (!ok)
                {
                    WriteLine("CAPERR\t" + req.InstanceId + "\t" + req.Seq + "\tprint_failed");
                    return;
                }
            }

            Bitmap scaled = null;
            try
            {
                int outW = w;
                int outH = h;
                Image source = raw;
                if (req.MaxWidth > 0 && w > req.MaxWidth)
                {
                    outW = req.MaxWidth;
                    outH = Math.Max(1, (int)Math.Round(h * (double)outW / w));
                    scaled = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
                    using (Graphics sg = Graphics.FromImage(scaled))
                    {
                        sg.InterpolationMode = InterpolationMode.HighQualityBilinear;
                        sg.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        sg.DrawImage(raw, 0, 0, outW, outH);
                    }
                    source = scaled;
                }

                using (MemoryStream ms = new MemoryStream())
                {
                    if (JpegEncoder != null)
                    {
                        EncoderParameters ep = new EncoderParameters(1);
                        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)req.Quality);
                        source.Save(ms, JpegEncoder, ep);
                    }
                    else
                    {
                        source.Save(ms, ImageFormat.Jpeg);
                    }
                    jpeg = ms.ToArray();
                }
            }
            finally
            {
                if (scaled != null) scaled.Dispose();
            }
        }

        WriteLine("FRAME\t" + req.InstanceId + "\t" + req.Seq + "\t" + w + "\t" + h + "\t" +
            Convert.ToBase64String(jpeg));
    }

    private static ImageCodecInfo FindJpegEncoder()
    {
        ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
        for (int i = 0; i < codecs.Length; i++)
        {
            if (codecs[i].MimeType == "image/jpeg") return codecs[i];
        }
        return null;
    }

    private static void ProcessInputLine(string line)
    {
        string[] p = line.Split('\t');
        if (p.Length < 4) return;
        string id = p[1];
        Attachment att;
        if (!Attachments.TryGetValue(id, out att) ||
            att.Hwnd == IntPtr.Zero || !IsWindow(att.Hwnd)) return;

        IntPtr hwnd = att.Hwnd;
        string cmd = p[2];
        try
        {
            if (cmd == "MOUSEMOVE")
            {
                int x, y;
                if (!ReadPoint(hwnd, p, 3, out x, out y)) return;
                PostMouse(hwnd, WM_MOUSEMOVE, 0, x, y);
            }
            else if (cmd == "MOUSEDOWN" || cmd == "MOUSEUP")
            {
                int button, x, y;
                if (!int.TryParse(p[3], out button)) return;
                if (!ReadPoint(hwnd, p, 4, out x, out y)) return;
                bool down = cmd == "MOUSEDOWN";
                if (button == 1)
                {
                    PostMouse(hwnd, down ? WM_RBUTTONDOWN : WM_RBUTTONUP, down ? 2 : 0, x, y);
                }
                else if (button == 2)
                {
                    PostMouse(hwnd, down ? WM_MBUTTONDOWN : WM_MBUTTONUP, down ? 0x10 : 0, x, y);
                }
                else
                {
                    PostMouse(hwnd, down ? WM_LBUTTONDOWN : WM_LBUTTONUP, down ? 1 : 0, x, y);
                }
            }
            else if (cmd == "WHEEL")
            {
                int delta, x, y;
                if (!int.TryParse(p[3], out delta)) return;
                if (!ReadPoint(hwnd, p, 4, out x, out y)) return;
                POINT pt = new POINT();
                pt.X = x;
                pt.Y = y;
                ClientToScreen(hwnd, ref pt);
                int wp = (delta & 0xFFFF) << 16;
                int lp = ((pt.Y & 0xFFFF) << 16) | (pt.X & 0xFFFF);
                PostMessage(hwnd, WM_MOUSEWHEEL, new IntPtr(wp), new IntPtr(lp));
            }
            else if (cmd == "KEYDOWN" || cmd == "KEYUP")
            {
                int vk;
                if (!int.TryParse(p[3], out vk) || vk <= 0 || vk > 255) return;
                bool down = cmd == "KEYDOWN";
                uint scan = MapVirtualKey((uint)vk, 0u);
                long lp = 1L | ((long)(scan & 0xFF) << 16);
                if (IsExtendedKey(vk)) lp |= (1L << 24);
                if (!down) lp |= (1L << 30) | (1L << 31);
                PostMessage(hwnd, down ? WM_KEYDOWN : WM_KEYUP, new IntPtr(vk), new IntPtr(lp));
            }
            else if (cmd == "TEXT")
            {
                if (p.Length < 4 || string.IsNullOrEmpty(p[3])) return;
                byte[] data = Convert.FromBase64String(p[3]);
                string text = Encoding.UTF8.GetString(data);
                if (text.Length > 4000) text = text.Substring(0, 4000);
                for (int i = 0; i < text.Length; i++)
                {
                    PostMessage(hwnd, WM_CHAR, new IntPtr((int)text[i]), new IntPtr(1));
                    if ((i & 3) == 3) Thread.Sleep(1);
                }
            }
        }
        catch (Exception ex)
        {
            Log("input command failed (" + cmd + "): " + ex.Message);
        }
    }

    private static bool ReadPoint(IntPtr hwnd, string[] parts, int start, out int x, out int y)
    {
        x = 0;
        y = 0;
        if (parts.Length < start + 2) return false;
        if (!int.TryParse(parts[start], out x)) return false;
        if (!int.TryParse(parts[start + 1], out y)) return false;
        RECT cr;
        if (!GetClientRect(hwnd, out cr)) return false;
        int w = Math.Max(1, cr.Right - cr.Left);
        int h = Math.Max(1, cr.Bottom - cr.Top);
        if (x < 0) x = 0;
        if (y < 0) y = 0;
        if (x >= w) x = w - 1;
        if (y >= h) y = h - 1;
        return true;
    }

    private static void PostMouse(IntPtr hwnd, uint msg, int wParam, int x, int y)
    {
        int lp = ((y & 0xFFFF) << 16) | (x & 0xFFFF);
        PostMessage(hwnd, msg, new IntPtr(wParam), new IntPtr(lp));
    }

    private static bool IsExtendedKey(int vk)
    {
        return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E ||
            vk == 0x90 || vk == 0x91 || vk == 0xA3 || vk == 0xA5 ||
            vk == 0x5C || vk == 0x5D || vk == 0x6F;
    }

    // ---------------------------------------------------------------- host windows

    private static void HostThreadMain()
    {
        try
        {
            HostControllerProcDelegate = HostControllerProc;
            WNDCLASSEX wc = new WNDCLASSEX();
            wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
            wc.style = 0;
            wc.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(HostControllerProcDelegate);
            wc.hInstance = GetModuleHandle(null);
            wc.lpszClassName = "ZaloPcHostControllerClass";
            RegisterClassEx(ref wc);

            IntPtr controller = CreateWindowEx(
                0, "ZaloPcHostControllerClass", "ZaloPcHostController", WS_POPUP,
                0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);
            if (controller == IntPtr.Zero)
            {
                Log("failed to create host controller window");
                return;
            }
            lock (Shared.Lock)
            {
                Shared.ControllerHwnd = controller;
            }
            Shared.HostReady.Set();

            MSG msg;
            while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }
        }
        catch (Exception ex)
        {
            Log("host thread error: " + ex.Message);
        }
    }

    private static readonly Dictionary<int, IntPtr> HostWindows = new Dictionary<int, IntPtr>();

    private static IntPtr HostControllerProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        if (msg == WM_HOST_CREATE)
        {
            int slot = wParam.ToInt32();
            IntPtr existing;
            if (HostWindows.TryGetValue(slot, out existing) && IsWindow(existing)) return existing;
            int x = -20000 - (slot % 6) * 1400;
            int y = -20000 - (slot / 6) * 900;
            IntPtr host = CreateWindowEx(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                "STATIC",
                "ZaloPcPortalHost",
                WS_POPUP | WS_VISIBLE,
                x, y, HOST_WIDTH, HOST_HEIGHT,
                IntPtr.Zero, IntPtr.Zero, GetModuleHandle(null), IntPtr.Zero);
            if (host != IntPtr.Zero)
            {
                SetWindowPos(host, IntPtr.Zero, x, y, HOST_WIDTH, HOST_HEIGHT,
                    SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
                HostWindows[slot] = host;
            }
            return host;
        }
        if (msg == WM_HOST_DESTROY)
        {
            int slot = wParam.ToInt32();
            IntPtr host;
            if (HostWindows.TryGetValue(slot, out host))
            {
                HostWindows.Remove(slot);
                if (host != IntPtr.Zero && IsWindow(host)) DestroyWindow(host);
            }
            return new IntPtr(1);
        }
        if (msg == WM_HOST_STOP)
        {
            PostQuitMessage(0);
            return IntPtr.Zero;
        }
        return DefWindowProc(hWnd, msg, wParam, lParam);
    }

    private static IntPtr GetHostForAttachment(Attachment att)
    {
        if (att.HostSlot < 0)
        {
            bool[] used = new bool[64];
            foreach (KeyValuePair<string, Attachment> pair in Attachments)
            {
                if (pair.Value == att) continue;
                if (pair.Value.HostSlot >= 0 && pair.Value.HostSlot < used.Length)
                {
                    used[pair.Value.HostSlot] = true;
                }
            }
            int slot = 0;
            while (slot < used.Length && used[slot]) slot++;
            if (slot >= used.Length) return IntPtr.Zero;
            att.HostSlot = slot;
        }
        if (att.HostHwnd != IntPtr.Zero && IsWindow(att.HostHwnd)) return att.HostHwnd;

        Shared.HostReady.WaitOne(1500);
        IntPtr controller;
        lock (Shared.Lock)
        {
            controller = Shared.ControllerHwnd;
        }
        if (controller == IntPtr.Zero) return IntPtr.Zero;
        IntPtr host = SendMessage(controller, WM_HOST_CREATE, new IntPtr(att.HostSlot), IntPtr.Zero);
        if (host == IntPtr.Zero) return IntPtr.Zero;
        att.HostHwnd = host;
        return host;
    }

    private static void ReleaseHost(Attachment att)
    {
        if (att.HostSlot < 0) return;
        IntPtr controller;
        lock (Shared.Lock)
        {
            controller = Shared.ControllerHwnd;
        }
        if (controller != IntPtr.Zero && Shared.HostReady.WaitOne(0))
        {
            try
            {
                SendMessage(controller, WM_HOST_DESTROY, new IntPtr(att.HostSlot), IntPtr.Zero);
            }
            catch
            {
                // Ignore.
            }
        }
        att.HostHwnd = IntPtr.Zero;
        att.HostSlot = -1;
    }

    // ---------------------------------------------------------------- embedding

    private static void Tick(DesiredState desired)
    {
        // Drop attachments that are no longer desired (instance stopped/deleted).
        List<string> stale = new List<string>();
        foreach (string id in Attachments.Keys)
        {
            bool found = false;
            for (int i = 0; i < desired.Instances.Count; i++)
            {
                if (desired.Instances[i].Id == id)
                {
                    found = true;
                    break;
                }
            }
            if (!found) stale.Add(id);
        }
        for (int i = 0; i < stale.Count; i++)
        {
            Attachment old = Attachments[stale[i]];
            try
            {
                RestoreWindow(old, true);
                ReleaseHost(old);
            }
            catch
            {
                // Ignore
            }
            Attachments.Remove(stale[i]);
            lock (Shared.Lock)
            {
                Shared.MainHwnds.Remove(stale[i]);
            }
        }

        if (desired.Instances.Count == 0) return;

        List<DesiredInstance> list = desired.Instances;
        IntPtr parent = new IntPtr(desired.ParentHwnd);
        if (!IsWindow(parent)) return;

        Dictionary<uint, uint> parentByPid = GetProcessParents();
        // Renderer sends coordinates relative to the web page client area, which
        // is exactly the parent window client coordinate system expected by
        // SetWindowPos for child windows (main process already applied DPI scale).
        RECT targetRect = desired.Rect;

        for (int i = 0; i < list.Count; i++)
        {
            DesiredInstance want = list[i];
            Attachment att;
            if (!Attachments.TryGetValue(want.Id, out att))
            {
                att = new Attachment();
                att.Id = want.Id;
                att.Pid = want.Pid;
                att.LastCode = "";
                Attachments[want.Id] = att;
            }
            att.Pid = want.Pid;

            bool valid = att.Hwnd != IntPtr.Zero && IsWindow(att.Hwnd);
            if (!valid)
            {
                att.Hwnd = IntPtr.Zero;
                att.Embedded = false;
                att.AppliedVisible = false;
                att.HasAppliedRect = false;
                att.HostHwnd = IntPtr.Zero;
                IntPtr found = FindMainWindow(want.Pid, parentByPid);
                if (found != IntPtr.Zero)
                {
                    att.Hwnd = found;
                    att.MissingSince = DateTime.MinValue;
                }
            }

            lock (Shared.Lock)
            {
                if (att.Hwnd != IntPtr.Zero) Shared.MainHwnds[want.Id] = att.Hwnd;
                else Shared.MainHwnds.Remove(want.Id);
            }

            if (att.Hwnd == IntPtr.Zero)
            {
                if (att.MissingSince == DateTime.MinValue) att.MissingSince = DateTime.UtcNow;
                if ((DateTime.UtcNow - att.MissingSince).TotalMilliseconds > 3000)
                {
                    Report(att, false, "not_found");
                }
                continue;
            }

            bool targetVisible =
                desired.Visible &&
                desired.StageInstance == want.Id &&
                targetRect.Right > targetRect.Left &&
                targetRect.Bottom > targetRect.Top;

            // When not shown in the admin tool, keep the Zalo window visible in
            // an offscreen host window so the LAN portal can still capture it
            // (a hidden Chromium window stops painting and captures as black).
            IntPtr hostHwnd = IntPtr.Zero;
            if (!targetVisible)
            {
                hostHwnd = GetHostForAttachment(att);
            }
            bool useHost = !targetVisible && hostHwnd != IntPtr.Zero;
            IntPtr targetParent = targetVisible || !useHost ? parent : hostHwnd;
            RECT desiredRect;
            if (targetVisible)
            {
                desiredRect = targetRect;
            }
            else if (useHost)
            {
                desiredRect = new RECT { Left = 0, Top = 0, Right = HOST_WIDTH, Bottom = HOST_HEIGHT };
            }
            else
            {
                desiredRect = targetRect;
            }
            bool shouldShow = targetVisible || useHost;

            // Ensure the window is embedded as a child of the chosen parent.
            if (!att.Embedded || GetParent(att.Hwnd) != targetParent)
            {
                if (!Embed(att, targetParent, desiredRect, shouldShow))
                {
                    Report(att, false, "embed_failed");
                    att.Embedded = false;
                    continue;
                }
                att.Embedded = true;
                att.AppliedVisible = false;
                att.HasAppliedRect = false;
                att.LastCode = "";
            }

            if (!IsWindow(att.Hwnd))
            {
                att.Hwnd = IntPtr.Zero;
                att.Embedded = false;
                continue;
            }

            if (shouldShow)
            {
                bool rectChanged = !att.HasAppliedRect ||
                    att.AppliedRect.Left != desiredRect.Left ||
                    att.AppliedRect.Top != desiredRect.Top ||
                    att.AppliedRect.Right != desiredRect.Right ||
                    att.AppliedRect.Bottom != desiredRect.Bottom;
                if (rectChanged || !att.AppliedVisible)
                {
                    int w = desiredRect.Right - desiredRect.Left;
                    int h = desiredRect.Bottom - desiredRect.Top;
                    SetWindowPos(
                        att.Hwnd,
                        HWND_TOP,
                        desiredRect.Left,
                        desiredRect.Top,
                        w,
                        h,
                        SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_SHOWWINDOW);
                    att.AppliedRect = desiredRect;
                    att.HasAppliedRect = true;
                    att.AppliedVisible = true;
                }
            }
            else
            {
                if (att.AppliedVisible || IsWindowVisible(att.Hwnd))
                {
                    ShowWindow(att.Hwnd, SW_HIDE);
                }
                att.AppliedVisible = false;
            }

            Report(att, true, "-");
        }
    }

    private static bool Embed(Attachment att, IntPtr parent, RECT targetRect, bool show)
    {
        IntPtr hwnd = att.Hwnd;
        if (!IsWindow(hwnd)) return false;

        uint style = (uint)(GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64() & 0xFFFFFFFFL);
        uint exStyle = (uint)(GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64() & 0xFFFFFFFFL);
        IntPtr currentParent = GetParent(hwnd);
        bool alreadyChild = currentParent != IntPtr.Zero;

        if (!att.Embedded && !alreadyChild)
        {
            att.OriginalStyle = style;
            att.OriginalExStyle = exStyle;
            att.OriginalParent = currentParent;
            RECT r;
            if (GetWindowRect(hwnd, out r)) att.OriginalRect = r;
        }

        try
        {
            ShowWindow(hwnd, SW_HIDE);
        }
        catch
        {
            // Ignore
        }

        uint removeMask = WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU;
        uint newStyle = (style & ~removeMask) | WS_CHILD;
        uint newExStyle = exStyle & ~WS_EX_APPWINDOW;
        SetWindowLongPtr(hwnd, GWL_STYLE, new IntPtr((long)newStyle));
        SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr((long)newExStyle));

        SetParent(hwnd, parent);
        if (GetParent(hwnd) != parent)
        {
            // Retry once after forcing child style.
            SetParent(hwnd, parent);
        }
        if (GetParent(hwnd) != parent)
        {
            Log("SetParent failed for hwnd=" + hwnd.ToInt64());
            return false;
        }

        int w = Math.Max(1, targetRect.Right - targetRect.Left);
        int h = Math.Max(1, targetRect.Bottom - targetRect.Top);
        SetWindowPos(
            hwnd,
            HWND_TOP,
            targetRect.Left,
            targetRect.Top,
            w,
            h,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | (show ? SWP_SHOWWINDOW : 0));
        return true;
    }

    private static void RestoreWindow(Attachment att, bool show)
    {
        IntPtr hwnd = att.Hwnd;
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return;
        if (!att.Embedded && GetParent(hwnd) == IntPtr.Zero) return;

        try
        {
            ShowWindow(hwnd, SW_HIDE);
            SetParent(hwnd, att.OriginalParent);
            SetWindowLongPtr(hwnd, GWL_STYLE, new IntPtr((long)att.OriginalStyle));
            SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr((long)att.OriginalExStyle));
            RECT r = att.OriginalRect;
            int w = Math.Max(200, r.Right - r.Left);
            int h = Math.Max(150, r.Bottom - r.Top);
            SetWindowPos(
                hwnd,
                IntPtr.Zero,
                r.Left,
                r.Top,
                w,
                h,
                SWP_FRAMECHANGED | SWP_NOZORDER | SWP_NOACTIVATE | (show ? SWP_SHOWWINDOW : 0));
            if (show) ShowWindow(hwnd, SW_SHOW);
        }
        catch
        {
            // Ignore
        }
        att.Embedded = false;
        att.AppliedVisible = false;
        att.HasAppliedRect = false;
    }

    private static void Report(Attachment att, bool embedded, string code)
    {
        if (att.HasReported && att.LastCode == code) return;
        att.HasReported = true;
        att.LastCode = code;
        WriteLine("STATUS\t" + att.Id + "\t" + (embedded ? "1" : "0") + "\t" + code);
    }

    private static void WriteLine(string line)
    {
        lock (OutputLock)
        {
            try
            {
                Console.WriteLine(line);
                Console.Out.Flush();
            }
            catch
            {
                // Ignore write errors if stdout closed.
            }
        }
    }

    private static Dictionary<uint, uint> GetProcessParents()
    {
        Dictionary<uint, uint> map = new Dictionary<uint, uint>();
        IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snapshot == IntPtr.Zero || snapshot == new IntPtr(unchecked((int)INVALID_HANDLE_VALUE))) return map;
        try
        {
            PROCESSENTRY32 entry = new PROCESSENTRY32();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
            if (Process32First(snapshot, ref entry))
            {
                do
                {
                    map[entry.th32ProcessID] = entry.th32ParentProcessID;
                } while (Process32Next(snapshot, ref entry));
            }
        }
        finally
        {
            CloseHandle(snapshot);
        }
        return map;
    }

    private static HashSet<uint> CollectProcessTree(int rootPid, Dictionary<uint, uint> parentByPid)
    {
        HashSet<uint> result = new HashSet<uint>();
        result.Add((uint)rootPid);
        bool changed = true;
        while (changed)
        {
            changed = false;
            foreach (KeyValuePair<uint, uint> pair in parentByPid)
            {
                if (result.Contains(pair.Key)) continue;
                if (result.Contains(pair.Value))
                {
                    result.Add(pair.Key);
                    changed = true;
                }
            }
        }
        return result;
    }

    private static IntPtr FindMainWindow(int rootPid, Dictionary<uint, uint> parentByPid)
    {
        HashSet<uint> pids = CollectProcessTree(rootPid, parentByPid);
        IntPtr best = IntPtr.Zero;
        long bestArea = 0;

        EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
        {
            if (!IsWindowVisible(hwnd)) return true;
            if (GetParent(hwnd) != IntPtr.Zero) return true;
            if (GetWindow(hwnd, GW_OWNER) != IntPtr.Zero) return true;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (!pids.Contains(pid)) return true;
            uint style = (uint)(GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64() & 0xFFFFFFFFL);
            if ((style & WS_CHILD) != 0) return true;
            RECT r;
            if (!GetWindowRect(hwnd, out r)) return true;
            long w = r.Right - r.Left;
            long h = r.Bottom - r.Top;
            if (w < 240 || h < 160) return true;
            long area = w * h;
            if (area > bestArea)
            {
                bestArea = area;
                best = hwnd;
            }
            return true;
        }, IntPtr.Zero);

        return best;
    }

    // ---------------------------------------------------------------- notification watcher
    //
    // Zalo PC shows incoming customer messages with its own frameless Electron notification
    // window (znotification, ~352x82, always-on-top). When launched with
    // --force-renderer-accessibility, the sender name and message body are exposed through UI
    // Automation. The watcher below polls the secondary visible window of each tracked Zalo
    // process, reads its text signature and reports new/changed notifications to Node:
    //   NOTI <instanceId> <base64 of "name\nbody...">

    private static void NotificationWatcherMain()
    {
        Dictionary<string, NotiRoutineState> states =
            new Dictionary<string, NotiRoutineState>(StringComparer.Ordinal);
        while (true)
        {
            bool exiting = false;
            List<DesiredInstance> targets = new List<DesiredInstance>();
            Dictionary<string, IntPtr> mains = new Dictionary<string, IntPtr>(StringComparer.Ordinal);
            lock (Shared.Lock)
            {
                exiting = Shared.Exiting;
                if (!exiting && Shared.HasSync)
                {
                    for (int i = 0; i < Shared.Desired.Instances.Count; i++)
                    {
                        DesiredInstance item = new DesiredInstance();
                        item.Id = Shared.Desired.Instances[i].Id;
                        item.Pid = Shared.Desired.Instances[i].Pid;
                        targets.Add(item);
                    }
                    foreach (KeyValuePair<string, IntPtr> pair in Shared.MainHwnds)
                    {
                        mains[pair.Key] = pair.Value;
                    }
                }
            }
            if (exiting) break;

            try
            {
                if (targets.Count == 0)
                {
                    states.Clear();
                }
                else
                {
                    HashSet<string> liveIds = new HashSet<string>(StringComparer.Ordinal);
                    Dictionary<uint, uint> parentByPid = GetProcessParents();
                    for (int i = 0; i < targets.Count; i++)
                    {
                        DesiredInstance target = targets[i];
                        liveIds.Add(target.Id);
                        NotiRoutineState st;
                        if (!states.TryGetValue(target.Id, out st))
                        {
                            st = new NotiRoutineState();
                            states[target.Id] = st;
                        }
                        IntPtr mainHwnd = IntPtr.Zero;
                        mains.TryGetValue(target.Id, out mainHwnd);
                        IntPtr noti = FindNotificationWindow(target.Pid, parentByPid, mainHwnd);
                        if (noti == IntPtr.Zero)
                        {
                            st.Hwnd = IntPtr.Zero;
                            st.LastSignature = "";
                            st.EmptySince = DateTime.MinValue;
                            st.GenericEmitted = false;
                            continue;
                        }
                        if (st.Hwnd != noti)
                        {
                            st.Hwnd = noti;
                            st.LastSignature = "";
                            st.EmptySince = DateTime.UtcNow;
                            st.GenericEmitted = false;
                        }
                        string signature = ReadNotificationText(noti);
                        if (signature.Length > 0)
                        {
                            st.EmptySince = DateTime.MinValue;
                            if (signature != st.LastSignature)
                            {
                                st.LastSignature = signature;
                                st.GenericEmitted = false;
                                EmitNotification(target.Id, signature);
                            }
                        }
                        else
                        {
                            if (st.EmptySince == DateTime.MinValue) st.EmptySince = DateTime.UtcNow;
                            if (!st.GenericEmitted &&
                                (DateTime.UtcNow - st.EmptySince).TotalMilliseconds >= 1500)
                            {
                                st.GenericEmitted = true;
                                EmitNotification(target.Id, "");
                            }
                        }
                    }
                    List<string> dead = new List<string>();
                    foreach (string id in states.Keys)
                    {
                        if (!liveIds.Contains(id)) dead.Add(id);
                    }
                    for (int i = 0; i < dead.Count; i++) states.Remove(dead[i]);
                }
            }
            catch (Exception ex)
            {
                Log("notification watcher error: " + ex.Message);
            }
            Thread.Sleep(300);
        }
    }

    private static void EmitNotification(string instanceId, string signature)
    {
        string encoded = signature.Length > 0
            ? Convert.ToBase64String(Encoding.UTF8.GetBytes(signature))
            : "-";
        WriteLine("NOTI\t" + instanceId + "\t" + encoded);
    }

    private static string ReadNotificationText(IntPtr hwnd)
    {
        try
        {
            AutomationElement root = AutomationElement.FromHandle(hwnd);
            if (root == null) return "";
            AutomationElementCollection all =
                root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
            if (all == null || all.Count == 0) return "";

            List<string> texts = new List<string>();
            for (int i = 0; i < all.Count; i++)
            {
                try
                {
                    AutomationElement el = all[i];
                    ControlType ct = el.Current.ControlType;
                    if (ct == null || ct != ControlType.Text) continue;
                    string name = (el.Current.Name ?? "").Trim();
                    if (name.Length == 0) continue;
                    if (texts.Count > 0 && texts[texts.Count - 1] == name) continue;
                    texts.Add(name);
                }
                catch
                {
                    // Ignore transient element failures while the window is updating.
                }
            }
            if (texts.Count == 0)
            {
                for (int i = 0; i < all.Count; i++)
                {
                    try
                    {
                        AutomationElement el = all[i];
                        string name = (el.Current.Name ?? "").Trim();
                        if (name.Length == 0) continue;
                        if (name == "Zalo" || name == "znotification") continue;
                        if (texts.Count > 0 && texts[texts.Count - 1] == name) continue;
                        texts.Add(name);
                    }
                    catch
                    {
                        // Ignore.
                    }
                }
            }
            if (texts.Count == 0) return "";
            string joined = string.Join("\n", texts.ToArray());
            if (joined.Length > 4000) joined = joined.Substring(0, 4000);
            return joined;
        }
        catch
        {
            return "";
        }
    }

    private static IntPtr FindNotificationWindow(
        int rootPid,
        Dictionary<uint, uint> parentByPid,
        IntPtr mainHwnd)
    {
        HashSet<uint> pids = CollectProcessTree(rootPid, parentByPid);
        IntPtr best = IntPtr.Zero;
        long bestArea = long.MaxValue;
        EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
        {
            if (hwnd == mainHwnd) return true;
            if (!IsWindowVisible(hwnd)) return true;
            if (GetParent(hwnd) != IntPtr.Zero) return true;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (!pids.Contains(pid)) return true;
            uint style = (uint)(GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64() & 0xFFFFFFFFL);
            if ((style & WS_CHILD) != 0) return true;
            // Zalo's toast is always-on-top and skipTaskbar (tool window). Requiring one of those
            // flags avoids mistaking random small visible helper windows for a notification.
            uint exStyle = (uint)(GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64() & 0xFFFFFFFFL);
            if ((exStyle & (WS_EX_TOPMOST | WS_EX_TOOLWINDOW)) == 0) return true;

            StringBuilder cls = new StringBuilder(128);
            if (GetClassName(hwnd, cls, cls.Capacity) <= 0) return true;
            if (cls.ToString() != "Chrome_WidgetWin_1") return true;

            RECT r;
            if (!GetWindowRect(hwnd, out r)) return true;
            long w = r.Right - r.Left;
            long h = r.Bottom - r.Top;
            // Zalo's notification window is ~352x82 (can grow with preview/label) while the
            // main chat window is much larger; skip anything clearly outside those bounds.
            if (w < 160 || h < 40 || w > 1000 || h > 520) return true;
            long area = w * h;
            if (area < bestArea)
            {
                bestArea = area;
                best = hwnd;
            }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    private static void Log(string message)
    {
        try
        {
            Console.Error.WriteLine("[zalo-pc-window-host] " + message);
            Console.Error.Flush();
        }
        catch
        {
            // Ignore
        }
    }
}
