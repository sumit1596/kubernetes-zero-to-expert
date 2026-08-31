#!/usr/bin/env python3
"""
serve.py — the development server for the guide.

    python3 tools/serve.py            # http://localhost:8080
    python3 tools/serve.py 8081       # pick a port

Why not `python3 -m http.server`?

    That server sends `Last-Modified` but no `Cache-Control` and no `ETag`.
    With no explicit freshness directive a browser falls back to *heuristic*
    caching — typically 10% of the time since the file was last modified — and
    will happily reuse a cached copy of style.css or md.js WITHOUT revalidating.

    The practical effect: you edit a file, hit refresh, and see the old page.
    It looks like your change did not work when in fact it never arrived.

This server sends `Cache-Control: no-store` for everything, so a plain refresh
always fetches the current file. It also picks a free port automatically and
sets the correct charset so em dashes and box-drawing characters render.

For publishing, nothing here matters: GitHub Pages and every CDN send proper
ETags. This is purely to make local development honest.
"""

import functools
import http.server
import os
import socket
import sys
import webbrowser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Server(http.server.ThreadingHTTPServer):
    """Threaded, like the stdlib default.

    A single-threaded server serialises requests, so a page pulling an HTML
    file plus a stylesheet plus three scripts can stall behind itself — the
    page appears to hang. ThreadingHTTPServer is what `python -m http.server`
    has used since 3.7, and it is what this needs too.
    """
    daemon_threads = True
    allow_reuse_address = True


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    """Static file handler that refuses to let the browser cache anything."""

    protocol_version = "HTTP/1.1"      # keep-alive, so assets load in parallel

    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js":   "text/javascript; charset=utf-8",
        ".css":  "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".md":   "text/plain; charset=utf-8",
        ".yaml": "text/plain; charset=utf-8",
        ".yml":  "text/plain; charset=utf-8",
        ".svg":  "image/svg+xml",
        ".json": "application/json; charset=utf-8",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def log_message(self, fmt, *args):
        # keep the console quiet apart from genuine problems
        status = str(args[1]) if len(args) > 1 else ""
        if status.startswith(("4", "5")):
            sys.stderr.write("  %s %s\n" % (status, args[0]))


def free_port(preferred):
    for port in [preferred] + list(range(preferred + 1, preferred + 20)):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise SystemExit("no free port found near %d" % preferred)


def main():
    want = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    port = free_port(want)

    handler = functools.partial(NoCacheHandler, directory=ROOT)

    with Server(("127.0.0.1", port), handler) as httpd:
        url = "http://localhost:%d/" % port
        print("\n  Kubernetes: Zero to Expert")
        print("  " + "-" * 46)
        print("  serving : %s" % ROOT)
        print("  url     : %s" % url)
        if port != want:
            print("  note    : port %d was busy, using %d" % (want, port))
        print("  caching : disabled — edits show up on a plain refresh")
        print("  stop    : Ctrl+C\n")

        if "--no-open" not in sys.argv:
            try:
                webbrowser.open(url)
            except Exception:
                pass

        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n  stopped\n")


if __name__ == "__main__":
    main()
