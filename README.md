# Splat Viewer

A desktop app for viewing one or more Gaussian splat files (`.ply`, `.splat`) together.
The renderer comes from [antimatter15/splat](https://github.com/antimatter15/splat) (MIT, see `LICENSE-antimatter15-splat.txt`).
It runs inside a native PySide6 window, so you don't need a browser or a server.

## Install on a new PC (Windows)

1. Install Python 3.10 or newer from python.org (tick "Add python.exe to PATH").
2. `git clone https://github.com/Mohammad1704/Splat-viewer.git`
3. In the cloned folder, double-click **`setup_app.cmd`**. It makes `.venv` and installs PySide6 (about 600 MB download, one time).
4. Optional: double-click **`ADD TO OPEN WITH.cmd`** to add Splat Viewer to the right-click "Open with" menu.

## Start

- Double-click **`START SPLAT VIEWER.cmd`**, or drag `.ply` / `.splat` files onto it.
- Inside the app, use **Open files…** or drag files onto the window. Each file becomes a layer.
- A GPU/driver with WebGL2 is needed (any recent Intel, AMD or NVIDIA driver).

## Open from Explorer (right-click → Open with)

- `ADD TO OPEN WITH.cmd` adds **Splat Viewer** to the Open with menu for `.ply` and `.splat` files.
  It writes only per-user registry keys (no admin), and it doesn't change your default app for double-click.
  `REMOVE FROM OPEN WITH.cmd` removes it again.
- If you select several files and open them together, they all open as layers in one window.
  Opening another file while the viewer is already open adds it to that window.
- `SplatViewer.exe` is a small launcher, so Windows shows the right name and icon. It runs `app.py`.
  Its source is in `launcher/`; `register_open_with.py` rebuilds it with Windows' own C# compiler if it is missing.
- If you move this folder, run `ADD TO OPEN WITH.cmd` again.

## Layers

- **Checkbox**: show or hide a file. Visible layers are depth-sorted together, so overlapping scans blend correctly.
- **Tint** and the colour swatch: colour a layer so you can see which splats come from which file.
- **Solo**: show only this layer. **Focus**: frame this layer. **✕**: remove it from the viewer (the file is not touched).
- **Advanced → Save visible as .splat**: writes the visible layers as one compact `.splat` file.

## Notes

- The up axis is guessed from the first file (the flattest axis). Use **Flip** if the scene is upside down.
- Colour uses only the base (DC) colour. View-dependent SH colour is not drawn, the same as upstream.
- Limit: about 33M splats visible at once (2048 × the GPU's max texture size). 18.4M (3 files, 2.7 GB) loads in about 18 s.
- Self-test: `python app.py --selftest out.png file1.ply file2.ply` loads the files, waits until they are drawn, saves a screenshot and exits.
