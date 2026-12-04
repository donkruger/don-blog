# Static post narration

This tool generates a static MP3 with the Apache-2.0-licensed Kokoro-82M model.
Its dependencies are isolated from the website so Netlify does not install or
run the model during normal builds.

Install the local generator once:

```sh
npm run audio:install
```

Prepare and inspect the narration transcript:

```sh
npm run audio:prepare -- still-early
```

Edit `content/audio/still-early.txt` when a word needs a phonetic spelling, then
render that reviewed transcript:

```sh
npm run audio:render -- still-early
```

To regenerate the transcript and audio together:

```sh
npm run audio -- still-early
```

The renderer uses the deeper British male `bm_george` voice and the full-precision
model by default. Full precision avoids the NaN, rail-pinning, and muffled
output that can occur in Kokoro's quantized model. Every generated WAV chunk is
validated before encoding. Override the voice with `--voice=<voice-id>`. Output
defaults to `<slug>-v1.mp3`; pass
`--version=v2` when replacing a published recording so its immutable cache URL
changes. The tool requires `ffmpeg` and `ffprobe`, writes mono 24 kHz MP3 at
64 kbps to `public/audio/`, and never runs as part of `npm run build`.
