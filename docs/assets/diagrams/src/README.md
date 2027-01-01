# Diagram sources

`make_diagrams.py` (Python standard library only) is the single source for the
three diagrams in the parent folder: `system-overview`, `rag-pipeline` and
`accounts-and-access`. It writes the `.svg` files and checks that text fits
inside each box.

Regenerate the SVGs:

```bash
python3 docs/assets/diagrams/src/make_diagrams.py
```

Render a 2x PNG with Chrome in headless mode (replace `<w>,<h>` with the SVG
width and height from its first line):

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --disable-gpu \
  --hide-scrollbars --force-device-scale-factor=2 --window-size=<w>,<h> \
  --screenshot=docs/assets/diagrams/system-overview.png \
  file://$PWD/docs/assets/diagrams/system-overview.svg
```
