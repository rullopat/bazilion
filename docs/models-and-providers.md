# Models and providers

Setup keeps two things apart:

- **What Agents can do** (`/config`): one line per ability (Chat, Web search, Images, Speech, …)
  with what does it. A line opens the ability's page: the default model and its fallback, the
  models you can choose from, and what each template and Agent has.
- **Accounts and apps** (`/config/accounts`): what Bazilion is connected to, and whether it works:
  the [apps your Agents work in](mcp.md), the accounts that give models, and the web services. A
  line opens everything about that one: its state, its key, its models, its settings, and how to
  remove it.

A line above the accounts says whether every provider answers, and names the one that does not.

## Connect a provider

A provider is connected in one step. In the web UI press **Add** on Accounts and apps, choose one,
paste its key (or sign in with ChatGPT, or give a local server's address), leave the suggested model
ticked or choose others, and press **Connect and test**. The suggested model is the one Pi itself
uses by default for that provider (a local server's is the first it lists), and on a first run it
becomes the Default template's model. From a terminal:

```sh
bazilion provider connect anthropic                 # asks for the key without echoing it
bazilion provider connect openai --key sk-…  --models gpt-6.2-sol,gpt-6-luna
bazilion provider connect lmstudio --url http://127.0.0.1:1234/v1
bazilion provider chatgpt login && bazilion provider connect openai-codex    # a ChatGPT plan
```

Connecting asks the cheapest chosen model for a short reply first. Only when it answers are the
key, the models and the on switch saved, so a key that does not work is never stored. A model the
provider refuses for your account is left out and the next one is asked. With no model to ask,
because a local server is off or lists none, nothing is saved either. **Save without testing**
(`--no-test`) skips the request and leaves the provider "not tested".

A local server that asks for an API key (llama.cpp started with `--api-key`, a llama-swap whose
configuration lists API keys) lists nothing to a request without it. The form says that it asks
for one and shows the key's field under **More settings**: the list is read with the key once it
is typed there, and nothing is saved until you connect. From a terminal, `--key` gives it. A
server given another key later says on its page that it does not list its models, not that
nothing answers: save the new key under **Settings** there, and the page asks for the list again.

**Add** lists every provider, app and web service in one place; the chips above the list (Chat,
Images, Video, …) narrow it to the ones that give one. `bazilion provider list` has the same
column.

On a first run, `/welcome` is the same step on one screen: choose, connect, say where commands
run ([coding](coding-environments.md#host-or-docker)), **Start chatting**, with Bazilion's
extension for Chrome suggested below it ([browser](browser-research.md#your-running-browser)).
**On this computer** looks for LM Studio, Ollama, llama.cpp and llama-swap at their usual
addresses.

`--set NAME=value` sets any other field of a provider (`bazilion provider models <id>` lists
their names). A provider whose credentials come from the daemon's environment (Amazon Bedrock,
Google Vertex AI) connects without a key.

## What a provider's state means

| State | |
| --- | --- |
| Working | Its last test got a reply; the page says when |
| Key rejected, Not answering, Model unavailable, Limit reached | Its last test failed; the provider's page has what to do and the provider's own message |
| Not tested yet | Saved without a test, or its key or models changed since |
| Needs a key | Switched on, but its credentials are gone |
| Turned off | Paused; what is saved stays saved |
| Saved, not in use | A key was saved but no model chosen, as 0.50 allowed; **Connect** chooses its models and tests it |

Nothing asks a provider on its own: a state is the outcome of connecting, of **Test again**
(`bazilion provider test <id>`) or of `bazilion provider test <provider:model>`. Changing a
provider's key or address makes it "not tested" again.

```sh
bazilion provider list                # the providers in use, with their state
bazilion provider list --all          # every provider Bazilion knows
bazilion provider test anthropic      # ask its cheapest model in Chat
bazilion provider disable anthropic   # pause it; enable switches it back on
bazilion provider disconnect anthropic   # remove its key, its models and its test
```

A provider cannot be switched on without credentials. Disconnecting removes the stored key or
sign-in; a key two providers share stays while the other one is on.

## Chat models

**Add chat models**, on the page of Chat, lists every model of the connected providers with its
name, how much it can read, whether it takes images, whether it reasons, and its list price per
million tokens. These facts come from the catalog bundled with Pi; models a provider reports that
the catalog does not know are listed by id. A local server lists what it has loaded, asked when the
list opens: **Refresh** on its part of the list, and on its own page beside **Choose models**, asks
it again, the ticks kept. Its page then says what it lists that is not in Chat, and marks a model in
Chat it no longer lists (it stays there until you take it out); `bazilion provider models <id>` asks
it each time and marks such a model too. What is in Chat is what the page shows there: a model you
take out is among those not in Chat at once, and **Refresh** also reads what a terminal changed
since the page was opened.

```sh
bazilion provider models anthropic                         # in use, and offered
bazilion provider models anthropic claude-fable-5-2,claude-haiku-5-5
```

### Context windows

How many tokens a model reads in one request sizes when a conversation is summarized and how
long each reply may be, so Bazilion never assumes it:

- **Pi's catalog** says it for the models it knows.
- **A local server** says the window it loaded the model with, asked at each turn: llama.cpp
  (the window one request gets, also on a server of several models), LM Studio (0.4 or later)
  and Ollama. A model the server has not loaded yet is loaded first, the way the turn's first
  request would have it, with the server's own settings, and the window it got is read then: the
  first turn waits for the load, as it would anyway, and **Stop** ends the wait. Looking at
  its page loads nothing: such a model's row says **Context window from the server, once a
  turn loads the model**. A fallback model is not loaded for this, so that it does not take the
  memory of the one in use: one its server has not loaded is used with a window set by hand.
- **Set by hand** otherwise: the model's row on its account's page says **Context window not
  known**, and **Set** takes the number of tokens; or `bazilion provider window
  ollama:qwen3 32768` (`--clear` forgets it, no number shows it). What a server says wins over it,
  so it matters only while the server does not say, such as one that does not load a model when
  a request names it. A model the catalog does not know on a hosted provider's endpoint takes one
  the same way.

A turn on a model whose window nothing says is refused at once, with a message saying where to
set it. Each row says where its window comes from: the catalog's shows in what it can do, the
others as **from the server** or **set by you**.

Wherever a model is chosen (an Agent's **Agent** tab, **Add an Agent**, an Agent template) the
menu shows these names by provider, with how much each model reads and whether it sees images.
The CLI and the API keep the `provider:model` id.

Each row says who uses the model. Removing a model an Agent template defaults to
moves the template to another model and says so; an Agent with its own model on a removed model
is refused until it gets another one in its **Agent** tab.

### Pictures

A model that reads pictures gets the ones you attach and those its tools return, such as a browser
screenshot. Pi's catalog says which models do; a local server says it for its own: llama-swap and
llama.cpp in what they say of a model, LM Studio and Ollama in its capabilities. A model reads text
only when its server says so or does not say, and so does one the catalog does not know on a hosted
provider's endpoint. The model's row says **Text and pictures**, **Text** or that it is not known,
and `bazilion provider models <id>` the same.

A model that reads text only gets the message without its pictures, and the conversation says so
under the message, as the terminal and Telegram do. Chat models get no sound or video: audio you
send is [turned into words](speech.md) when a Transcription model is chosen, and any other file is
saved where the Agent's tools open it.

### Reasoning levels

An Agent's reasoning level (**Agent** tab, its template, `--reasoning`) is sent to a model that
reasons. llama-swap says which levels each of its models has, where its configuration states
them (multi-gufo's does): the **Reasoning** menu then offers those only, and
`bazilion provider models llama-swap` lists them. An Agent set to a level its model lacks runs
at the next one up the model has, else the next one down, and the menu says which. `off` is
sent as the effort `none`. The highest level is `max`, which few models have. For a model whose
levels its server does not say, no level is sent, and the server reasons as it does by default.

**Model's default** (`--reasoning default`), offered for local models, sends no level at all: the
server decides. A stack made by multi-gufo 0.5.0 or later says which level that is, and the menu
then names it. An Agent left at it on a hosted model, or answered by a hosted fallback, reasons
at `medium`.

## The fallback model

When a provider refuses a reply for good (a usage limit, an outage, an expired sign-in, once Pi
will not ask again), the **fallback model** answers that turn instead, once. The next turn starts
on the Agent's own model again. It never steps in for a turn you stop, for a conversation too
large for any summary, or in place of itself.

- **For every Agent**: **Setup → What Agents can do**, **Chat**, or `bazilion config set
  BAZILION_FALLBACK_MODEL anthropic:claude-sonnet-5-5`. None until you choose one.
- **Per Agent**: **Fallback** under **Model** in the Agent tab, or `bazilion agent edit <agent>
  --fallback-model <provider:model>`; `off` gives that Agent none, `""` Setup's again.

The chooser warns when a model is on the same account as the model it stands in for, since a
usage limit stops both, and when it reads text only while the Agent's model reads pictures: the
pictures in the conversation are left out of the turn it answers. The conversation says what
happened ([conversations](conversations.md)).

## A model and a fallback for each ability

[Images](image-generation.md), [video, music and sound](video-and-sound.md), and
[speech and transcription](speech.md) work as chat models do: a default for every Agent, a fallback
behind it, and a choice of its own for any Agent template or Agent.

| | Web | CLI |
| --- | --- | --- |
| Every Agent | the ability's page, **For every Agent** | `bazilion config set BAZILION_IMAGE_MODEL …`, `BAZILION_IMAGE_FALLBACK_MODEL …` |
| A template | the same page, **Templates and Agents**, or the template's settings | `bazilion agent-template edit writer --ability images=…` |
| One Agent | the same page, or **Pictures, sound and speech** in its Agent tab | `bazilion agent edit mira --ability images=… --ability-fallback images=…` |

The abilities are `images`, `video`, `audio`, `transcription` and `speech`; the settings are
`BAZILION_<IMAGE|VIDEO|AUDIO|TRANSCRIPTION|SPEECH>_MODEL` and `…_FALLBACK_MODEL`. Five more are
done only by models of a llama-swap server of your own (`voice-design`, `voice-cloning`, `svg`,
`decisions`, `moderation`): see [more kinds of models](more-kinds-of-models.md).

- An Agent follows its template, and a template follows Setup, each for the model and for the
  fallback apart, until you choose. **None** (`off`) is a choice too: that Agent does not have the
  ability, or has no fallback. `--ability images=` follows again.
- The fallback steps in when the provider cannot take the request: a usage limit, no credit, a
  sign-in that ran out, an outage, a server that is not running. It does not when the provider
  refuses what was asked for, nor once a video or a picture has been started, since both would be
  paid for. The Agent is told which model answered.
- An account you disconnect leaves these choices as they are (Setup's own on a llama-swap model go
  with it): the fallback does the work, or the ability stops, until you choose again.

Transcription turns voice notes and audio you send into words before the turn, and serves
dictation in the chat and the `transcribe` tool. Off, its default, the Agent gets the file.

**ElevenLabs** is an account for media only: connecting it saves its key and lists no chat models;
its page says what it serves.

## A llama-swap server

[llama-swap](https://github.com/mostlygeek/llama-swap) puts many local models behind one address
and loads each when it is asked. [multi-gufo](https://github.com/rullopat/multi-gufo) sets one
up with Gufo's models of every kind: chat, pictures, speech, transcription, video, music and
sound, embeddings and reranking. Connect it under **Accounts and apps** (or **On this
computer**), at `http://127.0.0.1:9931/v1`, where multi-gufo puts it, or at the address you give
(`LLAMA_SWAP_URL`): one you start yourself listens on port 8080 unless told otherwise. It needs
a key only when its configuration asks for one (`LLAMA_SWAP_API_KEY`). To have a model of every
kind, set it up with `multi-gufo pull extended && multi-gufo gen`.

Its list says what each model makes where its configuration says it, as multi-gufo's does, and
Bazilion goes by that, never by a model's name:

- **Chat** offers its chat models only, each with its context window and whether it reads pictures.
  A new connection has them all ticked, `chat` first, which is the one its test asks.
- **Images, Video, Music and sound, Speech, Transcription** each offer the models it lists for that
  ability, as `llama-swap:<model>`, asked when the page opens. A speech model is offered when
  it names its voices.
- **Voice design, Voice cloning, Picture to SVG, Decisions, Moderation** are
  [abilities only its models do](more-kinds-of-models.md): a speech model that takes a description
  of the voice or a recording of it, a model that writes a picture as SVG, and its decision models
  by what the list says each is for. Their lines show once it lists a model for them.
- **Memory search** can run on its embedding model and its reranker (`llama-swap:embed`,
  `llama-swap:rerank`): its page has them in its menus, under both of their names, and the
  server adds the embedding model's own words for a question and for a note.

A model its configuration says nothing of is a chat model, as on any other local server, and its
context window is read when a turn loads it. One its list says calls tools or reasons, and
nothing of what it writes, is a chat model by that word. Where llama-swap works out by itself
what a model reads and writes once it has loaded it, it takes a llama.cpp model for one that
writes text: say `embeddings` or `reranker` among the capabilities of a model that embeds or
reranks, in the server's configuration, or it is listed, and offered, as a chat model.

From multi-gufo 0.4.1 each model has its own name (`qwen4-35b`), and what it is for is another
name the server gives it (`chat`, `image`, `video`). Both can be chosen, and the pages say
which is which: a model's own name stays on that model, while `chat` follows whichever model the
stack makes its default chat model. In the chat-model picker, **Show other names** lists them.

Each chat model with a context of a million tokens is listed twice: the plain name with 524,288
tokens, and `<name>-1m` with 1,048,576 (`chat` and `chat-1m`). The smaller one fits beside the
video model, so an Agent can go on chatting while a video renders. Bazilion never moves a
conversation from one to the other: each name has its own prompt cache and the two are not loaded
together, so a conversation that moves is read again from its start. Choose the `-1m` model for a
conversation you expect to be very long; the plain one is compacted near its window like any
other. A turn reads the window from the listing, so it knows it before the model is loaded.

Its page, after **Refresh**, and `bazilion provider models llama-swap` say where each
of its other models is chosen (a speech model under every way it speaks), and which ones Bazilion
does not use. A decision model whose list does not say what it is for, and its frame upscalers,
are not listed.

### Connecting takes all of it

The form that connects a llama-swap server has everything it lists ticked, and saves nothing
until you connect:

- **Models your Agents can use**: every name its list says is for chat, which is each chat
  model, the other names the server gives them and its
  [selectors](#whichever-model-is-loaded). `chat` comes first: the test asks that one, and on a
  first run the Default template starts with it. A model the list says nothing of (a llama-swap
  whose configuration states nothing about it) is not ticked with them, since it may be one
  that embeds or transcribes: it is offered as on any other server of your own.
- **What else your Agents can do with it**: each line of **What Agents can do** that has no
  model yet and that the server has a model for, with the model it gets. That is the name the
  stack gives the use (`image`, `video`, `music`, `speech`, `speech-design`, `speech-clone`,
  `transcribe`, `svg`, `decide`, `moderation`), which follows whichever model the stack puts there,
  or the first model listed for it where the server has no such name. **Memory search** is one
  line: its embedding model (`embed`) and its reranker (`rerank`), and **By meaning, reranked**
  in a home where how notes are found was never chosen. A search you set to **By their words**
  is given nothing, and one set to **By meaning** no reranker.

Untick what you want to leave out. A line that has something is not offered and stays as it
is: a model of another account, a saved **None**, a value in the daemon's environment.
Fallbacks and the Speech voice are not set. Every line can be changed on its own page later.

What is ticked is held against the server's list and your settings once more when it is saved.
A line that got a model meanwhile, in another window or from a terminal, keeps it: nothing is
saved then, the form says which line it was and reads the list again.

A server that was connected before, or that lists more since, is taken from its page: after
**Refresh** it says what is not in use yet, its chat names that are not in Chat and the lines
that still have no model, and **Add everything** opens them with the same ticks and adds them
together to what is there, replacing nothing. Models its list says nothing of are named apart:
**Choose models** adds the ones that are chat models.

```sh
bazilion provider connect llama-swap                 # all of it; prints what it set
bazilion provider connect llama-swap --models chat --no-abilities   # one chat model, nothing else
bazilion provider models llama-swap                  # in use, offered, and what is not in use yet
bazilion provider models llama-swap --all            # add what is not in use yet
bazilion provider models llama-swap chat,chat-1m     # exactly these in Chat
bazilion config set BAZILION_IMAGE_MODEL llama-swap:image
```

`provider connect` takes all of it on a first connection, and fills nothing when it connects a
server again; `--models` names the chat models, and `--no-abilities` leaves the other settings
alone. `provider models --all` adds to what is in Chat, and names the models it did not take
because the list says nothing of them.

A model is loaded when it is first asked, which takes from seconds to a few minutes: the
Agent's line says so meanwhile (`loading qwen4-35b: loading weights, 45 s`, from llama-swap's
own status, with the stage its server reports), for its chat model and for the model of a
picture, a voice or a transcription alike, and then how far the model has read what it was sent
([what an Agent is doing](workspace.md#what-an-agent-is-doing)). A tool also says so under its
call when llama-swap says the model is not loaded yet. Bazilion sets no time limit
on a llama-swap request; stopping the turn ends it. What the server refuses (no room on the GPU,
a length its video model does not take) reaches the Agent in its words. A model chosen and then
no longer listed stays chosen, and the page says it is not listed now. Disconnecting
llama-swap turns off the media abilities that chose its models, and a memory search that was
**By meaning, reranked** with its reranker is again what it is before anything is chosen.

### Whichever model is loaded

Loading a model takes time, and a large one often has to make room first. llama-swap can give
several models one more name, a selector: asked by it, the server answers with one of them,
chosen at each request, and with the strategies `fit` and `warm` that is one already loaded
before one it would have to load. An Agent whose work a small model does can so be given "a
small model, or a larger one": while a large model is loaded for other work, that one answers,
and nothing is unloaded and loaded again for the Agent.

multi-gufo 0.7.0 or later writes three of them for a stack that sorts its text models by size
(`classes`): `at-least-small`, `at-least-medium` and `at-least-large`. In a configuration of
your own:

```yaml
selectors:
  small-or-larger:
    strategy: warm
    targets: [small-model, large-model]
```

Bazilion lists a selector among the server's chat models, after them, when every model it
names is a chat model the server lists. Its page and `bazilion provider models llama-swap` say
which models it stands for, and it is chosen like any other model: for an Agent, a template, a
fallback. Since any of its models may answer the next request:

- its context window is the smallest of theirs, and a conversation is summarized by that one:
  a single model with a small window makes the whole name that small;
- it reads pictures only when all of them do;
- the **Reasoning** menu offers the levels all of them have. When they share none, or one of
  them states none, no level is sent, and each model reasons at its own default.

A reply says which model answered, beside its time, where the server names another model than
the one asked, as it does for a selector. Which model answers is the server's choice at every
request: Bazilion does not keep a conversation on the model that began it, and a model that
takes one over reads it from its start. When one of a selector's models states no context
window, a turn on it is refused until you set one
(`bazilion provider window llama-swap:<name> <tokens>`). Selectors of embedding, reranking and
media models are not offered.

## What they cost

[Usage](usage.md) adds up the tokens and cost Pi records for every reply. Providers paid per use
count in dollars; ChatGPT, GitHub Copilot and the Qwen and Xiaomi MiMo token plans are
subscriptions and count in tokens only, as do the local servers.

### What stays cached

Each reply sends the model the whole conversation again. Providers keep what they were last sent
for a while, and read it back at a fraction of its price and sooner, so a message that comes while
the conversation is still kept costs much less. Most providers decide by themselves how long that
is, from minutes to a day.

Claude (through Anthropic, Amazon Bedrock, OpenRouter, the Vercel and Cloudflare gateways, or
Radius) and Kimi K3 (Moonshot AI) keep a conversation for five minutes after each use, or for an
hour when asked to. The hour costs more to write: twice the price of input, instead of 1.25 times
(Claude) or once (Kimi K3). For Claude the first message after a pause of more than five minutes
pays that back, for Kimi K3 the second. So Bazilion asks for an hour:

- in the turns you start, since you may well take longer than five minutes to answer;
- in any other turn (a schedule, a message from another Agent, a helper) that goes on with what the
  model last answered less than an hour ago.

A schedule that runs every few hours asks for five minutes: it would find nothing either way. On
Amazon Bedrock, Claude Sonnet 4.5 and Opus 4.1 have five minutes only.
[Requests to the model](developer-tools.md) shows what each request read from the cache.

## Settings and precedence

A provider's fields are settings like any other: `bazilion config set ANTHROPIC_API_KEY …` writes
one without connecting, and a value in the daemon's own environment wins over the stored one.
Secrets are stored encrypted. The record of tests is kept in the home and is never part of an
Agent's or a tool's environment.

## HTTP

| | |
| --- | --- |
| `GET /api/config/providers` | Every provider with its state; asks no provider anything |
| `GET /api/config/models` | Chat models with who uses them, the fallback and how Agents are spread over it, the media routes |
| `GET /api/config/providers/local` | Local model servers found at their addresses |
| `GET`, `POST /api/config/providers/:id/catalog` | A provider's models; `POST` takes `fields` that are not saved yet. A llama-swap server's has `fills`: the lines without a model that it would fill |
| `POST /api/config/providers/:id/connect` | `{ fields?, models?, settings?, test? }`: test, then save and switch on; `settings` are what a catalog's `fills` name, refused (409) once the list would no longer give them |
| `POST /api/config/providers/:id/test` | Ask its cheapest model in Chat and remember the outcome |
| `PUT /api/config/providers/:id/models`, `…/enabled` | Replace its chat models (`models`), or add what a connected llama-swap lists (`add`, with `settings` as above); pause or resume it |
| `DELETE /api/config/providers/:id` | Disconnect |
