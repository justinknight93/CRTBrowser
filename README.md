# CRT Browser

A tiny Electron web browser that shows every page on a 4:3 CRT: barrel curvature, scanlines, an aperture-grille phosphor mask, color fringing, glow, vignette, flicker, sync jitter and grain. All of it is adjustable.

## Run

```bash
npm install
npm start
```

## Build an app

[electron-builder](https://www.electron.build) is set up in `package.json`:

```bash
npm run dist:mac    # dist/CRT Browser-1.0.0-arm64.dmg (+ .zip)
npm run pack        # unpacked app in dist/, quicker for testing
npm run dist:win    # Windows installer
npm run dist:linux  # AppImage
```

The Mac build is unsigned, so the first time you open it, right-click the app and choose Open. To distribute it, add a Developer ID certificate and notarization (see electron-builder's code signing docs). The build already includes the camera and microphone permission text that macOS needs.

## Home page

New windows open on a built-in home page (the ⌂ button, or Cmd/Ctrl+Shift+H):

- **Play a video file**: drop a video anywhere on the window (from any page), click **Choose file…**, or press Cmd/Ctrl+O. Anything Chromium can decode will play: MP4/H.264, HEVC, WebM, MOV, and audio files.
- **Live input**: pick a camera, an optional audio input (for example a capture card's audio) and an audio output, then press **Start**. Your device choices are remembered.

Both play in a player with play/pause, seeking, volume and a **full screen** button that takes the CRT full screen. Shortcuts: Space (play/pause), F (full screen), M (mute), ← → (seek), ↑ ↓ (volume), double-click (full screen).

The home page can use the camera and microphone without asking. Other websites get an Allow/Block prompt, remembered per site until you quit.

## How it works

```
hidden offscreen BrowserWindow (fixed 4:3 resolution)
        │  paint → BGRA bitmap
        ▼
UI window → WebGL texture → CRT fragment shader → 4:3 canvas
        │
        └─ mouse/keys mapped back through the curvature → sendInputEvent
```

- `main.js`: browser windows (each one a UI window plus a hidden offscreen page), new-window handling, the app menu, and fullscreen.
- `blocker.js`: the ad blocker.
- `renderer/masks.js`, `masks/presets.js`: the MiSTer shadow-mask parser and bundled presets.
- `renderer/themes.js`: the color themes for the browser UI.
- `home/`: the built-in home page and media player. `page-preload.js` gives it a file picker and receives dropped files.
- `renderer/settings.js`: the settings schema, the settings panel, and saving to localStorage.
- `renderer/shader.js`: the WebGL program and CRT shader, plus a plain 2D fallback if WebGL isn't available.
- `renderer/renderer.js`: draws frames, keeps the screen 4:3, and forwards input.

## Settings

Open them with the ⚙ button or **Cmd/Ctrl + ,**. They're saved between launches.

- **Theme**: the window's color scheme, see below.
- **Resolution**: the size the page renders at, from 320×240 to 1600×1200. That image is then scaled up to fill the tube. Lower is chunkier, and scanlines follow the source lines.
- **Page zoom**: useful at low resolutions, so modern sites fit.
- **Sharp pixels**: nearest-neighbour scaling instead of smooth.
- **Integer scale**: makes the screen the largest whole multiple of the resolution that fits the window, in real display pixels, so every source pixel and scanline is the same height. The status bar shows the current multiple, e.g. `640 × 480 · 2×`.
- **Black fullscreen background**: when the CRT is full screen, the background — around the tube and around the curved image — uses pure black instead of the theme's background color.
- **Overscan**: renders the page with a hidden border around the visible area, so its edges fall off the glass like a real CRT. The visible resolution and scanline positions don't change; the page just gets a little larger behind the bezel. 0% shows the whole page.
- **Shadow mask**: see below.
- Curvature, corner rounding, brightness, scanlines, phosphor mask, glow, color fringing, vignette, noise, flicker, sync jitter, and rolling bar.

Double-click a slider to reset just that slider.

## Themes

The theme pick is in the settings panel under **Appearance**. It recolors the whole browser window — toolbar, settings panel, status bar and popovers. Included themes:

Default, Solarized Dark, Dracula, Nord, Monokai, Gruvbox Dark, One Dark.

Each theme is an entry in `renderer/themes.js` (a palette of CSS custom properties that `renderer/style.css` draws from). To add your own, copy an entry and change the colors; the CRT screen itself always stays black.

## Shadow masks

Shadow masks use the [MiSTer FPGA format](https://github.com/MiSTer-devel/ShadowMasks_MiSTer) and behave the way MiSTer applies them:

- Each mask cell is `CIO` in hex: `C` picks the colour channels that are lit (4 = red, 2 = green, 1 = blue), `I` is the "on" brightness for those channels (100% + I × 6.25%), and `O` is the "off" brightness for the rest (O × 6.25%). Old one-digit (v1) files work too.
- The mask is tiled 1:1 over real display pixels. If a file has `Resolution=` variants, the last one that fits the screen's pixel height is used, and the settings panel shows which one.
- **Size** (1×–4×) and **Rotate 90°** match MiSTer's 2× and rotated modes. Larger sizes suit Retina screens.
- **Strength** blends between no mask (0%) and the exact MiSTer result (100%).

Twelve presets are included in `masks/presets.js`: 8 RGB (Aperture Grille, Sony PVM, PVM-2530, Consumer TV, Commodore 1084, JVC, VGA, Wells Gardner K7901) and 4 monochrome (Aperture Grille, Trinitron, PVM, S-Slot). To add another, paste its `.txt` contents from the repo into that file. *Simple RGB (built-in)* is the original procedural stripe mask.

The MiSTer repo doesn't state a license, so the bundled presets keep their original headers and author credits. Check with the authors before you distribute builds that include them.

## Bookmarks

- Click the ☆ in the address bar or press **Cmd/Ctrl+D** to bookmark the current page (click again to remove it).
- The bookmark button next to the address bar opens the list. Click an entry to open it, Cmd/Ctrl-click or middle-click to open it in a new window, and ✕ to remove it.
- There's also a **Bookmarks** menu in the menu bar, and the home page lists your bookmarks.
- Bookmarks are stored in `bookmarks.json` in the app's user-data folder and shared by all windows.

## Windows and popups

- Links that open in a new tab (`target=_blank`, Cmd/Ctrl-click, middle-click) and plain `window.open(url)` calls open as a new CRT window, cascaded from the one that opened it. Middle-click opens it behind the current window. **Cmd/Ctrl + N** opens a blank new window.
- Popups that request a size, such as `window.open(url, name, 'width=…')`, are almost always sign-in, payment or share dialogs that need to talk back to the page that opened them. Electron can't render those offscreen, so they open as a normal window without the CRT effect, and logins keep working.

## Ad blocker

The shield at the top right of the toolbar is the blocker. Its badge shows how many requests were blocked on the current page. Click it to:

- turn blocking on or off everywhere
- turn it off for just the current site (the page reloads)
- see the total blocked, check when the lists were last updated, and update them

It uses **uBlock Origin's default filter lists**: uBlock filters (plus Badware risks, Privacy, Quick fixes, Unbreak and Resource abuse), EasyList, EasyPrivacy and Peter Lowe's list. They run through [Ghostery's adblocker engine](https://github.com/ghostery/adblocker), which supports network blocking, cosmetic (element-hiding) filters and uBO scriptlets. The lists are cached in the app's user-data folder and refreshed every 3 days.

Why not the uBlock Origin extension itself? Electron only implements part of Chrome's extension API, and that part doesn't include what uBlock needs to block requests. The library that adds more extension support is GPL-licensed and doesn't support those APIs either. Running the same lists through a dedicated engine gets you the blocking without that fragility.

## Fullscreen

- When a page goes fullscreen (for example a video's fullscreen button), the page stays at its 4:3 resolution and the **CRT** goes fullscreen: the window fills the screen and the toolbar is hidden. Esc exits.
- **View → CRT Full Screen** (Ctrl+Cmd+F on Mac, F11 elsewhere) or the green window button does the same thing on demand.

## Shortcuts

| Key | Action |
| --- | --- |
| Cmd/Ctrl + L | Address bar |
| Cmd/Ctrl + O | Play a video file |
| Cmd/Ctrl + D | Bookmark this page |
| Cmd/Ctrl + Shift + O | Show bookmarks |
| Cmd/Ctrl + Shift + H | Home |
| Cmd/Ctrl + R | Reload |
| Cmd + [ / ] (Mac), Alt + ← / → | Back / forward |
| F2 | Toggle CRT effect |
| Cmd/Ctrl + , | Settings |
| Cmd/Ctrl + Shift + B | Ad blocker panel |
| Cmd/Ctrl + N | New window |
| Cmd/Ctrl + W | Close window |
| Ctrl+Cmd+F (Mac), F11 | CRT full screen |
| Alt+Cmd+J (Mac), Ctrl+Shift+J | DevTools for the page |

## If it won't start

Run `npm start` from a terminal so you can see its output. Main-process errors are also shown in a dialog and written to `startup-error.log` in the project folder. If the ad-blocker package is missing, the browser still opens and the shield tells you to run `npm install`.

## Input notes

Two Chromium settings make clicks behave like a normal browser despite the page being drawn offscreen:

- **Site isolation is turned off** (`disable-site-isolation-trials` in `main.js`). Without this, clicks inside cross-site iframes (cookie banners, embedded video players, CAPTCHAs, "Sign in with…" buttons) never arrive. The trade-off is that iframes share their page's process, which removes a layer of protection against cross-site data leaks. Delete that line to turn site isolation back on.
- **Native popups are redrawn in the page.** Chromium draws dropdowns and pickers in separate popup windows that never appear in offscreen frames, so `page-preload.js` replaces them with in-page versions that show on the CRT. They fire the usual `input`/`change` events and work inside iframes:
  - `<select>` dropdowns: open on click, press-drag-release, Space/Enter, or the arrow keys on Mac. Option groups, disabled options and type-to-find work.
  - Date, date-and-time, month, week and time pickers: click the calendar/clock icon, or press Alt+↓ or F4. Arrow keys, Page Up/Down (Shift for years), Enter and Escape work, and `min`/`max` are respected.
  - Colour picker: a saturation/brightness square, a hue slider, a hex field and presets. Escape reverts.
- **Right-click shows a context menu** (a native menu at the cursor) with the usual items for links, images, video/audio, selected text, text fields (including spelling suggestions) and the page, plus Inspect Element.
- **Focus is mirrored** from the visible window onto the hidden page (via Chromium's focus emulation), so focus/blur events and `document.hasFocus()` work. Search boxes show their suggestions, and menus close when you click away.

## Limitations

- Frames are copied as raw pixels from the offscreen page, so the highest resolutions use more CPU.
- New tabs open as separate windows; there's no tab strip.
- `<datalist>` suggestions use Electron's own popup, which already renders on the CRT. The page's own `showPicker()` calls still open the native (invisible) pickers.
