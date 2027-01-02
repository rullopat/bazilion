# More kinds of models

Five abilities are done only by models of a
[llama-swap](models-and-providers.md#a-llama-swap-server) server of your own, as
[multi-gufo](https://github.com/rullopat/multi-gufo) 0.9.0 or later sets one up: no hosted
account gives them. Each has a line on **Setup → What Agents can do** once the connected server
lists a model for it, with a model for every Agent, a fallback behind it, and a choice of its own
for any template or Agent, as the
[other abilities](models-and-providers.md#a-model-and-a-fallback-for-each-ability) have. Each is
off until it has a model.
[Connecting the server](models-and-providers.md#connecting-takes-all-of-it) gives each the
server's, unless you untick it, and a server connected before is given them with **Add
everything** on its page.

| Setup | Setting | The Agent's tool |
| --- | --- | --- |
| **Voice design** | `BAZILION_VOICE_DESIGN_MODEL` | `speak` with `describe` |
| **Voice cloning** | `BAZILION_VOICE_CLONING_MODEL` | `speak` with `like` |
| **Picture to SVG** | `BAZILION_SVG_MODEL` | `picture_to_svg` |
| **Decisions** | `BAZILION_DECISIONS_MODEL` | `decide` |
| **Moderation** | `BAZILION_MODERATION_MODEL` | `moderate` |

Each has its `…_FALLBACK_MODEL`. For a template or an Agent the abilities are `voice-design`,
`voice-cloning`, `svg`, `decisions` and `moderation`. In a template's settings and in an Agent's
tab the first three are under **Pictures, sound and speech**, and the last two in a group of
their own, **Decisions and moderation**.

```sh
bazilion provider models llama-swap     # which setting takes each of the server's models
bazilion provider models llama-swap --all   # give each line that has no model the server's
bazilion config set BAZILION_VOICE_CLONING_MODEL llama-swap:speech-clone
bazilion agent edit mira --ability decisions=llama-swap:decide
```

## A voice described, a voice cloned

`speak` is told its voice in one of three ways, and offers each way that has a model:

- **By name**, with the [Speech](speech.md) model, as before.
- **In words** (`describe`), with the Voice design model: "An old man with a low, warm voice,
  speaking slowly."
- **From a recording** (`like`), with the Voice cloning model: a WAV file in the Agent's
  workspace or uploads, some seconds of one person speaking. With what is said in it
  (`like_text`) the voice is matched more closely; without, the model goes by the sound of the
  voice alone, which some models refuse.

Send an Agent a recording and ask it to say a text in that voice. The servers take a recording as
WAV only: another format (a voice note, an M4A) is the Agent's to convert first, with a command
such as `ffmpeg`, which has to be installed where its commands run. Bazilion sends the file as it
is and sets no length: a recording the model finds too long is refused in the model's words.

A speech model is under each of Speech, Voice design and Voice cloning that its server says it
speaks in, so one model can be under all three. Read aloud and voice replies on Telegram stay
with Speech.

## Picture to SVG

`picture_to_svg` draws a PNG, JPEG or WebP picture again as shapes: a logo, an icon, a diagram.
The SVG is saved as a [result](results.md) and shown in the conversation. The model writes until
the drawing is done; one that runs out of room first is said to have failed, and nothing is saved
of half a drawing.

## Decisions

`decide` asks a small, quick model questions about a text, or about pictures, and gets each
answer with how sure the model is: yes or no (`noul`), one of the options the Agent names
(`choice`), a level from low to high (`score`). Some models also find the place in the text an
answer comes from (`locate`) or places in a picture (`box`, `boxes`). An Agent uses it to sort,
check or score many things alike, usually from a script. Which kinds of question a model answers
is in the server's list: one it does not name is refused before the model is loaded for it.

## Moderation

`moderate` asks a safety model whether a text is safe, alone or as the reply to a message. It
answers with its word for it (Safe, Unsafe, for some models one in between), what is wrong, and
how likely each is. An Agent calls it when it sees fit, before it publishes a text or passes it
on: Bazilion does not run it by itself over what Agents read or write.

## Limits

- Only models of a llama-swap server do these, so a line is not shown while no connected server
  lists a model for it and none is chosen. A server set up by multi-gufo before 0.9.0 does not
  say what its decision models are for, nor which speech models take a recording: only Voice
  design is offered from it.
- The fallback steps in when the server cannot take a request, or no longer lists the model for
  that setting; not when the model refuses what was asked.
- None of these is a turn, so [Usage](usage.md) does not count them.
