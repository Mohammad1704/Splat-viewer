"""Splat Viewer desktop app.

A native window (PySide6 + Qt WebEngine) around the WebGL viewer in this
folder (index.html / viewer.js, based on antimatter15/splat). No browser and
no web server: the page and your splat files are served to the window by an
in-process URL scheme handler.

Usage:
    python app.py [file.ply file.splat ...]

Files given on the command line (or dropped onto the launcher) are opened as
layers. Inside the app use "Open files..." or drag files onto the window.
"""

from __future__ import annotations

import json
import getpass
import os
import sys
from pathlib import Path
from urllib.parse import quote

# Let WebGL2 run even on GPUs Chromium would otherwise block-list.
os.environ.setdefault("QTWEBENGINE_CHROMIUM_FLAGS", "--ignore-gpu-blocklist")

from PySide6.QtCore import QDir, QFile, QIODevice, QLockFile, QUrl, QUrlQuery
from PySide6.QtNetwork import QLocalServer, QLocalSocket
from PySide6.QtGui import QDesktopServices, QIcon
from PySide6.QtWebEngineCore import (
    QWebEngineDownloadRequest,
    QWebEnginePage,
    QWebEngineProfile,
    QWebEngineUrlRequestJob,
    QWebEngineUrlScheme,
    QWebEngineUrlSchemeHandler,
)
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QApplication, QFileDialog, QMainWindow

APP_DIR = Path(__file__).resolve().parent
SCHEME = b"splat"
HOST = "app"
SPLAT_EXTS = {".ply", ".splat"}
SERVER_NAME = "SplatViewer-" + getpass.getuser()
MIME = {
    ".html": b"text/html",
    ".js": b"text/javascript",
    ".css": b"text/css",
    ".txt": b"text/plain",
    ".png": b"image/png",
    ".svg": b"image/svg+xml",
}


class SchemeHandler(QWebEngineUrlSchemeHandler):
    """splat://app/<path>        -> files of the viewer folder
    splat://app/file?p=<path>  -> a .ply / .splat file anywhere on disk"""

    def requestStarted(self, job: QWebEngineUrlRequestJob) -> None:
        url = job.requestUrl()
        if url.host() != HOST:
            job.fail(QWebEngineUrlRequestJob.Error.UrlNotFound)
            return
        if url.path() == "/file":
            path = Path(QUrlQuery(url).queryItemValue("p", QUrl.ComponentFormattingOption.FullyDecoded))
            if path.suffix.lower() not in SPLAT_EXTS or not path.is_file():
                job.fail(QWebEngineUrlRequestJob.Error.UrlNotFound)
                return
            mime = b"application/octet-stream"
        else:
            rel = url.path().lstrip("/") or "index.html"
            path = (APP_DIR / rel).resolve()
            if APP_DIR not in path.parents or not path.is_file():
                job.fail(QWebEngineUrlRequestJob.Error.UrlNotFound)
                return
            mime = MIME.get(path.suffix.lower(), b"application/octet-stream")
        f = QFile(str(path), job)  # parented to the job, so it lives as long as the reply
        if not f.open(QIODevice.OpenModeFlag.ReadOnly):
            job.fail(QWebEngineUrlRequestJob.Error.RequestDenied)
            return
        job.reply(mime, f)


class Page(QWebEnginePage):
    """Open web links (e.g. the GitHub credit) in the normal browser."""

    def acceptNavigationRequest(self, url: QUrl, nav_type, is_main_frame: bool) -> bool:
        if url.scheme() in ("http", "https"):
            QDesktopServices.openUrl(url)
            return False
        return super().acceptNavigationRequest(url, nav_type, is_main_frame)

    def createWindow(self, _type):
        # target=_blank links: hand back a throw-away page that forwards the URL.
        tmp = Page(self.profile(), self)
        tmp.urlChanged.connect(lambda u: (QDesktopServices.openUrl(u), tmp.deleteLater()))
        return tmp

    def javaScriptConsoleMessage(self, level, message, line, source):
        if level != QWebEnginePage.JavaScriptConsoleMessageLevel.InfoMessageLevel:
            print(f"[js] {source}:{line}: {message}", file=sys.stderr)


def file_url(path: Path) -> str:
    return "/file?p=" + quote(str(path.resolve()), safe="")


class MainWindow(QMainWindow):
    def __init__(self, files: list[Path]):
        super().__init__()
        self.setWindowTitle("Splat Viewer")
        self.resize(1500, 950)

        self.profile = QWebEngineProfile("SplatViewer", self)
        self.handler = SchemeHandler(self)
        self.profile.installUrlSchemeHandler(SCHEME, self.handler)
        self.profile.downloadRequested.connect(self.on_download)

        self.view = QWebEngineView(self)
        self.view.setPage(Page(self.profile, self.view))
        self.setCentralWidget(self.view)

        self.page_ready = False
        self.pending: list[Path] = list(files)
        self.view.loadFinished.connect(self._on_loaded)
        self.view.load(QUrl(f"splat://{HOST}/index.html"))

    def _on_loaded(self, ok: bool) -> None:
        self.page_ready = ok
        self.add_files([])

    def add_files(self, files: list[Path]) -> None:
        """Open files as layers (from the command line, or sent by a second launch)."""
        self.pending += files
        if not self.page_ready or not self.pending:
            return
        urls = [file_url(p) for p in self.pending]
        self.pending = []
        self.view.page().runJavaScript(f"addUrls({json.dumps(urls)})")

    def bring_to_front(self) -> None:
        if self.isMinimized():
            self.showNormal()
        self.raise_()
        self.activateWindow()

    def on_download(self, req: QWebEngineDownloadRequest) -> None:
        """'Save visible as .splat' -> ask where to save with a normal Save dialog."""
        suggested = str(Path.home() / "Desktop" / req.downloadFileName())
        target, _ = QFileDialog.getSaveFileName(self, "Save splat", suggested, "Splat files (*.splat)")
        if not target:
            req.cancel()
            return
        req.setDownloadDirectory(str(Path(target).parent))
        req.setDownloadFileName(Path(target).name)
        req.accept()
        req.isFinishedChanged.connect(
            lambda: self.statusBar().showMessage(f"Saved {target}", 8000) if req.isFinished() else None
        )


def main() -> int:
    scheme = QWebEngineUrlScheme(SCHEME)
    scheme.setSyntax(QWebEngineUrlScheme.Syntax.Host)
    scheme.setFlags(
        QWebEngineUrlScheme.Flag.SecureScheme
        | QWebEngineUrlScheme.Flag.LocalScheme
        | QWebEngineUrlScheme.Flag.LocalAccessAllowed
        | QWebEngineUrlScheme.Flag.CorsEnabled
        | QWebEngineUrlScheme.Flag.FetchApiAllowed
    )
    QWebEngineUrlScheme.registerScheme(scheme)

    app = QApplication(sys.argv)
    app.setApplicationName("Splat Viewer")
    icon = APP_DIR / "icon.ico"
    if icon.exists():
        app.setWindowIcon(QIcon(str(icon)))

    args = sys.argv[1:]
    selftest = None
    if "--selftest" in args:  # --selftest <out.png>: load files, wait until drawn, screenshot, quit
        i = args.index("--selftest")
        selftest = Path(args[i + 1])
        del args[i : i + 2]
    files = [Path(a).resolve() for a in args if Path(a).suffix.lower() in SPLAT_EXTS and Path(a).is_file()]

    # Single instance: if Splat Viewer is already open, hand the files to it and exit.
    # (Selecting several files in Explorer and choosing "Open with" starts one process per
    # file; this makes them all land as layers in one window.)
    server = None
    if not selftest:
        lock = QLockFile(str(Path(QDir.tempPath()) / "SplatViewer.lock"))
        lock.setStaleLockTime(0)
        if not lock.tryLock(0):
            return 0 if send_to_running(files) else 1
        app._lock = lock  # keep the lock for the app's lifetime
        QLocalServer.removeServer(SERVER_NAME)
        server = QLocalServer(app)
        server.listen(SERVER_NAME)

    win = MainWindow(files)
    win.show()
    if server is not None:
        def on_conn():
            sock = server.nextPendingConnection()
            buf = bytearray()

            def on_read():
                buf.extend(bytes(sock.readAll()))
                if buf.endswith(b"\n"):
                    paths = [Path(p) for p in json.loads(buf.decode("utf-8"))]
                    win.add_files([p for p in paths if p.is_file()])
                    win.bring_to_front()
                    sock.disconnectFromServer()

            sock.readyRead.connect(on_read)

        server.newConnection.connect(on_conn)
    if selftest:
        run_selftest(app, win, selftest, len(files))
    return app.exec()


def send_to_running(files: list[Path]) -> bool:
    """Send file paths to the open Splat Viewer window. Retries while it is still starting."""
    import time

    msg = (json.dumps([str(p) for p in files]) + "\n").encode("utf-8")
    deadline = time.time() + 20
    while time.time() < deadline:
        sock = QLocalSocket()
        sock.connectToServer(SERVER_NAME)
        if sock.waitForConnected(500):
            sock.write(msg)
            sock.waitForBytesWritten(2000)
            sock.waitForDisconnected(3000)
            return True
        time.sleep(0.3)
    return False


def run_selftest(app: QApplication, win: MainWindow, out: Path, n_files: int) -> None:
    from PySide6.QtCore import QTimer
    import time

    t0 = time.time()
    js = (
        "JSON.stringify({gl: typeof gl !== 'undefined' && !!gl, vc: (typeof state !== 'undefined') ? state.vertexCount : -1, pending: (typeof pendingScene !== 'undefined' && pendingScene),"
        " layers: (typeof state !== 'undefined') ? state.layers.map(l => [l.name, l.status, l.count, l.error]) : [],"
        " up: (typeof state !== 'undefined') && state.up, fps: document.getElementById('fps')?.textContent,"
        " msg: document.getElementById('message')?.textContent})"
    )
    stable = {"n": 0}

    def check():
        def got(res):
            info = json.loads(res) if res else {}
            layers = info.get("layers", [])
            ready = len(layers) == n_files and all(l[1] != "loading" for l in layers)
            total = sum(l[2] for l in layers if l[1] == "ready")
            done = ready and info.get("vc") == total and not info.get("pending")
            stable["n"] = stable["n"] + 1 if done else 0
            if stable["n"] >= 3 or time.time() - t0 > 180:
                info["seconds"] = round(time.time() - t0, 1)
                print("SELFTEST", json.dumps(info), flush=True)
                win.grab().save(str(out))
                app.quit()

        win.view.page().runJavaScript(js, 0, got)

    timer = QTimer(win)
    timer.timeout.connect(check)
    timer.start(1000)


if __name__ == "__main__":
    sys.exit(main())
