# Static dev server with caching disabled (so edits always show up on reload).
import http.server, socketserver, sys

class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

port = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
socketserver.TCPServer.allow_reuse_address = True
with socketserver.TCPServer(("127.0.0.1", port), NoCache) as httpd:
    print(f"Serving on http://localhost:{port}")
    httpd.serve_forever()
