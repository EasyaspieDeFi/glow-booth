# Glow Booth

A Photo Booth style camera app for Windows with beauty filters and Bluetooth clicker support.

## Run it
1. Unzip `GlowBooth-Windows.zip` anywhere (for example your Desktop).
2. Open the `GlowBooth-win32-x64` folder and double-click `GlowBooth.exe`.
3. If Windows shows "Windows protected your PC", click **More info** then **Run anyway** (the app isn't code-signed).

Photos and videos save to `Pictures\Glow Booth` by default (change it in the Camera tab).

## Cameras (Sony a5100 / a6100)
- USB: install Sony Imaging Edge Webcam, set the camera's USB connection to PC Remote, then pick the Sony camera in the Camera tab.
- HDMI: use any USB HDMI capture card, set "HDMI Info. Display" to Off on the camera, pick the capture card at 1080p.

## Clicker
Pair the clicker with Windows, open the Clicker tab, press **Assign** and press the clicker button.
Defaults: Page Down / Space / Enter / Volume+ take a photo, Page Up / Volume- start and stop video.

## Build from source
git config core.hooksPath .githooks   # once per clone: blocks commits of photos, videos, personal data and keys
npm install
npm start               # run
npm run pack:win        # build the Windows folder into dist/

## Streaming
Switch to **Stream** mode (next to Photo / Video). In the Stream tab:
1. Pick a scene: Camera, Camera + game, or Game only. "Choose…" picks a screen, a window or a capture card.
2. Drag the camera box on the preview to move it; scroll to resize. Pick corner, shape and border in the tab.
3. Add destinations (Twitch, YouTube, Kick, Facebook, TikTok, Instagram, X, OnlyFans, Fansly, Trovo, Restream or any custom RTMP/SRT). Turn on several to stream to all at once.
4. Press **Go Live**. **Record** saves the same scene to your folder without streaming.
Games in exclusive fullscreen can show black in window capture: use "Whole screen" or borderless windowed mode.

## Multiple cameras
Camera tab > Extra cameras: tick each extra camera. Every shutter press saves one photo per camera ("Cam 1", "Cam 2"…), and video records all angles in sync. On each preview tile: ● include/exclude that camera, ⤢ make it the main camera, ⏻ turn it off. "All cameras / Main only" next to the shutter switches quickly.

## Importing and GoPro
Library > Import from camera: memory cards, cameras plugged in by USB (including GoPro HERO7 / MAX), or any folder. Already-imported files are skipped; Sony AVCHD (.MTS) is converted to MP4; GoPro MAX .360 files are kept as originals.
Camera tab > Connect a GoPro: optional Bluetooth pairing (wake WiFi, shutter), then join the GoPro's WiFi for live preview, remote photo/video, and downloading straight into the library. "Fire the GoPro whenever I press the Glow Booth shutter" adds the GoPro as another angle.

## Stream Deck
Add a "Hotkey" button in the Stream Deck app (use F13–F24), then assign it in the Clicker tab. Actions include Go Live, Record, Switch scene, Mute mic and All cameras / Main only.

## Video editor
Library > select one or more videos > "✂ Edit video" (or ✂ in the viewer). Clips shot with several cameras at once open as one multi-angle clip.
Keys: Space play/pause, 1–6 cut to that camera while playing, S split, I / O trim start / end, Delete remove clip, ←/→ nudge, Esc back.
Side panel: filter, frame (Original, 9:16, 4:5, 1:1), clip and music volume, text overlays with start/end times.
"Export to Library" plays the edit through once and saves "Edit <date>.mp4" (H.264 + AAC) into your Library.
