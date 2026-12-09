"""Add (or remove) Splat Viewer in Explorer's right-click "Open with" menu for .ply and .splat.

    python register_open_with.py            # add
    python register_open_with.py --remove   # remove again

Writes only per-user keys under HKEY_CURRENT_USER\\Software\\Classes (no admin rights).
It does not change which app opens a file on double-click.
Also makes icon.ico from icon.svg and builds SplatViewer.exe if they are missing.
"""

from __future__ import annotations

import ctypes
import struct
import subprocess
import sys
import winreg
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXE = HERE / "SplatViewer.exe"
ICO = HERE / "icon.ico"
PROGID = "SplatViewer.File"
EXTS = (".ply", ".splat")
ROOT = r"Software\Classes"
CSC = Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe")


def make_icon() -> None:
    """Render icon.svg to PNGs and pack them into icon.ico (PNG-in-ICO)."""
    from PySide6.QtCore import QBuffer, QByteArray, QIODevice
    from PySide6.QtGui import QGuiApplication, QImage, QPainter
    from PySide6.QtSvg import QSvgRenderer

    _app = QGuiApplication.instance() or QGuiApplication([])
    renderer = QSvgRenderer(str(HERE / "icon.svg"))
    pngs = []
    for size in (16, 24, 32, 48, 64, 256):
        img = QImage(size, size, QImage.Format.Format_ARGB32)
        img.fill(0)
        p = QPainter(img)
        renderer.render(p)
        p.end()
        ba = QByteArray()
        buf = QBuffer(ba)
        buf.open(QIODevice.OpenModeFlag.WriteOnly)
        img.save(buf, "PNG")
        pngs.append((size, bytes(ba)))
    head = struct.pack("<HHH", 0, 1, len(pngs))
    offset = 6 + 16 * len(pngs)
    entries, data = b"", b""
    for size, png in pngs:
        s = 0 if size >= 256 else size
        entries += struct.pack("<BBBBHHII", s, s, 0, 0, 1, 32, len(png), offset + len(data))
        data += png
    ICO.write_bytes(head + entries + data)


def build_exe() -> None:
    if not CSC.exists():
        sys.exit(f"C# compiler not found at {CSC}")
    subprocess.run(
        [str(CSC), "/nologo", "/target:winexe", "/optimize+", f"/out:{EXE}", f"/win32icon:{ICO}",
         "/reference:System.Windows.Forms.dll", str(HERE / "launcher" / "SplatViewer.cs")],
        check=True,
    )


def set_value(path: str, name: str | None, value: str | bytes, kind: int = winreg.REG_SZ) -> None:
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, f"{ROOT}\\{path}", 0, winreg.KEY_WRITE) as k:
        winreg.SetValueEx(k, name, 0, kind, value)


def delete_tree(path: str) -> None:
    full = f"{ROOT}\\{path}"
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, full, 0, winreg.KEY_ALL_ACCESS) as k:
            while True:
                try:
                    sub = winreg.EnumKey(k, 0)
                except OSError:
                    break
                delete_tree(f"{path}\\{sub}")
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, full)
    except FileNotFoundError:
        pass


def notify_shell() -> None:
    SHCNE_ASSOCCHANGED, SHCNF_IDLIST = 0x08000000, 0
    ctypes.windll.shell32.SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None)


def register() -> None:
    if not ICO.exists():
        make_icon()
    if not EXE.exists():
        build_exe()
    cmd = f'"{EXE}" "%1"'
    app = r"Applications\SplatViewer.exe"
    set_value(app, "FriendlyAppName", "Splat Viewer")
    set_value(app + r"\DefaultIcon", None, f'"{EXE}",0')
    set_value(app + r"\shell\open", "FriendlyAppName", "Splat Viewer")
    set_value(app + r"\shell\open\command", None, cmd)
    for ext in EXTS:
        set_value(app + r"\SupportedTypes", ext, "")

    set_value(PROGID, None, "Gaussian splat")
    set_value(PROGID, "FriendlyTypeName", "Gaussian splat")
    set_value(PROGID + r"\DefaultIcon", None, f'"{ICO}"')
    set_value(PROGID + r"\shell\open", "FriendlyAppName", "Splat Viewer")
    set_value(PROGID + r"\shell\open\command", None, cmd)
    for ext in EXTS:
        set_value(ext + r"\OpenWithProgids", PROGID, b"", winreg.REG_NONE)
    notify_shell()
    print(f"Added Splat Viewer to 'Open with' for {', '.join(EXTS)}  ->  {EXE}")


def unregister() -> None:
    delete_tree(r"Applications\SplatViewer.exe")
    delete_tree(PROGID)
    for ext in EXTS:
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, f"{ROOT}\\{ext}\\OpenWithProgids", 0, winreg.KEY_SET_VALUE) as k:
                winreg.DeleteValue(k, PROGID)
        except FileNotFoundError:
            pass
    notify_shell()
    print("Removed Splat Viewer from 'Open with'.")


if __name__ == "__main__":
    unregister() if "--remove" in sys.argv else register()
