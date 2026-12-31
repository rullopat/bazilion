# Video and sound

Agents make short videos with `video_generate` and music or sound effects with `audio_generate`.
What they make is saved as a [Result](results.md): it plays in the chat, is listed under **Files**
(the Video and Audio kinds), and goes to a bound Agent's Telegram topic. Both are off until you
choose a model.

## Configure

Each has a default model and a fallback, chosen on **Setup → What Agents can do**, **Video** and
**Music and sound** (`/config?open=video`, `/config?open=audio`), or from a terminal. A template or
an Agent can have [its own](models-and-providers.md#a-model-and-a-fallback-for-each-ability), or
none.

| Setting | Value | Account |
| --- | --- | --- |
| `BAZILION_VIDEO_MODEL` | `xai:grok-imagine-video-1.5` | `XAI_API_KEY`; billed per second of video |
| | `google:gemini-omni-1.2-flash` | `GEMINI_API_KEY`; billed per second of video |
| | `minimax:MiniMax-H3` | `MINIMAX_API_KEY`; billed per video |
| | `llama-swap:<model>` | A video model your [llama-swap](models-and-providers.md#a-llama-swap-server) server lists; runs on your own hardware |
| `BAZILION_AUDIO_MODEL` | `elevenlabs:music_v2_5` | `ELEVENLABS_API_KEY`; music and sound effects, in credits |
| | `google:lyria-3.5` | `GEMINI_API_KEY`; music only, billed per song |
| | `llama-swap:<model>` | A music model your llama-swap server lists; music, and sound effects where the model makes them, on your own hardware |

`BAZILION_VIDEO_FALLBACK_MODEL` and `BAZILION_AUDIO_FALLBACK_MODEL` take the same values.

```sh
bazilion config set BAZILION_VIDEO_MODEL xai:grok-imagine-video-1.5
bazilion config set BAZILION_AUDIO_MODEL off
```

**ElevenLabs** is added under **Accounts and apps** like the others, but it is an account for media
only: connecting it saves its key, and it has no chat models. It serves Music and sound,
[speech](speech.md) and transcription.

Left out on purpose: OpenAI's Sora (shut down on 2026-09-24), Google's Veo on the Gemini API
(shut down on 2026-10-22, replaced by Gemini Omni Flash) and MiniMax music (closed to new users).

## Use

- **Video:** ask for one, for example "make an eight-second video of waves at dawn, portrait".
  The Agent gives a prompt, a length in whole seconds and a shape (landscape, portrait or square),
  and may start from a picture of its workspace or uploads as the first frame. Grok Imagine takes
  1 to 15 seconds, Gemini Omni 3 to 15 (landscape or portrait), MiniMax H3 4 to 15; another
  length is refused at once with the ones the model takes. A video always runs in the background:
  the call answers at once, and the Agent is woken in the same conversation when the video is
  saved, to show it to you, or with the provider's reason when it fails.
- **Music and sound:** a prompt with the genre, mood and instruments, and optionally lyrics, no
  voices, a length (ElevenLabs: 3 to 600 seconds of music, 0.5 to 30 of a sound effect; Lyria takes
  the length from the prompt), or a looping sound effect. The call waits for the sound, or runs in
  the background with `background: true`. Lyria's lyrics come back with the song.

A llama-swap server makes video, music and sound with Gufo's models, as
[multi-gufo](models-and-providers.md#a-llama-swap-server) sets them up. A video is made at
1344×768, 768×1344 or 512×512 for landscape, portrait or square, from a picture when one is
given; its model says which lengths it takes. Video needs multi-gufo 0.3.0 or later: it goes to
llama-swap's own `/v1/videos`, which keeps the model loaded until the video is downloaded, so
another request cannot unload it mid-render. Music and sound still go straight to the model's
server, where a swap to another model can lose the job. Its music model makes songs with lyrics
or without, sound effects only where the model makes them (the server says when it does not),
and no sounds that loop.

## Limits

- What is made is saved like any result, whatever its size.
- A video is asked about until its provider says it is done or failed (or the job is unknown to
  it); a look that gets no answer, because the computer slept or the network dropped, is asked
  again, since the job goes on at the provider. Bazilion sets no time limit of its own.
- A video, or a sound made in the background, is made by the daemon until it is saved. An update
  waits for it. Stopping Bazilion ends it, and its Agent is told at the next start that it was
  not made; the provider may bill it all the same. A video saved just before a stop is still
  told of at the next start.
- Telegram bots send at most 50 MB a file.
- Making is not a turn, so [Usage](usage.md) does not count it. Set spending limits in the
  provider's own account.
