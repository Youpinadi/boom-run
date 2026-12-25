# Static dev server with caching disabled (so edits always show up on reload).
import http.server, sys

class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

port = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
# Threaded: the page loads many files at once, and a one-at-a-time server drops some of the connections
class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128

with Server(("127.0.0.1", port), NoCache) as httpd:
    print(f"Serving on http://localhost:{port}")
    httpd.serve_forever()
