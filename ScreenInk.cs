using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace ScreenInk
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (Controller controller = new Controller(18765))
                Application.Run(controller);
        }
    }

    internal sealed class Controller : Form
    {
        private const int Hotkey = 1;
        private readonly Overlay overlay = new Overlay();
        private readonly ComboBox displays = new ComboBox(), addresses = new ComboBox();
        private readonly Label code = new Label(), status = new Label();
        private readonly Button toggle = new Button(), undo = new Button(), redo = new Button(), clear = new Button();
        private readonly Button copy = new Button(), open = new Button();
        private readonly Timer timer = new Timer();
        private readonly int port;
        private PadServer server;
        private bool enabled = true, registered;
        private DateTime lastSeen, lastInk, lastNetworkCheck;
        private string problem;
        private Rectangle bounds;
        private string displayDevice;
        private long displayVersion;
        internal PadServer Server { get { return server; } }

        internal Controller(int port)
        {
            this.port = port;
            Text = "ScreenInk";
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(610, 408);
            MinimumSize = new Size(595, 450);
            BackColor = Color.FromArgb(19, 24, 33);
            ForeColor = Color.FromArgb(234, 239, 247);
            Font = new Font("Segoe UI", 10);
            AutoScaleMode = AutoScaleMode.Dpi;

            TableLayoutPanel layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(24, 18, 24, 16),
                ColumnCount = 1,
                RowCount = 10
            };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            for (int i = 0; i < 9; i++) layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            Controls.Add(layout);
            Label title = Caption("ScreenInk", 0);
            title.Font = new Font("Segoe UI Semibold", 23);
            layout.Controls.Add(title);
            layout.Controls.Add(Caption("Draw on your shared display from a Surface Pro.", 0, true));
            layout.Controls.Add(Caption("Workstation display", 17));
            ConfigureCombo(displays);
            displays.AccessibleName = "Workstation display";
            displays.SelectedIndexChanged += delegate { SetDisplay(); };
            layout.Controls.Add(displays);

            ConfigureButton(toggle, "Hide overlay", delegate { Toggle(); }, true);
            ConfigureButton(undo, "Undo", delegate { LocalAction("undo"); });
            ConfigureButton(redo, "Redo", delegate { LocalAction("redo"); });
            ConfigureButton(clear, "Clear", delegate { LocalAction("clear"); });
            layout.Controls.Add(Row(6, toggle, undo, redo, clear));

            layout.Controls.Add(Caption("Surface connection", 13));
            ConfigureCombo(addresses);
            addresses.AccessibleName = "Surface address";
            layout.Controls.Add(addresses);
            ConfigureButton(copy, "Copy Surface link", CopyLink);
            ConfigureButton(open, "Open pad here", OpenPad);
            code.AutoSize = true;
            code.Margin = new Padding(8, 7, 0, 0);
            code.ForeColor = Color.FromArgb(162, 237, 197);
            layout.Controls.Add(Row(5, copy, open, code));
            layout.Controls.Add(Caption("On the same network, open the address above and enter the code.", 5, true));
            status.AutoSize = true;
            status.MaximumSize = new Size(545, 0);
            status.Margin = new Padding(0, 11, 0, 0);
            status.AccessibleName = "Connection and overlay status";
            layout.Controls.Add(status);

            timer.Interval = 800;
            timer.Tick += delegate
            {
                DateTime now = DateTime.UtcNow;
                if (overlay.Active != null && now - lastInk > TimeSpan.FromSeconds(20))
                {
                    overlay.Active = null;
                    PaintOverlay();
                }
                if (!Screen.AllScreens.Any(screen => screen.Bounds == bounds)) RefreshDisplays();
                if (server != null && now - lastNetworkCheck > TimeSpan.FromSeconds(5) && !addresses.DroppedDown)
                    RefreshAddresses();
                UpdateControls();
            };
        }

        protected override void OnShown(EventArgs e)
        {
            registered = RegisterHotKey(Handle, Hotkey, 0x0001 | 0x0002 | 0x4000, (uint)Keys.D);
            RefreshDisplays();
            try
            {
                server = new PadServer(port, items => Invoke(new Func<object>(() => Receive(items))),
                    () => (RasterFrame)Invoke(new Func<RasterFrame>(() => new RasterFrame
                    {
                        Version = overlay.InkVersion,
                        Image = overlay.CopyCommittedInk()
                    })), () => (RasterFrame)Invoke(new Func<RasterFrame>(CaptureScreen)));
                code.Text = "Code  " + server.Token.Insert(5, " ");
                RefreshAddresses();
            }
            catch (SocketException e2)
            {
                problem = "The drawing pad could not listen on port " + port + ". " + e2.Message;
            }
            UpdateControls();
            timer.Start();
            base.OnShown(e);
        }

        private void RefreshDisplays()
        {
            DisplayChoice current = displays.SelectedItem as DisplayChoice;
            string selected = current == null ? null : current.Screen.DeviceName;
            DisplayChoice[] available = Screen.AllScreens.Select((screen, index) => new DisplayChoice(screen, index + 1)).ToArray();
            displays.BeginUpdate();
            displays.Items.Clear();
            displays.Items.AddRange(available);
            int indexToSelect = Array.FindIndex(available, item => item.Screen.DeviceName == selected);
            if (indexToSelect < 0) indexToSelect = Array.FindIndex(available, item => item.Screen.Primary);
            if (available.Length > 0) displays.SelectedIndex = Math.Max(0, indexToSelect);
            displays.EndUpdate();
        }

        private void RefreshAddresses()
        {
            lastNetworkCheck = DateTime.UtcNow;
            List<IPAddress> found = new List<IPAddress>();
            try
            {
                foreach (NetworkInterface adapter in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (adapter.OperationalStatus != OperationalStatus.Up || adapter.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (UnicastIPAddressInformation address in adapter.GetIPProperties().UnicastAddresses)
                    {
                        if (address.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(address.Address) &&
                            !address.Address.ToString().StartsWith("169.254."))
                            found.Add(address.Address);
                    }
                }
            }
            catch (NetworkInformationException) { }
            List<string> choices = found.Distinct().OrderByDescending(IsPrivate)
                .Select(address => "http://" + address + ":" + server.Port).ToList();
            choices.Add("http://127.0.0.1:" + server.Port);
            if (addresses.Items.Cast<string>().SequenceEqual(choices)) return;
            string current = addresses.SelectedItem as string;
            addresses.Items.Clear();
            addresses.Items.AddRange(choices.ToArray());
            int selected = addresses.Items.IndexOf(current ?? "");
            if (selected == choices.Count - 1 && choices.Count > 1) selected = 0;
            addresses.SelectedIndex = Math.Max(0, selected);
        }

        private static bool IsPrivate(IPAddress address)
        {
            byte[] bytes = address.GetAddressBytes();
            return bytes[0] == 10 || (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31) || (bytes[0] == 192 && bytes[1] == 168);
        }

        private void SetDisplay()
        {
            DisplayChoice choice = displays.SelectedItem as DisplayChoice;
            if (choice == null) return;
            Rectangle selectedBounds = choice.Screen.Bounds;
            if (bounds != selectedBounds || displayDevice != choice.Screen.DeviceName)
            {
                bounds = selectedBounds;
                displayDevice = choice.Screen.DeviceName;
                displayVersion++;
            }
            try
            {
                overlay.SelectDisplay(bounds);
                if (enabled && !overlay.Visible) overlay.Show();
                PaintOverlay();
            }
            catch (System.ComponentModel.Win32Exception error) { OverlayError(error); }
        }

        private void Toggle()
        {
            enabled = !enabled;
            overlay.Active = null;
            if (enabled) SetDisplay();
            else overlay.Hide();
            UpdateControls();
        }

        private void PaintOverlay()
        {
            try { overlay.Render(); }
            catch (System.ComponentModel.Win32Exception error) { OverlayError(error); }
        }

        private RasterFrame CaptureScreen()
        {
            if (bounds.IsEmpty) return null;
            try { return new RasterFrame { Version = displayVersion, Image = Overlay.CaptureScreen(bounds) }; }
            catch (System.ComponentModel.Win32Exception) { return null; }
        }

        private void OverlayError(Exception error)
        {
            problem = "Windows could not display the overlay. " + error.Message;
            enabled = false;
            overlay.Hide();
        }

        private void LocalAction(string action)
        {
            if (Apply(new PadEvent { op = action })) PaintOverlay();
            UpdateControls();
        }

        private object Receive(PadEvent[] items)
        {
            lastSeen = DateTime.UtcNow;
            bool changed = false;
            if (items != null)
                foreach (PadEvent item in items)
                    if (item != null) changed |= Apply(item);
            if (changed) PaintOverlay();
            UpdateControls();
            return new { width = bounds.Width, height = bounds.Height, enabled, displayVersion, inkVersion = overlay.InkVersion,
                undo = overlay.HistoryPosition > 0, redo = overlay.HistoryPosition < overlay.History.Count,
                hasInk = overlay.HistoryPosition > 0 && overlay.History[overlay.HistoryPosition - 1].Kind != "clear" };
        }

        private bool Apply(PadEvent item)
        {
            switch (item.op)
            {
                case "toggle": Toggle(); return false;
                case "undo": overlay.Step(-1); return true;
                case "redo": overlay.Step(1); return true;
                case "clear":
                    overlay.Active = null;
                    if (overlay.HistoryPosition > 0 && overlay.History[overlay.HistoryPosition - 1].Kind != "clear")
                        overlay.Commit(new InkMark { Kind = "clear" });
                    return true;
                case "begin":
                    if (!enabled || string.IsNullOrEmpty(item.id) || item.id.Length > 80) return false;
                    if (Array.IndexOf(new[] { "pen", "line", "arrow", "rectangle", "ellipse", "text", "eraser" }, item.tool) < 0) return false;
                    InkMark mark = new InkMark
                    {
                        Id = item.id, Kind = item.tool, Text = item.text ?? "",
                        Stroke = ParseColor(item.color, Color.FromArgb(248, 87, 106)),
                        Fill = ParseColor(item.fill, Color.Transparent),
                        Width = (float)Math.Max(1, Math.Min(160, double.IsNaN(item.width) ? 5 : item.width)),
                        Pressure = item.pressure
                    };
                    if (mark.Text.Length > 120) mark.Text = mark.Text.Substring(0, 120);
                    if (mark.Kind == "text" && string.IsNullOrWhiteSpace(mark.Text)) return false;
                    mark.Add(item.points);
                    if (mark.Points.Count == 0) return false;
                    lastInk = DateTime.UtcNow;
                    overlay.Active = mark;
                    return true;
                case "move":
                case "end":
                case "cancel":
                    InkMark active = overlay.Active;
                    if (active == null || active.Id != item.id) return false;
                    lastInk = DateTime.UtcNow;
                    if (item.op != "cancel") active.Add(item.points);
                    if (item.op != "move")
                    {
                        overlay.Active = null;
                        if (item.op == "end") overlay.Commit(active);
                    }
                    return true;
                default: return false;
            }
        }

        private static Color ParseColor(string value, Color fallback)
        {
            int rgb;
            if (value != null && value.Length == 7 && value[0] == '#' &&
                int.TryParse(value.Substring(1), System.Globalization.NumberStyles.HexNumber, null, out rgb))
                return Color.FromArgb(unchecked((int)0xff000000) | rgb);
            return fallback;
        }

        private void UpdateControls()
        {
            toggle.Text = enabled ? "Hide overlay" : "Show overlay";
            undo.Enabled = overlay.HistoryPosition > 0;
            redo.Enabled = overlay.HistoryPosition < overlay.History.Count;
            clear.Enabled = overlay.HistoryPosition > 0 && overlay.History[overlay.HistoryPosition - 1].Kind != "clear";
            copy.Enabled = open.Enabled = server != null && addresses.SelectedItem != null;
            bool connected = DateTime.UtcNow - lastSeen < TimeSpan.FromSeconds(6);
            string shortcut = registered ? "  ·  Ctrl+Alt+D" : "  ·  Shortcut unavailable";
            string connection = connected ? "Pad connected" : addresses.Items.Count == 1 ? "No LAN address detected" : "Waiting for pad";
            status.Text = problem ?? ((enabled ? "Overlay on" : "Overlay off") + shortcut + "  ·  " + connection);
        }

        private void CopyLink()
        {
            if (server == null) return;
            Clipboard.SetText(addresses.SelectedItem + "/#" + server.Token);
            copy.Text = "Link copied";
            Timer reset = new Timer { Interval = 1700 };
            reset.Tick += delegate { copy.Text = "Copy Surface link"; reset.Dispose(); };
            reset.Start();
        }

        private void OpenPad()
        {
            if (server == null) return;
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("http://127.0.0.1:" + server.Port + "/#" + server.Token) { UseShellExecute = true });
        }

        private static Label Caption(string text, int top, bool muted = false)
        {
            return new Label
            {
                Text = text, AutoSize = true, Margin = new Padding(0, top, 0, 3),
                ForeColor = muted ? Color.FromArgb(170, 183, 201) : Color.FromArgb(234, 239, 247)
            };
        }

        private static void ConfigureCombo(ComboBox combo)
        {
            combo.DropDownStyle = ComboBoxStyle.DropDownList;
            combo.Dock = DockStyle.Top;
            combo.Margin = new Padding(0);
            combo.DrawMode = DrawMode.OwnerDrawFixed;
            combo.BackColor = Color.FromArgb(39, 49, 64);
            combo.ForeColor = Color.FromArgb(234, 239, 247);
            combo.ItemHeight = 24;
            combo.DrawItem += delegate(object sender, DrawItemEventArgs item)
            {
                item.DrawBackground();
                if (item.Index >= 0)
                {
                    Rectangle textArea = Rectangle.Inflate(item.Bounds, -6, 0);
                    TextRenderer.DrawText(item.Graphics, combo.Items[item.Index].ToString(), item.Font, textArea, item.ForeColor,
                        TextFormatFlags.VerticalCenter | TextFormatFlags.Left | TextFormatFlags.NoPrefix);
                }
                item.DrawFocusRectangle();
            };
        }

        private void ConfigureButton(Button button, string label, Action action, bool primary = false)
        {
            button.Text = label;
            button.AutoSize = true;
            button.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            button.Padding = new Padding(8, 3, 8, 3);
            button.Margin = new Padding(0, 0, 7, 0);
            button.FlatStyle = FlatStyle.Flat;
            button.FlatAppearance.BorderSize = 0;
            button.BackColor = primary ? Color.FromArgb(169, 240, 201) : Color.FromArgb(39, 49, 64);
            button.ForeColor = primary ? Color.FromArgb(21, 44, 33) : ForeColor;
            button.Click += delegate { action(); };
        }

        private static FlowLayoutPanel Row(int top, params Control[] children)
        {
            FlowLayoutPanel row = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Top, WrapContents = false, Margin = new Padding(0, top, 0, 0) };
            row.Controls.AddRange(children);
            return row;
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x0312 && message.WParam.ToInt32() == Hotkey) Toggle();
            base.WndProc(ref message);
            if (message.Msg == 0x007E && IsHandleCreated && displays.IsHandleCreated) BeginInvoke(new Action(RefreshDisplays));
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            timer.Dispose();
            if (registered) UnregisterHotKey(Handle, Hotkey);
            if (server != null) server.Dispose();
            overlay.Dispose();
            base.OnFormClosed(e);
        }

        [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
        [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr window, int id);

        private sealed class DisplayChoice
        {
            internal readonly Screen Screen;
            private readonly int index;
            internal DisplayChoice(Screen screen, int index) { Screen = screen; this.index = index; }
            public override string ToString() { return "Display " + index + "   ·   " + Screen.Bounds.Width + " × " + Screen.Bounds.Height + (Screen.Primary ? "   ·   Primary" : ""); }
        }
    }
}
