using System;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Collections.Generic;

namespace ScreenInk
{
    internal sealed class InkPoint
    {
        internal float X, Y, Pressure;
        internal InkPoint(double[] sample)
        {
            X = Clamp(sample[0]);
            Y = Clamp(sample[1]);
            Pressure = sample.Length > 2 ? Clamp(sample[2]) : 0.5f;
        }
        private static float Clamp(double value)
        {
            return double.IsNaN(value) ? 0 : (float)Math.Max(0, Math.Min(1, value));
        }
    }

    internal sealed class InkMark
    {
        internal string Id, Kind, Text;
        internal Color Stroke, Fill;
        internal float Width;
        internal bool Pressure;
        internal readonly List<InkPoint> Points = new List<InkPoint>();

        internal void Add(double[][] samples)
        {
            if (samples == null) return;
            foreach (double[] sample in samples)
            {
                if (sample == null || sample.Length < 2) continue;
                InkPoint point = new InkPoint(sample);
                if (Points.Count > 0)
                {
                    InkPoint last = Points[Points.Count - 1];
                    if (last.X == point.X && last.Y == point.Y && last.Pressure == point.Pressure) continue;
                }
                if (Kind != "pen" && Kind != "eraser" && Points.Count == 2)
                    Points[1] = point;
                else if (Points.Count < 16000)
                    Points.Add(point);
            }
        }

        internal void Draw(Graphics graphics, Size size)
        {
            if (Kind == "clear")
            {
                graphics.Clear(Color.Transparent);
                return;
            }
            if (Points.Count == 0) return;
            PointF first = Position(Points[0], size);
            PointF last = Position(Points[Points.Count - 1], size);
            float width = Width * size.Height / 900f;
            if (Kind == "text")
            {
                using (Font font = new Font("Segoe UI", width, FontStyle.Bold, GraphicsUnit.Pixel))
                using (SolidBrush brush = new SolidBrush(Stroke))
                using (StringFormat format = new StringFormat(StringFormat.GenericTypographic))
                {
                    format.FormatFlags |= StringFormatFlags.NoWrap;
                    graphics.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    graphics.DrawString(Text, font, brush, first, format);
                }
                return;
            }
            if (Kind == "pen" || Kind == "eraser")
            {
                DrawFreehand(graphics, size, 0);
                return;
            }
            using (Pen pen = MakePen(Stroke, width))
            using (SolidBrush brush = new SolidBrush(Fill))
            {
                if (Kind == "line" || Kind == "arrow")
                {
                    graphics.DrawLine(pen, first, last);
                    if (Kind == "arrow" && first != last)
                    {
                        float dx = last.X - first.X, dy = last.Y - first.Y;
                        double angle = Math.Atan2(dy, dx);
                        double length = Math.Min(Math.Sqrt(dx * dx + dy * dy) * 0.7, Math.Max(size.Height * 0.016, width * 3));
                        foreach (double offset in new[] { -0.55, 0.55 })
                            graphics.DrawLine(pen, last, new PointF(last.X - (float)(length * Math.Cos(angle + offset)), last.Y - (float)(length * Math.Sin(angle + offset))));
                    }
                    return;
                }
                RectangleF rect = RectangleF.FromLTRB(Math.Min(first.X, last.X), Math.Min(first.Y, last.Y), Math.Max(first.X, last.X), Math.Max(first.Y, last.Y));
                if (rect.Width < 1 || rect.Height < 1) return;
                if (Kind == "rectangle")
                {
                    if (Fill.A != 0) graphics.FillRectangle(brush, rect);
                    graphics.DrawRectangle(pen, rect.X, rect.Y, rect.Width, rect.Height);
                }
                else if (Kind == "ellipse")
                {
                    if (Fill.A != 0) graphics.FillEllipse(brush, rect);
                    graphics.DrawEllipse(pen, rect);
                }
            }
        }

        internal void DrawFreehand(Graphics graphics, Size size, int drawn)
        {
            if (Points.Count <= drawn) return;
            float width = Width * size.Height / 900f;
            bool erase = Kind == "eraser";
            graphics.CompositingMode = erase ? CompositingMode.SourceCopy : CompositingMode.SourceOver;
            using (SolidBrush brush = new SolidBrush(erase ? Color.Transparent : Stroke))
            using (Pen pen = MakePen(brush.Color, width))
            {
                if (drawn == 0)
                {
                    PointF start = Position(Points[0], size);
                    float dot = PointWidth(width, Points[0].Pressure);
                    graphics.FillEllipse(brush, start.X - dot / 2, start.Y - dot / 2, dot, dot);
                }
                for (int i = Math.Max(drawn, 1); i < Points.Count; i++)
                {
                    pen.Width = PointWidth(width, (Points[i - 1].Pressure + Points[i].Pressure) / 2);
                    graphics.DrawLine(pen, Position(Points[i - 1], size), Position(Points[i], size));
                }
            }
            graphics.CompositingMode = CompositingMode.SourceOver;
        }

        private float PointWidth(float width, float pressure)
        {
            return Math.Max(1, Pressure ? width * (0.3f + pressure * 1.4f) : width);
        }

        private static PointF Position(InkPoint point, Size size)
        {
            return new PointF(point.X * (size.Width - 1), point.Y * (size.Height - 1));
        }

        private static Pen MakePen(Color color, float width)
        {
            return new Pen(color, Math.Max(1, width)) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };
        }
    }

    internal sealed class Overlay : Form
    {
        private Rectangle display;
        private IntPtr dc, dib, previous;
        private Bitmap front, committed;
        private InkMark drawnMark;
        private int drawnPoints;
        private bool dirty = true;
        internal readonly List<InkMark> History = new List<InkMark>();
        internal int HistoryPosition;
        internal InkMark Active;
        internal long InkVersion { get; private set; }

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams settings = base.CreateParams;
                settings.ExStyle |= 0x80000 | 0x20 | 0x80 | 0x08000000;
                return settings;
            }
        }

        internal Overlay()
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            ShowInTaskbar = false;
            TopMost = true;
        }

        internal void SelectDisplay(Rectangle bounds)
        {
            if (display == bounds && front != null) return;
            ReleaseBuffers();
            display = bounds;
            Bounds = bounds;
            dc = CreateCompatibleDC(IntPtr.Zero);
            if (dc == IntPtr.Zero) throw new Win32Exception();
            BitmapInfo info = new BitmapInfo { Size = 40, Width = bounds.Width, Height = -bounds.Height, Planes = 1, BitCount = 32 };
            IntPtr pixels;
            dib = CreateDIBSection(dc, ref info, 0, out pixels, IntPtr.Zero, 0);
            if (dib == IntPtr.Zero) throw new Win32Exception();
            previous = SelectObject(dc, dib);
            if (previous == IntPtr.Zero || previous == new IntPtr(-1)) throw new Win32Exception();
            front = new Bitmap(bounds.Width, bounds.Height, bounds.Width * 4, PixelFormat.Format32bppPArgb, pixels);
            committed = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppPArgb);
            dirty = true;
            drawnMark = null;
            InkVersion++;
        }

        internal void Commit(InkMark mark)
        {
            if (HistoryPosition < History.Count) History.RemoveRange(HistoryPosition, History.Count - HistoryPosition);
            History.Add(mark);
            HistoryPosition++;
            InkVersion++;
            if (!dirty && committed != null)
                using (Graphics graphics = DrawingContext(committed)) mark.Draw(graphics, committed.Size);
            drawnMark = null;
        }

        internal void Step(int direction)
        {
            Active = null;
            int next = Math.Max(0, Math.Min(History.Count, HistoryPosition + direction));
            if (next != HistoryPosition)
            {
                HistoryPosition = next;
                InkVersion++;
                dirty = true;
            }
        }

        internal Bitmap CopyCommittedInk()
        {
            if (committed == null) return new Bitmap(1, 1);
            RefreshCommittedInk();
            return ScaleCopy(committed, 1600);
        }

        internal static Bitmap CaptureScreen(Rectangle bounds)
        {
            using (Bitmap capture = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppRgb))
            {
                using (Graphics graphics = Graphics.FromImage(capture))
                {
                    // SourceCopy leaves the layered ScreenInk overlay out of the background.
                    graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size, CopyPixelOperation.SourceCopy);
                }
                return ScaleCopy(capture, 2400);
            }
        }

        private static Bitmap ScaleCopy(Bitmap source, int maxEdge)
        {
            double scale = Math.Min(1, (double)maxEdge / Math.Max(source.Width, source.Height));
            Size size = new Size(Math.Max(1, (int)Math.Round(source.Width * scale)),
                Math.Max(1, (int)Math.Round(source.Height * scale)));
            Bitmap copy = new Bitmap(size.Width, size.Height, source.PixelFormat);
            using (Graphics graphics = Graphics.FromImage(copy))
            {
                graphics.CompositingMode = CompositingMode.SourceCopy;
                graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                graphics.DrawImage(source, new Rectangle(Point.Empty, size), 0, 0,
                    source.Width, source.Height, GraphicsUnit.Pixel);
            }
            return copy;
        }

        private void RefreshCommittedInk()
        {
            if (!dirty) return;
            int beginning = HistoryPosition - 1;
            while (beginning >= 0 && History[beginning].Kind != "clear") beginning--;
            using (Graphics graphics = DrawingContext(committed))
            {
                graphics.Clear(Color.Transparent);
                for (int i = beginning + 1; i < HistoryPosition; i++) History[i].Draw(graphics, committed.Size);
            }
            dirty = false;
            drawnMark = null;
        }

        internal void Render()
        {
            if (front == null || !Visible) return;
            RefreshCommittedInk();
            bool freehand = Active != null && (Active.Kind == "pen" || Active.Kind == "eraser");
            using (Graphics graphics = DrawingContext(front))
            {
                if (!freehand || drawnMark != Active)
                {
                    graphics.CompositingMode = CompositingMode.SourceCopy;
                    graphics.DrawImageUnscaled(committed, 0, 0);
                    graphics.CompositingMode = CompositingMode.SourceOver;
                    drawnPoints = 0;
                }
                if (freehand)
                {
                    Active.DrawFreehand(graphics, front.Size, drawnPoints);
                    drawnPoints = Active.Points.Count;
                }
                else if (Active != null) Active.Draw(graphics, front.Size);
            }
            drawnMark = Active;
            Point destination = display.Location;
            Point source = Point.Empty;
            Size size = display.Size;
            Blend blend = new Blend { Alpha = 255, Format = 1 };
            if (!UpdateLayeredWindow(Handle, IntPtr.Zero, ref destination, ref size, dc, ref source, 0, ref blend, 2))
                throw new Win32Exception();
        }

        private static Graphics DrawingContext(Bitmap bitmap)
        {
            Graphics graphics = Graphics.FromImage(bitmap);
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
            return graphics;
        }

        private void ReleaseBuffers()
        {
            if (front != null) { front.Dispose(); front = null; }
            if (committed != null) { committed.Dispose(); committed = null; }
            if (previous != IntPtr.Zero && previous != new IntPtr(-1)) SelectObject(dc, previous);
            if (dib != IntPtr.Zero) DeleteObject(dib);
            if (dc != IntPtr.Zero) DeleteDC(dc);
            dib = dc = previous = IntPtr.Zero;
        }

        protected override void Dispose(bool disposing)
        {
            ReleaseBuffers();
            base.Dispose(disposing);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BitmapInfo
        {
            internal int Size, Width, Height;
            internal short Planes, BitCount;
            internal int Compression, ImageSize, XResolution, YResolution, ColorsUsed, ColorsImportant, Colors;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct Blend { internal byte Operation, Flags, Alpha, Format; }

        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr CreateCompatibleDC(IntPtr source);
        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo info, uint usage, out IntPtr pixels, IntPtr section, int offset);
        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool UpdateLayeredWindow(IntPtr window, IntPtr target, ref Point destination, ref Size size, IntPtr source, ref Point from, int key, ref Blend blend, int flags);
    }
}
