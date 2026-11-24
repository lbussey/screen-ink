using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace ScreenInk
{
    internal sealed class RasterFrame
    {
        internal long Version;
        internal Bitmap Image;
    }

    internal sealed class PadEvent
    {
        public string op { get; set; }
        public string id { get; set; }
        public string tool { get; set; }
        public string color { get; set; }
        public string fill { get; set; }
        public string text { get; set; }
        public double width { get; set; }
        public bool pressure { get; set; }
        public double[][] points { get; set; }
    }

    internal sealed class PadServer : IDisposable
    {
        private const int MaxBody = 65536;
        private readonly TcpListener listener;
        private readonly Func<PadEvent[], object> dispatch;
        private readonly Func<RasterFrame> captureInk, captureScreen;
        private readonly Dictionary<string, Asset> assets = new Dictionary<string, Asset>();
        private readonly HashSet<TcpClient> clients = new HashSet<TcpClient>();
        private readonly object gate = new object();
        private bool stopped;
        internal readonly string Token;
        internal int Port { get { return ((IPEndPoint)listener.LocalEndpoint).Port; } }

        internal PadServer(int port, Func<PadEvent[], object> dispatch, Func<RasterFrame> captureInk, Func<RasterFrame> captureScreen)
        {
            this.dispatch = dispatch;
            this.captureInk = captureInk;
            this.captureScreen = captureScreen;
            byte[] secret = new byte[10];
            using (RandomNumberGenerator random = RandomNumberGenerator.Create()) random.GetBytes(secret);
            const string alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
            StringBuilder code = new StringBuilder(secret.Length);
            foreach (byte value in secret) code.Append(alphabet[value & 31]);
            Token = code.ToString();
            AddAsset("/", "pad.html", "text/html; charset=utf-8");
            AddAsset("/pad.css", "pad.css", "text/css; charset=utf-8");
            AddAsset("/pad.js", "pad.js", "text/javascript; charset=utf-8");
            listener = new TcpListener(IPAddress.Any, port);
            listener.Start(24);
            new Thread(Accept) { IsBackground = true, Name = "Drawing pad listener" }.Start();
        }

        private void AddAsset(string route, string file, string type)
        {
            using (Stream source = Assembly.GetExecutingAssembly().GetManifestResourceStream(file))
            using (MemoryStream output = new MemoryStream())
            {
                source.CopyTo(output);
                assets.Add(route, new Asset { Body = output.ToArray(), Type = type });
            }
        }

        private void Accept()
        {
            while (true)
            {
                TcpClient client;
                try { client = listener.AcceptTcpClient(); }
                catch (SocketException) { return; }
                catch (ObjectDisposedException) { return; }
                lock (gate)
                {
                    if (stopped || clients.Count >= 48) { client.Close(); continue; }
                    clients.Add(client);
                }
                ThreadPool.QueueUserWorkItem(delegate { Serve(client); });
            }
        }

        private void Serve(TcpClient client)
        {
            try
            {
                using (client)
                {
                    client.NoDelay = true;
                    client.ReceiveTimeout = 6000;
                    client.SendTimeout = 5000;
                    using (NetworkStream stream = client.GetStream())
                    using (BufferedStream input = new BufferedStream(stream, 4096))
                    {
                        while (Request(input, stream)) { }
                    }
                }
            }
            catch (IOException) { }
            catch (SocketException) { }
            catch (ObjectDisposedException) { }
            finally { lock (gate) clients.Remove(client); }
        }

        private bool Request(Stream input, Stream output)
        {
            string first = ReadLine(input, 2048);
            if (first == null) return false;
            string[] request = first.Split(' ');
            if (request.Length != 3 || (request[2] != "HTTP/1.1" && request[2] != "HTTP/1.0")) return false;
            Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            int total = 0;
            while (true)
            {
                string line = ReadLine(input, 8192);
                if (line == null || (total += line.Length + 2) > 16000) return false;
                if (line.Length == 0) break;
                int separator = line.IndexOf(':');
                if (separator < 1) return false;
                string name = line.Substring(0, separator);
                if (headers.ContainsKey(name)) return false;
                headers.Add(name, line.Substring(separator + 1).Trim());
            }
            bool keepAlive = request[2] == "HTTP/1.1" && !string.Equals(Get(headers, "Connection"), "close", StringComparison.OrdinalIgnoreCase);
            string lengthHeader = Get(headers, "Content-Length");
            int length = 0;
            if (headers.ContainsKey("Transfer-Encoding") ||
                (lengthHeader != null && (!int.TryParse(lengthHeader, out length) || length < 0 || length > MaxBody)))
                return Reply(output, "400 Bad Request", "text/plain", Utf8("Invalid request."), false);

            byte[] body = new byte[length];
            for (int read = 0; read < body.Length;)
            {
                int next = input.Read(body, read, body.Length - read);
                if (next == 0) return false;
                read += next;
            }
            string path = request[1].Split('?')[0];
            Asset asset;
            if (request[0] == "GET" && assets.TryGetValue(path, out asset))
                return Reply(output, "200 OK", asset.Type, asset.Body, keepAlive);

            bool state = request[0] == "GET" && path == "/api/state";
            bool events = request[0] == "POST" && path == "/api/events";
            bool ink = request[0] == "GET" && path == "/api/ink";
            bool screen = request[0] == "GET" && path == "/api/screen";
            if (!state && !events && !ink && !screen)
                return Reply(output, "404 Not Found", "text/plain", Utf8("Page not found."), keepAlive);
            if (!Matches(Get(headers, "Authorization"), "Bearer " + Token))
                return Reply(output, "401 Unauthorized", "text/plain", Utf8("Open the current Surface link from ScreenInk."), keepAlive);
            if (ink || screen) return SendImage(output, keepAlive, screen ? captureScreen : captureInk);
            JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = MaxBody, RecursionLimit = 12 };
            PadEvent[] items = null;
            if (events)
            {
                try { items = json.Deserialize<PadEvent[]>(Encoding.UTF8.GetString(body)); }
                catch (ArgumentException) { }
                catch (InvalidOperationException) { }
                catch (FormatException) { }
                catch (OverflowException) { }
                if (items == null || items.Length == 0 || items.Length > 32)
                    return Reply(output, "400 Bad Request", "text/plain", Utf8("Invalid event batch."), keepAlive);
            }
            object result;
            try { result = dispatch(items); }
            catch (InvalidOperationException) { return Reply(output, "503 Service Unavailable", "text/plain", Utf8("ScreenInk is closing."), false); }
            return Reply(output, "200 OK", "application/json; charset=utf-8", Utf8(json.Serialize(result)), keepAlive);
        }

        private static bool SendImage(Stream output, bool keepAlive, Func<RasterFrame> capture)
        {
            RasterFrame frame;
            try { frame = capture(); }
            catch (InvalidOperationException) { return Reply(output, "503 Service Unavailable", "text/plain", Utf8("ScreenInk is closing."), false); }
            if (frame == null) return Reply(output, "503 Service Unavailable", "text/plain", Utf8("The selected display could not be captured."), keepAlive);
            byte[] body;
            using (frame.Image)
            using (MemoryStream encoded = new MemoryStream())
            {
                frame.Image.Save(encoded, ImageFormat.Png);
                body = encoded.ToArray();
            }
            string version = "X-ScreenInk-Version: " + frame.Version.ToString(CultureInfo.InvariantCulture) + "\r\n";
            return Reply(output, "200 OK", "image/png", body, keepAlive, version);
        }

        private static string Get(Dictionary<string, string> headers, string name)
        {
            string value;
            return headers.TryGetValue(name, out value) ? value : null;
        }

        private static bool Matches(string given, string expected)
        {
            if (given == null || given.Length != expected.Length) return false;
            int difference = 0;
            for (int i = 0; i < expected.Length; i++) difference |= given[i] ^ expected[i];
            return difference == 0;
        }

        private static string ReadLine(Stream input, int limit)
        {
            StringBuilder line = new StringBuilder();
            while (line.Length <= limit)
            {
                int next = input.ReadByte();
                if (next < 0) return null;
                if (next == '\n' && line.Length > 0 && line[line.Length - 1] == '\r')
                    return line.ToString(0, line.Length - 1);
                line.Append((char)next);
            }
            return null;
        }

        private static bool Reply(Stream output, string status, string type, byte[] body, bool keepAlive, string extraHeaders = "")
        {
            string headers = "HTTP/1.1 " + status + "\r\nContent-Type: " + type + "\r\nContent-Length: " + body.Length +
                "\r\nConnection: " + (keepAlive ? "keep-alive" : "close") +
                "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff" +
                "\r\nContent-Security-Policy: default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'\r\n" +
                extraHeaders + "\r\n";
            byte[] header = Encoding.ASCII.GetBytes(headers);
            output.Write(header, 0, header.Length);
            output.Write(body, 0, body.Length);
            output.Flush();
            return keepAlive;
        }

        private static byte[] Utf8(string value) { return Encoding.UTF8.GetBytes(value); }

        public void Dispose()
        {
            lock (gate)
            {
                if (stopped) return;
                stopped = true;
                listener.Stop();
                foreach (TcpClient client in clients) client.Close();
            }
        }

        private sealed class Asset { internal byte[] Body; internal string Type; }
    }
}
