# BM78x Live

Live display, chart and log for the Brymen BM787BT and BM788BT multimeters, in the browser over Bluetooth. Nothing to install, no build step, and readings never leave your device. `index.html` is the whole app.

## Use it

1. Turn on Bluetooth on the meter: hold **Δ** until the Bluetooth symbol shows. Close the Brymen phone app, because the meter accepts only one connection at a time.
2. Open the page in Chrome or Edge on Windows, macOS, ChromeOS or Android: over HTTPS, from localhost, or straight from disk. Browsers on iPhone and iPad have no Web Bluetooth.
3. Press **Connect** and pick `BM78xBT`. If the meter's code isn't the default `0000`, the page asks for it.

No meter at hand? Press **Show demo data**, or add `?demo` to the address.

What it does:

- The display shows exactly what the meter shows. It dims when readings stop, so an old value never looks live.
- The chart follows a quantity through all ranges, so 950 Ω and 1.05 kΩ share one axis. Drag to zoom in, double-click to go back to live. Turning the dial starts a new chart.
- Every reading is logged in the browser, and the log survives reloads and restarts. Export it as CSV, with decimal points or with decimal commas for Czech, German and similar versions of Excel.
- Lost connections come back by themselves.
- The meter's clock is set when it is wrong. The meter forgets the time whenever it is switched off.
- On a web server the page also works offline once you have opened it, and *Install* in the browser menu makes it an app.

## Good to know

- **Long logs:** the meter switches itself off after 15 to 30 minutes without a key press. To prevent that, hold **SELECT** while turning it on, or use REC mode.
- **Forgotten code:** hold **Hz** while turning the dial from OFF to capacitance within 0.6 seconds. The display shows `Org`, and the code is `0000` again.
- **Time column in Excel:** Excel shows it as minutes and seconds only. The cells hold the full date and time, so just change their format.
- **One log per address:** a page opened from disk, from localhost and from the web each keep a log of their own.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The page: styles, the meter's protocol, and the app |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline copy and installation |
| `validate.mjs`, `tests/` | The gate. `node validate.mjs` has to end with `fail 0`; it needs Google Chrome, but no meter and no packages |

This is an independent project, not made or endorsed by Brymen.
