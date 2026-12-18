# ClipRush

A simple, free video clipping tool built for creators. Select your moment, choose your duration, and create your clip.

Instagram: [@irushspidey](https://www.instagram.com/irushspidey/)

Videos are processed on your own phone. No watermark, no AI, no account, no server.

## Clipping from a YouTube video

ClipRush can't cut video straight from a YouTube link. What you can do:

1. Paste the link and tap **Load**.
2. Play the video and tap **Mark this start time** at each moment you want.
3. For your own video, tap **Open in YouTube Studio**, go to **Content**, open the video's menu and choose **Download** (turn on **Desktop site** if you can't find it). YouTube provides MP4 at 720p or 360p. Your original recording is better if you still have it.
4. Tap **Upload video**, pick the file, tap a marked time, then **Create Clip**.

The file must be the same, untrimmed video, or the times won't line up. Don't download or clip other people's videos without their permission. Playing a link connects your browser to YouTube.

## Publish it free with only an Android phone

1. **Unzip.** Download the ClipRush zip, open **Files by Google** (or your file manager), tap the zip and choose **Extract**.
2. **Sign in** at `github.com` in Chrome (create a free account if needed).
3. **New repository.** Tap **+** > **New repository**. Name it `cliprush`, keep it **Public**, turn on **Add a README**, then **Create repository**.
4. **Upload.** On the repository page tap **Add file** > **Upload files** > **choose your files**. Open the extracted folder, long-press one file, select **all** files, and confirm. Wait for the uploads to finish, then tap **Commit changes**.
   - Upload the extracted files, not the zip.
   - The files must sit at the top level of the repository, not inside a folder.
   - If you can't find a button, tap Chrome's menu (⋮) and turn on **Desktop site**.
5. **Turn on Pages.** Repository **Settings** > **Pages** > Source: **Deploy from a branch** > Branch: **main**, folder: **/(root)** > **Save**.
6. Wait a few minutes, then open `https://YOUR-USERNAME.github.io/cliprush/` (use your GitHub username).

## Update your live app

1. Extract the new zip into a new folder.
2. Open your existing repository (don't create a new one). Tap **Add file** > **Upload files** and select **all** the extracted files. Make sure `export-worker.js`, `edit.js` and `detect.js` are included.
3. Tap **Commit changes**. Files with the same name are replaced. Pages settings and your link stay the same.
4. Wait a few minutes, then close ClipRush fully and open it again while online. Settings shows your app version (this one is **8**).

**From version 8 on:** after you upload a newer version, the app shows a green bar with a **Reload** button the next time you open it online. You can also tap **Settings > Check for a new version**. The upload to GitHub is still manual; the app cannot upload files by itself. Updating from an older version to 8 must be done by hand, because the old app has no update bar. If the new features don't show, close and open the app once more.

On another web host, upload all the files into the same folder as before.

## Install on your home screen

Open your ClipRush link in Chrome, then tap **Install app** at the top. If that button isn't shown, tap Chrome's menu (⋮) > **Add to Home screen** > **Install**.

## How to use

Upload video > set the start time (type it, or play and tap **Use Current Time**) > pick a duration > pick a format and quality > **Create Clip** > **Download**.

Do not open `index.html` straight from your downloads. The app only runs from a web address.

## First test on your phone

1. Upload a short gameplay recording.
2. Check the line under the player: **Fast mode** or **Real-time mode**.
3. Make a 15 second vertical clip.
4. Open it from your Downloads folder. Check the picture, the sound, and the start moment.

## Clips that reach the end

If the video ends before your chosen duration, ClipRush cuts the clip to the last moment automatically and shows the new length.

## Quick Edit

Set a start time, then tap **Quick Edit**. It opens as its own page. Pick a tool at the bottom. **Back** (or your phone's back button) returns to the main page and keeps your edits.

- **Trim:** drag the two white handles, use the 0.1 second buttons, or **Set here**. You can mute the sound.
- **Split:** pause where you want to cut and tap **Split here**. Tap **Remove** on the parts you don't want. The parts you keep are joined into one clip. **Restore**, **Undo last split** and **Remove all splits** undo it.
- **Text:** add text, drag it on the preview, and choose colour, size, background and timing. Times count along the clip as it was before any parts were removed.
- **Colour:** brightness, contrast, saturation and presets.
- **Zoom:** pause before a reaction and tap **Zoom here**. Choose the facecam or the whole video, the strength and the length. Select your facecam area first. Zooms are manual.
- **Position:** video size, plus **Left ↔ right** and **Top ↕ bottom** sliders from 0% to 100% (50% is the centre), with 1% buttons. If the video already fits exactly in one direction, change the size to move it that way.

Edits stay on for further clips from the same video until you tap **Remove these edits**. Tap **Create Clip** to export them. Speed changes, adding another video and transitions are not included. The preview may pause briefly where a part was removed. Sound can differ from the picture by about a hundredth of a second at a join, and a faint click is possible there.

## Facecam

Choose any layout except **Full gameplay** and ClipRush looks for your facecam by itself. It checks nine still frames for a box in a corner whose border stays put while the game changes, then shows the box on the picture. This is a guess, not AI, so always check the box and drag its edges if needed.

- When a border is found, the box is tightened onto the picture just inside it, so the border and any strip around it are left out. Drag the edges if it is a few pixels off.
- If you know the corner, pick it first (↖ ↗ ↙ ↘) and tap **Find facecam automatically** again.
- If it can't see a clear border, it makes a rough guess from face colours and tells you so. It may find nothing, or pick a box that isn't a facecam (such as a fixed game panel). Then drag the box or use **Select facecam area**.
- Your facecam area is remembered for next videos with the same shape (for example the same recorder), so you don't need to select it every time.
- **Facecam position in the clip** (picture-in-picture): top, bottom, left, centre or right. For the split layouts, choose gameplay top or facecam top in **Layout**.

## Presets, batch and time left

- **Presets:** set format, quality, duration and layout, type a name, tap Save. Tap a preset chip to apply it. Presets stay on this phone.
- **Batch:** add several start times (or all your YouTube marks), then tap the run button. Each clip uses the current format, duration, layout and look and downloads by itself. Splits, zooms and removed parts are not applied in batch. Chrome may ask permission to download multiple files.
- **Time left:** the progress line shows about how long the clip will take. It is an estimate.

## Two export modes

| | Fast mode | Real-time mode |
|---|---|---|
| Used for | Most MP4 / MOV files, if the phone supports it | WebM, fragmented MP4, unusual audio, older browsers |
| Speed | Depends on the phone | Same as the clip length |
| Output | MP4 (H.264), original audio copied | MP4 or WebM, depending on Chrome |
| Accuracy | Cuts on the exact frame, up to 60 fps | Close to the frame, up to 30 fps, may drop frames on slow phones |
| Smoothness | Runs in the background, so the screen stays responsive | Uses the screen while recording, so it can still lag a little |
| Screen | Keep the app open | Must stay open with the screen on |

## Limitations

- YouTube links and livestreams can't be clipped directly. YouTube links can only be played to mark times.
- Times marked while a stream is still live may not match the recording. Mark after it ends.
- Other links work only if they point directly to a video file **and** that website allows other apps to read it. Link downloads stop at 500 MB.
- A video must be playable in Chrome. Some formats (for example some MKV, AVI or HEVC files) may not open.
- Longest clip: 600 seconds. Very large exports (about 700 MB) are refused to protect phone memory. Long 1080p clips can still fail on a low-memory phone; use 720p or a shorter clip.
- Only the first audio track is kept. If your recorder saves game sound and mic as separate tracks, set it to record one mixed track.
- 1080p from a smaller or cropped source is upscaled. It has more pixels, not more detail.
- "Original" keeps the source pixel scale of the selected area. The video is still re-encoded.
- HDR recordings may look different after export.
- Captions are typed by you. There is no speech-to-text.
- My Clips keeps up to 12 clips (about 600 MB) in the browser. Android or Chrome can delete them, so download what you want to keep.
- Some apps don't accept WebM. If you get WebM, try recording your source as MP4.
- GitHub Pages is free for public repositories, so the app's code is public. Your videos are never uploaded.

## Files

`index.html`, `styles.css`, `app.js` (screens), `compose.js` (timestamps, crop, layouts, captions), `edit.js` (Quick Edit), `detect.js` (finds the facecam), `export.js` and `export-worker.js` (the two export modes), `mp4.js` (MP4 reader and writer), `sw.js`, `manifest.webmanifest`, `icon-192.png`, `icon-512.png`.
