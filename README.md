# Blind Karaoke Party

A free browser karaoke party game built to run as a static site, including on Xbox through the Microsoft Edge browser.

## What it does

- Adds players with names and vocal-range presets
- Includes a microphone-based vocal range tester
- Selects categories and builds a round queue
- Filters songs by year
- Matches song key placement to the active singer's vocal range
- Shows synced lyrics to the crowd while the singer faces away from the screen
- Lets the host nudge lyric timing with a calibration slider
- Supports optional backing-vocal guide tracks for imported songs
- Tracks scores with host-controlled judging sliders
- Includes a built-in original demo song catalog
- Imports extra song packs from JSON
- Refreshes remote song-feed URLs so curated packs can stay current

## Important copyright note

The built-in catalog uses original songs created for this project so the app works out of the box for free.

If you want to use real commercial karaoke tracks, only import audio and lyric data you have permission to use. This project intentionally does not bundle copyrighted songs or lyric libraries.

YouTube Premium and personal use do not change the fact that this app cannot lawfully turn the full YouTube catalog into bundled karaoke tracks with synced lyrics.

## Local development

1. Install dependencies:

```bash
npm install
```

2. Start the dev server:

```bash
npm run dev
```

3. Open the local URL shown in the terminal.

## Production build

```bash
npm run build
```

The static output will be created in `dist/`.

## Free hosting options

### GitHub Pages

1. Push this project to a GitHub repository.
2. Run `npm run build`.
3. Upload the contents of `dist/` through GitHub Pages or use a GitHub Actions workflow to publish `dist/`.

Official docs: [GitHub Pages](https://docs.github.com/pages)

### Cloudflare Pages

1. Push the repo to GitHub.
2. Create a new Cloudflare Pages project.
3. Set the build command to `npm run build`.
4. Set the output directory to `dist`.

Official docs: [Cloudflare Pages](https://developers.cloudflare.com/pages/)

### Netlify

1. Push the repo to GitHub.
2. Create a new site from that repository.
3. Set the build command to `npm run build`.
4. Set the publish directory to `dist`.

Official docs: [Netlify deploy overview](https://docs.netlify.com/deploy/deploy-overview/)

## Playing on Xbox

1. Deploy the site to one of the hosts above.
2. Open the site URL in Microsoft Edge on Xbox.
3. Use the controller to focus buttons and start rounds.
4. Start each song with a button press so browser audio is unlocked.
5. Have the singer physically face away from the screen while everyone else watches the lyrics.

Microsoft notes that most Microsoft 365 web features work in Microsoft Edge on Xbox, which is why a hosted browser app is the best free path here.

Source: [Microsoft support](https://support.microsoft.com/office/which-browsers-work-with-microsoft-365-for-the-web-and-microsoft-365-add-ins-ad1303e0-a318-47aa-b409-d3a5eb44e452)

## Importing song packs

The app accepts JSON song packs. A starter example lives at:

- `public/sample-song-pack.json`

### Audio pack shape

```json
{
  "name": "My Custom Pack",
  "songs": [
    {
      "id": "my-karaoke-track",
      "kind": "audio",
      "title": "My Karaoke Track",
      "artist": "Upload Your Own",
      "category": "Custom",
      "year": 2024,
      "description": "Hosted karaoke backing track",
      "difficulty": "Medium",
      "energy": 3,
      "hint": "Optional host hint",
      "melodyRange": [52, 72],
      "duration": 72,
      "audioUrl": "/audio/my-karaoke-track.mp3",
      "backingVocalUrl": "/audio/my-karaoke-track-guide.mp3",
      "youtubeUrl": "https://www.youtube.com/watch?v=replace-me",
      "lyrics": [
        { "time": 0, "text": "First lyric line" },
        { "time": 8, "text": "Second lyric line" }
      ]
    }
  ]
}
```

### Notes about imported audio and feeds

- Imported audio can include an optional `backingVocalUrl` so the host can toggle guide vocals.
- To keep song packs current, host a JSON file somewhere and add its URL in the app as a remote feed, then use `Refresh remote feeds`.
- Imported audio stays in perfect tempo only in its original key in this free static build.
- For best results, host audio files in the same site so the browser can load them without CORS issues.

### What to do if you want surprise songs

- Use a remote feed URL maintained by someone else.
- Filter by category and year in the app.
- Let the app randomize rounds from that feed so you do not pre-plan the exact sequence.

## Demo content

The demo set currently includes six original songs across:

- `Pop Flash`
- `Country Campfire`
- `Disco Fever`
