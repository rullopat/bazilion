# Image generation

The `image_generate` tool lets an Agent create an image from a text prompt, and from pictures to
start from. The image is saved as
a [Result](results.md): it appears in the chat, under **Files**, in `bazilion result list`
and, for a bound Agent, in its Telegram topic. Image generation is off until you pick a model.

## Configure

`BAZILION_IMAGE_MODEL` is the default model, with the account that pays for it, and
`BAZILION_IMAGE_FALLBACK_MODEL` the one that steps in when that account cannot take a request:

| Value | Account |
| --- | --- |
| `off` (default) | Image generation is off; Agents have no `image_generate` tool. |
| `openai-codex:gpt-image-2` | Your ChatGPT login (ChatGPT under **Accounts and apps**, or `bazilion provider chatgpt login`); uses the subscription. |
| `openai:gpt-image-2` | `OPENAI_API_KEY` (the OpenAI provider); billed per image by OpenAI. |
| `openrouter:google/gemini-3.1-flash-image` | `OPENROUTER_API_KEY`; billed by OpenRouter. |
| `openrouter:openai/gpt-image-2` | `OPENROUTER_API_KEY`; billed by OpenRouter. |
| `llama-swap:<model>` | A model your [llama-swap](models-and-providers.md#a-llama-swap-server) server lists for pictures; runs on your own hardware. Pictures to start from go to its edits route. |

In the web UI, choose them on **Setup → What Agents can do**, **Images** (`/config?open=images`),
which lists the models your accounts give, and those another account would. From the CLI:

```sh
bazilion config set BAZILION_IMAGE_MODEL openai-codex:gpt-image-2
bazilion config set BAZILION_IMAGE_FALLBACK_MODEL llama-swap:image
bazilion config set BAZILION_IMAGE_MODEL off
```

They apply to every Agent that did not choose its own, in every kind of turn (chat, Telegram,
follow-ups, schedules and inbox wakes), from the next turn on; a template or an Agent can have [its
own](models-and-providers.md#a-model-and-a-fallback-for-each-ability), or none. Set spending limits
in the provider's own account.

## Use

Ask for an image, for example: “Draw a square illustration of a balcony garden and save it as
balcony-garden.” The Agent passes a prompt (up to 8 KiB) and an optional file name.

- **From pictures:** the Agent can name pictures to start from (`references`): files in the Team
  workspace or the Agent's uploads, such as one you attached. Use it for an edit (“make the logo
  blue”), a variation, or a style to match. The OpenAI route sends them to OpenAI's edit endpoint,
  ChatGPT and OpenRouter send them with the prompt. Whether an OpenRouter model makes use of them
  depends on the model. A reference must be a PNG, JPEG or WebP file; in Docker mode the Agent
  names it by its path in the container (`/workspace/…`, `/inputs/…`).
- **In the background:** with `background: true` the call answers at once and the turn goes on.
  When the picture is ready it is saved as a Result and the Agent is woken in the same
  conversation, once it is idle, to show it to you. A failed picture wakes it with the error. A
  picture asked for in the background is still made when the turn ends, and an update waits for
  it; if Bazilion stops before it is ready, the Agent is told at the next start that it was not
  made.

The CLI chat saves a delivered image into the current directory unless a file of that name already
exists; it then prints the result id for `bazilion result download <id> --output <path>`.

## Limits

- At most four `image_generate` calls per turn; each call waits up to 180 seconds, except on a
  llama-swap model, which may have to be loaded first and is waited for. References are
  read up to 25 MiB each.
- The OpenAI and ChatGPT routes ask for one 1024×1024 PNG; OpenRouter uses the model's defaults
  and may return up to four images, each saved as its own result.
- Only PNG, JPEG and WebP are accepted, from a provider response of at most 40 MiB. The images of
  one call are saved together or not at all.
- A failed call shows the provider's own error to the Agent. Nothing is asked again of the same
  model, and a call that failed or was stopped after the request was sent may still have been
  billed.
