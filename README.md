# ClipRush

A simple, free video clipping tool built for creators. Select your moment, choose your duration, and create your clip.

Instagram: [@irushspidey](https://www.instagram.com/irushspidey/)

Videos are processed on your own phone. No watermark, no AI, no account, no server.

## Publish it free with only an Android phone

1. **Unzip.** Download `ClipRush.zip`, open **Files by Google** (or your file manager), tap the zip and choose **Extract**.
2. **Sign in** at `github.com` in Chrome (create a free account if needed).
3. **New repository.** Tap **+** > **New repository**. Name it `cliprush`, keep it **Public**, turn on **Add a README**, then **Create repository**.
4. **Upload.** On the repository page tap **Add file** > **Upload files** > **choose your files**. Open the extracted folder, long-press one file, select **all** files, and confirm. Wait for the uploads to finish, then tap **Commit changes**.
   - Upload the extracted files, not the zip.
   - The files must sit at the top level of the repository, not inside a folder.
   - If you can't find a button, tap Chrome's menu (⋮) and turn on **Desktop site**.
5. **Turn on Pages.** Repository **Settings** > **Pages** > Source: **Deploy from a branch** > Branch: **main**, folder: **/(root)** > **Save**.
6. Wait a few minutes, then open `https://YOUR-USERNAME.github.io/cliprush/` (use your GitHub username).

To update later, upload the changed files the same way. They replace the old ones.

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

## Two export modes

| | Fast mode | Real-time mode |
|---|---|---|
| Used for | Most MP4 / MOV files, if the phone supports it | WebM, fragmented MP4, unusual audio, older browsers |
| Speed | Depends on the phone | Same as the clip length |
| Output | MP4 (H.264), original audio copied | MP4 or WebM, depending on Chrome |
| Accuracy | Cuts on the exact frame, up to 60 fps | Close to the frame, up to 30 fps, may drop frames on slow phones |
| Screen | Keep the app open | Must stay open with the screen on |

## Limitations

- YouTube links and livestreams (finished or ongoing) can't be clipped. A web app is not allowed to read their video files.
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

`index.html`, `styles.css`, `app.js` (screens), `compose.js` (timestamps, crop, layouts, captions), `export.js` (the two export modes), `mp4.js` (MP4 reader and writer), `sw.js`, `manifest.webmanifest`, `icon-192.png`, `icon-512.png`.
