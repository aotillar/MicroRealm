"""MicroRealm: serve the dashboard locally (gazette.bat runs this).

Like `python -m http.server`, plus `Cache-Control: no-cache`, so the browser asks again on every
load and never runs an old copy of a script or stylesheet after the code changes (it still gets a
quick 304 when nothing changed). Without it, files untouched for days are kept for hours, and a
new page can run with an old stylesheet or module.

    python scripts/serve.py [PORT]      (default 8000; serves the repository root)
"""
import functools
import http.server
import os
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    handler = functools.partial(NoCacheHandler, directory=root)
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
        print(f"MicroRealm Gazette: http://localhost:{port}/")
        httpd.serve_forever()


if __name__ == "__main__":
    main()
