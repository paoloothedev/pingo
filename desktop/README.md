# Pingo Meeting Notes (Windows)

Live subtitles for any meeting on a Windows PC (Google Meet, Zoom, Teams, WhatsApp or Discord calls), saved to a Pingo
contact. Pingo then writes the notes: summary, decisions, prices, action items (as tasks), next step and a follow-up draft.

- Free, no API key: speech is turned into text on the PC with Whisper (transformers.js + ONNX Runtime; the graphics card
  through WebGPU when it can, otherwise the processor). The model downloads once from Hugging Face.
- Two voices: the microphone is "Me", the PC's sound (everyone else) is "Them". Use headphones.
- Only text goes to Pingo, with a personal access token (Pingo → Settings → AI assistants → New token).

Use: unzip `Pingo-Meeting-Notes-win32-x64.zip`, run `Pingo Meeting Notes.exe`, paste the Pingo address and the
token, pick the contact, Start recording. Windows asks to share the screen: that is how the app hears the meeting.

Build (any OS): `npm install --ignore-scripts && npm run package:win` → `dist/Pingo-Meeting-Notes-win32-x64.zip`.
Copy it to `server/downloads/` so Pingo offers it under Follow-ups → Meetings.
Tests: `npm test` (segmenter, junk filter, Pingo client, model store) and
`node test/transcribe-check.mjs file.wav [auto|base|small] [english|arabic]` (headless Chromium, after `npm run build`).

Choose the spoken language on the New meeting screen. Use Arabic for primarily Arabic meetings and Automatic when the spoken language varies. Transcription stays in the original language. Open the completed meeting in Pingo to review its transcript and notes. If the connection drops during the final upload, keep the app open and choose **Retry saving**.

During recording, each active input shows a level meter. Choose **Microphone only** for in-person meetings, or **PC audio and microphone** for an online call. If the graphics card can load the model but cannot transcribe, Pingo retries on the processor.
