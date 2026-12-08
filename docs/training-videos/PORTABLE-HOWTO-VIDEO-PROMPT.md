# Portable how-to video prompt (Playwright + Kokoro + ffmpeg)

A project-neutral prompt for another project or team. Give everything **below the line** to Claude Code in the new project's repository. It tells Claude to build the whole pipeline from scratch (Playwright recording, Kokoro narration, ffmpeg assembly, WebVTT captions) and to ask for the project-specific facts first.

**Where it came from.** The structure follows this project's working pipeline (`tests/howto/pipeline.ts`, `record.sh`, `publish.ts`, `stack.sh`). The Kokoro and ffmpeg details come from `server/lib/kokoro-render.js`, `server/scripts/kokoro/render_kokoro.py` and `docs/tune-your-brain/VOICE.md`.

**Important differences from FNE's own pipeline.** FNE's how-to videos are narrated with the macOS voice "Ava (Premium)" (`say`), not Kokoro; Kokoro is used here only for the game voice clips. This prompt uses Kokoro for the videos, so it is a new combination that has not been run end to end in this repo.

**Not yet verified, so check these on the first video:**
- The Kokoro `speed` starting value of 0.85 is an estimate. FNE only used 0.72 (about 145 words per minute) for children's game audio.
- The `espeak-ng` hint in section 3 is a precaution; FNE's own setup never needed it.
- Acronym spellings such as "P-I-N" were written for the Ava voice. They have not been tested with Kokoro, so check `phonemes.json` and listen once.
- The `adelay=...:all=1` mix (for mono clips) and the `tile` contact sheet are simpler than what FNE's code uses (`adelay=ms|ms` on stereo clips and an `xstack` sheet).

**Licence note for the receiving team's legal review:** the Kokoro weights are Apache-2.0, but the model card says some training audio came from closed commercial TTS providers.

Saved 2026-12-01.

---

You are building an automated how-to video pipeline for this project, then using it to make videos. Each video is a screen recording of the real app, narrated by a text-to-speech voice (Kokoro), with closed captions, all produced from one script file. Everything is automated and repeatable: re-recording a video after the app changes means re-running one command.

Before writing any code, read the repository's README and any contributor docs, and look at how tests, scripts and package management already work. Follow the repo's conventions. Then ask me for the project facts in section 1, and wait for my answers.

## 1. Project facts to ask me for (do not guess)
- How to run a LOCAL, THROWAWAY copy of the app with FAKE data (a start command, a database in Docker, a seed script). Videos are never recorded against production or real customer data.
- The app's local base URL and port.
- The roles that appear on screen and how to sign each one in off-camera (for example by calling the login API and saving the browser session).
- How the app sends email (so we can catch it locally, e.g. Mailpit) or other outside services that must be stubbed.
- Where videos, captions and poster images should be published, and who approves publishing.
- Brand notes for narration (product name spelling, words to avoid, audience).
- The operating system and Node and Python versions on the machine that will record.

## 2. How the pipeline works
A video is a "storyboard": one file listing steps. Each step has `say` (the narration text) and an optional `run(page)` (the Playwright action shown on screen while that line is spoken).

1. Render one audio clip per step with Kokoro (section 4), finish each clip with ffmpeg (section 5), and measure each clip's length.
2. Do any off-camera setup (seed data, sign in and save the session).
3. Record a 1280x720 browser video with Playwright. For each step: note the start time, run the action, then wait until the narration length plus 0.7 seconds has passed since the step started. So the picture is always as slow as the voice.
4. Mix every clip into one audio track at its step's start time, mux it with the recording, and compress (section 6).
5. Write a WebVTT caption file from the SAME timings: one cue per step, the cue text is exactly the step's `say` text. Captions are a separate text track, not burned into the picture.
6. Grab a poster image from the finished video.

Output per video, in a git-ignored folder `howto-out/<ID>/`: `<ID>.mp4`, `<ID>.vtt`, `<ID>-poster.jpg`, plus `failure.png` if a step throws.

## 3. One-time setup (tell me before downloading anything large; about 900 MB in total)
Node side, in the folder that holds the end-to-end tests (create a `howto/` folder next to them):
- `@playwright/test`, `tsx`, `ffmpeg-static` (a bundled ffmpeg so nobody needs to install one: it works on macOS, Linux and Windows) and `dotenv` as dev dependencies.
- `npx playwright install chromium` if Playwright says a browser is missing.

Python side, for Kokoro. Kokoro needs Python 3.10, 3.11 or 3.12. It does NOT work on 3.13. If the machine has 3.13, install 3.12 through `uv` without touching the system Python:
```bash
cd /absolute/path/to/project/howto-out/kokoro
python3 -m venv .venv && ./.venv/bin/pip install uv
./.venv/bin/uv python install 3.12
./.venv/bin/uv venv --python 3.12 .venv-kokoro
VIRTUAL_ENV=$PWD/.venv-kokoro ./.venv/bin/uv pip install kokoro soundfile pip
./.venv-kokoro/bin/python -m spacy download en_core_web_sm
```
- The first render downloads the model weights from Hugging Face (about 313 MB, cached under `~/.cache/huggingface`), so the machine needs internet that once.
- If Kokoro complains about `espeak-ng`, install it with the operating system's package manager and run again.
- Let the pipeline find the Python through an environment variable `KOKORO_PYTHON`, defaulting to `howto-out/kokoro/.venv-kokoro/bin/python`. Fail with a clear message that points at this setup if it is missing.
- Git-ignore `howto-out/`, any `.env.*.local` files and the venv.

Docker must be running if the local app uses it.

## 4. Kokoro: the narration voice
Use the open-weight Kokoro-82M model, voice `af_heart` (American English, female), on the CPU. No GPU or paid service is needed, and it runs offline after the first download. Isolate it behind one function, `renderNarration(lines) -> wav files`, so the voice could be swapped later.

Write `howto/render_kokoro.py`:
```python
#!/usr/bin/env python3
"""python render_kokoro.py JOBS.json OUT_DIR [--voice af_heart]
JOBS.json: [{"id": "c0", "text": "...", "speed": 0.85}, ...]  ->  OUT_DIR/<id>.wav (24 kHz mono) and OUT_DIR/phonemes.json"""
import argparse, json, os, sys
import numpy as np
import soundfile as sf
from kokoro import KPipeline

ap = argparse.ArgumentParser()
ap.add_argument('jobs'); ap.add_argument('out'); ap.add_argument('--voice', default='af_heart')
args = ap.parse_args()
jobs = json.load(open(args.jobs))
os.makedirs(args.out, exist_ok=True)

pipe = KPipeline(lang_code='a', repo_id='hexgrad/Kokoro-82M', device='cpu')  # load the model ONCE per batch: it is the slow part
heard, failed = {}, []
for job in jobs:
    pieces, phonemes = [], []
    for result in pipe(job['text'], voice=args.voice, speed=job.get('speed', 0.85)):
        audio = getattr(result, 'audio', None)
        if audio is None:
            audio = result[2]  # older kokoro versions return a tuple
        pieces.append(audio.detach().cpu().numpy() if hasattr(audio, 'detach') else np.asarray(audio))
        phonemes.append(str(getattr(result, 'phonemes', None) or result[1]))
    if not pieces:
        failed.append(job['id']); print(f"no audio for {job['id']}: {job['text']}", file=sys.stderr); continue
    sf.write(os.path.join(args.out, job['id'] + '.wav'), np.concatenate(pieces), 24000)
    heard[job['id']] = ' '.join(phonemes)
json.dump(heard, open(os.path.join(args.out, 'phonemes.json'), 'w'), ensure_ascii=False, indent=1)
sys.exit(1 if failed else 0)
```
- The Node side writes all of a video's lines into one `jobs.json`, calls this script once with `KOKORO_PYTHON`, and reads the WAVs back.
- Speed: Kokoro's `speed` 1.0 is fast (roughly 200 words per minute in my earlier measurements); 0.72 was about 145. For clear how-to narration to adults, start at 0.85 (about 170 wpm) and tune by ear to the pace the team wants. Make it a single constant or env var, and measure the real words per minute from the first render.
- Pronunciation: a wrongly read word or acronym can be fixed with Kokoro's markup `[word](/phonemes/)`, written in Kokoro's own phoneme alphabet. `phonemes.json` shows what Kokoro decided each line sounds like, so a wrong reading can often be spotted without listening. Test acronyms and product names this way, and keep a small shared list of fixes. Do not assume spelling tricks written for other voices ("P-I-N") work: check them.
- Licence note for me to pass to our legal team: the weights are Apache-2.0, but the model card says some of the training audio came from closed commercial TTS providers.

## 5. ffmpeg: finish each narration clip
Raw Kokoro clips have about half a second of silence at each end and uneven loudness. Finish every clip the same way (all ffmpeg, through `ffmpeg-static`'s binary path):
1. Trim silence at both ends: `-af "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse" -ac 1 -ar 24000` (trim the start, reverse, trim the new start, reverse back).
2. Add a little air: `-af "adelay=150:all=1,apad=pad_dur=0.25"` (150 ms before, 250 ms after).
3. Normalise to the same peak level: run `-af volumedetect -f null -` and read `max_volume: X dB` from stderr, then apply `-af "volume=<-1.5 - X>dB"` so every clip peaks at -1.5 dB. (If a video gets a loudness complaint, switch to `loudnorm`.)
4. Read each clip's length by running `ffmpeg -i clip.wav` and parsing `Duration: hh:mm:ss.ss` from stderr (there is no ffprobe in ffmpeg-static).

## 6. ffmpeg: assemble the video, captions and poster
Let `starts[i]` be the second at which step i began in the recording (measured from when recording started), and the clips be inputs 1..N (input 0 is the raw Playwright video). Build the mix and mux in one call:
```bash
ffmpeg -y -i raw.webm -i c1.wav -i c2.wav ... \
  -filter_complex "[1:a]adelay=<ms1>:all=1[a0];[2:a]adelay=<ms2>:all=1[a1];...;[a0][a1]...amix=inputs=N:normalize=0[aout]" \
  -map 0:v -map "[aout]" \
  -c:v libx264 -crf 28 -preset medium -pix_fmt yuv420p -vf "scale=1280:-2" \
  -c:a aac -b:a 96k -movflags +faststart out.mp4
```
- `normalize=0` stops amix from turning the volume down as inputs are added. This gives about 2 MB per minute and a half at 720p; lower the CRF if text looks soft.
- Poster image: `ffmpeg -y -ss 2 -i out.mp4 -frames:v 1 poster.jpg`.
- Quality-check sheet: `ffmpeg -i out.mp4 -vf "fps=1/5,scale=320:-1,tile=4x3" -frames:v 1 sheet.jpg` (one frame every five seconds). Never ask for a frame past the end of the video: you get a stale frame.
- Captions (`<ID>.vtt`): start with `WEBVTT`, then one cue per step, `start --> end` formatted `hh:mm:ss.mmm`, where start is `starts[i]` and end is the smaller of (start + clip length + 0.2 s) and the next step's start (or the video's total length for the last step). The cue text is the step's `say` text.

## 7. The pipeline code (`howto/pipeline.ts`)
Build it in TypeScript, run by `tsx`. Required shape:
```ts
export interface Step { say: string; run?: (page: Page) => Promise<void>; }
export interface Storyboard {
  slug: string; title: string;
  as?: string;                    // who is signed in off-camera (a role from section 1); omit for a signed-out start
  startPath: string;              // first page; or open() to start somewhere else, e.g. on an email
  open?: (page: Page) => Promise<void>;
  setup?: () => Promise<void>;    // off-camera: create the situation the video needs
  steps: Step[];
  cleanup?: (page: Page) => Promise<void>; // always runs, even on failure
}
```
`produce(board)` does, in order: refuse to run unless the base URL is localhost (override only with an explicit `ALLOW_PROD=1` that we never set); clear and create `howto-out/<slug>/`; render and finish the narration (sections 4 and 5); run `setup()`; sign in off-camera and save `storageState`; launch Chromium with `viewport` and `recordVideo` both 1280x720; inject the visible-cursor script below; run the steps with the timing rule from section 2; always `cleanup()`; on failure save `failure.png` and rethrow; delete the saved session file (it holds a login); then do section 6.

Visible cursor and click ripple (add with `context.addInitScript`), so viewers can follow the mouse:
```js
(() => {
  if (window.__cursor) return; window.__cursor = true;
  const dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;z-index:2147483647;width:24px;height:24px;margin:-12px 0 0 -12px;border-radius:50%;background:rgba(242,107,77,.5);border:2px solid #D9502F;pointer-events:none;transition:transform .12s;left:-50px;top:-50px';
  const attach = () => document.documentElement.appendChild(dot);
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', attach) : attach();
  addEventListener('mousemove', e => { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px'; }, true);
  addEventListener('mousedown', () => { dot.style.transform = 'scale(.6)'; }, true);
  addEventListener('mouseup', () => { dot.style.transform = 'scale(1)'; }, true);
})();
```
Export these helpers from the pipeline:
- `glideClick(page, selector)`: scroll into view, move the mouse in 25 visible steps to the element's centre, wait 150 ms, mouse down and up.
- `glideTo(page, selector)`: the same without the click (to point at something while it is described).
- `fillSlowly(page, selector, text, delay = 55)`: glideClick, then type at a readable speed.
- `sql(query)`: run SQL against the throwaway database (for setup only; local only).
- `latestMail(to, subjectIncludes)` and `showEmail(page, mail)`: fetch a message from the local mail catcher's API and show it on screen as a plain inbox view (serve it with `page.route`), so the viewer sees the real email and its real link.
Also add: `run.ts` (`npm run howto -- <ID>` imports `storyboards/<ID>` and calls `produce`), and `record.sh` (for each ID: start a FRESH local app with fresh seed data, then record, so every video starts from the same state).

## 8. Writing a storyboard (`howto/storyboards/<ID>.ts`)
- One task per video, 2 to 4 minutes, 8 to 11 steps. IDs are a letter and a number (T1, A2).
- Narration: second person, plain words, short sentences, say "select" for a click, one idea per step. Each line must describe what is on screen WHILE it is spoken. No numbers that an admin can change in settings unless setup sets them. These lines are the captions, so they must read well as text too.
- Truthfulness: read the page's HTML and the server code behind it before writing a line. Never narrate from memory or from old docs. Use real button labels.
- Every action must wait for its element (`waitForSelector`) before gliding to it, and must be shorter than its narration.
- Browser-native dialogs (`alert`, `confirm`, `prompt`) are invisible in recordings. If the page uses one, tell me and propose replacing it with an in-page dialog first.
- Floating widgets (chat bubbles, "help" buttons) can cover bottom-right content: scroll the thing being shown clear of them.
- Stub paid or third-party services (payments, single sign-on) off-camera; never call a real one.
- Start each file with a header comment: ID, title, who is signed in, what is made up off-camera, and "State-changing: use a fresh app before recording" when it changes data.

## 9. Closed captions on the website
- Serve the `.vtt` file from the SAME origin as the page (browsers refuse a caption track from another origin without CORS headers). The `.mp4` may live on a CDN.
- The player adds `<track kind="captions" src="/path/ID.vtt" srclang="en" label="English" default>` to the `<video>` element, and `poster="/path/ID.jpg"`.
- Keep one registry file listing every video (id, title, summary, audience, the pages it belongs to, mp4 URL, captions path, poster path) so pages and a help-videos index are built from one list.

## 10. Workflow and approvals
1. Ask the section 1 questions, then build the pipeline and prove it with ONE short test storyboard of 3 steps.
2. For each real video: read the pages and code, send me an outline (steps, narration lines, what is on screen, off-camera setup), and WAIT for my OK.
3. Write the storyboard, record it, and check it yourself, since you cannot watch it: files exist; length is in range; read the `.vtt` (one cue per step, increasing times, text equals the `say` lines); build the contact sheet and LOOK at every frame (right page, right role, nothing covered, no error banners, no real data); read `phonemes.json` for odd readings. If something fails, fix the storyboard and record again.
4. Report to me: file locations, length, what the frame check showed, anything wrong you noticed in the app, and the narration to proofread. Then WAIT for my review.
5. Publish ONLY after I approve, and ideally after the app version being shown is deployed. Publishing means: copy the `.vtt` and poster into the site's assets, upload the `.mp4` to the host we chose, and update the registry.
6. When the app changes later, list which videos a change could affect, say plainly whether each is still correct, and re-record the ones that are not.

## 11. Guardrails
- Record only against the local throwaway copy with fake data (fake names and addresses on a domain we do not own, such as example.com). Never production, never real people.
- Never read, print or commit secrets or environment files. Never commit `howto-out/`, recordings, venvs or saved login sessions.
- Do not upload, publish, push or commit without my explicit OK. Do not install large things (the Python environment, the model) without telling me first.
- If something in the app is broken or confusing, tell me. Do not hide it in the narration.

## Definition of done
The pipeline builds and passes the 3-step test run; `npm run howto -- <ID>` produces an mp4, a vtt and a poster; the Kokoro setup is documented in the repo in a short `howto/README.md` (setup commands, how to record, how to re-record, how to publish); and each approved video is published and listed in the registry.
