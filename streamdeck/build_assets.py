"""Builds the plugin's binary assets (run with any Python that has Pillow, e.g. training/.venv):

    training/.venv/Scripts/python.exe streamdeck/build_assets.py

- imgs/logo/deck-<row>-<col>.png: the MDT bull across a 5×3 deck, one 144×144 tile per key, on
  dark with a glow in MDT blue (#2287EC). Used by the «Toro» start sequence and the idle page.
- imgs/logo/home-<row>-<col>.png: the bull on the 5×2 keys of the home page (above the tabs).
- imgs/logo/key.png: the bull on one key.
- profiles/MDT HUD.streamDeckProfile: a profile with the «Panel automático» action on all 15 keys,
  installed with the plugin (manifest.json "Profiles"), so the deck is ready without dragging keys.

Stream Deck names a page folder by its UUID in its own base 32 (alphabet without U, X, Y, Z;
the 128-bit value shifted left 2 bits, 26 characters, then "Z"), checked against the profiles that
come with Stream Deck. src-tauri/src/streamdeck.rs carries these files inside the app: list new ones.
"""

import io
import json
import math
import uuid
import zipfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent
PLUGIN = ROOT / "com.mdt.hud.sdPlugin"
LOGO = ROOT.parent / "public" / "mdt-logo.png"
BLUE = (0x22, 0x87, 0xEC)
BG = (5, 7, 10)
KEY = 144
COLS, ROWS = 5, 3


def glow_canvas(w, h, radius_scale=0.55, strength=0.38):
    """Dark canvas with a soft MDT-blue glow in the middle."""
    img = Image.new("RGB", (w, h), BG)
    glow = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(glow)
    r = int(min(w, h) * radius_scale)
    d.ellipse((w / 2 - r * 1.5, h / 2 - r, w / 2 + r * 1.5, h / 2 + r), fill=int(255 * strength))
    glow = glow.filter(ImageFilter.GaussianBlur(r * 0.45))
    color = Image.new("RGB", (w, h), BLUE)
    return Image.composite(color, img, glow)


def bull(width):
    logo = Image.open(LOGO).convert("RGBA")
    h = round(logo.height * width / logo.width)
    return logo.resize((width, h), Image.LANCZOS)


def deck_tiles():
    w, h = KEY * COLS, KEY * ROWS
    canvas = glow_canvas(w, h).convert("RGBA")
    b = bull(int(w * 0.9))
    canvas.alpha_composite(b, ((w - b.width) // 2, (h - b.height) // 2 + 6))
    out = PLUGIN / "imgs" / "logo"
    out.mkdir(parents=True, exist_ok=True)
    for r in range(ROWS):
        for c in range(COLS):
            tile = canvas.crop((c * KEY, r * KEY, (c + 1) * KEY, (r + 1) * KEY)).convert("RGB")
            tile.save(out / f"deck-{r}-{c}.png", optimize=True)
    # The home page: the bull on the 5×2 keys above the tabs.
    hw, hh = KEY * COLS, KEY * 2
    home = glow_canvas(hw, hh).convert("RGBA")
    b = bull(int(hh * 1.62))
    home.alpha_composite(b, ((hw - b.width) // 2, (hh - b.height) // 2 + 4))
    for r in range(2):
        for c in range(COLS):
            home.crop((c * KEY, r * KEY, (c + 1) * KEY, (r + 1) * KEY)).convert("RGB").save(out / f"home-{r}-{c}.png", optimize=True)
    one = glow_canvas(KEY, KEY, 0.5, 0.5).convert("RGBA")
    b = bull(int(KEY * 0.92))
    one.alpha_composite(b, ((KEY - b.width) // 2, (KEY - b.height) // 2))
    one.convert("RGB").save(out / "key.png", optimize=True)


ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTVW"


def page_folder(u: uuid.UUID) -> str:
    v = u.int << 2
    chars = []
    for _ in range(26):
        chars.append(ALPHABET[v & 31])
        v >>= 5
    return "".join(reversed(chars)) + "Z"


def profile():
    # Fixed ids: the same profile every build (Stream Deck replaces it on update, not duplicates).
    prof = uuid.UUID("6d0f7c2a-3b1e-4c55-9a7e-2287ec0d1a01")
    page = uuid.UUID("6d0f7c2a-3b1e-4c55-9a7e-2287ec0d1a02")
    # Stream Deck keeps a hidden «default page» apart from the pages shown: its own id.
    default_page = uuid.UUID("6d0f7c2a-3b1e-4c55-9a7e-2287ec0d1a00")
    actions = {}
    for r in range(ROWS):
        for c in range(COLS):
            actions[f"{c},{r}"] = {
                "ActionID": str(uuid.UUID(int=(page.int + 1 + r * COLS + c) % (1 << 128))),
                "LinkedTitle": True,
                "Name": "Panel automático",
                "Settings": {},
                "State": 0,
                "States": [{}],
                "UUID": "com.mdt.hud.auto",
            }
    top = {
        "Device": {"Model": "20GBA9901", "UUID": ""},
        "Name": "MDT HUD",
        "Pages": {"Current": str(page), "Default": str(default_page), "Pages": [str(page)]},
        "Version": "2.0",
    }
    page_manifest = {"Controllers": [{"Actions": actions, "Type": "Keypad"}], "Icon": "", "Name": "MDT HUD"}
    base = f"{str(prof).upper()}.sdProfile"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(f"{base}/manifest.json", json.dumps(top, ensure_ascii=False))
        z.writestr(f"{base}/Profiles/{page_folder(page)}/manifest.json", json.dumps(page_manifest, ensure_ascii=False))
    out = PLUGIN / "profiles"
    out.mkdir(exist_ok=True)
    (out / "MDT HUD.streamDeckProfile").write_bytes(buf.getvalue())


if __name__ == "__main__":
    assert page_folder(uuid.UUID("20916d99-b627-4d67-a91b-ace07ad9124b")) == "428MR6DM4T6MFA8RLJG7LM8I9CZ"
    deck_tiles()
    profile()
    print("Recursos escritos en", PLUGIN)
