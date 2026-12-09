"""Renders hub-card.html to hub-card.png (1600 x 1000) and a 300 px preview. Run from anywhere."""
import pathlib, subprocess, sys
from playwright.sync_api import sync_playwright

here = pathlib.Path(__file__).resolve().parent
out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else here
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome")
    pg = b.new_page(viewport={"width": 1600, "height": 1000}, device_scale_factor=1)
    pg.goto((here / "hub-card.html").as_uri())
    pg.evaluate("document.fonts.ready")
    pg.wait_for_timeout(300)
    # Fail loudly instead of rendering fallback fonts or a missing portrait.
    missing = pg.evaluate("""() => {
      const bad = [];
      for (const f of ["500 10px Geist", "10px 'Geist Mono'"]) if (!document.fonts.check(f)) bad.push(f);
      const bg = getComputedStyle(document.querySelector('.portrait')).backgroundImage.match(/url\\("?(.*?)"?\\)/);
      return { bad, bg: bg ? bg[1] : null };
    }""")
    if missing["bg"]:
        ok = pg.evaluate("u => new Promise(r => { const i = new Image(); i.onload = () => r(true); i.onerror = () => r(false); i.src = u; })", missing["bg"])
        if not ok: missing["bad"].append(missing["bg"])
    if missing["bad"]:
        sys.exit("missing: " + ", ".join(missing["bad"]) + " (run npm install at the repo root)")
    pg.locator(".card").screenshot(path=str(here / "hub-card.png"))
    b.close()
# The 300 px preview is how the card is seen in the hub grid.
subprocess.run(["sips", "-z", "188", "300", str(here / "hub-card.png"), "--out", str(out / "hub-card-300.png")], check=True, capture_output=True)
print("ok")
