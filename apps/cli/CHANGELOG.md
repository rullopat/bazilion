# bazilion

## 0.108.1

### Patch Changes

- [#305](https://github.com/rullopat/bazilion/pull/305) [`f817d53`](https://github.com/rullopat/bazilion/commit/f817d53f6acb46f113d6a9b4842436eb02760bef) Thanks [@rullopat](https://github.com/rullopat)! - A local model server that asks for an API key is connected from the web form. The form left a key typed under **More settings** out of the request that reads the server's list, so the list stayed empty and **Connect** could not be pressed: the key had to be saved from a terminal first. The list is read with the key as soon as it is typed, and nothing is saved until you connect. A server that answers and refuses its list is said to ask for a key, or not to take the one it was sent, in place of "Nothing answers … switch its server on": in the form, which then shows the key's field, on the server's page, and by `bazilion provider models <id> --all`. A key saved under **Settings** on that page has the list asked for again.

  A chat model taken out of Chat is not in use at once. A connected server's page went by the list it read at the last **Refresh** for what is in Chat, so a model taken out afterwards still counted as in use and was not offered again until the next one. What is in Chat is what the page shows in Chat, and **Refresh** reads that again with the list, so what a terminal changed meanwhile is said too.

## 0.108.0

### Minor Changes

- [#303](https://github.com/rullopat/bazilion/pull/303) [`ec49549`](https://github.com/rullopat/bazilion/commit/ec49549220da03ecfb6b8cdf53bc732962f52e7a) Thanks [@rullopat](https://github.com/rullopat)! - Connecting a llama-swap server takes all of it. The form that connects one now has every name its list says is for chat ticked (its chat models, the other names the server gives them and its selectors), `chat` first, which is the one the test asks. A model the list says nothing of is offered as before, and not ticked with the rest; one it says calls tools or reasons, and nothing of what it writes, is a chat model by that word, where it was not listed for chat before. Below them is each line of **Setup → What Agents can do** that has no model yet and that the server has a model for, with the model it gets and a tick of its own: Images, Picture to SVG, Video, Music and sound, Transcription, Speech, Voice design, Voice cloning, Decisions, Moderation and Memory search. Each gets the name the server's stack gives that use (`image`, `speech`, `embed`, …), which follows whichever model the stack puts there, or the first model listed for it. Nothing is saved until you connect, and what you untick is left alone. A line that has something stays as it is: a model of another account, a saved **None**, a value in the daemon's environment. What is ticked is held against the server's list and your settings once more when it is saved: a line that got a model meanwhile, in another window or from a terminal, keeps it, and nothing is saved then. Memory search is one tick, its embedding model and its reranker, and is set to **By meaning, reranked** only where how notes are found was never chosen. A server that was connected before says on its page, after **Refresh**, what it lists that is not in use yet, and **Add everything** adds the chat names and fills the lines together, replacing nothing that is in Chat. From a terminal: `bazilion provider connect llama-swap` takes all of it on a first connection and prints what it set (`--models` names the chat models, `--no-abilities` leaves the other settings alone), `bazilion provider models llama-swap --all` takes what a connected server lists and is not in use yet, and `bazilion provider models llama-swap` ends with those. Fallbacks and the Speech voice are not set by connecting. Disconnecting llama-swap takes back a memory search that was reranked with its reranker, so the home searches as it did before.

### Patch Changes

- [#303](https://github.com/rullopat/bazilion/pull/303) [`ec49549`](https://github.com/rullopat/bazilion/commit/ec49549220da03ecfb6b8cdf53bc732962f52e7a) Thanks [@rullopat](https://github.com/rullopat)! - On a phone, every link has its name. The bell in the top bar and the views of a Team's full-width page (Connections, Changes, Files) are shown without their words where the page is narrow, and a screen reader read them as links without a name: each is named now, the bell with how many items are open. The Tailscale command under **Setup → You and your devices → Other devices** wraps where it is too long for the page, in place of a box that scrolled sideways out of a keyboard's reach. The accessibility check that walks every page, light and dark, walks them at a phone's width too.

## 0.107.0

### Minor Changes

- [#301](https://github.com/rullopat/bazilion/pull/301) [`c6ff525`](https://github.com/rullopat/bazilion/commit/c6ff52505a02af5e4203e6c9685eeca6f5f82d57) Thanks [@rullopat](https://github.com/rullopat)! - More kinds of models. A llama-swap server of your own, as multi-gufo 0.9.0 sets one up, serves models Bazilion had no place for. Five abilities are new on **Setup → What Agents can do**, each with a model for every Agent, a fallback, and a choice of its own for a template or an Agent: **Voice design** (an Agent describes the voice in words and `speak` reads a text out in it), **Voice cloning** (give an Agent a WAV recording of a voice, and `speak` reads a text out in that voice), **Picture to SVG** (`picture_to_svg` draws a logo, an icon or a diagram again as shapes you can scale and edit), **Decisions** (`decide` asks a small, quick model yes-or-no, choice and score questions about a text or pictures, each answered with how sure it is) and **Moderation** (`moderate` asks a safety model whether a text is safe). A line shows once a connected server lists a model for it, and all are off until you choose. A speech model is offered under every way its server says it speaks, so one can be under Speech, Voice design and Voice cloning. From a terminal: `bazilion provider models llama-swap` names the setting each model goes to (`BAZILION_VOICE_DESIGN_MODEL`, `BAZILION_VOICE_CLONING_MODEL`, `BAZILION_SVG_MODEL`, `BAZILION_DECISIONS_MODEL`, `BAZILION_MODERATION_MODEL`, each with its `…_FALLBACK_MODEL`), and `--ability` takes `voice-design`, `voice-cloning`, `svg`, `decisions` and `moderation`. A recording in another format than WAV is the Agent's to convert first, with a command such as `ffmpeg`. The guide is **More kinds of models**. Also: a picture too large for a model to read (over 25 MiB) is refused in the same plain words whether an Agent's commands run on this computer or in Docker.

## 0.106.1

### Patch Changes

- [#298](https://github.com/rullopat/bazilion/pull/298) [`bdba439`](https://github.com/rullopat/bazilion/commit/bdba43913f6353134dbfe1a6e39f1c07ebfbf4e1) Thanks [@rullopat](https://github.com/rullopat)! - The meter beside the message box takes less of the row. How full the model's window is was written as a bar and, beside it, its figures (`41k / 272k`). The figures are now over the bar, which is as wide as they are, and the message box has the width the bar took.

## 0.106.0

### Minor Changes

- [#297](https://github.com/rullopat/bazilion/pull/297) [`567f7b7`](https://github.com/rullopat/bazilion/commit/567f7b71bc9174dda533b786e8bdb7dd617d2fe4) Thanks [@rullopat](https://github.com/rullopat)! - A Team stands out in the list. In the list on the left a Team's line was hard to tell from the Agents under it: text of the same size in a lighter colour, and hardly any room between one Team's last Agent and the next Team, so that a folded Team read as an Agent without a picture. Every Team is now a band in the page's colour with its name in bold and room above it, and its Agents are the rows under it. The band of the Team you are in has an outline, and it is tinted as an open Agent's row is while the Team's own page is what is open. The rows keep their height: the list holds as many Agents as before.

- [#297](https://github.com/rullopat/bazilion/pull/297) [`567f7b7`](https://github.com/rullopat/bazilion/commit/567f7b71bc9174dda533b786e8bdb7dd617d2fe4) Thanks [@rullopat](https://github.com/rullopat)! - Delete a Team with its Agents. A Team could be removed only once it had no Agents: each had to be moved or deleted first, the archived ones too. Now **Delete…** in a Team's menu in the list, under its settings and in Manage → Teams deletes it with the Agents it has, after a question that names each of them and says what goes: their conversations, messages, schedules and private files, and the Team's notes about you, its memory, the files saved for it and its folder in the Bazilion home (a project folder it links to is kept). None of it can be undone. Only the Agents you were shown are deleted: when one joined or left the Team meanwhile, nothing goes, and the question lists them again. Nothing goes either while one of them is working: the refusal names it, and you stop it or wait. From a terminal, `bazilion team rm <team> --with-agents` asks the same with their names; without the flag a Team that has Agents is refused as before. For scripts of your own: `DELETE /api/teams/:id` takes `agents`, the ids of all the Agents that go with the Team. Fixed with it: an Agent that is deleted has its background jobs stopped with it, which ran on until Bazilion next stopped.

### Patch Changes

- [#297](https://github.com/rullopat/bazilion/pull/297) [`567f7b7`](https://github.com/rullopat/bazilion/commit/567f7b71bc9174dda533b786e8bdb7dd617d2fe4) Thanks [@rullopat](https://github.com/rullopat)! - The message box keeps its room and its shape. While an Agent worked, **Tell now**, **Queue follow-up** and **Stop** stood beside the message box, and beside an open side panel they left it a few words wide: what was written there wrapped into a tall, narrow column. The box then kept that height once the turn was over and the buttons were gone, and after the side panel was closed too, until the next key was typed. The buttons now go under the box when they would leave it too little room, as they do on a phone, and stay beside it where the row holds everything. And the box is as tall as its text needs at the width it has, whatever changed that width: a turn that starts or ends, the side panel, the window.

## 0.105.0

### Minor Changes

- [#295](https://github.com/rullopat/bazilion/pull/295) [`1468b1c`](https://github.com/rullopat/bazilion/commit/1468b1c26f36c3c2324d964893d43845b6453183) Thanks [@rullopat](https://github.com/rullopat)! - A script says what it is for. A script an Agent ran was one step, **Ran a script**, whatever it did. Agents are now asked to start each script with a one-line comment that says what it is for, and the step is captioned with it: **Ran the script** `Compare the three offers`. While it runs, the Agent's line in the list says which of its own calls the script is at: `running the script “Compare the three offers”, reading example.com`. A script without such a line is captioned with the tools it called, **Ran a script that called** `web_fetch ×3, memory_search`, and opened, a script's step lists its calls with what each worked on (`✓ web_fetch https://example.com/offers`). The comment is a few words the model writes with the script: it takes no request of its own, and it is not an argument of the tool, which the models that write a script as raw text could not give.

- [#295](https://github.com/rullopat/bazilion/pull/295) [`1468b1c`](https://github.com/rullopat/bazilion/commit/1468b1c26f36c3c2324d964893d43845b6453183) Thanks [@rullopat](https://github.com/rullopat)! - A working Agent says what it is at. The green line under a conversation and under an Agent's name said **is working** for most of a turn: all the while its model was asked and had not said a word. Now it says `waiting for qwen4-35b, 12 s`, the seconds counting; on a llama-swap server `loading qwen4-35b: loading weights, 45 s` while the model is loaded, with the stage the server reports; on llama.cpp and llama-swap `reading 18k tokens, 45%, about 40 s left` while the server reads what it was sent: how much of it is new to it, how far it is, and how long the rest takes at that pace. Then `thinking`, `writing its reply`, and `writing a script` or `writing theme.js` while the model writes a call, which showed nowhere until the call was whole. A call that asks a model of its own names it, `drawing an image with gpt-image-2`, with its fallback once that has stepped in and its load on a llama-swap server, and a request made again after a failure says so. LM Studio, Ollama and the hosted providers say nothing before a reply's first word, so there the line stays at `waiting for …` with the seconds. None of it costs a token or a request to a model: it is what the provider and the server send anyway. `bazilion activity` prints the same, and `bazilion agent chat` and `bazilion agent watch` show it on a terminal as a line that the next output takes the place of; what is piped holds none of it. For scripts of your own: `GET /api/activity` and `bazilion activity --json` give what a turn is at as `now`, in place of `step`.

## 0.104.0

### Minor Changes

- [#293](https://github.com/rullopat/bazilion/pull/293) [`9c96d43`](https://github.com/rullopat/bazilion/commit/9c96d43f4d8f71f4af68c6968b31dd9cc7e4e6c4) Thanks [@rullopat](https://github.com/rullopat)! - A turn that a stop of Bazilion cut short goes on by itself when Bazilion starts again. Restarting the service, running the installer again or a power cut ended whatever was running: a follow-up was marked failed and its queue paused, a schedule's run failed, and a chat's turn just stopped, until you asked again. Now Bazilion writes down the turns that run, and a start goes on with those it finds: a chat's, a follow-up's (from the web, a terminal or Telegram), a schedule's run, and one that an Agent's own background work started. In place of a message the Agent is told what happened: that Bazilion was stopped and has started again, that nothing the conversation holds was lost but the step it was at did not finish, and to check what that step left before doing it again. The conversation shows it as an update, **Bazilion started again**. The follow-up or the run ends with that turn; its reply reaches the page, the Telegram topic and your devices as the first turn's would have, and pages follow it as they follow any turn. A turn that went on once and is cut again before a step of its own ended, or at the very step it was cut at before, is not taken up a second time, since it may be what stops Bazilion: its follow-up or run then fails as interrupted, as before; one that waits for you is kept all the same. A turn cut before its message was saved in the conversation has nothing to go on with, and ends as it did before. A turn that goes on asks you as the first could: to allow a command or a tool, and a chat's turn with a card of questions. A backup holds no running turn, so a home restored from one goes on with none. Helpers end with the stop, and a teammate's message that was being read is given to its Agent again, as before. The update adds two tables to the home's database, one for the turns that run and one for what waits for you (schema 23). Both start empty, and there is nothing to do by hand: a turn that was running when the release before it stopped ended with that release.

- [#293](https://github.com/rullopat/bazilion/pull/293) [`9c96d43`](https://github.com/rullopat/bazilion/commit/9c96d43f4d8f71f4af68c6968b31dd9cc7e4e6c4) Thanks [@rullopat](https://github.com/rullopat)! - A reply is written on every page that shows its conversation, not only on the one that started it. A turn belongs to Bazilion and not to a page, so a second tab, a phone picked up halfway through, or any page while a schedule, a Telegram message, a follow-up or a terminal runs the turn, now follows it as it goes: the reply as far as it is written, each step that runs with what it has printed so far and those that ended beside it, a command or a question that waits for you, then everything that follows, to the end. Until now such a page showed what was saved, and got the reply when it was whole. A turn that says nothing for a long while, because it waits for you or runs a command that prints nothing, keeps its readers, and a device whose session you revoke stops reading it at once while the turn goes on. **Stop**, the cards of what waits for you and **Tell now** work from any of these pages, and a page that lost its connection joins the turn again. From a terminal, `bazilion agent watch <agent>` follows the running turn to its end, with `--conversation <id>` for one that is not the selected conversation, and says when the Agent is not working. A helper's run is not followed this way: it is shown in the Agent's **Helpers** sheet, as before.

- [#293](https://github.com/rullopat/bazilion/pull/293) [`9c96d43`](https://github.com/rullopat/bazilion/commit/9c96d43f4d8f71f4af68c6968b31dd9cc7e4e6c4) Thanks [@rullopat](https://github.com/rullopat)! - A long conversation's summary is made between two turns, before one has to stop in the middle of its work for it. A conversation that fills its model's window is summarized, and the turn that got there waited meanwhile: with a large window, minutes in the middle of the work. Now, when a turn ends and one more as long as the longest since the last summary would fill the window, Bazilion has the summary written right then, and the next turn starts from it. The Agent shows as **Working: summarizing the conversation** meanwhile: a message you send waits as it would behind a turn, Stop ends the summary, and a change to the Agent or its conversation (another conversation, an edit, an archive) is not refused for it but takes its place. A model on your own server (LM Studio, Ollama, llama.cpp, llama-swap) answers one request after another, so there a summary starts only while nothing else runs on that server and the model is still loaded, and gives way to whatever starts there. A summary that was ended is not started again by itself: the conversation's next turn asks for it. A summary made ahead is made sooner, so a long conversation is summarized somewhat more often (up to about twice where one turn takes a large share of a small window), and a conversation you never go on with is summarized once for nothing. Setup → System has a line **Long conversations** with the switch **Summarize ahead of time**, which is `BAZILION_SUMMARIES_AHEAD` for `bazilion config set`: on unless you switch it off, and off, a conversation is summarized when a turn gets to the end of its window, as before.

- [#293](https://github.com/rullopat/bazilion/pull/293) [`9c96d43`](https://github.com/rullopat/bazilion/commit/9c96d43f4d8f71f4af68c6968b31dd9cc7e4e6c4) Thanks [@rullopat](https://github.com/rullopat)! - What you send while an Agent works reaches it during the work. While the Agent works on the conversation on screen, **Send** is **Tell now**: the Agent reads the message after the step it is at, once the reply it is writing and the tools that reply called have ended, and goes on with it in mind, so that "use the second file" or "skip the tests for now" arrives while it still matters. Nothing is cut short for it: to interrupt, there is **Stop**. The message shows at the end of the conversation, with a line that says when it is read, on every page that shows the turn, and is a message like any other once the Agent has it. **Queue follow-up**, beside it, keeps the message for after the turn, as Send did until now; and Send is that again while the Agent works in another conversation, since only a turn of the message's own conversation is told. A message the turn ends before it reads waits as a follow-up and is sent next, however full the queue is, with the queue paused when you stopped the turn. From a terminal, `bazilion agent tell <agent> --message '…'` does the same, with `--file`, `--image` and `--conversation`, and says whether the turn took the message or it was queued. A message sent in an Agent's Telegram topic goes to the queue, as before.

- [#293](https://github.com/rullopat/bazilion/pull/293) [`9c96d43`](https://github.com/rullopat/bazilion/commit/9c96d43f4d8f71f4af68c6968b31dd9cc7e4e6c4) Thanks [@rullopat](https://github.com/rullopat)! - What an Agent asks you waits as long as it takes. Until now a command or a tool that asks first was refused after five minutes and a card of questions closed unanswered after five, and restarting Bazilion ended every one of them, with the things to do and the secrets an Agent had asked for. Now each waits until you answer it or stop its turn: the cards say so, `bazilion approval list` and `bazilion question list` say since when each waits, and Attention lists the one that has waited longest first. What waits is kept in the home, so it is still there after a restart or an update: in the conversation, in Attention and from a terminal. A turn that waited for you when Bazilion stopped holds its Agent again, as it did before, and goes on with your answer: it is told what it asked and what you decided, and a command or a tool call that you allowed, which had not run, is made again by that turn without asking a second time. **Stop** ends such a turn, and what it asked with it. An update no longer waits for a turn that only waits for you. In a terminal chat a question's prompt ends, and says so, when the card is answered elsewhere. In an Agent's Telegram topic, a stop replaces the buttons of what waited with a line that says Bazilion was stopped, and what still waits is posted there again once Bazilion has started. A backup holds nothing that waits, so a home restored from one asks none of it again. In a turn nobody can answer (a schedule, a teammate's message) nothing waits: a command or a tool that asks first is refused at once, as before.

## 0.103.0

### Minor Changes

- [#291](https://github.com/rullopat/bazilion/pull/291) [`cb8ba85`](https://github.com/rullopat/bazilion/commit/cb8ba85d085e359b183641fd16dc519b95ab4ca2) Thanks [@rullopat](https://github.com/rullopat)! - The local server that serves many models behind one address is called by its own name: the provider that was `multi-gufo` is `llama-swap`, the server Bazilion reads the models from and sends every request to, whether multi-gufo set it up or you did. It is connected with `bazilion provider connect llama-swap`, its settings are `LLAMA_SWAP_URL` and `LLAMA_SWAP_API_KEY`, and its models are named `llama-swap:<model>`. The update moves what a home holds under the old name: the saved address and key, the provider's chat models, and every model chosen for an Agent, a template or an ability. Conversations stay as they were written, and their replies count in Usage as before. What is outside the home is yours to change: an address or a key given in the daemon's environment as `MULTI_GUFO_URL` or `MULTI_GUFO_API_KEY` is no longer read, and a script that names a model as `multi-gufo:<model>` names a provider that is no longer there. A home that searches memory by meaning on this server embeds its notes and messages once more. A llama-swap whose configuration says nothing of its models is recognized too, and lists chat models like any other local server.

- [#291](https://github.com/rullopat/bazilion/pull/291) [`cb8ba85`](https://github.com/rullopat/bazilion/commit/cb8ba85d085e359b183641fd16dc519b95ab4ca2) Thanks [@rullopat](https://github.com/rullopat)! - An Agent on a llama-swap server can be given a name that stands for several models, and is answered by whichever of them is loaded. llama-swap calls such a name a selector: asked by it, the server picks one of its models at each request, one already loaded before one it would have to load. So an Agent whose work a small model does can be given "a small model, or a larger one", and while a large model is loaded for other work it answers, with nothing unloaded and loaded again. multi-gufo 0.7.0 writes three such names for a stack that sorts its text models by size: `at-least-small`, `at-least-medium` and `at-least-large`. Bazilion lists a selector among the server's chat models, in Setup → Accounts and apps, in every model menu and in `bazilion provider models llama-swap`, with the models it stands for. Since any of them may answer the next request, its context window is the smallest of theirs, it reads pictures only when all of them do, and the Reasoning menu offers the levels all of them have; when they share none, no level is sent and each reasons at its own default. A reply through a selector says which model answered, beside its time, as the server names it. A conversation that another model takes over is read by it from its start.

## 0.102.0

### Minor Changes

- [#289](https://github.com/rullopat/bazilion/pull/289) [`e38bd28`](https://github.com/rullopat/bazilion/commit/e38bd28549b142fb283bdbb9b897fb61b25e026b) Thanks [@rullopat](https://github.com/rullopat)! - Every model an Agent's tools use is chosen the way a chat model is: from a menu of what your connected accounts have, with a fallback beside it. Setup → What Agents can do, **Memory search**, now offers the **Embedding model** and the **Reranker** in menus, where they were typed as `provider:model`, and a reranker is chosen in the same form as **By meaning, reranked**, before anything is saved. Each has a fallback (`BAZILION_MEMORY_EMBEDDINGS_FALLBACK`, `BAZILION_MEMORY_RERANKER_FALLBACK`), asked when the first one's provider cannot answer a search: an embedding fallback embeds every note too, so that it can step in at once, and the two can change places without a note being embedded again. Under **Commands**, the **Review model** has a fallback (`BAZILION_COMMAND_REVIEW_FALLBACK_MODEL`), asked when the review model cannot be reached. Under **Web search**, More settings, the **X search model** is a menu of xAI's models with a fallback too (`BAZILION_X_SEARCH_FALLBACK_MODEL`), asked when xAI cannot take a search with the chosen one. A menu holds a hosted provider's embedding models, the models a local server says embed or rerank (multi-gufo, also under the other names it gives them), and every model of a server that does not say (LM Studio, Ollama, llama.cpp); an empty one names the providers to connect. `bazilion config list` says which models your accounts have for such a setting, and `bazilion memory status` shows the fallbacks. After the update the memory index is made again from the notes, and a home that searches by meaning embeds every note once more.

- [#289](https://github.com/rullopat/bazilion/pull/289) [`e38bd28`](https://github.com/rullopat/bazilion/commit/e38bd28549b142fb283bdbb9b897fb61b25e026b) Thanks [@rullopat](https://github.com/rullopat)! - An Agent's memory search also finds what was said in its own conversations. Every message written to an Agent and every reply of its own goes into the memory index, a message at a time, from all of its conversations: without what tools were called with or printed, and without the credentials Bazilion keeps. `memory_search` then lists two groups, the Team's notes as before and **Earlier in your conversations**, each message with its conversation and its number, from which `recall` reads on; of the conversation the Agent is in, it lists what a summary has replaced, since the rest is still before it. Only the Agent whose conversations they are is shown them, not the rest of its Team. What a conversation said goes only to models on your own servers (LM Studio, Ollama, llama.cpp, multi-gufo): with an embedding model of OpenAI, Google Gemini or Mistral, notes are found as you chose and conversations by their words. Setup → What Agents can do, **Memory search**, has a line **Conversations** that says how many messages the index holds and how they are found, and so does `bazilion memory status`. Beside a summary the Agent is now told how many messages it stands for and that they stay saved, and `recall` takes a question written as a sentence: it lists the messages that hold every word first, then those that hold some of them, the rarer words counting more. After the update every conversation is read once in the background, and embedded where the embedding model is on a server of yours.

## 0.101.0

### Minor Changes

- [#287](https://github.com/rullopat/bazilion/pull/287) [`d29703e`](https://github.com/rullopat/bazilion/commit/d29703e61aaadfffacc053bc2c0577b897b039dd) Thanks [@rullopat](https://github.com/rullopat)! - Memory search runs on an index of Bazilion's own, with models of your providers. qmd is gone, with the llama.cpp it ran inside Bazilion and the model files a home downloaded: an install takes 0.3 GB where it took 2 GB, and Bazilion holds no model in its memory. Setup → What Agents can do, **Memory search**, names an **Embedding model** and a **Reranker** as `provider:model` (`BAZILION_MEMORY_EMBEDDINGS`, `BAZILION_MEMORY_RERANKER`): OpenAI, Google Gemini, Mistral, LM Studio, Ollama, llama.cpp and multi-gufo embed, llama.cpp and multi-gufo rerank. Without an embedding model notes are found by their words, and the page says what the chosen search still needs and which models your connected providers have for it. On a made-up home of 255 notes the right note comes first for 78% of the questions by meaning, where qmd had it first for 72%, and for 90% with a reranker, where qmd's three models had 60%; with a local server's models a search takes 10 ms, and 0.16 s reranked, where it took 42 ms and 1.3 s. After the update the earlier index and the downloaded models are removed from the home, the notes are indexed again, and a home that searched by meaning with those models finds notes by their words until you name an embedding model: Attention says so. `bazilion memory download` and `bazilion memory remove-models` are gone, and `bazilion memory embed` embeds what waits after a failure. Fixed on the way: the Memory search page showed its settings twice after a save.

## 0.100.0

### Minor Changes

- [#283](https://github.com/rullopat/bazilion/pull/283) [`fc0e438`](https://github.com/rullopat/bazilion/commit/fc0e438d809b4aea370004fa867486d5788a9303) Thanks [@rullopat](https://github.com/rullopat)! - A denser look, with the same style. The list of Agents, the conversation and the side panel are one frame with a line between them, in place of three cards with gaps, and the workspace has no line under the top bar. The bar above a conversation is lower, the message box is one row with the window meter before **Send** (what the keys do is the box's tooltip), and an idle Agent takes one line in the list: at 1440 × 900 a conversation has 85 more pixels of height, and 66 of width beside the open side panel. The Overview and a Team's page are two columns where there is room, an Agent a line each. Manage and Setup have their tabs beside the page's name and lower rows: the first Agent on Manage starts 208 pixels higher. Corners are one family: 12 px for the frame, a card, a dialog and a menu, 10 px for what is inside one, and a pill for what names an Agent, a Team or a place to go to.

## 0.99.6

### Patch Changes

- [#280](https://github.com/rullopat/bazilion/pull/280) [`4e1c01e`](https://github.com/rullopat/bazilion/commit/4e1c01eb7f12e46c68d277d165d0c60431e2135f) Thanks [@rullopat](https://github.com/rullopat)! - Reasoning levels for multi-gufo's models. An Agent's reasoning level never reached a model of multi-gufo, which reasoned as its server does by default. Bazilion now reads from the server which levels each model has and sends the Agent's; the Reasoning menu of Agents and templates offers those levels, says which one a model uses in place of a level it lacks, and `bazilion provider models multi-gufo` lists them. A new choice, **Model's default** (`--reasoning default`), leaves it to a local model's server: the Agents and templates you have on multi-gufo are moved to it, so they go on reasoning as they did until you choose a level; the menu names the level it stands for when the server says it (multi-gufo 0.5.0). `max` is a new level above `xhigh`, for the models that have it.

## 0.99.5

### Patch Changes

- [#277](https://github.com/rullopat/bazilion/pull/277) [`f8efe73`](https://github.com/rullopat/bazilion/commit/f8efe73bb84de7a5af49a0c5f8b6518f396c0577) Thanks [@rullopat](https://github.com/rullopat)! - Local models see pictures. A model of multi-gufo, llama.cpp, LM Studio or Ollama was taken to read text only, so the pictures you attached and the screenshots its tools took never reached it. Bazilion now asks the server which models read pictures and sends them; Setup, the model menus and `bazilion provider models` say which do. When a model does read text only, the conversation says that it got the message without its pictures, in the web UI, the terminal and Telegram.

## 0.99.4

### Patch Changes

- [#274](https://github.com/rullopat/bazilion/pull/274) [`10f581a`](https://github.com/rullopat/bazilion/commit/10f581a3214645dfd0d39e44afa121b749dbc8e1) Thanks [@rullopat](https://github.com/rullopat)! - A connected app (an MCP server) says how it is: working, signed out or failing. One that lost its sign-in, such as Microsoft 365, is named in Setup and in Attention, and **Sign in** on its page or `bazilion mcp sign-in` gives the page to open and the code. An app's name, command, arguments and address can be changed on its page and with `bazilion mcp set`. Tools left out because their name, with the app's name in front, is longer than the 64 characters models take are now counted and listed, and a shorter name for the app brings them back. `bazilion mcp test` exits with 1 when the app is signed out.

- [#274](https://github.com/rullopat/bazilion/pull/274) [`10f581a`](https://github.com/rullopat/bazilion/commit/10f581a3214645dfd0d39e44afa121b749dbc8e1) Thanks [@rullopat](https://github.com/rullopat)! - Images, video, music and sound, transcription and speech each have a default model and a fallback, and an Agent template or an Agent can choose its own model and fallback, or none: on the ability's page in Setup, in the template's settings, in the Agent tab, or with `--ability images=<provider:model>` and `--ability-fallback` on `bazilion agent edit` and `bazilion agent-template`. The fallback steps in when a provider cannot take the request (a usage limit, no credit, an expired sign-in, an outage), not when it refuses what was asked for, and never once something was started. Web search takes a second backend the same way (`BAZILION_WEB_SEARCH_FALLBACK`), for every Agent.

- [#274](https://github.com/rullopat/bazilion/pull/274) [`10f581a`](https://github.com/rullopat/bazilion/commit/10f581a3214645dfd0d39e44afa121b749dbc8e1) Thanks [@rullopat](https://github.com/rullopat)! - Setup is rebuilt on four pages with one line per thing: **What Agents can do**, **Accounts and apps**, **You and your devices** and **System**. A line opens everything about that thing on one page, Delete or Disconnect included, and a single **Add** finds every provider, app and web service. The old pages (Models, Tools, MCP, Telegram, Access, About you) are parts of these four; settings and CLI commands keep their names.

## 0.99.3

### Patch Changes

- [#272](https://github.com/rullopat/bazilion/pull/272) [`8b7fed1`](https://github.com/rullopat/bazilion/commit/8b7fed18d694318b363fdc44722b13ec5a5deefe) Thanks [@rullopat](https://github.com/rullopat)! - Supports multi-gufo 0.4.1 ([#271](https://github.com/rullopat/bazilion/issues/271)). A turn on a multi-gufo model reads the model's context window from the server's listing, loaded or not, so it no longer fails with "multi-gufo did not say the context window it was started with" when the model has not been loaded yet, as schedule runs did right after Bazilion started. Each chat model shows its window where it is chosen, so `qwen4-35b` (524,288 tokens) and `qwen4-35b-1m` (1,048,576) are told apart. The other names the server gives a model (`chat`, `chat-1m`, `image`, `video`) are offered beside its own name in Chat and in every media chooser, and say which model they are now: a chat model saved as `chat` is shown as listed, not as "No longer listed by the server", and is not offered twice. Video always goes to llama-swap's own `/v1/videos`, which keeps the video model loaded until the video is downloaded, so another request can no longer unload it mid-render and lose the video; video needs multi-gufo 0.3.0 or later. A llama.cpp server behind llama-swap also finds a model named by one of its aliases.

- [#272](https://github.com/rullopat/bazilion/pull/272) [`8b7fed1`](https://github.com/rullopat/bazilion/commit/8b7fed18d694318b363fdc44722b13ec5a5deefe) Thanks [@rullopat](https://github.com/rullopat)! - Pi 1.12.0, with Claude Opus 5.6 and Sonnet 5.6 on Amazon Bedrock (by region: `us.`, `global.`, and Sonnet in `in.`), Cloudflare AI Gateway, GitHub Copilot and Radius, Kimi K3.2 Flash on Kimi Coding, OpenRouter and Vercel AI Gateway, and Qwen4 35B-A3B on the Qwen token plans. It also updates `semver` against a slow-down in reading version ranges (GHSA-rfgr-cjwv-66j6), and no longer says a bash command that ended at once ended "after 0 seconds" when the shell was slow to set up. Pi's catalog no longer lists some models: on Amazon Bedrock the ids without a region (`anthropic.claude-fable-5-2`, `anthropic.claude-sonnet-4-5-20250929-v1:0` and others; the `us.`, `eu.` and `global.` ones stay), and a few on Hugging Face, OpenRouter, Vercel AI Gateway and OpenCode. A turn on one of those is refused because its context window is no longer known: choose another model in Setup → Models, or set its window there (`bazilion provider window`).

- [#272](https://github.com/rullopat/bazilion/pull/272) [`8b7fed1`](https://github.com/rullopat/bazilion/commit/8b7fed18d694318b363fdc44722b13ec5a5deefe) Thanks [@rullopat](https://github.com/rullopat)! - A turn for an update that failed (a job that ended, a picture or video that is ready, an answer) has **Try again** in Attention and `bazilion attention retry`, which gives the Agent the same updates once more in their conversation. Before, the item could only be dismissed and the update had to be sent again by hand. A failure from before the daemon last started still has none, since the daemon keeps the updates in memory.

## 0.99.2

### Patch Changes

- [#269](https://github.com/rullopat/bazilion/pull/269) [`777fc64`](https://github.com/rullopat/bazilion/commit/777fc6475767e7a369ba873dd5a5b35b9f3c7ef6) Thanks [@rullopat](https://github.com/rullopat)! - A conversation could fill its whole window with the declarations of the tools `tool_search` loaded, and stay full after it was compacted: every reply was then cut at once, so each tool call failed with "the response hit the output token limit". A connection's tools can have schemas that share many definitions, which OpenAI writes out in full for its models, so a search for eight of them could add several hundred thousand tokens, and a loaded tool stayed for the rest of the conversation. Now a search loads only the tools whose declarations fit in what the conversation has left before it is compacted, and names the others, with their size, for a `codemode` script to call. A compaction takes away the tools the searches before it loaded, which frees that room, and the Agent searches again for one it still needs. A conversation stuck this way no longer declares those tools at its next message, and goes on.

## 0.99.1

### Patch Changes

- [#267](https://github.com/rullopat/bazilion/pull/267) [`1c1a35f`](https://github.com/rullopat/bazilion/commit/1c1a35f86ff559849b827db52a6eb55592715c82) Thanks [@rullopat](https://github.com/rullopat)! - A request between Agents whose turn failed can be tried again. The failure in the conversation the request opened offers **Try again** in place of sending a message you never sent; so does a failed message in the recipient's Mailbox, and `bazilion inbox retry <message-id>` in the CLI. The request waits again as if it had just come, and its recipient takes it in that same conversation, where the steps of the failed turn are. Attention's item for the failed turn leads to the Mailbox and leaves once the request is tried again. The sender is no longer told to send it again itself, and Bazilion's word that it failed goes with the retry while the sender has not read it. On a connection for answers only, that word no longer counts as the recipient's one answer, so its answer still goes through once the request is tried again.

  Attention items offer **Try again** too (`bazilion attention retry <key>`): a failed follow-up goes back in its queue with its text and attachments, the messages of a failed turn for new mail wait for their Agent again, and a schedule's failed run runs once more now in its conversation; an item of several failures of one cause tries them all again. A queue paused by a restart has **Resume queue** on its item.

## 0.99.0

### Minor Changes

- [#266](https://github.com/rullopat/bazilion/pull/266) [`2fa0e72`](https://github.com/rullopat/bazilion/commit/2fa0e729953e8ae6da92e98a49294bf78b610a5d) Thanks [@rullopat](https://github.com/rullopat)! - Requests between Agents are tracked from start to end. Each message says where it is: waiting, being worked on, answered, read, failed, withdrawn or stopped. **Mailbox**, `bazilion inbox list` and `inbox show` show it.

  - A request opens a conversation of its own on the Agent that gets it, titled after its sender and its first line ("From Ada: …"). The rest of that exchange goes there too, and the conversation you have open stays as it is. The conversation menu marks these conversations. A reply is still read where its question was asked.
  - When the turn working on a request fails, its sender is told why, in the conversation it asked from. A request being worked on when Bazilion stops is waiting again at the next start.
  - `wait_for_reply` returns as soon as something changes: an answer, a failure, a new state. It waits as long as the turn lasts, or `timeout_ms` when one is given.
  - The new `withdraw_message` takes a message back. One still waiting is never delivered. When a turn was started for it, that turn is stopped.
  - `send_message` takes `files`. The Agent that gets the message gets copies in its own folder (`uploads/messages/<message-id>/`), and `inbox show` lists them. `send_message` also says whether the recipient reads the message now or is busy.
  - A quiet message (`wake: false`) is never part of a wake. The Agent reads it at its next turn and is never told to answer it.
  - **Going on now** under Connections, and `bazilion team exchange list`, show each message still open in an exchange: a request waiting or being worked on, an answer waiting.
  - An Agent that sends the same message again in an exchange is refused and told so, as before. The guide used to say this stopped the exchange; it goes on.
  - At the first start, each message keeps its record and gets the state it shows: waiting when unread; answered when a reply was sent; stopped when its exchange was stopped; read otherwise.

- [#266](https://github.com/rullopat/bazilion/pull/266) [`2fa0e72`](https://github.com/rullopat/bazilion/commit/2fa0e729953e8ae6da92e98a49294bf78b610a5d) Thanks [@rullopat](https://github.com/rullopat)! - What an Agent does and the rules it keeps now live in their own file, `ROLE.md`, next to `SOUL.md` (who it is) and `IDENTITY.md` (its name and look). The Agents that can message it read `ROLE.md` and `IDENTITY.md` as its card with the new `agent_card` tool before asking it for something. An Agent of another Team reads only the role at the top. Nobody but the Agent reads `SOUL.md`. A role given when an Agent is added, and a rule you give it ("from now on…"), go to `ROLE.md`.

  - At the first start, each Agent and template moves its role and its **How you work** rules from `SOUL.md` to `ROLE.md`. The rest stays, and each `SOUL.md` as it was is kept in `upgrades/role-files-<time>/`. A `SOUL.md` that is still the built-in one becomes the new built-in one, whose **Vibe** section is now called **Voice**.
  - **Soul and identity** in an Agent's panel has a ROLE.md tab, and `bazilion agent file show|set|edit` takes `ROLE.md`.
  - `bazilion agent card <agent>` shows what teammates and other Teams read.
  - Agent templates have a ROLE.md, empty unless you write it. You can edit it on the template's page, set it with `bazilion agent-template create --role-file`, and it is taken along when an Agent is saved as a template.
  - The content-team example installs its roles as `ROLE.md`.

### Patch Changes

- [#264](https://github.com/rullopat/bazilion/pull/264) [`807f685`](https://github.com/rullopat/bazilion/commit/807f685304ce6fce3e382fa4b4a31b125a74d0b6) Thanks [@rullopat](https://github.com/rullopat)! - A schedule you add with `bazilion schedule add` or from an Agent's **Schedules** runs in the conversation that was active when you added it, as the guide says and as one an Agent sets for itself already did. Before, it ran in whichever conversation was active when it fired. Schedules added before this keep running in the active one.

## 0.98.2

### Patch Changes

- [#261](https://github.com/rullopat/bazilion/pull/261) [`71563c5`](https://github.com/rullopat/bazilion/commit/71563c5e68e390d50d2ca4534c390b79277417ce) Thanks [@rullopat](https://github.com/rullopat)! - Dependencies to their newest patch and minor releases. ws 8.23.4 fixes two ways a remote peer
  could stall a WebSocket server (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525), which the daemon uses
  for the Chrome extension and an Agent's browser. Hono 5.0.5 cancels a streaming answer to a HEAD
  request, which before ran on as for a GET; DOMPurify 3.5.2 hardens the sanitizer the web UI cleans
  Markdown with. Also @hono/node-server 2.1.13, marked 18.4.2, typebox 1.4.10, unpdf 3.1.0,
  Playwright 1.66.1 (whose own Chromium is 161; a Chromium already downloaded is used as before),
  radix-ui 1.9.1, lucide-react 1.94.0 and tw-animate-css 1.5.0.

- [#261](https://github.com/rullopat/bazilion/pull/261) [`71563c5`](https://github.com/rullopat/bazilion/commit/71563c5e68e390d50d2ca4534c390b79277417ce) Thanks [@rullopat](https://github.com/rullopat)! - Pi 1.11.0, with new models: Claude Opus 5.6 and Claude Sonnet 5.6 (on Anthropic, and through
  OpenRouter, Vercel AI Gateway and OpenCode), cached for an hour as the other Claude models are,
  and Gemini Helium (on Google, GitHub Copilot, Radius and the gateways). For Agents: a tool only
  code mode reaches, called directly, says to call it from a script; `read` names the file of each
  picture it reads; the file tools keep a leading `@` in a path, and in a turn on the host find a
  file whose name spells its spaces another way (a macOS screenshot's, say); Opus 5.6 and Sonnet 5.6
  take a tool whose schema they cannot enforce instead of refusing the request.

## 0.98.1

### Patch Changes

- [#259](https://github.com/rullopat/bazilion/pull/259) [`4d92001`](https://github.com/rullopat/bazilion/commit/4d92001280a8a26071de77b1cbb2082b8e5b3c0a) Thanks [@rullopat](https://github.com/rullopat)! - A picture an Agent made is shown once. `image_generate` told the Agent only that the picture was
  saved, not that it was already in the conversation, as video, music and speech do; an Agent then
  showed it again with `deliver_file`, and the user saw the same picture twice.

## 0.98.0

### Minor Changes

- [#257](https://github.com/rullopat/bazilion/pull/257) [`e352a28`](https://github.com/rullopat/bazilion/commit/e352a2886fece95b8621c1cb8237ced3806211e9) Thanks [@rullopat](https://github.com/rullopat)! - **A local server's list of models can be read again.** LM Studio, Ollama, llama.cpp and multi-gufo list the models they have now: **Refresh** in a local server's settings, beside **Choose models**, and on its part of **Chat models**, asks it again and keeps the ticks. Its settings then say what it lists that is not in Chat. A model in Chat that the server no longer lists stays there until you take it out, marked "No longer listed by the server", and `bazilion provider models <id>` marks it too.

- [#257](https://github.com/rullopat/bazilion/pull/257) [`e352a28`](https://github.com/rullopat/bazilion/commit/e352a2886fece95b8621c1cb8237ced3806211e9) Thanks [@rullopat](https://github.com/rullopat)! - **multi-gufo, a local server for chat and media.** [multi-gufo](https://github.com/rullopat/multi-gufo) runs Gufo's models behind llama-swap at one address, and is now a provider of its own under **Add a provider** and **On this computer** (`127.0.0.1:9931` by default, a key only if llama-swap asks for one). Bazilion sorts its models by what its listing says each makes: Chat offers its chat models, the one named `chat` first, and **Images**, **Video**, **Music and sound**, **Speech** and **Transcription** each offer the models it lists for them, as `multi-gufo:<model>` (`bazilion config set BAZILION_IMAGE_MODEL multi-gufo:image`). Memory search by meaning can use its embedding model. A tool says when the model it calls is still loading, which takes from seconds to a few minutes, and no request has a time limit of its own. Its settings and `bazilion provider models multi-gufo` say which setting takes each of its other models.

## 0.97.6

### Patch Changes

- [#254](https://github.com/rullopat/bazilion/pull/254) [`83a3d67`](https://github.com/rullopat/bazilion/commit/83a3d678442f90cfd4566c9eb6d05559298f61b5) Thanks [@rullopat](https://github.com/rullopat)! - **A Telegram outage no longer fills the log.** While Telegram cannot be reached, the bot asks again every few seconds, and wrote a line at every try: `Network request for 'getUpdates' failed!`, which never said why. The log now says why once, again only when the reason changes (such as `getaddrinfo ENOTFOUND api.telegram.org`, a refused or reset connection, or `Telegram answered 502: Bad Gateway`), and how long it lasted when updates come again. The bot token never shows in it.

## 0.97.5

### Patch Changes

- [#252](https://github.com/rullopat/bazilion/pull/252) [`e58e954`](https://github.com/rullopat/bazilion/commit/e58e954f7d9601ec6d3fd4944f473bdc0cdb5c86) Thanks [@rullopat](https://github.com/rullopat)! - **Approvals from any terminal.** `bazilion approval list` shows the commands and MCP tool calls waiting for your approval, of every Agent or of one (`--agent`), with what each would do and its risks; `bazilion approval allow <id>` and `bazilion approval deny <id>` answer one, named by its id or the beginning of it. `allow --always` keeps a rule for the beginning the approval suggests (or, for an MCP tool, stops it asking first, for every Agent), and `--prefix <words>` keeps one for other words, as **Always** does on the card and on Telegram. A follow-up queued from the CLI, which waits for an approval, can now be answered without the web UI or Telegram. `GET /api/shell-approvals` without `agentId` lists those of every Agent.

## 0.97.4

### Patch Changes

- [#249](https://github.com/rullopat/bazilion/pull/249) [`cd2c13f`](https://github.com/rullopat/bazilion/commit/cd2c13fb8c3a1820a43646481d06fce90b286f00) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: on a busy computer, the Changes view could say "This repository layout is not supported (git_timeout)". Reading a repository had five seconds in all, and two and a half to copy its Git metadata, and ran out while the computer was busy, an Agent's work for instance. It now takes as long as the computer takes. A read the page no longer waits for, because it moved on or was closed, is stopped, Git commands included.

## 0.97.3

### Patch Changes

- [#247](https://github.com/rullopat/bazilion/pull/247) [`ebf2750`](https://github.com/rullopat/bazilion/commit/ebf2750e4e8bf0185c35cb8f3ac9ac4a4a240a73) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: a model on a local server no longer needs its context window set by hand. Bazilion reads the window llama.cpp gives each request (its properties, also on a server of several models), where it looked for one llama.cpp's model listing does not state. LM Studio and Ollama say it once the model is loaded, so a turn on a model they have not loaded yet has the server load it first, as the turn's own request would, and reads the window then. The Models page loads nothing: such a model's row says its window comes from the server once a turn loads the model.

- [#247](https://github.com/rullopat/bazilion/pull/247) [`ebf2750`](https://github.com/rullopat/bazilion/commit/ebf2750e4e8bf0185c35cb8f3ac9ac4a4a240a73) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: a follow-up queued on the web or in the CLI refused every command or MCP tool that needed approval. It now waits for you, as in a chat. Its card shows in the open conversation, without a reload, and it is also in Attention, on your devices, and in the Agent's Telegram topic after half a minute. The open conversation now also shows the approvals of a turn started on Telegram, and drops a card once it is answered elsewhere or runs out.

## 0.97.2

### Patch Changes

- [#245](https://github.com/rullopat/bazilion/pull/245) [`f28999a`](https://github.com/rullopat/bazilion/commit/f28999a8131533efaeaa02ba8fa2071c257c8277) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: an Agent answering a Telegram message could not get a command or an MCP tool approved. The approval was refused at once and never reached the topic. It now goes to the topic at once, with Allow once, Deny and Always.

  Added: **Always allow this tool** for an MCP tool that asks first, in the chat, with `a` in a terminal chat and on Telegram. The tool asks no more, for every Agent, as if you unticked it under Setup → Tools.

  Fixed: when you only said that a task comes back ("every Monday I need…"), Agents sometimes added a schedule on their own. They now offer one and set it once you say yes.

## 0.97.1

### Patch Changes

- [#242](https://github.com/rullopat/bazilion/pull/242) [`0d21d40`](https://github.com/rullopat/bazilion/commit/0d21d40c50e80c6acc4be191ddf211f9e3b90dd5) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: Agents almost never wrote a skill unless asked, because their instructions said to write one only after trying more than one way. They now write one on their own before they reply, when they finish a task that can come back (a monthly invoice, a weekly report, the notes of a regular meeting) and had to work something out for it, or when you ask for the same kind of task again; and they rewrite it when you correct how they did it.

## 0.97.0

### Minor Changes

- [#240](https://github.com/rullopat/bazilion/pull/240) [`d5dec64`](https://github.com/rullopat/bazilion/commit/d5dec64be596a5495c73b5d04a119cea93f6303e) Thanks [@rullopat](https://github.com/rullopat)! - Claude and Kimi K3 keep your conversations cached for an hour (BAZ-145). Every reply sends the model the whole conversation, and what the provider still has of it costs a fraction. Claude, used with an API key, forgets it after five minutes, so an answer you took ten minutes to write paid for the whole conversation again. Bazilion now asks for an hour in the turns you start, with Claude through Anthropic, Amazon Bedrock, OpenRouter, the Vercel and Cloudflare gateways or Radius, and with Kimi K3 through Moonshot AI. Writing for an hour costs more than for five minutes, which for Claude the first answer after such a pause pays back; a schedule that runs every few hours would only pay more, so it stays at five minutes. Moonshot AI, Kimi Coding, Together AI, Cerebras and the Vercel gateway are also told which conversation a request belongs to, which helps them find it. The other providers, and a ChatGPT sign-in, decide for themselves how long they keep a conversation.

- [#240](https://github.com/rullopat/bazilion/pull/240) [`d5dec64`](https://github.com/rullopat/bazilion/commit/d5dec64be596a5495c73b5d04a119cea93f6303e) Thanks [@rullopat](https://github.com/rullopat)! - What Agents are told no longer holds the name of your account on this computer. The folders in an Agent's instructions were whole paths, such as `/home/you/.bazilion/teams/shop`, and went to the provider with every request; now they start with `~`. The file tools, files named in a reply, Changes and the check for dangerous commands, with the rules you saved for it, all read such a path as the whole one, and Agents are told where nothing does. What a command prints, and where a file was saved (one you send, a download, a long web page), can still be a whole path. With Claude and GPT models, a conversation begun before the update keeps its old start, followed by the new one, until it is compacted or you start a new one.

### Patch Changes

- [#240](https://github.com/rullopat/bazilion/pull/240) [`d5dec64`](https://github.com/rullopat/bazilion/commit/d5dec64be596a5495c73b5d04a119cea93f6303e) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: the context report (`/context` in the chat, `bazilion agent chat-context`) left out part of what a message sends, and counted some of it twice. It now counts each part once, with every tool of a chat turn and its description, and the project's `AGENTS.md` files.

- [#240](https://github.com/rullopat/bazilion/pull/240) [`d5dec64`](https://github.com/rullopat/bazilion/commit/d5dec64be596a5495c73b5d04a119cea93f6303e) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: holding the timeline's handle at the end of a conversation while a reply is written could leave you a little above the end, no longer following it, when new text came in just before your hand moved.

- [#240](https://github.com/rullopat/bazilion/pull/240) [`d5dec64`](https://github.com/rullopat/bazilion/commit/d5dec64be596a5495c73b5d04a119cea93f6303e) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: with the Vercel AI Gateway's optional address set as Setup shows it, every request failed, because its `/v1` was added twice. And a file in a folder whose name starts with a dot, named in a reply, is now shown as a file there, as any other.

## 0.96.0

### Minor Changes

- [#238](https://github.com/rullopat/bazilion/pull/238) [`a0e8b8a`](https://github.com/rullopat/bazilion/commit/a0e8b8a2959a499c85c235c229d82ce0e59934f6) Thanks [@rullopat](https://github.com/rullopat)! - A new conversation's requests to its model are about a fifth shorter, and speak of your Agent from their first word (BAZ-144). Until now each request opened with the prompt of Pi, the engine Agents run on: "You are a coding assistant", its rules, and where its documentation is. Now it opens with what an Agent in Bazilion is, then its SOUL.md. The browser's tools wait until a conversation uses the browser: it starts with the ones that open and read a page, and the first use of either brings the other seventeen for the rest of that conversation, so an Agent that never browses no longer carries them all. Once an Agent's first conversation is over, nothing speaks of BOOTSTRAP.md any more, and the parts of IDENTITY.md nobody filled in are left out instead of being sent as placeholders. Nothing changes in what Agents can do. With Claude and GPT models, a conversation begun before the update keeps its old start, followed by the new one, so its requests are longer until it is compacted: send it a message and then compact it, or start a new conversation, for the short one.

### Patch Changes

- [#238](https://github.com/rullopat/bazilion/pull/238) [`a0e8b8a`](https://github.com/rullopat/bazilion/commit/a0e8b8a2959a499c85c235c229d82ce0e59934f6) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: with commands on the computer (not in Docker), a file named `.pi/SYSTEM.md` in a project a Team is linked to became the first words of its Agents' instructions. A repository's `.pi/` folder now changes nothing an Agent is told, as the guides say. A project's `AGENTS.md` is read as before.

## 0.95.0

### Minor Changes

- [#236](https://github.com/rullopat/bazilion/pull/236) [`4fa72ce`](https://github.com/rullopat/bazilion/commit/4fa72ce8ba29f15126e1ae76d14729fe6a8172b6) Thanks [@rullopat](https://github.com/rullopat)! - New: Bazilion on Windows, in beta. In PowerShell, `powershell -c "irm https://bazilion.com/install.ps1 | iex"` installs it with its own Node.js and puts Bazilion in the Start menu, which starts it in a window of its own and opens it in your browser, signed in. Agents run their commands in Git for Windows' bash. The beta runs while its window is open (no background service), updates by running the installer again, runs commands on the computer (Docker is not offered there) and does not review changes yet; it is checked on GitHub's Windows runners and is outside the compatibility promise while in beta.

## 0.94.1

### Patch Changes

- [#233](https://github.com/rullopat/bazilion/pull/233) [`1c7552c`](https://github.com/rullopat/bazilion/commit/1c7552c304e079c265ac9cef5da11c71e5cbcd26) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: a memory search hit's excerpt could show the note's front matter as it is written (`--- status: open ---`) when what was found was near the top of the note, or found by its meaning alone. The excerpt is now the note's text under its front matter, and its line is that text's, so `memory_read` reads on from it; a note that holds nothing but front matter shows its fields alone. `bazilion memory status` also says the models' sizes as Setup does, in thousands (334 MB, no longer 318.1 MiB).

## 0.94.0

### Minor Changes

- [#231](https://github.com/rullopat/bazilion/pull/231) [`fe1cc46`](https://github.com/rullopat/bazilion/commit/fe1cc46e5f8ba1f483b2f7e6e04dbdd137b4b6ff) Thanks [@rullopat](https://github.com/rullopat)! - Team memory is searched by meaning (BAZ-142): a note that says it in other words is found too
  ("the train leaves on Friday" for "when do we travel"). Setup → Tools → **Memory search** chooses
  how: by their words, by meaning, or by meaning, reranked, which also widens the question and puts
  what is found in order. A home searches by meaning: its model (330 MB) downloads by itself into
  `models/` in the home and runs on this computer; until it is there, notes are found by their
  words, and the card shows how far the download is. The card says whether this computer has a
  graphics processor the models can use, and offers reranking (1.9 GB more) where it does. Models
  a search no longer uses stay until you remove them (`bazilion memory remove-models`). A
  provider's embedding model can be named instead (OpenAI, Mistral, Ollama, LM Studio or
  llama.cpp).

  A search hit now says its line, where `memory_read` reads on (`from_line`, `lines`). A folder can
  say what it holds, and every hit in it says so: `memory_folder` for Agents, **Folders** in the
  Team's memory, `bazilion memory folder`. A search can keep to notes whose front matter matches:
  `where` for Agents, `bazilion memory search --where status=open`. `bazilion memory status` shows
  the downloads. One search index serves every Team (`memory/.index.sqlite`), held by the daemon,
  and backups leave it and the models out.

## 0.93.0

### Minor Changes

- [#229](https://github.com/rullopat/bazilion/pull/229) [`3136dc8`](https://github.com/rullopat/bazilion/commit/3136dc833091b1f4cc310eea331764c7fc6e49ef) Thanks [@rullopat](https://github.com/rullopat)! - An Agent's SOUL.md and IDENTITY.md can be read and edited from its side panel: **Soul and
  identity** opens them one at a time, as an Agent template's files are. From the CLI:
  `bazilion agent file show|set|edit <agent> [SOUL.md|IDENTITY.md]`. The Agent keeps these files
  up to date itself, so a save is refused when it changed the file since you opened it, and you can
  load its version; nothing it wrote is lost. Until now an Agent's own files could be changed only by
  asking it.

### Patch Changes

- [#229](https://github.com/rullopat/bazilion/pull/229) [`3136dc8`](https://github.com/rullopat/bazilion/commit/3136dc833091b1f4cc310eea331764c7fc6e49ef) Thanks [@rullopat](https://github.com/rullopat)! - An Agent added by another Agent now has an identity: `agent_create` asks for its emoji, creature
  and vibe, and Bazilion writes them into its IDENTITY.md with its name. Until now such Agents had
  none, since they skip the first conversation that asks it: no emoji, nothing under their name. An
  Agent spawned from a template no longer takes the name in the template's IDENTITY.md. A template
  saved from an Agent kept that Agent's name, so every Agent spawned from it called itself the same
  ("Quill"), and teammates could no longer write to it by that name. Each now has its own name
  there; the creature, vibe, emoji and avatar still come from the template.

- [#229](https://github.com/rullopat/bazilion/pull/229) [`3136dc8`](https://github.com/rullopat/bazilion/commit/3136dc833091b1f4cc310eea331764c7fc6e49ef) Thanks [@rullopat](https://github.com/rullopat)! - An action that was the only item of a ⋯ menu is now a button you see at once: **Unbind…** beside
  **Open in Telegram** on an Agent's Telegram sheet, **Remove** on each command rule (Setup → Tools)
  and on each chat model (Setup → Models), **Delete…** on a Team's memory note, and **Delete
  template…** on an Agent template's and a Team template's page. An Agent template that Agents were
  spawned from, or that a Team template uses, shows the button greyed out with the reason under it.
  Under Manage → Agents, an archived Agent with no other Team to move to has **Delete…** beside
  **Restore**.

- [#229](https://github.com/rullopat/bazilion/pull/229) [`3136dc8`](https://github.com/rullopat/bazilion/commit/3136dc833091b1f4cc310eea331764c7fc6e49ef) Thanks [@rullopat](https://github.com/rullopat)! - Searching Team memory finds notes for a question, not only for keywords. A search used to find only
  the notes that held every one of its words, so an Agent that asked "what did we decide about the
  launch date" was told there were no matches, and took it that nothing had been written down. Notes
  that hold every word still come first; then come those that hold some of them, the rarer words
  counting more. `memory_search` also says how it searches: it described itself as a substring
  search, which it never was. The same search is under a Team's shared memory in the web UI and in
  `bazilion memory search`.

- [#229](https://github.com/rullopat/bazilion/pull/229) [`3136dc8`](https://github.com/rullopat/bazilion/commit/3136dc833091b1f4cc310eea331764c7fc6e49ef) Thanks [@rullopat](https://github.com/rullopat)! - **Add an Agent** no longer asks **What is it for?**, and `bazilion agent spawn` no longer takes
  `--role`. Writing a role there also skipped the Agent's first conversation, the one that asks its
  name and look and about you. Tell a new Agent what it is for in a conversation instead, and ask it
  to keep that in its SOUL.md, or write it there yourself under **Soul and identity** in its side
  panel. An Agent that adds another still gives it its role.

## 0.92.0

### Minor Changes

- [#227](https://github.com/rullopat/bazilion/pull/227) [`9dc64e3`](https://github.com/rullopat/bazilion/commit/9dc64e3482e484eeaffc2abc8c1b3469f7048405) Thanks [@rullopat](https://github.com/rullopat)! - An emoji or picture an Agent gives itself shows in the list and above its conversation at once.
  An Agent keeps them in its own IDENTITY.md, which it writes itself, and the page only heard of
  changes made through Bazilion's API: the new emoji showed once another Agent was opened. The
  page now hears of the file too, within a second of the Agent writing it.

- [#227](https://github.com/rullopat/bazilion/pull/227) [`9dc64e3`](https://github.com/rullopat/bazilion/commit/9dc64e3482e484eeaffc2abc8c1b3469f7048405) Thanks [@rullopat](https://github.com/rullopat)! - A Team's memory is kept in Bazilion's home (`~/.bazilion/memory/<team>/`), no longer in a
  `memory/` folder in the Team's folder. For a Team linked to a project, that folder was inside the
  project: its Git repository took the notes and their search index along, and backups, which keep
  a linked Team as the link, held neither. Now every backup holds every Team's notes, a deleted
  Team takes its memory with it, and Changes shows a project's own `memory/` folder like any other.

  The first time 0.92.0 starts, it moves each Team's `memory/` folder into the home; Teams linked to
  one project each get its notes. A folder that holds other files too stays where it is: its notes
  are copied and the search index is removed. If your project's repository tracked `memory/`,
  commit its removal. A Team whose project is not there then is moved at a later start, once it is.
  From then on a `memory/` folder in a project is the project's own, and Bazilion leaves it alone.
  In the Docker sandbox, commands read the notes at `/memory` instead of `/workspace/memory`.

  Bazilion also builds a Team's memory search index when it starts, for a Team that has none (after
  the move, or a backup restored, which leaves the index out), before any turn runs: Agents that
  first searched or wrote at the same moment could fail with "database is locked".

### Patch Changes

- [#227](https://github.com/rullopat/bazilion/pull/227) [`9dc64e3`](https://github.com/rullopat/bazilion/commit/9dc64e3482e484eeaffc2abc8c1b3469f7048405) Thanks [@rullopat](https://github.com/rullopat)! - Agents' tabs no longer pile up in your Chrome. Whenever Bazilion stopped or updated, or the
  extension lost it (after the computer slept, say), the extension let go of every Agent's tab and
  left it open, and nothing closed it later: each time added more. Bazilion now closes them when
  it stops, and the extension closes the ones it held when it loses Bazilion, as an Agent's tabs
  already closed when it stopped working in them for a while. **Cancel** on Chrome's debugging bar
  still leaves the tabs open, as yours.

  The daemon's part works at once. The extension's part takes effect at Chrome's next start, or
  after reloading Bazilion's extension at `chrome://extensions`. Tabs left open before this release
  stay open until you close them: closing a Bazilion tab group closes all of its tabs.

- [#227](https://github.com/rullopat/bazilion/pull/227) [`9dc64e3`](https://github.com/rullopat/bazilion/commit/9dc64e3482e484eeaffc2abc8c1b3469f7048405) Thanks [@rullopat](https://github.com/rullopat)! - Changes no longer says "Not shown: 3 excluded" under three files it lists. It says which listed
  files show no content and why ("1 file has a name that looks like a credential: its content is
  not shown"), and counts the new files with such names that it leaves out.
  `bazilion team review show` prints the same notes.

- [#227](https://github.com/rullopat/bazilion/pull/227) [`9dc64e3`](https://github.com/rullopat/bazilion/commit/9dc64e3482e484eeaffc2abc8c1b3469f7048405) Thanks [@rullopat](https://github.com/rullopat)! - A conversation can no longer slide up out of its frame, out of reach until the page is reloaded.
  The hidden "Agent" label of each reply hung below the frame and let the frame scroll, so whatever
  brought one of them into view (a screen reader moving to a reply) could move it. The **Show them**
  button of an earlier part no longer moves under the pointer either: it is as wide as **Hide
  them**, so the line around it wraps the same whatever it says.

- [#227](https://github.com/rullopat/bazilion/pull/227) [`9dc64e3`](https://github.com/rullopat/bazilion/commit/9dc64e3482e484eeaffc2abc8c1b3469f7048405) Thanks [@rullopat](https://github.com/rullopat)! - Bazilion's other dependencies are updated too. Among them, skills imported from a zip are read
  with adm-zip 0.6.1, which fixes CVE-2026-39244: an archive that declared a huge size could make
  Bazilion run out of memory.

- [#227](https://github.com/rullopat/bazilion/pull/227) [`9dc64e3`](https://github.com/rullopat/bazilion/commit/9dc64e3482e484eeaffc2abc8c1b3469f7048405) Thanks [@rullopat](https://github.com/rullopat)! - Bazilion runs on Pi 1.10.0 and qmd 2.9.0. GPT-6.3 Astra can be chosen with ChatGPT and with
  OpenAI; it always thinks, so its reasoning level Off is taken as the lowest it allows. Memory
  search now finds a note whose name holds spaces or `#` (before, such a note was listed but never
  found), and finds a number such as `2026.4.10`. Agents of one Team that write to memory at the
  same moment no longer fail with "constraint failed". Pi now names the model in what it tells the
  model, which some models need to reason on every turn. Qwen Token Plan models with a thinking
  switch (Qwen 3.8, DeepSeek V4, Kimi K3.1) no longer think when their reasoning level is Off.

- [#227](https://github.com/rullopat/bazilion/pull/227) [`9dc64e3`](https://github.com/rullopat/bazilion/commit/9dc64e3482e484eeaffc2abc8c1b3469f7048405) Thanks [@rullopat](https://github.com/rullopat)! - Connecting a provider ticks the model Pi itself uses by default for it, and on a first run that
  model becomes the Default template's. Every hosted provider now suggests one: GPT-6.2 Sol for
  ChatGPT and OpenAI, Claude Opus 5.5 for Anthropic (Claude Fable 5.2 and Haiku 5.5 before), Gemini
  4 Argon for Google, Kimi K2.7 Code for OpenRouter (Claude Sonnet and Haiku before), and one for
  each of the others, which suggested none, so `bazilion provider connect` no longer needs
  `--models` for them. A second, cheaper model is no longer ticked: choose more on the same screen
  or with `--models`. Providers and models already connected keep the models they have.

## 0.91.0

### Minor Changes

- [#225](https://github.com/rullopat/bazilion/pull/225) [`70b3a71`](https://github.com/rullopat/bazilion/commit/70b3a7103507832f233678311a321dc4ed994ce3) Thanks [@rullopat](https://github.com/rullopat)! - Bazilion runs on Pi 1.9.0. Code Mode's description, which the model reads at every turn, is
  about a third as long. The tools a script can call are listed in the system prompt instead, and
  a script looks up a tool's signature with `api()` before it first calls it. A script that writes
  a tool's name in another case or spelling calls that tool, rather than failing. When an MCP
  server started by a command ends on its own, the helper processes it started end with it.

### Patch Changes

- [#225](https://github.com/rullopat/bazilion/pull/225) [`70b3a71`](https://github.com/rullopat/bazilion/commit/70b3a7103507832f233678311a321dc4ed994ce3) Thanks [@rullopat](https://github.com/rullopat)! - A press on the timeline between its marks now takes the conversation there smoothly, as a press
  on a mark does, instead of jumping. As with a mark, from the end of a conversation it goes at
  once, since the end is followed there. A drag that starts with such a press counts from where
  the press sends the conversation.

- [#225](https://github.com/rullopat/bazilion/pull/225) [`70b3a71`](https://github.com/rullopat/bazilion/commit/70b3a7103507832f233678311a321dc4ed994ce3) Thanks [@rullopat](https://github.com/rullopat)! - A long group of steps no longer closes and opens again while an Agent works through it. Between
  two steps none runs, while the Agent decides the next one, and a group of more than six steps
  folded then, to open again at the next step. Now it stays open as long as the Agent is at it, and
  folds to its line once the Agent writes or the turn ends. Shorter groups and groups with a failed
  step stay open, as before.

- [#225](https://github.com/rullopat/bazilion/pull/225) [`70b3a71`](https://github.com/rullopat/bazilion/commit/70b3a7103507832f233678311a321dc4ed994ce3) Thanks [@rullopat](https://github.com/rullopat)! - A Team opens from its name in the list, as an Agent opens from its own, and the side panel's icon
  means one thing wherever it is. Before, a Team's name only folded its Agents away, and the way
  into the Team was the panel's icon at the end of its line, the same icon that above a
  conversation shows or hides the side panel. Now:

  - the Team's name opens its page, the arrow beside it folds its Agents away and back, and the
    Team's menu has **Team settings**, which opens its tab in the side panel;
  - the panel's button is at the top right of a Team's page too, where it is above a conversation,
    and it only shows or hides the panel, which stays as you left it when you open a Team;
  - a Team without Agents says what a Team is for and offers one thing, **Add an Agent**: its
    Connections and Files wait until it has Agents, and the side panel shows no Agent tab while no
    Agent is open.

- [#225](https://github.com/rullopat/bazilion/pull/225) [`70b3a71`](https://github.com/rullopat/bazilion/commit/70b3a7103507832f233678311a321dc4ed994ce3) Thanks [@rullopat](https://github.com/rullopat)! - On a Team's page, the ways to Connections, Changes and Files no longer overlap. A Team whose
  folder is no Git repository has no Changes, and its two ways each took a third of the row, so
  that beside the side panel "Connections" ran over the Files card. They now fill the row, as many
  to a row as fit, and one above the other in a narrow column; a name too long for its card is cut
  short within it.

## 0.90.0

### Minor Changes

- [#223](https://github.com/rullopat/bazilion/pull/223) [`0fb7fa6`](https://github.com/rullopat/bazilion/commit/0fb7fa691f3495298e0779a7413c5108fc35e852) Thanks [@rullopat](https://github.com/rullopat)! - The first release candidate for 1.0. From here to 1.0.0 only fixes come, each as the next
  candidate, and 1.0.0 is the code of the last one.

  An update installs exactly the packages its release was checked with. The package now carries
  `npm-shrinkwrap.json`, and npm installs from it for **Update now**, the installer and
  `npm install -g` alike. Before, every install chose its own versions of some 400 dependencies at
  that moment, so a slip by any publisher could break it: on 2026-12-09 an update from 0.89.0
  failed with `ETARGET`, because an AWS package asked for a version of another that was published
  four minutes after it. That update put 0.89.0 back, as it should, and a retry worked.

  While a Markdown editor's code was still on its way, its Formatting toolbar named a text that was not there yet, which assistive technology could not follow and the accessibility check refused (seen on the Team save page on a slow Mac). The toolbar now names the text once the editor has made it.

## 0.89.1

### Patch Changes

- [#221](https://github.com/rullopat/bazilion/pull/221) [`c75fddc`](https://github.com/rullopat/bazilion/commit/c75fddc15259b9b1b6832c7e460ed223e4a00445) Thanks [@rullopat](https://github.com/rullopat)! - Saving a Team as a template makes nothing until you say so. **Save as a template…** in a Team's settings now opens a page: each Agent keeps the Agent template it was spawned from, unless you choose a new one made from it, which the page shows to choose and change as an Agent's own save page does. Nothing is saved before **Save the Team template**, and then the Team template and the new Agent templates are made together, or none of them. `bazilion team-template save` makes a new Agent template only for the Agents named with `--new <agent>[=<id>],…` (`--keep` is gone). On both save pages every schedule shows its message, ticked or not, and who set it: you, or the Agent itself.

## 0.89.0

### Minor Changes

- [#218](https://github.com/rullopat/bazilion/pull/218) [`94a90ca`](https://github.com/rullopat/bazilion/commit/94a90cad22065e3242a7d907e3fa7c131587ddbb) Thanks [@rullopat](https://github.com/rullopat)! - Added: **an Agent or a Team saved as a template, as it has become**. **Save as a template** in an Agent's panel opens a page with what it takes, to choose and change first: name and ID, model, fallback and reasoning, the skills attached to it, its SOUL.md and IDENTITY.md in the editor, and its repeating schedules with their messages; BOOTSTRAP.md only when asked for. A skill it wrote or a schedule it set for itself starts unticked, and its role is kept without who added it to which Team and when. Its conversations, memory, uploads, secrets, browser logins and Telegram are never copied, and the Agent stays as it is. `bazilion agent-template save <agent> <template>` does the same. A Team saved as a template now makes an Agent template of each of its Agents, as they are, except those you keep on the template they came from (`bazilion team-template save … --keep`).

  Added: Agent templates hold a fallback model, a reasoning level and schedules, which every Agent spawned from them starts with: the Settings card and a Schedules card on the template's page, `--fallback-model` and `--reasoning` on `agent-template create` and `edit`, and `bazilion agent-template schedule add|edit|list|rm|enable|disable|notify`. A template's schedules repeat: a one-time one is tied to its date.

  Fixed: Bazilion told to stop while npm installed an update could wait for a process npm was starting at that moment, which missed the stop: with npm's `foreground-scripts` on, an install script runs with npm's output and kept it open. Once npm has ended after a stop, what is left of it is ended too.

## 0.88.1

### Patch Changes

- [#216](https://github.com/rullopat/bazilion/pull/216) [`8174444`](https://github.com/rullopat/bazilion/commit/81744442ac6b1738101d546659d3e2d82621a748) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: typing in the chat box could move the conversation above it up and down at every key once the box held more than one line, and with three lines or more leave it above its end. The box was measured folded to one line, which made the conversation taller for a moment; the form around it now keeps its height meanwhile.

## 0.88.0

### Minor Changes

- [#214](https://github.com/rullopat/bazilion/pull/214) [`d16c59a`](https://github.com/rullopat/bazilion/commit/d16c59a9d1d7c4362521e194e4fed0e823a92af7) Thanks [@rullopat](https://github.com/rullopat)! - Added: **a viewer that fills the screen and goes from one file to the next**. A file opens over the page as large as the window, with **Full screen** where the browser has one, its kind and size, **Download** and **Close**. **Previous** and **Next**, or ← and →, go through the files around it with where it is among them: in a conversation, the files it shows (delivered, sent, and named by a reply); in Files, the gallery as it is filtered, whose **View** opens it. Pictures, PDFs and texts zoom. A delivered picture in the chat opens the viewer, and its name leads to Files. The address names the file, so a link opens it and Back closes it.

  Fixed: a Markdown file's switch said **Source** whether it showed its preview or its source; it is **Preview | Source** now, the one shown marked.

## 0.87.0

### Minor Changes

- [#212](https://github.com/rullopat/bazilion/pull/212) [`319ec4d`](https://github.com/rullopat/bazilion/commit/319ec4d282a5db1f2b951166affe5a45fc3de443) Thanks [@rullopat](https://github.com/rullopat)! - Added: **a Markdown editor wherever Markdown is written**: About you, a Team's notes, its memory notes, a skill's `SKILL.md` and an Agent template's files. It edits the Markdown itself, so what is saved is what you typed, with headings, emphasis, links and code marked as you type. A toolbar for headings, bold, italic, bulleted, numbered and check lists, links, quotes and code; ⌘B, ⌘I, ⌘K for a link and ⌘F to find and replace; Enter goes on with a list and Tab puts an item under the one above; an address pasted over words links them. **Write**, **Split** and **Preview** (drawn as chat messages are), an outline of the headings to jump to, and an editor that grows with its text. **Escape then Tab** leaves it; in a dialog the first Escape is the editor's. Its code is fetched only by a page that shows one.

### Patch Changes

- [#212](https://github.com/rullopat/bazilion/pull/212) [`b35e464`](https://github.com/rullopat/bazilion/commit/b35e4645dd8b8f51cf4e63e6ffa36b3ef1159d8a) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: a page letting go of the live feed could put an error in the browser's console, a message to the other tabs sent after it had closed its channel to them.

## 0.86.0

### Minor Changes

- [#209](https://github.com/rullopat/bazilion/pull/209) [`d947bef`](https://github.com/rullopat/bazilion/commit/d947bef8009d7b63d3071adcd5558f9e4ddc7cc4) Thanks [@rullopat](https://github.com/rullopat)! - Added: **files shown as what they are, in Files and in the chat.** One viewer for every file, with **Download**: pictures, SVG included, as pictures (an SVG's scripts do not run); video and sound in a player, or a word that this browser cannot play the format; PDF pages drawn in the page, a tile showing the first and the viewer paging and zooming; Markdown rendered, with **Source** for its text, and a picture it names by a path shown by its words, not fetched; HTML in the sealed frame; text, code, JSON and CSV as text, read a part at a time (**Show more**); anything else its kind and size. Tiles in Files and in the chat show the same faces, each read only when it comes into sight.

  Added: **the files you send are tiles in your message**, with the same faces, that open in the viewer and download again. **A path an Agent names in its reply** (`out/q3.csv`, a Markdown link, `/workspace/notes.md`) is a link that opens that file in the viewer when it is a file of the Agent's workspace or uploads; a link that leads out of them is not followed.

  Changed: **saved results have no size limit.** They are files in the home (`results/`) instead of rows of the database, and `deliver_file` copies a file of any size a piece at a time; the limits of 25 MiB a file and 1 GiB in all are gone. Schema 16 moves every saved result out of the database when Bazilion starts; the upgrade keeps everything. Backups hold the files, and `bazilion uninstall` removes them. **Download all** (`bazilion result download --team …`) takes as much as a zip holds, 4 GiB, instead of 512 MiB, and the CLI writes a download as it arrives. The API shows a file at `/api/results/:id/file`, whole or in parts, in place of `/preview`, `/media` and `/canvas`, and an Agent's own files at `/api/agents/:id/files`.

## 0.85.0

### Minor Changes

- [#205](https://github.com/rullopat/bazilion/pull/205) [`bbf5a01`](https://github.com/rullopat/bazilion/commit/bbf5a0163e974f6a0f379480b169f81ebbcfdec5) Thanks [@rullopat](https://github.com/rullopat)! - Added: **a fallback model.** When a provider refuses a reply for good (a usage limit, an outage, an expired sign-in), the fallback model answers that turn instead, once, and the next turn starts on the Agent's own model again. Choose one for every Agent under **Fallback** on Setup → Models (`bazilion config set BAZILION_FALLBACK_MODEL <provider:model>`), or per Agent under **Model** in its Agent tab (`bazilion agent edit <agent> --fallback-model <provider:model|off|"">`). The conversation says who did not reply and who answered instead, and marks each reply the fallback wrote; when the fallback fails too, the failure names both. The terminal prints `[fallback: …]`, Telegram one line. Schema 15 adds the Agent's choice (`agents.fallback_model`); the upgrade keeps everything.

  Changed: **Setup → Models starts from what your Agents can do.** One line per ability (Chat, Fallback, Images, Video, Music and sound, Speech, Transcription, Command review) names the model that does it and its account; Chat and Fallback show how your Agents are spread over models. **Accounts** lists each account with what it gives and its chat models inside it, with what each reads, its window and who runs on it. When abilities have no account, the page names the accounts that would turn on the most. **Add a provider** says what each provider gives and narrows the list to the ones that give an ability; `bazilion provider list` and `provider models` say it too.

## 0.84.2

### Patch Changes

- [#202](https://github.com/rullopat/bazilion/pull/202) [`503b908`](https://github.com/rullopat/bazilion/commit/503b9083b7d6fdbc04cdfbbf566986e985391a37) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a reply the model's provider refused says why.** When a provider refused a reply (ChatGPT's weekly usage reached, a key refused, a provider down), the conversation said `This reply failed.` and nothing else once the turn was over, though the provider had said why. It now says which provider and model did not reply and what the provider said, the same way for every provider, with the way to choose another model for the Agent. The terminal, Telegram, your devices' notifications and a schedule's runs say it in one line: `ChatGPT (gpt-6.2-sol) did not reply: …`. A refusal the Agent got past by asking again is no longer shown, printed or sent to Telegram as an error, and `bazilion agent chat` no longer exits with 1 for it.

## 0.84.1

### Patch Changes

- [#200](https://github.com/rullopat/bazilion/pull/200) [`3c08416`](https://github.com/rullopat/bazilion/commit/3c0841657deadabd113fd1ca5502753dbdb311ba) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **an old conversation whose last message was saved without a time no longer comes back whole after your next message.** A page tells the daemon which messages it has by how many they are and when the last was written, and is then sent only what follows. For a message saved without a time it said nothing, and was sent the whole conversation at the end of the turn: every earlier part drawn at once, until the page was reloaded. It now says that it holds a part, and is given the conversation as it opens.

- [#200](https://github.com/rullopat/bazilion/pull/200) [`3c08416`](https://github.com/rullopat/bazilion/commit/3c0841657deadabd113fd1ca5502753dbdb311ba) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a turn stopped while an Agent copies a large file for the browser stops at once, and leaves nothing of the copy.** `browser_upload` hands a page a copy of the file, and a video of several gigabytes takes a while to copy. The copy was made in one go, during which the turn heard nothing: **Stop** ended it by force after three seconds, and the half-made copy stayed in the home until Bazilion next started, which under a background service can be days. The copy is now made a piece at a time, a stop ends it and removes it, and whatever a turn that was ended by force left behind is removed as soon as it is gone.

- [#200](https://github.com/rullopat/bazilion/pull/200) [`3c08416`](https://github.com/rullopat/bazilion/commit/3c0841657deadabd113fd1ca5502753dbdb311ba) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **Edit is offered on your last message again when a summary kept a turn from its middle on.** A conversation opens at what its latest summary kept. When a long turn was summarized while it ran, that is the second half of the turn: the message that asked for it lay in the part before, which the page was not given, and a page loaded afterwards offered no **Edit** for it until you had sent another message. The conversation now opens one part earlier in that case, with your last message and the summary's line among what you see. A turn summarized more than once while it ran opens at what the latest summary kept, as before: it is not read whole each time the conversation is opened.

- [#200](https://github.com/rullopat/bazilion/pull/200) [`3c08416`](https://github.com/rullopat/bazilion/commit/3c0841657deadabd113fd1ca5502753dbdb311ba) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **`bazilion open` on a Linux computer without a browser says so, also when the daemon gave no sign-in link.** With a link, `bazilion open` has told since 0.82.0 whether a browser asked for it. Without one (a home whose `auth.json` cannot be read) it started the command that opens a browser and said "opened" whatever that command answered, and the installer believed it. The plain address now goes the same way as a link: a command that could open no browser is said to have opened none, and one that is the browser itself, running on, is known to have opened once the browser asks. A browser has as long to ask for it as it has for a link, two minutes; after that `bazilion open` says that none opened it, and names the token to sign in with instead of a link it does not have.

- [#200](https://github.com/rullopat/bazilion/pull/200) [`3c08416`](https://github.com/rullopat/bazilion/commit/3c0841657deadabd113fd1ca5502753dbdb311ba) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **`/spawn`, `/spawn_team`, `/talk` and `/close` no longer hold up the bot while they wait for Telegram's pace.** Making or closing a topic waits for its place among what the bot sends to the group, one call a second and twenty a minute, and longer when Telegram asks for a pause. While one of these commands waited, the bot took no other message and no tap on **Approve**: a Team of eight spawned into a busy group kept everything else waiting for tens of seconds. The bot now goes on with the next message, and the command is answered when its turn comes. One that fails then says why in the chat, where it printed a line in the log and answered nothing: `/spawn` and `/spawn_team` whose topics could not be made say that the Agents are there, and how to give them a topic. One cut short because the bot was stopped prints nothing.

- [#200](https://github.com/rullopat/bazilion/pull/200) [`3c08416`](https://github.com/rullopat/bazilion/commit/3c0841657deadabd113fd1ca5502753dbdb311ba) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **what another source added to an open conversation could come in without its mark.** When the page's own messages changed in the instant it was asking for what had arrived (an edit that cut the conversation), it asked again as if nothing had arrived: the new messages showed without "new", and the latest part was read whole.

## 0.84.0

### Minor Changes

- [#198](https://github.com/rullopat/bazilion/pull/198) [`77b635c`](https://github.com/rullopat/bazilion/commit/77b635cec0c7cf25cb1082d9543746f7d8b1b114) Thanks [@rullopat](https://github.com/rullopat)! - Added: **a connection can let an Agent only answer.** Between two Agents a connection was for any message or absent, so an Agent that was asked something could either not answer at all or write whenever it liked. In the Connections view, select the pair or the Agent and tick **… only answers …** (or `bazilion team policy allow <team> <from> <to> --answers-only`): that Agent then writes to the other only in reply to a message the other sent it, once for each message, and never first. It holds in a Team where everyone can message everyone as well as in one set to Connections only, towards other Teams too, and Team templates keep it. Only what the other Agent sends from then on can be answered, so the rule starts clean in a Team with a past. The Agent that asks stays free to write. Both Agents are told, a refused message says why, and the map shows such a connection with an open arrowhead. The connections you have are unchanged: each allows any message, as before.

- [#198](https://github.com/rullopat/bazilion/pull/198) [`77b635c`](https://github.com/rullopat/bazilion/commit/77b635cec0c7cf25cb1082d9543746f7d8b1b114) Thanks [@rullopat](https://github.com/rullopat)! - Added: **Agents upload files in the browser by themselves.** A page that wanted a file (an attachment, a picture, a document to import) needed you: an Agent could press the button, and the file dialog was yours to answer. With `browser_upload` an Agent gives the page one or more files of its workspace or uploads, of any size, videos included: in a file field, in the file dialog a button opens, which is answered for it and never shows, or dropped on an area that takes files only when they are dragged onto it. It works in an Agent's own browser and in your Chrome through Bazilion's extension, which needs no update. In your Chrome a page is sent the files themselves when they come to less than 50 MB, so your tab has them whatever happens to Bazilion; larger files and dropped ones Chrome reads itself, for as long as Bazilion holds the tab, and as long as the extension may read files, which it may unless you switched **Allow access to file URLs** off for it. A file dialog that an Agent's plain click opens is not shown either: the Agent is told to give the files itself. The page gets a copy made at that moment, never the file's own path, so nothing an Agent in the Docker sandbox puts in the file's place afterwards is sent instead. A browser reached at a debugging address is sent the files themselves, less than 50 MB for one call, and takes none dropped.

- [#198](https://github.com/rullopat/bazilion/pull/198) [`77b635c`](https://github.com/rullopat/bazilion/commit/77b635cec0c7cf25cb1082d9543746f7d8b1b114) Thanks [@rullopat](https://github.com/rullopat)! - Changed: **the timeline is the conversation's scroll bar, and the only one.** A conversation had two bars at its right: the browser's own, and the timeline, which looked like one and was not. The browser's is no longer drawn there, and the timeline does its work: the band for what is in view is a handle you drag, a press on the rail beside it brings the handle to the pointer, and the wheel scrolls the conversation over the rail too. A handle held still keeps the conversation still while a reply is written below. A mark is chosen by a click on it, as before; pointing now says what a mark is when the pointer is on it, not the nearest one from anywhere on the rail. The handle is never shorter than a pointer can take, however long the conversation. With **Timeline** switched off in the conversation menu, and on a phone, the conversation has the browser's bar as before.

### Patch Changes

- [#198](https://github.com/rullopat/bazilion/pull/198) [`77b635c`](https://github.com/rullopat/bazilion/commit/77b635cec0c7cf25cb1082d9543746f7d8b1b114) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a list changed elsewhere and changed back at once could stay as it was in between.** An open page draws its Teams, Agents and templates again when the daemon says they changed, from the terminal, another tab or an Agent. The daemon said so by what the lists are, so two changes a moment apart that cancel each other (a Team moved and moved back) looked like nothing had happened, and a page that had loaded the lists between the two kept showing the first until something else changed. The daemon now counts every change it sees, as each write arrives, and a page hears of both.

- [#198](https://github.com/rullopat/bazilion/pull/198) [`77b635c`](https://github.com/rullopat/bazilion/commit/77b635cec0c7cf25cb1082d9543746f7d8b1b114) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **an open conversation could miss the last message of a turn started elsewhere.** What a turn started from Telegram, a schedule, another Agent's message or the terminal writes shows in the open conversation as it is written. When the turn wrote its last message at the moment the page was being answered with the one before, the daemon told the page how long the conversation had become without giving it that message, and the page, believing it had everything, did not ask again: the reply showed only at the next change or after a reload. The daemon now reads the conversation's length before its messages, so the page asks once more and gets it.

- [#198](https://github.com/rullopat/bazilion/pull/198) [`77b635c`](https://github.com/rullopat/bazilion/commit/77b635cec0c7cf25cb1082d9543746f7d8b1b114) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **choosing the mark of your latest message on the timeline no longer stops a conversation following its end.** At the end of a conversation, the mark of a message that can come no further up (your latest, with a short reply below it) moved nothing when chosen, and yet the conversation stopped following: the next words were written below the view, with nothing to say so until the round button showed. The reader has not left the end there, and the conversation goes on following.

- [#198](https://github.com/rullopat/bazilion/pull/198) [`77b635c`](https://github.com/rullopat/bazilion/commit/77b635cec0c7cf25cb1082d9543746f7d8b1b114) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a message sent in the instant after opening something in the conversation could stay below the view.** What you open in a conversation (an Agent's steps, a summary, earlier messages) is left where you read it, and the page took the next change of the conversation's size for that. On a busy computer, a message sent before the page had drawn anything since was taken for part of it: your own message went below the view, with "1 new message" offered. What you send goes to the end, and you with it, whatever you opened just before; so does the round button.

## 0.83.1

### Patch Changes

- [#196](https://github.com/rullopat/bazilion/pull/196) [`e137347`](https://github.com/rullopat/bazilion/commit/e137347153515fab5943234e11423c54a98140e6) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a conversation stays at its end while a reply is written, and lets you go up.** Since 0.80.0 a reply's words are laid out a moment after the rest of the conversation is drawn, so that a long conversation stays quick. When a reply came in a few lines at a time, as it does from a fast model, that moment was enough: the conversation had already gone to what was its end, the new lines came in below it, and Bazilion took that for you scrolling up and stopped following. You were left in the middle of the reply, or a few lines short of its end, without having touched anything. The conversation now goes to its end whenever it gets longer while you are there, whatever made it longer and whenever it is drawn. Nothing takes you back down while you scroll up, so you can leave the end while a reply is written, at any pace. What you open yourself at the end of a conversation (an Agent's steps, one step, a summary) stays where you opened it instead of being followed, and the round button offers the way to the end.

- [#196](https://github.com/rullopat/bazilion/pull/196) [`e137347`](https://github.com/rullopat/bazilion/commit/e137347153515fab5943234e11423c54a98140e6) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **the line that says the day stands above an Agent's steps.** A summarized conversation opens with what the summary kept, and when that starts with the Agent at work, the line (**Today**, a weekday, a date) stood under the first block of steps, between them and the words that followed. The same happened wherever a day started with steps. The line was put before the first message that has a time, and steps had none: they now have the time of the message that asked for them. This was a limit of 0.83.0.

- [#196](https://github.com/rullopat/bazilion/pull/196) [`e137347`](https://github.com/rullopat/bazilion/commit/e137347153515fab5943234e11423c54a98140e6) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **the round button that takes you back down a conversation shows as soon as you scroll up.** It showed only once the end was more than a whole view away: in a window of ordinary height that is a long way, so going back a few messages never brought it up, and a conversation shorter than two views never showed it at all. It now shows as soon as the end is more than a couple of lines below you, and stays until you are back there or press it. With messages that came in below you it says how many, as before.

## 0.83.0

### Minor Changes

- [#194](https://github.com/rullopat/bazilion/pull/194) [`fe62be8`](https://github.com/rullopat/bazilion/commit/fe62be88174dd3a4c604f6cd548916f7ae1ed59e) Thanks [@rullopat](https://github.com/rullopat)! - Added: **a timeline at the right of a conversation.** A thin rail stands for all of the conversation that is on the page, as a scrollbar does: a mark for each message of yours, a line where a day starts, a ring where earlier messages were summarized, and a band for what is in view. Point at a mark and it says when the message was written and how it starts; click, and you are there. By keyboard, Tab reaches the timeline, the arrow keys, Home and End go from mark to mark, and Enter goes to the one that has the focus. An earlier conversation you read has it too. **Timeline** in the conversation menu hides it and brings it back; the choice is kept for the browser. A phone does not show it, and a conversation that fits its view has no marks.

- [#194](https://github.com/rullopat/bazilion/pull/194) [`fe62be8`](https://github.com/rullopat/bazilion/commit/fe62be88174dd3a4c604f6cd548916f7ae1ed59e) Thanks [@rullopat](https://github.com/rullopat)! - Changed: **a conversation that was summarized opens at what was kept, and the messages before it are a line each time.** Until now a conversation showed every message it ever held, the summarized ones above a divider: a long one took long to open, and what the Agent still reads as it was written started somewhere in the middle. It now opens with the messages the latest summary kept, under the line with **Show the summary**. What came before is one line for each time older messages were summarized, **Earlier messages** with from when to when and how many, and **Show them** reads those messages then and puts them under their line, with the summary that replaced them at their end; **Hide them** takes them away. Nothing is lost: they stay in the conversation's file, the Agent rereads them as before, and search finds them and opens the conversation on the message found, with the earlier ones shown. An earlier conversation you read opens the same way. **Edit** is offered on your last message when it is among the messages the conversation opened with. The terminal is unchanged: `bazilion conversation show` prints the whole conversation.

## 0.82.0

### Minor Changes

- [#192](https://github.com/rullopat/bazilion/pull/192) [`969fcb3`](https://github.com/rullopat/bazilion/commit/969fcb3aef58b11932bc924a2fa0393671e57c08) Thanks [@rullopat](https://github.com/rullopat)! - Added: **a way back down in a conversation.** When you have scrolled up, a round button over the end of the conversation takes you to its latest message. It shows once the end is more than one view away, measured by the view itself, so a tall window and a phone each decide by what they show. When messages came in below you, it says how many (**2 new messages ↓**) and goes to the first of them, and from there to the end; it replaces **New messages ↓**, which showed only for what another source added and always went to the end. New is what arrived since you were last at the end, in this page: nothing is kept about what you have read, so a reload starts at the end with nothing counted. Sending a message now takes you to the end of the conversation, where it is.

### Patch Changes

- [#192](https://github.com/rullopat/bazilion/pull/192) [`969fcb3`](https://github.com/rullopat/bazilion/commit/969fcb3aef58b11932bc924a2fa0393671e57c08) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a tab that is not in front works at full pace in an Agent's own browser.** An Agent's turns and each of its helpers work in tabs of their own in one browser, and only one tab is in front. Chrome slows the timers of the others to one a second and gives their pages what is left of the processor, so a page a helper was working on while another tab was in front loaded and reacted slowly, and waits written for a page at full pace could run out. Bazilion now starts that browser with Chrome's switches that turn this off; measured on a page that counts a 50 ms timer for three seconds, the tab behind got 26 to 28 ticks before and 60, the same as the tab in front, now. Your own Chrome, driven through Bazilion's extension, is not changed.

- [#192](https://github.com/rullopat/bazilion/pull/192) [`969fcb3`](https://github.com/rullopat/bazilion/commit/969fcb3aef58b11932bc924a2fa0393671e57c08) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **the web UI takes a large request only from someone signed in.** The web server reads a request's body before it passes it on to the daemon, up to 64 KiB without a credential and up to 64 MiB with one, for attachments. Any session cookie or `Authorization` header counted as a credential, made up or not, so whoever could reach the web UI could have it hold 64 MiB per request without ever signing in. A body over 64 KiB is now taken only once the daemon has said that the credential is one it knows, which it is asked before the rest of the body is read; a request with a made-up one gets the daemon's 401 and nothing of it is kept. Requests up to 64 KiB, and everything a signed-in page does, go as before.

- [#192](https://github.com/rullopat/bazilion/pull/192) [`969fcb3`](https://github.com/rullopat/bazilion/commit/969fcb3aef58b11932bc924a2fa0393671e57c08) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **the one-time sign-in link is no longer in a command line.** `bazilion open`, `bazilion dashboard` and the Bazilion app started your browser with the link as an argument, and every user of a computer can read the command line of every process: on a computer you share, another user could read the link there and, for the two minutes it works, sign in before your browser did. On a Mac the system is now told to open the link without it being an argument of anything. On Linux the browser is started with a local address (`http://127.0.0.1:<a port>/`) that leads to the link once, and only for a program of yours: Bazilion asks the kernel whose connection it is, and closes any that is not yours, or that the kernel does not say whose it is, without an answer. That address answers a visit, not the request of a page open in your browser, and stops answering once the sign-in is over: close a tab that could not reach it (`docs/security.md` says why). `bazilion open` now ends once it knows how opening went (on Linux when your browser has asked for the link, on a Mac when the system has taken it), and ends with an error when it knows that no browser opened, where it used to say "opened" whatever happened. `bazilion dashboard` goes on running without a browser and says how to sign in then, and the installer prints the link. `bazilion open --print` prints the link as before.

  Fixed: **a sign-in link signs in wherever it is opened from.** Opened from a page of another site (a link someone clicks in a message), it signed the browser in and then showed the login page: the link answered with a redirect, and a browser sent there from another site keeps the session's cookie from the page a redirect leads to. It now answers with a page that goes on to Bazilion by itself.

- [#192](https://github.com/rullopat/bazilion/pull/192) [`969fcb3`](https://github.com/rullopat/bazilion/commit/969fcb3aef58b11932bc924a2fa0393671e57c08) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **the answers to commands, new topics and 👀 reactions keep Telegram's pace too.** Since 0.80.0 what an Agent's turn posts in the Telegram group waits its turn at the pace Telegram allows a bot, one message a second and 20 a minute. What the bot does on its own account did not: the answer to a command and the bot's notices, a new topic (`/talk`, `/spawn`, `/spawn_team`, binding an Agent on the web or with `bazilion telegram bind`), `/close` and the 👀 on your messages went to Telegram at once, beside whatever was already on its way. While an Agent was writing a lot, Telegram could refuse them for going too fast: a command got no answer, `/talk` or `/spawn` left the Agent without its topic, and a 👀 never came or stayed on a message after its reply. They now take their turn in the same queue, and when Telegram asks the bot to slow down they are sent once it allows instead of being lost. Answers go ahead of verbose tool lines, as replies do; reactions wait as verbose lines do, and a 👀 is taken off after the reply has gone out. An answer that waits holds up nothing else: the bot takes your next command, tap or message meanwhile, so `/stop` still works at once while the group is busy. Only a command that makes or closes a topic (`/talk`, `/spawn`, `/spawn_team`, `/close`) waits for that call's turn, since its answer says how it went, and what you send meanwhile is taken after it. `/spawn_team` makes its topics a second apart. A reply to a request for a secret is still removed at once, ahead of everything; when Telegram refused that for the pace it stayed in the group, and it is now removed as soon as Telegram allows. Answers still waiting go out when Bazilion stops and are dropped when you disconnect Telegram, like the rest of what the bot was still to send.

## 0.81.2

### Patch Changes

- [#190](https://github.com/rullopat/bazilion/pull/190) [`297768c`](https://github.com/rullopat/bazilion/commit/297768ca6bc74ecfc8c6def358d246c233421fdd) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a request that finds no daemon is told so.** While the daemon was away (stopped, starting again, or in the instant it stops for an update), the web UI answered every request of a page with a 500 whose only text was `{"status":500,"unhandled":true,"message":"HTTPError"}`, and the web server printed the failure with its stack each time: for as long as the daemon was away when the web UI runs beside a daemon started with `bazilion serve`, since an open page keeps asking. It now answers 502 with "Bazilion is starting, or its daemon does not answer. Try again in a moment.", and prints nothing.

- [#188](https://github.com/rullopat/bazilion/pull/188) [`2504ed5`](https://github.com/rullopat/bazilion/commit/2504ed5d1b6c69b5d79da11c47d733a8c8112be9) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **an update no longer prints a stack for every open page.** When the daemon stopped while pages held the live feed or the answer of a turn, as it does in every update, the web server printed `TypeError: terminated` with its stack, once for each of them, where `bazilion dashboard` runs and in the log of the background service. It prints nothing now. The page's answer is cut as before, so the page connects again once Bazilion is back. The stacks come from the release that is left, so the update to this one still prints them, one last time.

## 0.81.1

### Patch Changes

- [#185](https://github.com/rullopat/bazilion/pull/185) [`a2beadf`](https://github.com/rullopat/bazilion/commit/a2beadf5e82eb277184f85f2ac44a358f18f066a) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a closed tab no longer prints an error.** Where `bazilion dashboard` runs, and in the log of the background service, the web server printed `Error: aborted` each time a page that held the live feed was closed or reloaded, and `Client connection prematurely closed.` for a page that left while it read an Agent's answer. An update is when open pages reload, so the lines came in a row right after "Bazilion was updated" and looked like the update had failed. Nothing had: the page was gone and its request to the daemon was ended, as it should be. The web server now ends such an answer without a word. An answer the daemon breaks off is still reported, and still reaches the page as a broken one.

## 0.81.0

### Minor Changes

- [#184](https://github.com/rullopat/bazilion/pull/184) [`b1e87dd`](https://github.com/rullopat/bazilion/commit/b1e87dd1319f7785082a25a2bd8c8c3eb48b1d26) Thanks [@rullopat](https://github.com/rullopat)! - Changed: **quick with a lot in it, part two** (BAZ-122). What 0.80.0 left on the daemon's side of long conversations and busy Agents:

  - **What follows is read without the rest.** A page that has a conversation's first messages already got only what follows them, but the daemon still read the whole conversation file to find them, at each step of a turn Telegram, a schedule or another tab ran: with a few thousand messages, most of every refresh. The daemon now keeps where each message of an Agent's conversation ends in its file, and reads only what was appended and what follows the page's messages. A file Pi wrote again, one that shrank, or a conversation that went on from an earlier message is read whole, as before.
  - **The Agent tab counts without reading the lists.** After each turn, of any Agent, the tab read the Agent's schedules (with their last runs), unread messages and secrets to count them. It asks for the counts alone now (`GET /api/agents/:id/counts`); each list is read when its sheet opens.

  A daemon test counts what is read for what follows, and `pnpm test:perf` checks what the Agent tab asks for after a turn: both fail on 0.80.0.

### Patch Changes

- [#184](https://github.com/rullopat/bazilion/pull/184) [`b1e87dd`](https://github.com/rullopat/bazilion/commit/b1e87dd1319f7785082a25a2bd8c8c3eb48b1d26) Thanks [@rullopat](https://github.com/rullopat)! - **Embedded Pi 1.8.0:** the AI, agent, coding-agent and MCP packages move together to 1.8.0. With it:

  - **More passing provider failures are tried again instead of failing the turn:** Gemini's `MALFORMED_RESPONSE` stop on Google Gemini and Vertex AI, Amazon Bedrock's "Too many tokens" throttling, and a gateway's "upstream SSE stream failed". On OpenCode Go, a request larger than it takes now compacts the conversation instead of being sent again as it was.
  - **A long conversation on ChatGPT no longer sends its whole history at every step of a turn.** Once the conversation was long enough that the room left for the reply shrank as it grew, each step of a turn sent everything again instead of only what was new.
  - **Connecting ChatGPT a second time without restarting Bazilion works.** It could fail with "State mismatch." when the browser had kept a connection open from the first sign-in.
  - **Groq no longer refuses a tool call that leaves out an optional argument** with HTTP 400 `missing properties`.
  - **Gemini 3 and later keep working after a tool call on hosts that return their thought signatures in URL-safe form;** the next request failed with `400 INVALID_ARGUMENT`.
  - **Claude's thinking is kept on OpenRouter's Claude models of the OpenAI-style API** (the `:batch` ones): its signatures were dropped or merged.
  - **DeepSeek gets changed instructions the way each model takes them.** When an Agent's instructions change during a conversation, DeepSeek Flash keeps its prompt cache, and DeepSeek V4 Pro gets them in one prompt at the start.
  - **A `codemode` script that declares its own `tools` or `console` runs.** It failed with `SyntaxError: invalid redefinition of parameter name` before it started.
  - **MCP servers that speak only the stateless revision (2026-07-28) connect.** Such a server refuses the usual handshake; Bazilion now asks it what it offers and speaks that revision with it, and lists its tools again at every turn when they can change.
  - **GPT Image 2 through OpenRouter (`openrouter:openai/gpt-image-2`) is asked on OpenRouter's images API,** the one OpenRouter serves it on, instead of its chat API. Gemini 3.1 Flash Image stays on the chat API.

## 0.80.0

### Minor Changes

- [#182](https://github.com/rullopat/bazilion/pull/182) [`10e0df5`](https://github.com/rullopat/bazilion/commit/10e0df5d6b8e2d07d90c348a530d8a823418ddd3) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a message passed on without asking for an answer is read**. Asked to pass something on to a teammate without asking it to answer, an Agent had only `wake: false`, which also meant "do not deliver it now": the message waited for the teammate's next turn, which then said only that something was in its inbox, so it could stay unread for good.

  - `send_message` takes `reply: false`: the teammate reads the message now, and its wake marks it "no reply asked". An answer sent anyway starts no turn of the sender's and comes with its next one, and `wait_for_reply` says no answer will come instead of waiting.
  - A message sent with `wake: false` now comes in full with the recipient's next turn, whatever starts it, and is read once that turn has run.
  - What `send_message` answers says what happens to the message (read now, waiting for the next turn, no reply asked), so the Agent can tell you.

### Patch Changes

- [#182](https://github.com/rullopat/bazilion/pull/182) [`10e0df5`](https://github.com/rullopat/bazilion/commit/10e0df5d6b8e2d07d90c348a530d8a823418ddd3) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a long reply in Telegram stays in one piece.** An Agent's reply too long for one Telegram message is sent in parts, and a file it delivered, a question, a screenshot or a verbose tool line that came right after could land between them. The parts of a reply now go out together and in order, before what the turn sent after it.

  Fixed: **disconnecting Telegram, and stopping Bazilion, no longer wait for the bot.** Each stop waited for the bot's current request to Telegram to end, up to 25 seconds: **Disconnect Telegram** spun that long, every stop and update of Bazilion waited for it, and a new token or group started its bot that much later. The bot now stops at once; the messages Telegram had not yet handed over come again at the next start.

  Fixed: **a slow attachment no longer holds up the whole Telegram group.** While a large voice note, video or file downloaded, the bot handled nothing else: button taps on approvals and questions, commands and messages in other topics waited, minutes on a slow line. A file now downloads while the bot goes on with the rest; only the messages sent after it in the same topic wait for it, so they still reach the queue in the order they were sent. A download that stops receiving bytes ends and the bot says so, however long one that keeps receiving takes; a download cut short by Bazilion stopping is taken up again at the next start.

  Fixed: **the bot keeps to Telegram's pace, and no reply is dropped when Telegram asks it to slow down.** The bot posted up to five messages a second in a group where Telegram allows a bot 20 a minute, and verbose mode alone allowed 30 tool lines a minute per Agent. When Telegram refused a message for going too fast, everything else waited, and a second refusal dropped the message, even an Agent's reply. The bot now posts at most one message a second and 20 a minute in the group, waits as long as Telegram says when it asks, and then sends the message. Replies, questions, commands waiting for approval and files go ahead of verbose tool lines; the lines that wait meanwhile arrive together in one message instead of being dropped.

- [#182](https://github.com/rullopat/bazilion/pull/182) [`10e0df5`](https://github.com/rullopat/bazilion/commit/10e0df5d6b8e2d07d90c348a530d8a823418ddd3) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **the page stays quick with a lot in it** (BAZ-121). With a long conversation, many Agents, files, changes or requests, much of the page was drawn again for things that changed one item or none:

  - **Typing beside a long conversation** drew the whole conversation again and parsed every reply's Markdown once more: a key beside a few hundred messages took over a tenth of a second to show. A key now draws the message box alone, a reply parses its own Markdown, and a turn of many steps draws each step once.
  - **Another Agent at work** drew again every row of the list of Agents, the Overview, a Team's page and day, the side panel's tab, Files, the requests to the model, the Connections map and the conversation's steps, about once a second. Now only what that Agent's state changes is drawn.
  - **A choice or a key typed beside a long list** drew the list again: choosing an Agent or a file, a side panel tab, the review note in Changes, a note's text in the shared memory, a follow-up or a question being answered, a search in Manage, Jump to, or a provider's models, a template's name beside its models, skills or connections. Now the rows that change are drawn.
  - **Dragging the list's width** drew the whole page at each move; it is drawn once, when you let go.
  - **Pointing at an Agent in the list** loaded its whole conversation in advance; it loads nothing now.
  - **A long conversation was sent whole again** at each step of a turn that Telegram, a schedule or another tab ran, and at the end of each turn sent from the page: about 10 MB at a time for a conversation of a few thousand messages. The page now says which messages it has, and gets only what follows them. The Team tab reads the notes it shows, not every note of the shared memory, after each turn.
  - The sheets of an Agent's secrets and skills, MCP servers with many tools, and Telegram's allowed users draw only what changes too.

  `pnpm test:perf` checks all of this against a home grown large: each check fails on 0.79.0.

- [#182](https://github.com/rullopat/bazilion/pull/182) [`10e0df5`](https://github.com/rullopat/bazilion/commit/10e0df5d6b8e2d07d90c348a530d8a823418ddd3) Thanks [@rullopat](https://github.com/rullopat)! - Fixed: **a page fetched with a key no longer goes to Firecrawl.** When `web_fetch` with `headers` (an internal API, a `{{secret:…}}`) got back a short HTML page, such as a sign-in or error page, its address was sent to Firecrawl to be fetched again without the key: a third party told the address, and a credit spent on a page nobody could read. A fetch with headers now never falls back to Firecrawl; one without still does.

  Fixed: **`deliver_file` sends the files Bazilion's own tools saved.** A page saved as a PDF, a download, a long page from `web_fetch` and a file an MCP tool returned are saved with the Agent's uploads, and the Agent is told that path, but `deliver_file` took files of the workspace alone and refused any absolute path, so the Agent had to copy the file first or give up. It now reads a file as the Agent's file tools do: in the workspace or the uploads, by the path a tool gave (`/inputs/…` and `/workspace/…` in Docker), with links and `..` leading anywhere else still refused.

  Fixed: **a ChatGPT sign-in server that does not answer no longer holds up every ChatGPT call.** One token refresh serves every turn, search and picture that needs it, and it had no end of its own: a refresh left unanswered kept them all waiting for about five minutes, then failed them all. Now each stops waiting when it is stopped or past its own deadline, and a refresh left unanswered for 45 seconds, what OpenAI's own Codex client allows one, ends with an error that says so, so the next call asks again. A refresh nobody waits for any more still runs to its answer and keeps the new sign-in, since ChatGPT replaces the old one when it answers.

  Fixed: **an Agent's tabs in your Chrome stay open beside its own browser.** An Agent had one browser at a time: a conversation in your Chrome and another in its own browser closed each other's at every move between them, the Agent's tabs in your Chrome included. Both now stay open side by side. `BAZILION_BROWSER_MAX_SESSIONS` counts only the browsers Bazilion runs: a fifth Agent working in your Chrome no longer closed another Agent's tabs there, or was told that all 4 browser sessions were in use.

  Fixed: **a pop-up whose page closed at once stays with the helper that opened it.** In an Agent's own browser, a pop-up whose opener closed before the pop-up was reported (a page that opens a window and closes itself) went to the Agent's own turns instead of the helper whose page opened it: the helper could not see it, and it stayed open after the helper ended. The browser now notes which tab opened which as each new tab appears, and such a pop-up goes to its helper, and closes with its tabs.

## 0.79.0

### Minor Changes

- [#179](https://github.com/rullopat/bazilion/pull/179) [`51997b7`](https://github.com/rullopat/bazilion/commit/51997b7183ba98ad3cff4211638bfe5640ad8e96) Thanks [@rullopat](https://github.com/rullopat)! - **Developer tools: the requests sent to the model.** Turn on **Developer tools** under Setup → System (`BAZILION_RECORD_REQUESTS`) and Bazilion keeps each request an Agent's turn sends the model, with its conversation. **Requests to the model**, in the conversation's menu, shows them:

  - **The bars**, one per request: the prompt tokens the provider read from its cache and those it processed, with a mark where a request did not start as the one before it did. A conversation whose every turn starts anew, as with [#178](https://github.com/rullopat/bazilion/issues/178), shows at a glance.
  - **The list**: each request's model, tokens, time to the first token and in all, and where its start changed ("Changed at tools › schedule_add › description", with how much of it was kept).
  - **One request in detail**: its tools, system prompt, messages and settings with their sizes and what changed since the request before, the value before and now where the start changed, and the body as sent, to copy or download.

  `bazilion conversation requests list <agent> <conversation>`, `bazilion conversation requests show <agent> <conversation> <n>` (`--json`, `--body`) and `bazilion conversation requests rm <agent> <conversation>` show and delete the same. Recording is off by default, since it keeps about as much again as the conversations; the credentials Bazilion knows are left out of what it keeps, and backups leave the recorded requests out. Summaries made when a conversation is compacted are not recorded.

  Fixed: **the bar above a conversation no longer breaks in a narrow column.** Beside the list and the side panel, a long Agent or Team name squeezed the Team to an empty pill, cut the model and the conversation's title to a letter or two, and pushed the side-panel button out of the bar. The bar now wraps by its own width: the Agent, its Team and the model come first, whole up to their limits, and the conversation menu with the panel button keeps room for the first words of the title, on a line of its own when there is not that much left.

## 0.78.0

### Minor Changes

- [#177](https://github.com/rullopat/bazilion/pull/177) [`2539a72`](https://github.com/rullopat/bazilion/commit/2539a72a4123fd592d32d42421ed86fc8429e01a) Thanks [@rullopat](https://github.com/rullopat)! - **The web UI and tools before 1.0.** What a review of the whole application found in the web UI and in the tools Agents use, fixed.

  Tools:

  - **A conversation starts the same way every turn, so the provider's prompt cache holds** ([#178](https://github.com/rullopat/bazilion/issues/178)). The tools held the current minute, so each turn's first request changed near its start and the provider processed the whole conversation again: about 70 seconds a turn at 50–70k tokens on llama.cpp, and the full input price on cloud providers. Now each message tells the Agent when it was sent (`[Sent Fri 2026-12-04 14:05]`), and the messages from other Agents waiting unread are told with the turn's message. Every turn of an Agent also gets the same tools: where nobody can answer, `ask_user` and `secret_request` say so, and `agent_create` refuses in a turn you did not start. The first turn after the update reads the whole conversation once more.
  - **Helpers that browse at the same time each work in tabs of their own.** Before, they shared one tab and one snapshot inside their Agent's browser, so one helper could read or click another's page. Now each helper's tabs, snapshot, console, requests, errors and downloads are its own. One helper's long wait no longer holds up the others. Stopping a helper closes its tabs only, and its tabs close when its turn ends. In your Chrome a helper's tabs are still its Agent's tabs, in the same group.
  - **Background video and sound survive a network blip and are told about after a stop.** A status check or download that fails on the network, or gets a 429 or 5xx, is asked again at the provider's polling interval, so a job you pay for is no longer reported as failed while the provider goes on making it. The job ends only when the provider says done, failed, expired or unknown. When Bazilion stops, the jobs stop, and at the next start the Agent is told what happened. An update waits for media being made, as it waits for turns, and says so.
  - **MCP tools that send or change things ask first** for many more verbs: push, deploy, execute, run, apply, drop, submit, pay, purchase, order, book, charge, refund, approve, close, comment, commit, click, type, fill, terminate, kill, restart, revoke, follow, tweet, like, evaluate, navigate and others, and a name that joins two actions (`search_and_replace`) asks when either does. Read-only names such as `get_type`, `list_order_items` or `get_run_logs` still run without asking.
  - **When Bazilion stops, the Agents' tabs in your Chrome stay open**, as the guide said, also those of a call or a helper it stopped: the extension lets go of them. Stopping a conversation's or an Agent's session still closes its tabs.
  - **The browser status speaks to you, not to the Agent.** It no longer shows the Agent's instructions, and once Bazilion's extension has connected to this home, a lost connection says "Chrome is not open, or the extension is reconnecting" instead of the install steps.
  - A page slow to answer through the extension no longer loses the snapshot after an action.

  Web UI:

  - **The window meter is never cut.** It sits under the composer, where it shows whole at every width, phones included.
  - **Teams can be renamed**: in the Team's settings, or with `bazilion team edit <team> --name <name>`. **Use template** asks for the new Team's name and ID, as **Create a Team** does, and `bazilion team-template spawn` takes `--name`. Team names are unique whatever their case, and `bazilion team list` shows them. A Team made without a name takes its ID, numbered when another Team has that name.
  - **The conversation menu shows every conversation**: **Show older** adds the next ones. `/new` starts a new conversation and leaves what you typed after it in the message box; `/compact` compacts in place without reloading the page, and what you type after it says what the summary keeps. The notes of slash commands are written in plain words, and `/context` counts a skill as what a turn carries of it.
  - **Download backup encrypts** to the age recipient saved under **Setup → System** when there is one (`GET /api/backup?encrypted=true`).
  - **Team templates can be exported and imported** from **Manage → Team templates**, as the same file `bazilion team-template export|import` writes and reads.
  - First run says when it could not make your first Agent, with **Try again**.
  - Manage → Agents keeps your order. Jump to shows the word it found. The Team template map is drawn as a Team's Connections map is, readable on a phone; both are **Map / Table**. Attention kinds have one name each. Agent and Team are written with capitals, a Team in the list says "4 Agents" when nothing is happening, and a link to an Agent or template that no longer exists says so. Texts that pointed to places that do not exist are fixed. Token counts are written one way everywhere (`24k`, `1M`), the CLI's `provider models` included. The placeholder for a Telegram topic name shows the real built-in name.

## 0.77.0

### Minor Changes

- [#175](https://github.com/rullopat/bazilion/pull/175) [`3e8c8d4`](https://github.com/rullopat/bazilion/commit/3e8c8d42ce913982fade25156b226d6dc64ed718) Thanks [@rullopat](https://github.com/rullopat)! - **The names 1.0 keeps.** Before 1.0 freezes the command line and the settings ([compatibility](docs/compatibility.md)), every command, flag, setting and value that meant two things, or kept an old name, now says one thing. Scripts need changing once; your home moves by itself (schema 13).

  The command line:

  - A flag a command does not take is refused, with exit status 2, as are a flag left without its value, words beyond a command's arguments, an unknown command and a missing argument. Before, `agent list --json` printed a table, a typo such as `--no-notfy` was dropped without a word, and `memory write t k We launch` stored "We".
  - A command that deletes for good asks first on a terminal, and `--yes` skips the question. Without a terminal it is refused unless `--yes` is given, so a script says so and nothing waits for an answer: `agent rm`, `agent-template rm`, `skill rm`, `team rm`, `team-template rm`, `mcp rm`, `schedule rm`, `memory rm`, `agent secret rm`, `result rm`, `attention acknowledge-all`, `telegram pairing reset`, `provider disconnect`. `--force` now only overrides a safety check.
  - Renamed: `agent delete` → `agent rm`; `agent-template delete` → `agent-template rm`; `agent-template update` → `agent-template edit` (settings, as `agent edit`); `agent-template edit --file SOUL.md` → `agent-template file edit <id> [SOUL.md]`, beside the new `agent-template file show` and `agent-template file set <id> <file> --file|--from-stdin|--text`; `agent chat-compact --force` → `--yes`; `agent skill add --allow-warnings` → `--force`; `agent secret set --from-file` → `--file`; `team-template spawn --user-md-file` → `--about-you-file`; `serve --port/--host` → `serve --daemon-port/--daemon-host`; `mcp add --args "a b"` → `--arg a --arg b`, each argument as it is; `result archive` → `result download --team|--agent|--conversation`; `inbox read` → `inbox mark-read`; `inbox exchanges <team>` and `inbox stop <exchange>` → `team exchange list|stop`; `memory read` → `memory show`; `queue remove` → `queue rm`; `provider models-set <name> <list>` → `provider models <name> <list>`; `notification settings|configure` → `telegram notices show|set`; `notification devices|remove-device` → `notification device list|rm`; `approval rules|rm` → `approval rule list|rm`; `login --clear` → `logout`; `attention acknowledge` needs no `--yes`.
  - Keys stay off the command line: `login` asks for its token, `mcp add|set --env NAME` for the variable's value and `mcp add --ask-token` for the bearer token, without showing them.
  - MCP commands take a server's name; `--agent` takes an id, a prefix or a name everywhere; `mcp show` and `result show` print text, and JSON with `--json`; `update --json` goes with `--check` only; piped `agent chat` exits non-zero when a line failed; hints say `bazilion open` or `bazilion dashboard`, not `serve`.
  - A Team template file (`team-template export|import`) says `aboutYou` and each slot's `agentTemplate`; a file exported before is refused with what to rename.

  Settings and values, moved in your home by the upgrade: `BAZILION_BROWSER_ATTACH=true|false` → `BAZILION_BROWSER=chrome|own`; `BAZILION_WEB_SEARCH_ROUTE` → `BAZILION_WEB_SEARCH`; `BAZILION_BASH_APPROVAL=dangerous` → `ask`. In the daemon's environment, change them by hand. Attention kinds `trigger_failure` → `schedule_failure` and `agent_loop_break` → `exchange_stopped` (stored acknowledgements and Telegram notice kinds move); saved results' `sessionId` → `conversationId` and `imageModel` → `model` in the API and `--json`.

  Fixed: an update could wait forever while Bazilion's extension was connected: the extension connected again while the daemon was stopping, and held it open. A stopping daemon now ends every connection, and refuses the extension's. The update to this release still runs the old code: if **Updating…** stays for more than a few minutes, reload Bazilion's extension at `chrome://extensions`, and the update goes on.

  New guide: schedules, messages between Agents and Team memory from the CLI.

## 0.76.0

### Minor Changes

- [#173](https://github.com/rullopat/bazilion/pull/173) [`7505c03`](https://github.com/rullopat/bazilion/commit/7505c0385a24db13545f927f9152b0f8851e5e12) Thanks [@rullopat](https://github.com/rullopat)! - **Bazilion's compatibility promise, and the fixes a review before 1.0 found.** A new guide, Compatibility, says what every 1.x release will keep working, from 1.0: your home, upgraded in place and never reset; CLI commands and their flags; setting names and values; the files Agents read and write; backups; Linux and macOS. A change that would break any of it waits for 2.0; the HTTP API and `--json` output, the web UI and defaults may change in any release.

  Fixed:

  - **Long conversations with pictures.** Each turn's last message carried every picture of the whole conversation, and the daemon refused one over 40 MB: from then on every turn of that conversation was reported as failed, and above 64 MB the conversation could not be opened. A conversation now says where each picture is, and the daemon serves each one on its own, whatever the conversation's size.
  - **Backups that could not be restored.** Restore refused a symbolic link pointing outside the home, such as the one in any Python environment an Agent made, and hard links. It now keeps both as they were, and still never writes through a link. `backup restore --force` refuses a folder that is not a Bazilion home instead of deleting it.
  - **Bazilion refusing to start after a crash** whose `daemon.pid` named a process number another program had taken since. Closing the terminal that runs `bazilion dashboard` or `bazilion serve` now stops Bazilion cleanly.
  - **A reply between Agents is handled in the conversation that asked**, also when you have moved to another one since; each message keeps the conversation it was sent from (schema 12). Mail an inbox turn had when Bazilion stopped is delivered again at the next start instead of being lost.
  - **The CLI sends your token only to the Bazilion of its home**, on the port it says it listens on, never to whatever answers on its usual port while it is stopped.
  - An Agent's tabs never open Bazilion's own pages, even with private addresses allowed: in your Chrome they are signed in as you.
  - Archiving, deleting or moving a busy Agent is refused before its helpers are stopped; a helper's conversation cannot be continued while the helper still works in it; an archived Agent runs no turn, also through `bazilion agent chat`; a schedule or wake whose conversation can no longer be read runs in the selected one instead of never.
  - `bazilion config set NAME` and `bazilion telegram config set` ask for a value left out without showing it, so a key need not be on the command line. Trust, proxy and Docker settings cannot be an Agent's secret's name. An unreadable `update.json` keeps the release from before the update, and the file is written so a power cut leaves it whole. The startup message for an unknown database no longer suggests a reset.
  - A browser that signs in again (each start of `bazilion dashboard`, `bazilion open`, the Bazilion app) ends the session it had, so **Browser sessions** lists one per browser; the times on **Setup → Access** are in your time zone.
  - The Telegram guide says how an Agent's topic follows its active conversation.

## 0.75.1

### Patch Changes

- [#171](https://github.com/rullopat/bazilion/pull/171) [`27a466d`](https://github.com/rullopat/bazilion/commit/27a466d413851dc810076624611fd5bc78285aaa) Thanks [@rullopat](https://github.com/rullopat)! - **Bazilion's extension for Chrome is suggested where you need it, and has Baziu for its icon.** The end of first run, below **Start chatting**, now shows the extension's card as **Setup → Tools** does: the folder with a button to copy it, the three steps and whether Chrome is connected. It is optional, and `bazilion provider connect` mentions `bazilion chrome-extension` on a new installation too. An Agent asked to use your Chrome while the extension is not connected no longer asks you to allow a move that cannot work: it tells you the steps in the conversation, with the folder. The extension shows as Baziu at `chrome://extensions` and in Chrome's extensions menu, instead of a grey "B"; Chrome takes the icon at its next start, or at once with a reload at `chrome://extensions`.

## 0.75.0

### Minor Changes

- [#168](https://github.com/rullopat/bazilion/pull/168) [`f461492`](https://github.com/rullopat/bazilion/commit/f4614929a0e79cfca6b1d7221fae925434488392) Thanks [@rullopat](https://github.com/rullopat)! - **Agents work in your Chrome through Bazilion's own extension: Chrome asks you once, when you add it, and never again.** Chrome asked to allow every new connection made through its remote-debugging switch, so you allowed Bazilion again after every update of Bazilion and every restart of Chrome. Bazilion now writes an extension into its home (`chrome-extension/`); add it once at `chrome://extensions` with **Developer mode** and **Load unpacked**, and it connects by itself whenever Bazilion and Chrome both run. The new card under **Browser** on **Setup → Tools** shows the folder, the steps and whether Chrome is connected, as do `bazilion chrome-extension` and `bazilion doctor`. Beside the extension Bazilion writes a key that only your home holds, and each side proves it holds that key before anything else is said: no other program on the computer can drive your Chrome through it. Agents see only the tabs they open, and the tabs those open; your own tabs are not even visible to Bazilion any more. Their tabs go into a tab group, "Bazilion", or one per Team with **A group per Team** (`BAZILION_BROWSER_TAB_GROUPS=team`). Bazilion no longer finds a Chrome through its remote-debugging switch, which you can turn off again; a browser you start with its own debugging port is still reached through `BAZILION_BROWSER_ATTACH_URL`.

## 0.74.0

### Minor Changes

- [#164](https://github.com/rullopat/bazilion/pull/164) [`26067be`](https://github.com/rullopat/bazilion/commit/26067bebef1e0764c9c6e167f8d46ece5929f864) Thanks [@rullopat](https://github.com/rullopat)! - **A lighter dark theme, and scrollbars in Bazilion's colours.** The dark theme was nearly black: the page, the cards and the lists are now a lighter, warm dark grey-brown that sets them apart from each other, and every text keeps the contrast WCAG AA asks for. Scrollbars take the theme's colours in both themes (in Chrome, Edge and Firefox) instead of the browser's grey, which was light in the dark theme, and the browser draws its own controls, Safari's scrollbars among them, dark in the dark theme.

- [#164](https://github.com/rullopat/bazilion/pull/164) [`26067be`](https://github.com/rullopat/bazilion/commit/26067bebef1e0764c9c6e167f8d46ece5929f864) Thanks [@rullopat](https://github.com/rullopat)! - **Names settled before 1.0: commands, flags and variables say what the web UI says.** Change your scripts and your environment once:
  - `bazilion profile` is now `bazilion agent-template`, and `bazilion agent spawn --profile` is `--template`.
  - `bazilion trigger` is now `bazilion schedule` (`add`, `list`, `edit`, `notify`, `enable`, `disable`, `rm`, `history`).
  - `bazilion team user-md show|set|clear <team>` is now `bazilion team about-you show|set|clear <team>`, and the switch `bazilion team about-you <team> [on|off]` is `bazilion team about-you read <team> [on|off]`, as **About you in this Team** and **Read About you** in the web UI.
  - `bazilion auth openai login|logout|status` is now `bazilion provider chatgpt login|logout|status`.
  - The daemon's `HOST` and `PORT` are now `BAZILION_DAEMON_HOST` and `BAZILION_DAEMON_PORT`, and the web server's `WEB_HOST` and `WEB_PORT` are `BAZILION_HOST` and `BAZILION_PORT`, as the installer already named them: `bazilion serve` no longer takes a `PORT` or a `HOST` set in your shell for something else. `bazilion dashboard`, the Bazilion app and the Linux service set them from their flags.
  - Bazilion's own settings are all named `BAZILION_…`: `BROWSER_*` is now `BAZILION_BROWSER_*`, `BACKUP_*` `BAZILION_BACKUP_*`, and `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` `BAZILION_TELEGRAM_BOT_TOKEN` and `BAZILION_TELEGRAM_CHAT_ID`, so that a variable set for another Telegram bot or another browser tool is not taken for Bazilion's. What your home stores moves to the new names by itself (schema 11); a value you set in the environment needs its new name. A Telegram bot token under its old name is still kept from the Agents' commands.

### Patch Changes

- [#164](https://github.com/rullopat/bazilion/pull/164) [`26067be`](https://github.com/rullopat/bazilion/commit/26067bebef1e0764c9c6e167f8d46ece5929f864) Thanks [@rullopat](https://github.com/rullopat)! - **A change from the CLI or another tab shows in open pages at once.** Bazilion looked for such changes once a second, so a Team moved and moved back within that second went unseen, and the page kept the order in between. Every change made through Bazilion now tells the open pages straight away.

- [#164](https://github.com/rullopat/bazilion/pull/164) [`26067be`](https://github.com/rullopat/bazilion/commit/26067bebef1e0764c9c6e167f8d46ece5929f864) Thanks [@rullopat](https://github.com/rullopat)! - **A menu no longer takes the focus from Jump to.** Picking from a menu (the person menu, a row's **More**, the conversations, **New**, an Agent's or a Team's) and pressing ⌘K at once could leave Jump to open without the focus, as the menu gave it back to its button a moment later. The menu now leaves it with a dialog that has it, as the lists already did.

## 0.73.0

### Minor Changes

- [#162](https://github.com/rullopat/bazilion/pull/162) [`e632aa4`](https://github.com/rullopat/bazilion/commit/e632aa44fb0ee436c4447aafcf70cfb0a2e80c9d) Thanks [@rullopat](https://github.com/rullopat)! - **Bazilion moves to ports of its own: the web UI to 22945, the daemon to 22946.** 4321 and 4322 are the ports Astro's dev server takes by itself, so working on a website could collide with Bazilion. The new ones are away from what developer tools and local AI tools take, and below the range systems hand to outgoing connections. `bazilion dashboard` uses them from its next start. The Bazilion app on a Mac and the Linux service move when installed again (`bazilion app install`, `bazilion service install`, or the installer), and from then on name no ports, so they follow the defaults; ports you chose with `--port` and `--daemon-port` are kept. The CLI finds the daemon of its home on whatever port it runs, which the daemon now writes beside its pidfile, in `daemon.port`. After the move, open `http://127.0.0.1:22945`, and point Tailscale Serve at it: **Setup → Access** shows the command.

### Patch Changes

- [#162](https://github.com/rullopat/bazilion/pull/162) [`e632aa4`](https://github.com/rullopat/bazilion/commit/e632aa44fb0ee436c4447aafcf70cfb0a2e80c9d) Thanks [@rullopat](https://github.com/rullopat)! - **Tapping a schedule's notification opens the conversation the run wrote in.** A schedule runs in the conversation it was set in; when the Agent had moved on to another one since, the notification opened that other one, without the run's reply. It now opens the run's conversation to read, as Jump to does, and still opens the Agent's own conversation when the run wrote there.

## 0.72.0

### Minor Changes

- [#159](https://github.com/rullopat/bazilion/pull/159) [`c348cff`](https://github.com/rullopat/bazilion/commit/c348cff75a9e65cea450bfe78c7acfba4d087016) Thanks [@rullopat](https://github.com/rullopat)! - **A schedule's run tells your phone and other devices when it ends.** Every schedule, the ones you set and the ones Agents set themselves, notifies the devices you turned notifications on for, with what the Agent said, as a turn of a conversation with you does; what the run starts in the background tells them too. Nothing is sent while a Bazilion page is in front of you. To make one quiet: **Stop notifying me** in its menu under Schedules, the switch when adding or changing it, `bazilion trigger notify <id> off` (or `--no-notify` on `trigger add`), or ask the Agent, whose `schedule_add` takes `notify`. Every schedule you have notifies after the upgrade.

### Patch Changes

- [#159](https://github.com/rullopat/bazilion/pull/159) [`c348cff`](https://github.com/rullopat/bazilion/commit/c348cff75a9e65cea450bfe78c7acfba4d087016) Thanks [@rullopat](https://github.com/rullopat)! - **⌘K straight after picking from a dropdown keeps Jump to's field.** The dropdown gave the focus back to itself a moment after it closed, so on a busy page what you typed next went to the dropdown instead of Jump to. It now leaves the focus where a dialog took it, as dialogs already did.

- [#159](https://github.com/rullopat/bazilion/pull/159) [`c348cff`](https://github.com/rullopat/bazilion/commit/c348cff75a9e65cea450bfe78c7acfba4d087016) Thanks [@rullopat](https://github.com/rullopat)! - **A background turn that recovered is no longer listed as failed.** When a provider refused a request and the retry was answered, a scheduled run, a turn for new mail, a background update, a helper or a queued follow-up was recorded as failed with the first error, and Attention listed it. The reply that followed now decides, and a turn that did fail gives the last thing that went wrong, as a conversation with you already did.

- [#159](https://github.com/rullopat/bazilion/pull/159) [`c348cff`](https://github.com/rullopat/bazilion/commit/c348cff75a9e65cea450bfe78c7acfba4d087016) Thanks [@rullopat](https://github.com/rullopat)! - **On a Mac, Setup → Access shows the Tailscale command that works there.** The Tailscale app keeps its command inside the app, so the `tailscale serve …` line on **From other devices** failed with "command not found"; on a Mac with Tailscale's app it now reads `/Applications/Tailscale.app/Contents/MacOS/Tailscale serve …`. The private gateway guide says so, and that Serve needs MagicDNS and HTTPS certificates turned on for your tailnet first.

## 0.71.2

### Patch Changes

- [#157](https://github.com/rullopat/bazilion/pull/157) [`e4e3bcd`](https://github.com/rullopat/bazilion/commit/e4e3bcd712d0c10eac65399c6af22d1cb761aa82) Thanks [@rullopat](https://github.com/rullopat)! - **Your running Chrome asks you to allow Bazilion once.** Chrome asks for every new connection and keeps no answer, and Bazilion let go of its connection whenever no Agent had used the browser for a while (15 minutes by default), so Chrome asked again each time an Agent started browsing after a pause. Bazilion now keeps the connection you allowed until Chrome quits, Bazilion stops (an update restarts it) or another browser is set. Chrome's "controlled by automated test software" banner stays while the connection is open.

## 0.71.1

### Patch Changes

- [#155](https://github.com/rullopat/bazilion/pull/155) [`cc278e3`](https://github.com/rullopat/bazilion/commit/cc278e3beeb351dd7a43648232f7037dd55cee1f) Thanks [@rullopat](https://github.com/rullopat)! - **The address other devices open Bazilion at is now a setting.** Reaching Bazilion from a phone through Tailscale Serve needed `BAZILION_PUBLIC_ORIGIN` in the environment Bazilion was started in, which the Bazilion app on macOS and the Linux service cannot be given: someone who used the installer had no way to open Bazilion on a phone. The address is now saved under **Setup → Access**, **From other devices**, or with `bazilion config set BAZILION_PUBLIC_ORIGIN https://<name>.ts.net`, and holds from the next request with nothing restarted. The variable still works and wins. A device that reaches Bazilion before the address is set is told so, and where to set it, instead of "loopback development only".

- [#155](https://github.com/rullopat/bazilion/pull/155) [`cc278e3`](https://github.com/rullopat/bazilion/commit/cc278e3beeb351dd7a43648232f7037dd55cee1f) Thanks [@rullopat](https://github.com/rullopat)! - **A device that was just turned on is listed without loading the page again.** Under **Setup → Access**, a device whose push service answered while the page was refreshing its list stayed off the list until the page was loaded again. The page now looks once more after each change, one look after another.

- [#155](https://github.com/rullopat/bazilion/pull/155) [`cc278e3`](https://github.com/rullopat/bazilion/commit/cc278e3beeb351dd7a43648232f7037dd55cee1f) Thanks [@rullopat](https://github.com/rullopat)! - **Bazilion answers nothing that came in through Tailscale Funnel.** Funnel opens the address Tailscale Serve gives Bazilion to the whole internet, which the guide always said not to use. Now that the address is one field away, Bazilion enforces it: a request that Funnel passed on is refused at every address, signed in or not.

- [#155](https://github.com/rullopat/bazilion/pull/155) [`cc278e3`](https://github.com/rullopat/bazilion/commit/cc278e3beeb351dd7a43648232f7037dd55cee1f) Thanks [@rullopat](https://github.com/rullopat)! - **"Bazilion was updated. Reload" no longer comes back after the reload.** After an update, a page that had been reloaded, and so already ran the new release, was told to reload again whenever it showed a saved file it had shown before the update, for up to an hour, and reloading changed nothing. The browser keeps the start of a saved file for an hour, and the page read in that kept answer which release had sent it.

- [#155](https://github.com/rullopat/bazilion/pull/155) [`cc278e3`](https://github.com/rullopat/bazilion/commit/cc278e3beeb351dd7a43648232f7037dd55cee1f) Thanks [@rullopat](https://github.com/rullopat)! - **With an address for other devices, this computer keeps its own.** Once the address was set, `http://127.0.0.1:4322` answered "not found", so `bazilion open` and the Bazilion app stopped working on the very computer Bazilion runs on. Both addresses now answer, each with sessions of its own: `__Host-` cookies over TLS at the HTTPS address, as before. A request that a gateway passed on is never taken for this computer, whatever host it names.

## 0.71.0

### Minor Changes

- [#153](https://github.com/rullopat/bazilion/pull/153) [`539a0a8`](https://github.com/rullopat/bazilion/commit/539a0a84f92fded57a77661fcc8d2e2f02fb63be) Thanks [@rullopat](https://github.com/rullopat)! - **Bazilion on a phone or tablet: on the home screen, and notified while it is closed.** Opened through the private gateway, Bazilion is added to the home screen and runs in its own window. **Notify me on this device**, in the person menu, turns notifications on for that device: when an Agent starts waiting for you (a question, a command to approve), and when it ends a turn of a conversation with you, with the start of its reply: your own message, and what the Agent goes on with for it afterwards (a background job that ended, a teammate's reply). A schedule, a Telegram turn and a request from another Agent notify no device. They arrive also while Bazilion is closed, sent through the browser's push service, encrypted for that one browser; nothing is sent while a Bazilion page has the focus on any of your devices, and an Agent that still waits when you stop looking is announced then. **Setup → Access** lists the devices, with a test and a removal for each, as does `bazilion notification devices`, `test` and `remove-device`. A browser without a push service is notified by an open tab, as before. The database moves to schema 9.

- [#153](https://github.com/rullopat/bazilion/pull/153) [`539a0a8`](https://github.com/rullopat/bazilion/commit/539a0a84f92fded57a77661fcc8d2e2f02fb63be) Thanks [@rullopat](https://github.com/rullopat)! - **Backups on a schedule.** Bazilion makes the archive of `bazilion backup create` by itself, every day or every week, into a folder you name: the **Backup** card under **Setup → System**, or `bazilion config set BACKUP_DIR <folder>` and `BACKUP_SCHEDULE daily`. It keeps the newest seven unless `BACKUP_KEEP` says otherwise, encrypts them when `BACKUP_RECIPIENT` names an age recipient, and says on the System page and in `bazilion backup status` and `bazilion doctor` when one failed. The folder must be outside the Bazilion home and outside every project a Team links to. Off until you switch it on.

### Patch Changes

- [#153](https://github.com/rullopat/bazilion/pull/153) [`539a0a8`](https://github.com/rullopat/bazilion/commit/539a0a84f92fded57a77661fcc8d2e2f02fb63be) Thanks [@rullopat](https://github.com/rullopat)! - **A backup that meets a file it cannot read no longer ends the daemon.** A file in a Team folder that its owner may not read, or a folder removed while the archive was being made, could end the daemon during **Download backup** or `bazilion backup create`. The backup now fails and says which file; an archive that leaves a file out is never handed over as whole.

- [#153](https://github.com/rullopat/bazilion/pull/153) [`539a0a8`](https://github.com/rullopat/bazilion/commit/539a0a84f92fded57a77661fcc8d2e2f02fb63be) Thanks [@rullopat](https://github.com/rullopat)! - **An Agent's browser no longer opens a debugging port.** Before, each Agent's Chrome listened on a port of this computer that answered anyone: another user of the same computer could attach to it and use its pages and logins, and the Security guide advised switching the browser off on a shared computer. The daemon now drives the browser over a pipe, and the one address it opens for that answers only to a secret that never leaves its memory.

- [#153](https://github.com/rullopat/bazilion/pull/153) [`539a0a8`](https://github.com/rullopat/bazilion/commit/539a0a84f92fded57a77661fcc8d2e2f02fb63be) Thanks [@rullopat](https://github.com/rullopat)! - **A private way to report a vulnerability.** `SECURITY.md` says how: the repository's **Security** tab, **Report a vulnerability**, which only the maintainers read.

## 0.70.1

### Patch Changes

- [#151](https://github.com/rullopat/bazilion/pull/151) [`4d693bb`](https://github.com/rullopat/bazilion/commit/4d693bb2e7feaf16b83b93859257fc243af57098) Thanks [@rullopat](https://github.com/rullopat)! - **Making a Team asks whether it reads About you.** The switch could be set only after a Team was made, so a Team for someone else's work was told About you until you opened its card. **Create a Team** now has **Read About you**, on unless you turn it off, and `bazilion team add` takes `--no-about-you`. A Team template keeps the switch: saved from a Team it is as that Team is, its page has it, and a Team made from it starts that way; the dialog that uses a template, and `bazilion team-template spawn --about-you` or `--no-about-you`, say otherwise for one Team. The templates there are go on making Teams that read About you, and a template replaced by a document that does not say keeps its switch. Against a daemon from before 0.70.1, the CLI turns the switch off itself after making the Team, or says that it could not. The database moves to schema 8.

- [#151](https://github.com/rullopat/bazilion/pull/151) [`4d693bb`](https://github.com/rullopat/bazilion/commit/4d693bb2e7feaf16b83b93859257fc243af57098) Thanks [@rullopat](https://github.com/rullopat)! - **Setup pages no longer ask for what is closed during first run.** Before a model works and it is said where commands run, the daemon answers only what Setup needs. **Setup → Tools** asked for the list of Agents all the same, and its card **Commands allowed without asking** said "That did not work." in place of "None yet": it now asks for the Agents only when there are rules to name them for, and lists the rules also when it cannot. The voices of a speech model chosen under **Setup → Models** can be listed then. The page header waits for first run before asking for the Attention count, the live feed and the lists of **Jump to**, which filled the browser's console with refusals.

## 0.70.0

### Minor Changes

- [#149](https://github.com/rullopat/bazilion/pull/149) [`ec1385d`](https://github.com/rullopat/bazilion/commit/ec1385daa1e16c44523e7d9544d92356d7c2c61f) Thanks [@rullopat](https://github.com/rullopat)! - **About you, written once for every Team.** What your Agents are told about you was one USER.md per Team. **Setup → About you** (`bazilion about-you`) now holds what is true of you everywhere, and the Agents of every Team read it on every turn; each Team keeps its own notes beside it (**About you in this Team**), for your role there. What an Agent learns about you in one Team goes to About you and reaches the others. A Team that works for someone else can leave About you out, with the switch **Read About you** or `bazilion team about-you <team> off`. On the upgrade the USER.md of the Default Team (the one with the ID `default`) becomes About you, and every other Team keeps its text as its notes. The database moves to schema 7.

- [#149](https://github.com/rullopat/bazilion/pull/149) [`ec1385d`](https://github.com/rullopat/bazilion/commit/ec1385daa1e16c44523e7d9544d92356d7c2c61f) Thanks [@rullopat](https://github.com/rullopat)! - **Agents write skills for themselves.** When an Agent has worked out how to do something that will come back (a deploy, a report, the quirks of an API), it writes that down as a skill with the new `skill_write` tool, on your word ("remember how to do this") or on its own, and its next turn has it. Nobody is asked first: this is what replaces the reviewed learning removed in 0.66.0. The skill is its author's alone: you attach it to another Agent as any skill, and from then on only you change it; templates that take all skills leave it out, and an Agent cannot write under a name another Agent or a template already points at. It passes the scan imported skills get, and one with findings is not saved. The conversation says **Wrote the skill**; **Manage → Skills** says which skills an Agent wrote, who and when, and **Read and edit…** there opens any skill's `SKILL.md` (`bazilion skill show` and `skill set`). Removing a skill now detaches it from every Agent that had it.

## 0.69.0

### Minor Changes

- [#146](https://github.com/rullopat/bazilion/pull/146) [`ae7ece9`](https://github.com/rullopat/bazilion/commit/ae7ece902400ab50a5bf9001c79eaaab7da7c765) Thanks [@rullopat](https://github.com/rullopat)! - **First run asks where commands run.** A new installation used to run its Agents' commands on your computer without having said so. After the provider is connected, the first-run page now asks: **On this computer** (as you, with nothing isolated) or **In a Docker container** (a fresh container without network for every command), with what Docker would meet on this computer. Nothing is chosen for you, and until it is said no Agent can be made: the API answers only the Setup routes, as before a provider works. From a terminal, `bazilion provider connect` says what is left and `bazilion config set BAZILION_BASH_SANDBOX docker` (or `off`) answers it. A home that already has Agents is not asked: what it lived with (this computer) is stored when 0.69.0 first starts on it. Once said, the setting can be changed but not removed, and a place named only in the daemon's environment is stored too, so that a later start without it does not fall back to your computer. A new **Security** guide, linked from the question, says what Bazilion protects and what it does not.

- [#146](https://github.com/rullopat/bazilion/pull/146) [`ae7ece9`](https://github.com/rullopat/bazilion/commit/ae7ece902400ab50a5bf9001c79eaaab7da7c765) Thanks [@rullopat](https://github.com/rullopat)! - **The bootstrap token can be replaced.** The token in `auth.json` could not be revoked, and the saved keys are encrypted with it, so one that leaked had no fix. **Replace** on its row under **Setup → Access**, or `bazilion token replace`, writes a new one to `auth.json`: the old one stops signing in at once, the browsers signed in with it are signed out (other than the one that asked), and every saved secret is encrypted again with the new one. The file and the database change together or not at all, also across a power cut, and a backup always holds the `auth.json` its database goes with. The `auth.json` from before is kept in `upgrades/`, for the database copies made until then.

### Patch Changes

- [#146](https://github.com/rullopat/bazilion/pull/146) [`ae7ece9`](https://github.com/rullopat/bazilion/commit/ae7ece902400ab50a5bf9001c79eaaab7da7c765) Thanks [@rullopat](https://github.com/rullopat)! - **The Bazilion home is closed to the other users of the computer.** It was meant to be yours alone (mode 700), but a new home got the mode of any new folder, so other users of the same computer could list it and read what is not closed file by file: Agent documents, Team workspaces, skills. `auth.json`, the database and the conversations were closed already. A new home is now made closed, and an existing one is closed once, the first time 0.69.0 starts on it, with a line in the log; a home you open again afterwards on purpose is left as you made it.

## 0.68.0

### Minor Changes

- [#144](https://github.com/rullopat/bazilion/pull/144) [`32cc7b4`](https://github.com/rullopat/bazilion/commit/32cc7b41dfe63ece25551cce33023bbdc7cd94b6) Thanks [@rullopat](https://github.com/rullopat)! - **Bazilion in the background on Linux.** `bazilion service install` makes a systemd service of yours that runs Bazilion from login on and again when it fails, as the Bazilion app does on macOS. `bazilion service status` and `bazilion service remove` say how it is and take it away, and `bazilion open` starts it when it is stopped. The one-line installer sets it up where systemd runs services for your user, and says how to start Bazilion elsewhere.

- [#144](https://github.com/rullopat/bazilion/pull/144) [`32cc7b4`](https://github.com/rullopat/bazilion/commit/32cc7b41dfe63ece25551cce33023bbdc7cd94b6) Thanks [@rullopat](https://github.com/rullopat)! - **Bazilion says when a newer release is out, and updates itself.** When it starts and once a day it asks the npm registry for the latest release; **Update** then shows at the top of every page and on the Version card of **Setup → System**, with a link to What's new. **Update now** there, or `bazilion update` in a terminal, waits for the turns that are running, installs the release and starts Bazilion again, in about a minute; open pages say that Bazilion is updating and come back by themselves. A release that does not start is replaced by the one before, with the database as it was. Where Bazilion cannot replace itself (a source checkout, an install that needs `sudo`, a daemon started with `bazilion serve`) it says why and gives the command. **Look for new releases** on the card, or `BAZILION_UPDATE_CHECK`, switches the look off; nothing is installed by itself.

### Patch Changes

- [#144](https://github.com/rullopat/bazilion/pull/144) [`32cc7b4`](https://github.com/rullopat/bazilion/commit/32cc7b41dfe63ece25551cce33023bbdc7cd94b6) Thanks [@rullopat](https://github.com/rullopat)! - **`bazilion dashboard` waits for a daemon that is still starting, says at once when it has ended, and ends when the daemon does.** It used to give up after twenty seconds either way: too long for a daemon that had already failed, and too short for one upgrading a large database. And when the daemon died while the web UI ran on, it kept running with nothing behind the pages: now it stops the web UI and ends, so the Bazilion app's service, or the Linux service, starts both again. A stop that comes while Bazilion is still starting stops what was started so far. The Bazilion app's service gives Bazilion a minute to stop, as the Linux service does, in place of launchd's twenty seconds.

## 0.67.0

### Minor Changes

- [#141](https://github.com/rullopat/bazilion/pull/141) [`b7bd37b`](https://github.com/rullopat/bazilion/commit/b7bd37bdd9d9fd6d1d55c501e730db58ad4dd86f) Thanks [@rullopat](https://github.com/rullopat)! - **AGENTS.md and TOOLS.md removed from Agents and templates.** Both were in every Agent's instructions on every turn and mostly repeated its `SOUL.md` and Bazilion's own instructions. `SOUL.md` now holds who an Agent is and how it works: the role you give it at the top, its personality and boundaries, and the rules you give it under **How you work**. When the daemon starts it moves into `SOUL.md` what the two files said that the built-in defaults did not, roles and approved lessons included, and keeps the old files in `upgrades/agent-files-<time>/`. An Agent with a Telegram topic is told how its replies read there. `bazilion profile create` no longer takes `--agents-file`, `--skip-agents`, `--tools-file` or `--skip-tools`. A project's `AGENTS.md` in the Team workspace is read as before.

- [#141](https://github.com/rullopat/bazilion/pull/141) [`b7bd37b`](https://github.com/rullopat/bazilion/commit/b7bd37bdd9d9fd6d1d55c501e730db58ad4dd86f) Thanks [@rullopat](https://github.com/rullopat)! - **An Agent changes one passage of its SOUL.md.** The new `home_edit` tool replaces one passage of an Agent's `SOUL.md` or `IDENTITY.md`, or adds to the end, so a rule you give it goes under **How you work** without the rest of the file being rewritten. `home_write`, which replaces a whole file, says to prefer it.

- [#141](https://github.com/rullopat/bazilion/pull/141) [`b7bd37b`](https://github.com/rullopat/bazilion/commit/b7bd37bdd9d9fd6d1d55c501e730db58ad4dd86f) Thanks [@rullopat](https://github.com/rullopat)! - **Background job logs without secrets.** A background job's output now reaches its `output.log` through the daemon with the saved API keys and the Agent's own secrets replaced by `[REDACTED]`, as a command's output in a turn is, so the file in the home never holds them, even when a value is printed in two pieces. Output that waits for an answer, such as a prompt, shows at once: the turn's output and the job's hold back only an ending that could be the start of a secret. A job ends when its command does; what a process it started in the background still prints is added afterwards.

- [#141](https://github.com/rullopat/bazilion/pull/141) [`b7bd37b`](https://github.com/rullopat/bazilion/commit/b7bd37bdd9d9fd6d1d55c501e730db58ad4dd86f) Thanks [@rullopat](https://github.com/rullopat)! - **Search posts on X.** With an xAI key saved under Models, Agents get `x_search`: xAI searches X, reads the posts and answers from them, and the Agent gets the answer, the links of the posts it cites and how many it read (xAI bills by them). It narrows by accounts (`handles` or `exclude_handles`) and by days. **Posts on X** on the Web search card turns it off; **X search model** picks the Grok model (`grok-4.7` by default).

### Patch Changes

- [#141](https://github.com/rullopat/bazilion/pull/141) [`b7bd37b`](https://github.com/rullopat/bazilion/commit/b7bd37bdd9d9fd6d1d55c501e730db58ad4dd86f) Thanks [@rullopat](https://github.com/rullopat)! - **Embedded Pi 1.7.0:** the AI, agent, coding-agent and MCP packages move together to 1.7.0. With it, Kimi K3.1 and GLM 5.3 on Amazon Bedrock follow the thinking level you chose, and Kimi K3 turns on Bedrock no longer fail after the first. On GitHub Copilot, Claude 5.x and GPT-6 keep their prompt cache when the thinking level changes, and models on the completions API keep their reasoning between turns. Qwen Token Plan Individual offers `qwen4-max` in place of the retired `qwen4-max-preview`.

## 0.66.0

### Minor Changes

- [#139](https://github.com/rullopat/bazilion/pull/139) [`3ac5d00`](https://github.com/rullopat/bazilion/commit/3ac5d0078e1c658a657deef5dc5b879877085988) Thanks [@rullopat](https://github.com/rullopat)! - **Which browser, chosen in the conversation.** The browser setting is now the default (an Agent's own browser unless you change it), and you tell an Agent in a conversation to "use my Chrome" or "use your own browser": it switches with the new `browser_use` tool for the rest of that conversation. Moving to your Chrome asks you first, in the conversation and on Telegram, unless your Chrome is already the default; where nobody can answer, it is refused. The Agent's Browser panel names the browser it is using.

- [#139](https://github.com/rullopat/bazilion/pull/139) [`3ac5d00`](https://github.com/rullopat/bazilion/commit/3ac5d0078e1c658a657deef5dc5b879877085988) Thanks [@rullopat](https://github.com/rullopat)! - **When each message was sent.** Every message in a conversation shows its time under it, as in a messaging app (point at it for the whole date), and a line before the first message of each day says **Today**, **Yesterday**, the weekday or the date, in your browser's language and time zone.

- [#139](https://github.com/rullopat/bazilion/pull/139) [`3ac5d00`](https://github.com/rullopat/bazilion/commit/3ac5d0078e1c658a657deef5dc5b879877085988) Thanks [@rullopat](https://github.com/rullopat)! - **Reviewed learning removed.** It was off unless switched on per Agent, and when on it saw only the selected conversation and never what an Agent's tools did. The **Learning** row and sheet, `bazilion agent review-config|review|reviews|lessons|lesson`, its routes, its two kinds of Attention item and Google Vertex's explicit credentials JSON (used only by reviews) are gone. Upgrading keeps the lessons you approved for one Agent: they are added to its `AGENTS.md`, so it keeps following them. Team lessons stay notes in the Team's memory. Skills Agents write for themselves are planned as its replacement.

- [#139](https://github.com/rullopat/bazilion/pull/139) [`3ac5d00`](https://github.com/rullopat/bazilion/commit/3ac5d0078e1c658a657deef5dc5b879877085988) Thanks [@rullopat](https://github.com/rullopat)! - **Tool search and Code Mode.** Agents no longer get every MCP tool up front: the prompt lists each connection with how many tools it has, and the Agent loads the ones a task needs with `tool_search`; they stay loaded for the rest of the conversation. With `codemode` the Agent runs one short JavaScript script, in a sandbox with no network or files, that calls several of its tools (MCP tools included, loaded or not) and hands back only what matters. Both are Pi's own tools. The conversation shows **Ran a script** with the calls it made and their state, and the files they saved; a dangerous command or a tool that asks first still waits for you inside a script, and questions to you are never asked from one.

### Patch Changes

- [#139](https://github.com/rullopat/bazilion/pull/139) [`3ac5d00`](https://github.com/rullopat/bazilion/commit/3ac5d0078e1c658a657deef5dc5b879877085988) Thanks [@rullopat](https://github.com/rullopat)! - **Add an Agent from Jump to, chosen quickly.** Picking **Add an Agent** in Jump to before its lists had arrived opened a dialog with no Team and no template to choose from, because closing the palette stopped loading them. The dialog now waits for the lists and opens on the Team in view, an Agent added a moment before included.

- [#139](https://github.com/rullopat/bazilion/pull/139) [`3ac5d00`](https://github.com/rullopat/bazilion/commit/3ac5d0078e1c658a657deef5dc5b879877085988) Thanks [@rullopat](https://github.com/rullopat)! - **No credentials in a long output's file.** When a command's output is too long to show whole, Pi writes all of it to a file in the system's temporary folder, and until now that file kept any credential the command printed. A command's output now loses the turn's credentials as it arrives, before anything sees it, so the model, the live output and that file all hold `[REDACTED]` instead; a script's long output file is cleaned the same way when the script returns.

## 0.65.1

### Patch Changes

- [#137](https://github.com/rullopat/bazilion/pull/137) [`a0c3745`](https://github.com/rullopat/bazilion/commit/a0c3745e3d8098c76ecb00060070e0ad3b16b111) Thanks [@rullopat](https://github.com/rullopat)! - **A tab open across an upgrade now says so, and the list's controls are easier to find.** After an upgrade, a Bazilion tab that stayed open showed the old interface until a full browser reload, and **Retry** on the "Could not load this page" screen kept the old page. Now every answer of the web server says which build it comes from: an older tab shows **Bazilion was updated** with **Reload** (at the latest when its live updates come back after the restart), and **Retry** reloads the whole page. What you typed and did not send is kept for the tab across a reload. In the list on the left, the width handle is always visible as a faint line with a grip at its middle, and a grip shows on a Team or Agent row you point at, to drag it into place.

## 0.65.0

### Minor Changes

- [#135](https://github.com/rullopat/bazilion/pull/135) [`bb70465`](https://github.com/rullopat/bazilion/commit/bb70465fdd5996505143f1e31de8f76d07d681a5) Thanks [@rullopat](https://github.com/rullopat)! - **The Agent works in the workspace with you.** It can open a place for you (`screen`): the Changes or Files tab after it changed or made files, a full-width view, its schedules or jobs, in the browser tabs that show its conversation, never in a tab showing something else. It can switch the theme when you ask (`theme`). For a long task it keeps one progress card in the conversation (`progress`), updated as steps start, finish or fail, which is one edited message on Telegram. And it can show a small HTML page or SVG drawing right in the chat (`canvas`), a chart or a table, in a sealed frame that runs its scripts but has no network and no access to Bazilion; HTML and SVG files it delivers show the same way instead of only downloading, with a button for full size.

- [#135](https://github.com/rullopat/bazilion/pull/135) [`bb70465`](https://github.com/rullopat/bazilion/commit/bb70465fdd5996505143f1e31de8f76d07d681a5) Thanks [@rullopat](https://github.com/rullopat)! - **Your order and width for the list, and messages that show at once.** Drag a Team by its header, or an Agent within its Team, to put the list on the left in your order, or use Move up and Move down in their menus; the order is kept in Bazilion, so every browser, Manage and `bazilion team list` / `agent list` show it, and `bazilion team order` and `bazilion agent order` set it from a terminal. Drag the list's right edge to make it wider or narrower; each browser keeps its width. What arrives in the open conversation from elsewhere, a teammate's message, Telegram, a schedule or a follow-up, now shows at once, also while that turn still runs, and flashes for a moment, instead of waiting behind "Show it"; if you had scrolled up, **New messages ↓** takes you down. A teammate's message shows open, with who wrote it and its text. The upgrade numbers your Teams and Agents in the order they had and keeps everything else as it was.

- [#135](https://github.com/rullopat/bazilion/pull/135) [`bb70465`](https://github.com/rullopat/bazilion/commit/bb70465fdd5996505143f1e31de8f76d07d681a5) Thanks [@rullopat](https://github.com/rullopat)! - **Agents talk, and you can dictate.** The new **Speech** card chooses a voice model (ElevenLabs Eleven v4, Gemini 3.8 Flash TTS, xAI Grok Voice or MiniMax Speech 2.8 HD) and one of its voices, with a sample to hear. Agents then have `speak`, which saves the audio and sends it to Telegram as a voice note; every Agent message in the web chat has a speaker button that reads it aloud, prose only; and a voice note you send on Telegram is answered by a voice note too. With a **Transcription** model chosen, the microphone beside the paperclip dictates into the message field, and Agents have `transcribe` for audio and video files in their workspace, with the time of each line where the model gives one. Transcription now also runs through Gemini 3.5 Transcribe, xAI Grok Voice Transcribe 2.0, Groq Whisper Large v3 Turbo, Mistral Voxtral and ElevenLabs Scribe v3. `bazilion speech voices` lists the voices and `bazilion speech say` reads text into a file.

- [#135](https://github.com/rullopat/bazilion/pull/135) [`bb70465`](https://github.com/rullopat/bazilion/commit/bb70465fdd5996505143f1e31de8f76d07d681a5) Thanks [@rullopat](https://github.com/rullopat)! - **Agents make videos, music and sound effects.** Choose a model on the new **Video** and **Music and sound** cards under Setup → Models: Grok Imagine Video 1.5 (xAI), Gemini Omni Flash (Google) or MiniMax H3 for video; ElevenLabs (music and sound effects) or Lyria 3.5 (Google, music with lyrics) for sound. Agents then have `video_generate`, which makes a clip of a few seconds with sound from a prompt or from a picture as the first frame and always runs in the background, waking the Agent when the video is saved; and `audio_generate`, for a song, a jingle, background music or a sound effect, which waits or runs in the background. What they make plays in the chat and under Files, which has Video and Audio kinds, and goes to a bound Agent's Telegram topic as a video or audio. **ElevenLabs** is a new account under Add a provider: a key for media only, with no chat models. `bazilion config set BAZILION_VIDEO_MODEL …` and `BAZILION_AUDIO_MODEL …` set them from a terminal. OpenAI's Sora and Google's Veo are not offered: both were shut down by their providers.

## 0.64.0

### Minor Changes

- [#133](https://github.com/rullopat/bazilion/pull/133) [`a7ad4b4`](https://github.com/rullopat/bazilion/commit/a7ad4b4e549396fcee7ab567b2f721312eb69dee) Thanks [@rullopat](https://github.com/rullopat)! - **Agents set their own schedules.** Ask an Agent "remind me on Friday at nine", "check the deploy again in two hours" or "summarise the inbox every morning", in chat or on Telegram, and it sets the schedule itself with `schedule_add`: once at a time, every few minutes, or a cron expression, together with the note it gets when the time comes. The schedule runs in the conversation it was set in, and the Agent's turn says that it set it. `schedule_list` shows the Agent all its schedules and who set each; `schedule_remove` removes only its own. Schedules can now run once: the Schedules sheet has **Once** with a day and a time, `bazilion trigger add` takes `--at "YYYY-MM-DD HH:MM"`, and a one-time schedule shows as done once it has run. You can change any schedule, whoever set it: **Change…** in the Schedules sheet or `bazilion trigger edit <id>` with a new message or timing. Schedules an Agent set are marked with its name in the sheet and `set by the agent` in `bazilion trigger list`. The upgrade adds the new fields to your schedules and keeps every schedule and its runs.

- [#133](https://github.com/rullopat/bazilion/pull/133) [`a7ad4b4`](https://github.com/rullopat/bazilion/commit/a7ad4b4e549396fcee7ab567b2f721312eb69dee) Thanks [@rullopat](https://github.com/rullopat)! - **Secrets an Agent asks for, kept out of the conversation.** When an Agent needs an API token or a password, it asks for it by name with `secret_request` instead of having you paste it into the chat. On the web you get a card with a masked field (**Store**, or **Decline** with a note); on Telegram, which cannot mask a message, a link to it and **Decline**; in a terminal, `bazilion agent secret set <agent> <NAME>` reads it without echo (`--from-file` for a key file). The Agent is told only that it was stored or declined. Its commands get the secret as an environment variable of that name, on the host and in Docker, and `web_fetch` takes request headers, filling in `{{secret:NAME}}` only for the hosts the secret was given for, over https, and dropping the Agent's headers on a redirect to another site. Tool output (with its details) and a turn’s own message, such as a background job’s end, now reach the model and the transcript with these secrets, and Bazilion’s own credentials, taken out. Each Agent's secrets are encrypted with Bazilion's own keys, listed (never shown) on its new **Secrets** sheet with **Replace** and **Remove**, and in `bazilion agent secret list|set|rm`; they are deleted with the Agent. Nothing changes in the database's schema.

- [#133](https://github.com/rullopat/bazilion/pull/133) [`a7ad4b4`](https://github.com/rullopat/bazilion/commit/a7ad4b4e549396fcee7ab567b2f721312eb69dee) Thanks [@rullopat](https://github.com/rullopat)! - **Helpers: short runs of the same Agent.** An Agent can split its work: `helper_start` runs another turn of the same Agent on one self-contained task, in a conversation of its own, beside its own turn, and answers at once with the helper's id; several run at once. `helper_wait` waits for their answers, showing what each one is doing as live output under the call, and `helper_stop` ends one. A helper has the Agent's tools except the helper tools and the ones that ask you something, so it cannot start helpers of its own; what it delivers or schedules belongs to the conversation that started it. An answer that comes after the Agent's turn ended starts a turn of its own there, and stopping the Agent's turn stops its helpers. The Agent's new **Helpers** sheet lists them with **Stop** and **Open** (its conversation), the panel counts the ones working, and `bazilion agent helpers <agent> [--stop <id>|all]` lists and stops them. Each helper's conversation counts in Usage under its Agent.

- [#133](https://github.com/rullopat/bazilion/pull/133) [`a7ad4b4`](https://github.com/rullopat/bazilion/commit/a7ad4b4e549396fcee7ab567b2f721312eb69dee) Thanks [@rullopat](https://github.com/rullopat)! - **Pictures, PDFs and voice notes an Agent can read.** `view_image` shows the model several pictures at once: files in the workspace or uploads, pictures on the web (through the same guard as `web_fetch`) and the Agent's saved results, PNG, JPEG, GIF or WebP. `pdf_read` gives a PDF's text page by page (`pages` such as `2-5`), in parts for a long one, and marks a page without text, such as a scan. Both work in Docker as well as on the host. Voice notes on Telegram, and audio files you attach in a chat, are turned into words before the turn when you choose a model under the new **Transcription** card on **Setup → Models** (GPT Transcribe, through an OpenAI API key; `bazilion config set BAZILION_TRANSCRIPTION_MODEL openai:gpt-transcribe`): the Agent gets the words and the file. Transcription is off by default, and then the Agent gets the file as before.

## 0.63.0

### Minor Changes

- [#130](https://github.com/rullopat/bazilion/pull/130) [`6db5cc8`](https://github.com/rullopat/bazilion/commit/6db5cc82fb4e0c790b0c7ddc856fd8307b39f119) Thanks [@rullopat](https://github.com/rullopat)! - **Commands that keep running, approvals that remember, file tools in Docker.** An Agent can start a command in the background (`bash` with `background: true`): a dev server, a watcher, a long build. The daemon keeps it past the turn, the Agent reads its output, types into it, interrupts or stops it (`job_output`, `job_input`, `job_stop`, `job_list`), and when it ends the Agent is woken in the conversation that started it with how it ended. **Background jobs** in the Agent's panel and `bazilion job list|show|stop` show them, with Stop. A dangerous command can now be allowed for good: **Always for this Agent** (on the card, `a` in a terminal chat, **Always** on Telegram) keeps a rule for its beginning, such as `git push`, for single simple commands; the rules are on the Tools page and in `bazilion approval rules|rm`. **Dangerous commands** on the Commands card gains **A review model first**: the Command review model on the Models page allows, refuses or passes each one to you. In Docker mode `read`, `write`, `edit`, `grep`, `find` and `ls` now work on the container's paths, and `apply_patch` applies one patch across several files in both modes. Upgrading adds one table; the daemon migrates the home when it starts.

- [#130](https://github.com/rullopat/bazilion/pull/130) [`6db5cc8`](https://github.com/rullopat/bazilion/commit/6db5cc82fb4e0c790b0c7ddc856fd8307b39f119) Thanks [@rullopat](https://github.com/rullopat)! - **Upgrades keep your home.** A release with a new database schema used to refuse an existing home, and the only way on was a reset. Now the daemon upgrades the database when it starts. It first copies the database to `upgrades/` in the home, then applies the release's migrations in one transaction, which commits only when the result matches the new schema; a failed upgrade changes nothing. Homes from 0.26.0 to 0.62.0 are recognised and upgraded from there. A home that a later release has already upgraded is refused, with the way back (put the kept copy back) instead of reset advice. `bazilion backup restore` now takes backups from earlier releases, which the daemon upgrades when it next starts. Backups leave `upgrades/` out, and `bazilion uninstall` deletes it.

- [#130](https://github.com/rullopat/bazilion/pull/130) [`6db5cc8`](https://github.com/rullopat/bazilion/commit/6db5cc82fb4e0c790b0c7ddc856fd8307b39f119) Thanks [@rullopat](https://github.com/rullopat)! - **Questions in one card, quiet messages, recall across conversations, pictures from pictures.** An Agent can ask several questions in one card, and a question can let you pick several choices; on the web you answer them together, in a terminal one by one, on Telegram each has its own message, and `bazilion question answer` takes one `--answer` per question. It can also ask you to do something only you can do, such as signing in or confirming in your bank's app: the card says why and what to do, the Agent ends its turn, and your **Done** or **Can't** (`--done`, `--cannot`, with a note) starts its next one in the same conversation. Agents can send each other quiet messages that wait in the inbox without starting a turn, and wait for several replies at once. `recall` searches and reads the Agent's other conversations too. `image_generate` can start from pictures in the workspace or uploads (an edit, a variation, a style), and can make a picture in the background, waking the Agent to show it when it is ready.

- [#130](https://github.com/rullopat/bazilion/pull/130) [`6db5cc8`](https://github.com/rullopat/bazilion/commit/6db5cc82fb4e0c790b0c7ddc856fd8307b39f119) Thanks [@rullopat](https://github.com/rullopat)! - **Search filters, long pages kept whole, a browser for checking web apps.** `web_search` takes filters: how recent (`freshness`, or `after` and `before`), which sites to keep or leave out, a country and a language; each backend applies what it can and the result names the rest. **Tavily** and **Exa** join Brave, SearXNG and the model's own search on the Web search card, and Automatic tries them after Brave and SearXNG. A search repeated in a turn is not sent again. A page longer than what `web_fetch` returns is saved whole with the Agent's uploads, and the Agent is told where, to read the rest. In the browser, `browser_errors`, `browser_network` (now with a filter and failed requests), `browser_text`, `browser_wait`, `browser_emulate` (a phone, dark mode, a locale, a time zone) and screenshots of one element help check a web app; `browser_pdf` saves a page as a PDF, and files a page downloads in an Agent's own browser are now saved with its uploads instead of being refused.

### Patch Changes

- [#130](https://github.com/rullopat/bazilion/pull/130) [`6db5cc8`](https://github.com/rullopat/bazilion/commit/6db5cc82fb4e0c790b0c7ddc856fd8307b39f119) Thanks [@rullopat](https://github.com/rullopat)! - **Embedded Pi 1.6.1:** the AI, agent, coding-agent and MCP packages move together to 1.6.1. With it, more temporary provider failures are retried, ChatGPT GPT-6 turns start at the thinking level you chose instead of medium, very long conversations load again, and MCP servers that answer request ids as strings no longer time out. Files in an MCP tool's result now reach the Agent: text files as text, and others, such as a PDF, saved with its uploads with their path given, where they used to be left out.

## 0.62.0

### Minor Changes

- [#127](https://github.com/rullopat/bazilion/pull/127) [`24d6000`](https://github.com/rullopat/bazilion/commit/24d60003974322df03576a4287c9ce586971fae2) Thanks [@rullopat](https://github.com/rullopat)! - **Agents can work together as long as the work needs: exchanges between them have no length limit.** A chain of messages used to stop after eight replies, even when it was real work. Now an exchange stops only when its Agents go round in circles (one sends another the same message again: it is not delivered, and the Agent is told to tell you where things stand) or when you stop it. A woken Agent also reads the exchange so far and ends it when it no longer moves the first request forward. While an exchange goes on, the Connections tab shows it under **Going on now**, with how many messages, since when and what it has used, and a **Stop** button; `bazilion inbox exchanges <team>` and `bazilion inbox stop <exchange>` do the same. The **Messages between Agents** setting is gone, and `bazilion inbox loop-breaks` is now `bazilion inbox stopped`.

- [#127](https://github.com/rullopat/bazilion/pull/127) [`24d6000`](https://github.com/rullopat/bazilion/commit/24d60003974322df03576a4287c9ce586971fae2) Thanks [@rullopat](https://github.com/rullopat)! - **A model's context window is never assumed: the server says it, or you set it.** Every local model was taken to read 32,768 tokens, whatever it was loaded with. On a 32k llama.cpp server that made Bazilion summarize the conversation again on every turn, so the engine's prompt cache never held, and replies stopped a few seconds in for lack of room. Now each turn asks the server: llama.cpp, LM Studio 0.4 or later and Ollama all say the window a loaded model has. When the server does not say (an LM Studio or Ollama model not loaded yet, or a hosted model the catalog does not know), set the window on the model's row on the Models page, or with `bazilion provider window <provider:model> <tokens>`. A turn on a model whose window nothing says is refused at once, saying where to set it. Summaries are sized to the window, keeping at most a quarter of a small one, and a reply may use what the window leaves instead of 4,096 tokens.

- [#127](https://github.com/rullopat/bazilion/pull/127) [`24d6000`](https://github.com/rullopat/bazilion/commit/24d60003974322df03576a4287c9ce586971fae2) Thanks [@rullopat](https://github.com/rullopat)! - **Setup → System says which Bazilion release is running.** Its first card shows the version the daemon runs, and `bazilion doctor` prints it on its first line. After an upgrade, that is the version actually serving you, which may differ from the `bazilion` command until Bazilion restarts.

## 0.61.0

### Minor Changes

- [#123](https://github.com/rullopat/bazilion/pull/123) [`2af5a21`](https://github.com/rullopat/bazilion/commit/2af5a21cc5f6a42fcc3aca1953b185cb6e937f20) Thanks [@rullopat](https://github.com/rullopat)! - **Install Bazilion with one line and nothing else, and on a Mac open it like any app.** `curl -fsSL https://bazilion.com/install.sh | bash` now brings its own Node.js (checked against nodejs.org's checksums) and installs Bazilion for your user, without Volta, shell changes or a password. On macOS it also adds the **Bazilion** app to Applications, keeps Bazilion running in the background from login on, and opens it in your browser already signed in. New commands: `bazilion app install|remove|status` and `bazilion open`. `bazilion dashboard` and `bazilion open` sign the browser in with a one-time link, so the token is needed only on other devices. Also: a browser test's cleanup no longer fails now and then on macOS (it waits for Chrome to close before removing its folder).

## 0.60.1

### Patch Changes

- [#121](https://github.com/rullopat/bazilion/pull/121) [`c48c441`](https://github.com/rullopat/bazilion/commit/c48c441776c4666859091dab3a399a00bdf15640) Thanks [@rullopat](https://github.com/rullopat)! - **An Agent tells you what a teammate brought back.** When a teammate answered work an Agent had handed out, the Agent was told "no response is required", and it sometimes ended its turn without a word. The answer then stayed in a closed teammate update, and the files it named never reached Files. Now the Agent still sends nothing back to the teammate, but tells you in a few lines what came back. It also delivers the files the reply names, so they show in Files.

## 0.60.0

### Minor Changes

- [#119](https://github.com/rullopat/bazilion/pull/119) [`0e72b3b`](https://github.com/rullopat/bazilion/commit/0e72b3b2a9a43f70f7af8d6a176b68e4b18af088) Thanks [@rullopat](https://github.com/rullopat)! - **The Agent can reread what a summary replaced.** When a long conversation is summarized, the summary is all the Agent reads of its older messages. A new `recall` tool lets it search those messages and read them in full, tool output included, when the summary leaves out a detail it needs: an exact value, a link, your own words. In the conversation the step shows as **Searched older messages for …** or **Reread older messages**.

## 0.59.0

### Minor Changes

- [#117](https://github.com/rullopat/bazilion/pull/117) [`3d70668`](https://github.com/rullopat/bazilion/commit/3d706684eb76fbbbb742428333a716780a80391a) Thanks [@rullopat](https://github.com/rullopat)! - **Long conversations keep working.** When a conversation nears the model's window, a turn summarizes older messages and keeps the recent ones as they are. Before, compaction ran only on `/compact`, so a full conversation cut every reply to a few words. A reply the full window would have cut is redone after the summary.

  **The whole conversation stays on the page.** Summarized messages stay above a divider: **Show the summary** shows what the Agent reads in their place. They also stay in an earlier conversation's view and in search. Editing the last message after a summary keeps the summary.

  **How full the window is.** The conversation bar shows `41K / 272K`, amber past 80%. `bazilion agent chat-context` prints the same figure.

  **Hand-offs that did not go out say so.** The hand-off card counts only messages that were sent, and marks a refused one `not sent`. It also finds a teammate addressed by name.

### Patch Changes

- [#117](https://github.com/rullopat/bazilion/pull/117) [`3d70668`](https://github.com/rullopat/bazilion/commit/3d706684eb76fbbbb742428333a716780a80391a) Thanks [@rullopat](https://github.com/rullopat)! - **Your own Chrome keeps its downloads while Agents work in it.** With browser attach on, your own tabs' downloads silently went nowhere: nothing was saved and nothing showed in Chrome's downloads list.

  - Playwright took the whole browser's downloads over, sending them to a temporary folder of its own that was deleted when the connection closed.
  - The refusal Bazilion set in an Agent's tab also applied to every other tab.

  Now only a download that starts in an Agent's tab is cancelled, and deleted if it finished first. Your tabs also keep their own color scheme: Playwright no longer emulates light mode and focus in them, only focus in the Agent's tabs.

## 0.58.2

### Patch Changes

- [#115](https://github.com/rullopat/bazilion/pull/115) [`3c87dab`](https://github.com/rullopat/bazilion/commit/3c87daba12f73723e269b55c096276f32c14f925) Thanks [@rullopat](https://github.com/rullopat)! - **Going to another Agent and back keeps where you were, in a tab that was open before the upgrade too.** 0.58.1 stopped the router from carrying a conversation's scroll position to the next Agent, but positions the router had already saved in a tab, which a reload keeps, still landed on every conversation. The router no longer restores scrolling in the workspace at all; each conversation keeps only its own place. Other pages still return to where they were on Back.

## 0.58.1

### Patch Changes

- [#113](https://github.com/rullopat/bazilion/pull/113) [`4b3cd40`](https://github.com/rullopat/bazilion/commit/4b3cd4061cccda164e15d797eb34866c70be9552) Thanks [@rullopat](https://github.com/rullopat)! - **Going to another Agent and back keeps where you were in the conversation.** The router's own scroll restoration put the last conversation's scroll position on the next one, after Bazilion had restored the right place. So an Agent opened where the previous one had been scrolled to, and coming back opened where the other Agent had been left. Each conversation now keeps only its own place.

## 0.58.0

### Minor Changes

- [#112](https://github.com/rullopat/bazilion/pull/112) [`d5c60ed`](https://github.com/rullopat/bazilion/commit/d5c60edb5122d639010cb91b412747d6a57af40c) Thanks [@rullopat](https://github.com/rullopat)! - **Connections say what they do.** A Team's modes are now **Everyone** (everyone can message everyone) and **Connections only**, in the panel, the map, the template editor, Manage and the CLI. An open Team's panel says its members need no connections and how many saved connections would apply if you switched. Drawing a connection between teammates of an open Team asks whether to switch the Team to Connections only, since it would otherwise change nothing.

  **Give an Agent its job when you add it.** **Add an Agent** has a **What is it for?** field (`bazilion agent spawn --role`). With a role the Agent starts working straight away: the role goes on top of its AGENTS.md, and it skips the first-run ritual that asks its name and purpose.

  **One name per Agent.** The name an Agent gave itself in IDENTITY.md shows next to its own in the list, the conversation header and Jump to (`Trip Planner · Juniper`) and in Manage (`calls itself Juniper`), and the Agent tab offers to make it its name. Teammates find each other by either name. Two Agents of one Team can no longer share a name, whatever its case: adding, renaming, moving or restoring one is refused with a clear message, and a Team template numbers a name that is taken.

  **A Team's day at a glance.** A Team's overview has **Today**: hand-offs and replies between its Agents, files delivered, conversations worked in, and the questions and approvals waiting, newest first. `bazilion team today <team>` prints the same.

  **Mail, calendars, chat and notes.** Setup → MCP has **Common connections** for Microsoft 365, Google Workspace, Slack and Notion, asking only for what each needs (`bazilion mcp presets`, `mcp add --preset`). A stdio server can have variables of its own, stored encrypted and given to that server only (**Variables** on its row, `--env`, `mcp set`). A tool whose name says it sends or changes something outside asks you first, like a risky command, in the chat, Telegram and Attention, and is refused in a turn nobody can answer. After **Test** you can tick or untick single tools (`mcp set --ask … --skip …`); every other tool keeps following the rule.

  **Smaller things.** **Changes** shows only for a Team whose folder is a Git repository, and the Team tab shows its folder behind **Show the folder**. Setup → System names a broken skill and where to fix it, and so does `bazilion doctor`. **Stop** says that it paused the follow-ups waiting behind the turn. Team templates say **Use**, not Spawn. The Mailbox's tool for trying a message from a teammate is folded at the bottom. A dialog that was just closed no longer takes the focus back from **Jump to** opened straight after it.

## 0.57.1

### Patch Changes

- [#108](https://github.com/rullopat/bazilion/pull/108) [`72cbd84`](https://github.com/rullopat/bazilion/commit/72cbd84c56cb9173ae6029ca16c35463c3e2f33e) Thanks [@rullopat](https://github.com/rullopat)! - A browser tab left open across an upgrade no longer shows "Could not load this page" with "Failed to fetch dynamically imported module" when it opens the Connections map or another part it had not loaded yet: it reloads itself once to get the new version, and otherwise says that Bazilion was updated and offers **Reload**. ⌘K or Ctrl+K pressed while a dialog is still closing opens **Jump to** again (0.57.0 ignored it then).

## 0.57.0

### Minor Changes

- [#106](https://github.com/rullopat/bazilion/pull/106) [`58663de`](https://github.com/rullopat/bazilion/commit/58663de774d0b6f94cee33f6c59eb97116dd4005) Thanks [@rullopat](https://github.com/rullopat)! - Polish and fixes. Agents know their teammates by name and id, and add teammates with `agent_create` when you ask; a new Agent's first-run ritual no longer answers a teammate's message. The conversation keeps its place and your unsent text when you go to another Agent and back, and Teams and Agents made from the CLI or by an Agent show up without a reload. Questions asked or answered elsewhere come and go in the open conversation, a finished turn no longer resets the view you are reading, long names no longer push the conversation bar's controls away, the side panel on a narrow screen closes with Escape, a stopped reply says so, and a Team whose folder is not a Git repository no longer logs a failed request.

## 0.56.0

### Minor Changes

- [#104](https://github.com/rullopat/bazilion/pull/104) [`bbc6a47`](https://github.com/rullopat/bazilion/commit/bbc6a477db82dc160f4aab40ff0e6290bf75295c) Thanks [@rullopat](https://github.com/rullopat)! - Usage and cost per day, Team, Agent, model and conversation; failed background turns in Attention; conversation search in Jump to and the CLI; when each schedule runs next; text previews for every kind of text file; and pictures and accessibility checks on CI.

## 0.55.0

### Minor Changes

- [#102](https://github.com/rullopat/bazilion/pull/102) [`8d4ce3a`](https://github.com/rullopat/bazilion/commit/8d4ce3a2363342bc2c2679b6bdbe7cd9f8463bbe) Thanks [@rullopat](https://github.com/rullopat)! - Live updates in the web UI, desktop notifications, commands to approve in Telegram, a waiting strip on a phone, browser tests, and Pi 1.6.0.

## 0.54.0

### Minor Changes

- [#100](https://github.com/rullopat/bazilion/pull/100) [`b6a189c`](https://github.com/rullopat/bazilion/commit/b6a189c19ed4c30bf986efc8fb4bc0659771438d) Thanks [@rullopat](https://github.com/rullopat)! - The changes picked in the UX walkthrough: one meaning of "needs you", an overview to open on, the workspace's sheets on the shared parts, one dropdown, a palette that acts, and keyboard shortcuts. No schema change; a 0.53 home opens as it is.

  - **Attention** lists an Agent's open question and command to approve first, with when each stops waiting, and **Answer** or **Decide** opens the conversation. The page keeps itself current, and so does the top bar's count, on every page. `bazilion attention list` shows them as `agent_question` and `command_approval`. They are never Telegram notifications.
  - **Waiting for you**: an Agent blocked on a question or a command reads `Waiting for you` in amber in the list, its step, the line under the conversation, Jump to and the Team; green `working` means it is working. `bazilion activity` says the same.
  - **The overview**: with nothing open, the workspace shows who is waiting for you, who is working, the Teams, the latest files and the Agents active last. The side panel stays closed until something is picked.
  - **The top bar**: Attention, Manage and Setup are three links; the theme and Log out are in the session menu at the end.
  - **Tab titles** name the page (`Mira · Launch — bazilion`) and count what waits for you (`(1) …`).
  - **Sheets**: schedules, learning, mailbox, skills, Telegram, browser, About you (USER.md), memory and a Team's settings are built from the Setup cards and fields. Schedules read as words (`Weekdays at 09:00`) and are added in a dialog with presets; learning has one switch, the model menu and one Save; the mailbox names Agents instead of showing ids; memory notes are listed by title and read formatted; skills switch on and off.
  - **USER.md**: a new Team's USER.md starts empty, and the Team tab invites you to write it; previews of USER.md and memory notes read as plain text. The About-you editor reads USER.md afresh when it opens, and a save made from text an Agent has since changed is refused (`PUT /api/teams/:id/user-md` takes an optional `expected`; 409 `user_md_changed`) instead of overwriting the Agent's lines. Its limit counts bytes, as the daemon does.
  - **One dropdown** everywhere, drawn like the model menu. The Agent tab saves a model or reasoning change at once, with **Undo**. The Files tab and gallery filter by kind and by whom in the same way.
  - **Jump to** lists Agents waiting for you first, then those working, then actions (a new conversation, add an Agent, switch the theme, the shortcuts), Agents by last activity, recent conversations, Teams, views and pages.
  - **Shortcuts**: `?` lists them; `/` writes to the open Agent; Alt+↑/↓ (⌥ on a Mac) opens the previous or next Agent; ⌘. or Ctrl+. shows or hides the side panel.
  - **Polish**: headings use the text face, except page titles and the Agent's name; one type scale; a new or deleted file opens in one column, and a new Markdown file has a Preview; the conversation header stays on one line; the panel's tabs scroll on a phone; **Edit** sits under your last message; a Team opened on its own does not list its members twice.
  - **Fixed**: Manage → Skills showed a skill with a scan finding one letter per line (0.53.0).

## 0.53.0

### Minor Changes

- [#98](https://github.com/rullopat/bazilion/pull/98) [`9ffef28`](https://github.com/rullopat/bazilion/commit/9ffef2855f8b2512dd7c636d53152587582e3179) Thanks [@rullopat](https://github.com/rullopat)! - Manage is redone on the shared parts: Agents, Teams, Agent templates, Team templates and Skills under one tab bar, each with its list first and creation in a dialog. No daemon, CLI or database change; a 0.52 home opens as it is.

  - **One section:** a Manage tab bar replaces the separate pages and the Templates sub-tabs. The Manage menu and Jump to name the five pages.
  - **Agents:** grouped by Team; find by name, creature or vibe; Current / Archived / All; each row says its template and the model it answers with (and when that model is not in Chat). Archive, Move to another Team and Delete are in the row's **⋯** menu; an archived Agent has **Restore**, and archiving shows a notice with Restore.
  - **Teams:** **Create a Team** asks for a name, makes the ID from it, and asks where the files are: a new folder, or a project folder to link to. Rows show the members; **Remove** is disabled, with the reason, while a Team has Agents.
  - **Agent templates:** **New Agent template** creates from the built-in files and opens the template. Its page has a **Settings** card (name, default model, skills) and a **Files** card (SOUL, IDENTITY, BOOTSTRAP, AGENTS, TOOLS, one at a time; one Save for every changed file; a missing optional file can be added). A banner says when the default model is not in Chat. Rows say who uses a template; **Delete** is disabled while an Agent or a Team template uses it, which the daemon refused before.
  - **Team templates:** a roster preview per row, **Spawn** from the list and **Spawn this Team** from the page; the spawn dialog asks for a new Team or one that exists. The roster editor uses the shared parts and says Agents and connections, not slots and allow edges.
  - **Skills:** **Import skills** opens a dialog (OpenClaw, a folder, a ZIP file); a risky finding or an unreadable SKILL.md is shown under the skill and in a banner; rows say which templates chose the skill.
  - **Attention:** a summary line and one row of filters (state, kind, severity); times are relative.
  - **Shared parts:** `components/ui/` (moved from `components/setup/`) gains a row menu, empty states, group headers, choice cards and a filter select. The spawn dialogs and the Team form use them, in the workspace too.
  - **Telegram pairing** is noticed by itself: while a code waits, the Owner pairing card checks every few seconds, and the allowed users can be added as soon as the owner is paired.
  - **Keyboard:** row menus, the template's file tabs (arrow keys, Home, End) and the controls that replace each other keep focus where it belongs; a menu item that cannot be used is still reached, so its reason is read.
  - **Fixed:** Skills and Attention threw a hydration error (React [#418](https://github.com/rullopat/bazilion/issues/418)) because dates were formatted in the server's and then the browser's locale.

### Patch Changes

- [#98](https://github.com/rullopat/bazilion/pull/98) [`67bd791`](https://github.com/rullopat/bazilion/commit/67bd7915042717e579e0ff68aedb68b84cd8399e) Thanks [@rullopat](https://github.com/rullopat)! - The six Setup pages are built from one set of cards: the look, the widths and the wording of Models, Tools, MCP, Telegram, Access and System now agree. No setting, route or command changes.

  - **Telegram:** the bot, the preflight checks, owner pairing, Attention notifications and the allowed users are one card each, as wide as the other Setup pages, with the card's state in its corner (`Running`, `All passed`, `Paired`, `On`, `3 people`). A saved bot token is shown as saved and replaced from there. The form says what it needs before it can be saved: both the token and the group, a numeric group id, and the token again when the group changes (the daemon stores the two together), instead of the daemon refusing it afterwards. The **Bot** card says whether the bot runs from what the daemon knows, and from the last preflight once one was run. Others can be added to the allowed users once an owner is paired; before that the card says so instead of offering a form that was always refused. Buttons are named like the rest of Setup: **Run preflight**, **Restart bot**, **Generate pairing code**, **Reset owner**, **Disconnect Telegram**.
  - **System:** Health, Agent runtime and Backup are the same cards. The runtime card shows the state the **Commands** card under Tools shows, and links to where it is set.
  - **MCP:** **Add a server** and **Servers** are the same cards. The Servers card says how many are switched on, and a test's result stays under its server. The form says what the daemon would refuse (a name with other characters than letters, digits and underscores; an address that is not `http://` or `https://`, or that carries a user name, a password or a `#` part) and what is still missing, and **Add server** stays off until it can be sent.
  - **Access:** **Mint a new token**, **Tokens** and **Browser sessions** are the same cards; the browser you are looking at is marked **This browser**. A number of days that is not a whole number of 1 or more is said under the field.
  - **Shared parts:** `apps/web/src/components/setup/parts.tsx` and `form.tsx` hold the card, its rows and lists, notices, facts, fields, the saved-key row and the Save bar; the Models and Tools pages use the same ones and render as before.
  - **Fixed:** resetting the Telegram owner says that it also removes everyone else from the allowed users; the **Replace** button of a saved key is announced as "Replace" instead of by the field's name, and puts the cursor in the field it opens; a preflight that could not be asked for is reported as that, not as a rejected token; the buttons of a list say which server, token or session they are for.

## 0.52.0

### Minor Changes

- [#96](https://github.com/rullopat/bazilion/pull/96) [`2b22b6d`](https://github.com/rullopat/bazilion/commit/2b22b6dbe6739c968d9c2d8a08dcc22995f88d42) Thanks [@rullopat](https://github.com/rullopat)! - Setup → Tools replaces Services with one card per tool and settings that are checked before they are stored; model menus show names. A 0.51 home opens as it is.

  - **Setup → Tools (`/config/tools`):** Web search, Web pages, Browser, Commands and Messages between Agents are one card each, in place of 18 text boxes with a save button each. A setting is entered as what it is: a choice with what each option means, a switch, a number in the unit people use (minutes, not milliseconds), a key shown as saved. A card says what is in effect now (`Using Brave`, `On: a browser per Agent`, `Runs in Docker, asks first`) and what a choice would meet on this machine before it is saved: a key that is missing, or whether Docker has the image. A setting that only matters with another choice appears with it.
  - **One Save per card:** every value is checked first, and when one is refused nothing of the card is stored. A key is replaced or removed with the same Save.
  - **Settings are checked:** `bazilion config set` and `PUT /api/config/fields/:name` run the same checks as the page. A choice must be one of its values, a switch `true` or `false` (`yes`, `no`, `on`, `off`, `1`, `0` are stored as `true` or `false`), a number whole and in range, an address `http://` or `https://`. A mistyped `BAZILION_BASH_APPROVAL` used to be stored and then failed every turn.
  - **CLI:** `bazilion config set NAME=value NAME=value` saves several settings together or none; `config list` shows defaults, what is in effect for each tool, and what each setting takes.
  - **Model names in the menus:** the Agent tab, **Spawn an agent** and Agent templates choose a model from a menu with names by provider (`Claude Fable 5.2` under Anthropic, `GPT-6.1 Sol` under ChatGPT), how much each reads and whether it sees images, and a provider that is not working marked as such. The CLI and the API keep `provider:model`.
  - **Setup tabs renamed:** Services is Tools (`/config/tools`), Integrations is Telegram (`/config/telegram`), Tokens is Access (`/config/access`). The old addresses are not redirected.
  - **Fixed:** the Changes view and a review missed a file that was rewritten, at the same size, in the same second it was staged (the review reads a copy of the Git index, and the copy's new timestamp hid such a change); the browser's first start has 60 s instead of 15, which a cold disk on a small machine could exceed; a tool call cut short by a lost MCP session says "MCP session expired" whichever request noticed first, where it could say "MCP connection closed"; a conversation renamed in the same millisecond it was created keeps its name when the first message arrives.
  - **HTTP:** `GET /api/config/tools` and `PUT /api/config/fields` (`{ values: { NAME: value } }`, all or nothing) are new. `GET /api/config/services` and `GET /api/config/available-models` are gone: use `GET /api/config/tools` and the `chat` list of `GET /api/config/models`. The setting groups `shell-security`, `brave-search`, `searxng` and `firecrawl` are now `commands`, `agent-messages`, `web-search` and `web-pages`; setting names are unchanged.

## 0.51.0

### Minor Changes

- [#92](https://github.com/rullopat/bazilion/pull/92) [`af9d3e9`](https://github.com/rullopat/bazilion/commit/af9d3e9986df30d24485e6454144b7a736f9e738) Thanks [@rullopat](https://github.com/rullopat)! - Setup is sorted by what a model does, and a provider is connected in one step that ends in a checked state. A 0.50 home opens as it is.

  - **Setup → Models (`/config`):** Chat (the models Agents think with), Images (the model they draw with, or off) and Providers (the accounts and local servers behind them) on one page. Only the providers in use are listed; the others are behind **Add a provider**. Each chat model shows its name, how much it can read, whether it takes images, its list price per million tokens and who uses it; these facts come from the catalog bundled with Pi.
  - **Connect in one step:** paste the key (or sign in with ChatGPT, or give a local server's address), keep the suggested models or choose others, and press **Connect and test**. The cheapest chosen model is asked for a short reply; only when it answers are the key and the models saved and the provider switched on. A key that does not work is never stored, and a model the provider refuses for the account is left out.
  - **A state that was checked:** a provider is "Working", "Key rejected", "Not answering", "Model unavailable", "Limit reached", "Not tested yet", "Needs a key" or "Turned off". A failed test says what happened and what to do, with the provider's own message beside it. A line above the cards names the provider that does not answer and how many Agents depend on it.
  - **Model picker:** search across every connected provider, filter by image input or reasoning, with dated copies of a model folded away. Removing a model that Agents use says so first.
  - **First run on one screen:** `/welcome` is choose, connect, start chatting. **On this computer** finds LM Studio, Ollama and llama.cpp at their usual addresses; **Start chatting** opens the first Agent.
  - **System tab:** installation health, the runtime summary and the backup download moved from the top of the providers page to `/config/system`.
  - **CLI:** `bazilion provider connect <id> [--key …] [--url …] [--set NAME=value] [--models a,b] [--no-test]`, `bazilion provider disconnect <id>` and `bazilion provider test <id>`. `provider list` shows each provider's state and only the providers in use (`--all` for every one); `provider models <id>` lists names, sizes and prices.
  - **HTTP:** `POST /api/config/providers/:id/connect`, `POST …/test`, `DELETE /api/config/providers/:id`, `GET|POST …/catalog`, `GET /api/config/providers/local` and `GET /api/config/models`.
  - **Changed:** `GET /api/config/providers` returns each provider's `state`, `check`, `models`, `suggested` and `listed` and no longer asks any provider for its model list, so the page opens at once whatever a local server is doing; `GET /api/config/providers/:id/models` is gone; `GET /api/config/services` lists image generation under `functions`; `PUT /api/config/providers/:id/enabled` refuses to switch on a provider that has no credentials. The Services page no longer has an Image generation card.
  - **Renamed:** the ChatGPT provider is shown as "ChatGPT" and Google as "Google Gemini"; a local server's "Endpoint URL" is its "Address". Provider ids and setting names are unchanged.

## 0.50.0

### Minor Changes

- [#90](https://github.com/rullopat/bazilion/pull/90) [`3602132`](https://github.com/rullopat/bazilion/commit/3602132c7c6dde7b6820ab1e6f3627ca687e7f2c) Thanks [@rullopat](https://github.com/rullopat)! - The web UI is one workspace: the conversation, the Team, who may message whom, the diff of what was written and the delivered files are on one screen, and the list of Agents says what each one is doing. The version jumps from 0.27 to 0.50 to mark the rework; a 0.27 home opens as it is.

  - **One workspace on `/`:** Teams and their Agents on the left, the open Agent's conversation in the middle, and a side panel with five tabs: Agent, Team, Connections, Changes and Files. The address holds what is on screen (`?agent=…&panel=changes&file=…`), so links and the back button work. The panel remembers its last tab.
  - **What each Agent is doing:** every Agent has a line of its own: `Needs you: 1 question`, `Working: writing theme.js`, `Follow-ups paused`, `2 new files` or `Idle`. Before, the list showed the lifecycle status, which read `IDLE` for an Agent in the middle of a turn. A Team's header sums its Agents up.
  - **A transcript that reads:** tool calls are steps in words (`Ran`, `Read`, `Wrote` with the lines added and removed) instead of escaped JSON; a message to a teammate is a hand-off card with what that teammate is doing now; delivered pictures show as pictures; a turn that wrote files links to their diff; a question has one button per choice; a very long message of yours starts folded.
  - **Connections:** the Team as a map, with one line per pair of Agents, an arrowhead for each allowed direction and the number of recent messages on it. Select an Agent or a line to switch each direction and to read what they said to each other. The table view stays.
  - **Changes:** changed files with the Agent that wrote each, the diff in one column or with the old and the new file side by side, comments on a line or a file, and all comments sent to one Agent as one review.
  - **Files:** a gallery of everything a Team's Agents delivered, by Agent and by kind, with details, two files side by side, and one zip of the lot.
  - **Conversations:** an earlier conversation can be continued, not only read, and a conversation is named after the first message you send in it.
  - **Jump to (Ctrl+K):** opens any Agent, Team, view or page by name.
  - **CLI:** `bazilion activity`, `bazilion team messages <team>`, `bazilion conversation select`, `bazilion result archive`, `bazilion result list --conversation` and `bazilion team review feedback --line`; `team review show` names who wrote each file.
  - **HTTP:** `GET /api/activity`, `GET /api/teams/:id/messages`, `POST /api/agents/:id/conversations/:conversationId/select`, `GET /api/results/archive`, `sessionId` on `GET /api/results`, and `authors=1` on `GET /api/teams/:id/review`.
  - **Removed:** the Agent pages (`/agents/<id>` and its Inbox, Triggers, Learning and Settings tabs) and the Team pages (`/teams/<id>` and its Members, Policy, Memory, Review and Results tabs). Their content is in the side panel and in sheets that open over the workspace; the old addresses are not redirected. Attention items link into the workspace.
  - **Changed:** `POST /api/teams/:id/review/feedback` takes `{ agentId, comments: [{ path, line?, note? }], note?, base? }`; the body with a single `path` is refused.

## 0.27.0

### Minor Changes

- [#88](https://github.com/rullopat/bazilion/pull/88) [`98c7bb8`](https://github.com/rullopat/bazilion/commit/98c7bb87b252db0262e30b3ba0c6e1d625799a1a) Thanks [@rullopat](https://github.com/rullopat)! - The managed browser works from the first start on Linux and macOS, and Agents can work in the browser you already have open.

  - **Browser lookup on macOS:** Chrome, Brave, Edge and Chromium are found in `/Applications` and `~/Applications`, and Playwright's Chromium in `~/Library/Caches/ms-playwright`. Before, only Linux paths were checked and a Mac found no browser.
  - **Chromium is downloaded when none is installed:** the daemon runs Playwright's installer itself, at startup or at the first browser action. The `@playwright/browser-chromium` dependency is gone: its download ran in an install script, which current npm and pnpm skip. `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` turns the download off. The Agent page shows a download in progress or why it failed.
  - **A browser left by a crashed daemon is killed on macOS too**, where the check read `/proc` and found nothing.
  - **`BROWSER_ATTACH` and `BROWSER_ATTACH_URL`:** with `BROWSER_ATTACH=true`, Agents work in your running Chrome or Chromium, signed in as you, after you allow remote debugging at `chrome://inspect/#remote-debugging` (Chrome 144 or later). Each Agent sees and drives only the tabs it opened; yours are never listed, read or closed. The SSRF proxy cannot cover this mode: requests of the Agent's tabs are checked one by one instead, which is weaker, and downloads are refused in those tabs. Agents are told they act as you. The browser status reports the mode as `attached`.

## 0.26.1

### Patch Changes

- [#85](https://github.com/rullopat/bazilion/pull/85) [`4aa289d`](https://github.com/rullopat/bazilion/commit/4aa289d7b7e6f9ac9ee9313914709e72bb146fad) Thanks [@rullopat](https://github.com/rullopat)! - Fix Agent templates keeping a model removed from a provider's list, and embed Pi 1.5.2.

  - Saving a provider's model list on `/config` or with `bazilion provider models-set` without a model
    that an Agent template defaults to now moves the template to the provider's first remaining
    model (or to the first available model of another provider when none remains), and reports the
    move. Before, the default template kept the model it was first given, so correcting a mistyped
    model id left new Agents on the old one. Templates on a model that was never listed and per-Agent
    model overrides are not changed.
  - The embedded Pi packages (`pi-ai`, `pi-agent-core`, `pi-coding-agent`, `pi-mcp`) move from 1.4.0
    to 1.5.2. The model catalogs on `/config` follow: GPT-6.1 Terra, Claude Fable 5.2 and Kimi K3.1
    Pro are among the additions, and ids Pi dropped are no longer offered.
  - New provider: Qwen Token Plan (Individual, CN), `qwen-token-plan-individual-cn`, which uses
    `QWEN_TOKEN_PLAN_CN_API_KEY`.
  - On macOS, Connect ChatGPT on `/config` opens the sign-in page with `/usr/bin/open` instead of
    whichever `open` is first on the daemon's `PATH`. A terminal app that puts its own `open` there
    could keep the page in its built-in browser, leaving the web UI waiting on "opening browser…".

  The database schema is unchanged: a 0.26.0 home opens as it is.

## 0.26.0

### Minor Changes

- [`232f151`](https://github.com/rullopat/bazilion/commit/232f151524b51abda66078ecd0ff083e38e1f4e9) Thanks [@rullopat](https://github.com/rullopat)! - Simplify Bazilion for a single local operator.

  - Removed features: review packets, specialist verification, publication to a code host, the
    communication approval queue, Team Policy lineage and denial history, the workspace lease and its
    recovery commands, the coding evidence layer (coding tools, receipts, retained command logs and
    source snapshots), device pairing codes and token scopes, and the native Bubblewrap sandbox.
  - Docker is the only sandbox. `BAZILION_BASH_SANDBOX` is `off` or `docker` and applies the same way
    to every kind of turn.
  - The database schema was reset to a single clean-install schema. An existing home is refused at
    startup: back up the whole home directory, run `bazilion uninstall --yes`, then start Bazilion
    again to bootstrap a fresh home.
  - macOS runs commands on the host and is untested. Windows is not supported.
  - `@bazilion/client` and `@bazilion/api-types` are no longer published to npm.
  - CLI flags renamed: `token create --expires-days` and `login --skip-verify`.
  - Team memory keys must end in `.md`.
  - A chat sent while its Agent is compacting, resetting or archiving is refused as busy instead of
    waiting. Scheduled triggers and learning reviews run once per occurrence, without retries.

## 0.25.0

### Minor Changes

- Add trusted, explicitly unisolated Apple Silicon Mac coding with hardened private-worktree Git,
  native-owned daemon MCP stdio, private-keychain managed browsing and conservative worker recovery.
  Genuine installed CLI/API/web and non-GUI/main-process lifecycle trials pass on macOS
  arm64. Mac desktop/headed qualification is deferred to a later version; generic
  native Mac isolation stays deferred/unqualified. Mac Docker/VM execution is removed. Unsupported
  native/Docker selections and isolation-required Mac coding refuse without host fallback.

  Add Linux unprivileged Bubblewrap/mandatory-seccomp native execution, protected worker ownership,
  bounded native command/verification evidence and actual runtime readiness while retaining Linux
  Docker and independent policy/approval/security guards. Unknown cleanup retains resources.

  Require Node ^26.12.1 and retire Node 24; pin development/CI to Node 26.12.1 / pnpm 12.15.0.
  The alpha schema requires clean rebootstrap: genuine 0.24.0 and older homes refuse unchanged,
  without in-place migrations or old-backup import. Preserve the entire old home/auth pair first.

  This is alpha software for operator testing, not full platform parity or production readiness.
  Synthetic providers, public-page reading and browser PNGs do not qualify unobserved live-model,
  generated-image or arbitrary-site capabilities. Embedded Pi remains explicitly admitted 1.4.0.

## 0.24.0

### Minor Changes

- Enable ordinary interactive Agent chat on macOS with guarded repository-context capture and live child-process ownership, while retaining Linux descriptor-relative reads. Fresh installed CLI/API/browser turns with empty and instructed Teams are qualified on macOS arm64 / Node 24.22.0. Guarded reads are change detectors, not atomic filesystem snapshots or a general sandbox; hardened Git inspection and MCP stdio remain Linux-only, and unknown cleanup remains blocked.

  Upgrade the embedded Pi AI/agent/coding-agent/MCP family to 1.4.0. Preserve stored provider IDs, map Azure catalog/auth/refresh through the canonical SDK name, and retain explicit admission, daemon-owned credentials/resources and no uncertain-call replay. Codemode, Durable, ambient discovery and automatic MCP OAuth remain excluded.

  Separate installation health, static platform support and protected unattended readiness in CLI/web diagnostics. **Doctor exit status now covers structural installation health only**; automation requiring protected work must inspect authenticated health's `protectedWorkBaselineReady` separately. Ordinary chat execution is labelled Not checked, never inferred from configuration or platform support.

  The canonical 0.23 schema is unchanged. A genuine 0.23.0 home retains its Team sentinel and paired auth.json across two candidate starts; all eight older incompatible fixtures still refuse unchanged. Preserve the entire home before upgrading. Windows, broader macOS/provider/image qualification and arbitrary detached-writer recovery are not implied. Node support remains ^24.22.0 || ^26.4.0.

## 0.23.0

### Minor Changes

- Add source-grounded native OpenAI/ChatGPT research with guarded page reading and explicit provenance,
  while retaining managed browsing as an optional separate capability. API-key native search remains
  experimental/live-unqualified; configuration readiness is not entitlement or successful execution.

  Add operator CLI/API/web workspace blocker reporting and limited recorded-cleanup attempts. Unknown
  ownership remains blocked; this does not guarantee recovery of abnormal host commands. Preserve
  occurrence-specific communication approvals, restricted scheduled/inbox posture and policy-import
  postures. The accepted scheduler/process slice does not qualify composed content-Team journeys.

  Harden image provenance and completed-stream capture/rework handling, browser profile/backup lifecycle,
  worker output draining and packaged web runtime dependencies. Required ChatGPT-only image samples
  are qualified under the recorded limited scope; other paid image routes remain live-unqualified.

  Upgrade embedded Pi and daemon-owned standalone MCP to 1.0.0, retire legacy MCP SSE, and align the
  repository package manager with mise-selected pnpm 12.14.0. Streamable HTTP remains portable;
  stdio execution requires Linux's owned process-tree retirement and refuses before spawn elsewhere.
  No automatic MCP OAuth, ambient discovery or uncertain tool-call replay is added.

  **Runtime:** require Node 24.22.0+ within 24.x or 26.4.0+ within 26.x, which include the upstream
  native cleanup-hook fix. Source and packed CLI/daemon launchers refuse unsupported releases before
  linking application payloads or opening state; there is no automatic runtime fallback.

  **Compatibility:** this alpha candidate uses the canonical clean-install schema. Prior SSE-capable
  homes, including 0.22.0, require fail-closed refusal and operator-controlled reset/rebootstrap, not an
  in-place migration or compatibility importer. Preserve the entire old home with paired DB/auth and
  any external Team work before an explicitly authorized reset; use the matching old binary/schema
  for old backups. No prior-home upgrade/refusal matrix result or final release approval is implied.

## 0.22.0

### Minor Changes

- [#69](https://github.com/rullopat/bazilion/pull/69) [`f365601`](https://github.com/rullopat/bazilion/commit/f36560173e2eadc50e30a55b0421f796880f71f7) Thanks [@rullopat](https://github.com/rullopat)! - BAZ-059: opt-in image generation through direct OpenAI API-key access, ChatGPT/Codex login, or Pi's OpenRouter image API. Automatic mode follows enabled OpenAI text providers, with the Agent's own route resolving dual enablement; explicit image choices remain available. Stored credentials alone, errors and quota failures never cause credential/billing fallback. Normal Agents save generated images as durable, policy-authorized Results; rework preserves previous versions. Daemon-bound IPC, response limits, cancellation and durable receipts prevent automatic retries of uncertain operations. Restricted reviewers and verification specialists remain denied. Account-dependent live acceptance and social publishing move to 0.23.0. The image schema upgrades existing beta homes forward without resetting Results.

- [#69](https://github.com/rullopat/bazilion/pull/69) [`242f239`](https://github.com/rullopat/bazilion/commit/242f23951dbf0a9800148d36f066aff78eef2ddd) Thanks [@rullopat](https://github.com/rullopat)! - Refresh the bundled Pi engine to 0.87.1 (BAZ-067 companion). The model catalog gains the current
  upstream families (latest OpenAI gpt-5.x/5.6/6 families, GLM 5.3, and more across the existing
  providers), and two new Pi providers get Bazilion surfaces: **Meta** (`META_API_KEY`, api.meta.ai)
  and **Radius** (`RADIUS_API_KEY`, radius.pi.dev gateway), both admitted for protected turns with
  catalog-backed model lists. The zai-coding-cn example moves from the retired glm-5.2 to glm-5.3.
  No `/compat` dependency was introduced.

- [#69](https://github.com/rullopat/bazilion/pull/69) [`cd1d303`](https://github.com/rullopat/bazilion/commit/cd1d3031831b7ddb1af881ba96ca89301fa90dca) Thanks [@rullopat](https://github.com/rullopat)! - Bounded public-web discovery for protected Agent turns (BAZ-067). Scheduled and inbox turns previously
  had `web_fetch` but no discovery: configuring a search backend did nothing there. A protected turn now
  includes `web_search` when the operator configures `BAZILION_WEB_SEARCH_URL` (a self-hosted SearXNG
  base URL, https or loopback). The backend URL stays daemon-side — the worker sees only bounded,
  untrusted titles/URLs/snippets (max 8 results, capped fields), one request per invocation, no retry,
  no fallback, and a hard deadline. Configuration is re-validated per request, so drift between claim
  and dispatch is refused. Restricted review/verification workers never receive the capability, and
  fetching a returned URL still goes through the SSRF-guarded `web_fetch`.

### Patch Changes

- [#69](https://github.com/rullopat/bazilion/pull/69) [`1da65c8`](https://github.com/rullopat/bazilion/commit/1da65c81415ef1fbd109433b97baf5d85322404b) Thanks [@rullopat](https://github.com/rullopat)! - Worker turns exit immediately when their work is done. A lingering post-turn handle kept the worker
  process alive for about thirty seconds, so a scheduled or inbox wake held its Team's exclusive
  workspace lease long after finishing and every interleaved turn on that Team failed with
  `workspace_busy` until the process finally exited. Found by the content-Team acceptance harness
  (BAZ-064); the success path now exits explicitly once the session is disposed and IPC is disconnected,
  matching the error path.

## 0.21.0

Identical to 0.21.0-beta.5. The beta suffix is retired (2026-09-21): Bazilion remains alpha, and feature checkpoints ship as plain `0.N.0` versions.

## 0.21.0-beta.5

### Patch Changes

- [`195dc04`](https://github.com/rullopat/bazilion/commit/195dc04a72ce3d940a1eb4d3bbb93aff7476766a) Thanks [@rullopat](https://github.com/rullopat)! - BAZ-050: UI consistency sweep of the post-hardening coding surfaces. Router-level defaults: every route now degrades to a calm recovery fallback (named failure, retry, safe exit — nothing substituted) on loader errors, and shows a marked loading state during navigation, instead of TanStack's default error screen and a blank area. Surface-named error components on the 18 coding-sequence routes that lacked them. Cancel-verification now requires a confirmation stating the consequence. apps/web is now typechecked by the root typecheck (it was excluded — a pre-existing type error sat in main). New browser-acceptance walk (scripts/check-coding-surfaces-ui.mjs) covers desktop/narrow overflow, empty states, and a real daemon-kill error-state walk with evidence screenshots.

## 0.21.0-beta.4

### Patch Changes

- [`455c92c`](https://github.com/rullopat/bazilion/commit/455c92cfc68d5ce2c975ad584a88e2efe70c17e1) Thanks [@rullopat](https://github.com/rullopat)! - BAZ-052: beta supportability. The BAZ-032 adversarial security gate (153 required cases) now runs as a CI job on every PR — the script fails closed on a missing, duplicate or renamed required case, so a security regression or a quietly deleted case cannot merge. New operator doc `docs/growth-and-retention.md` states the per-artifact growth model: coding evidence is bounded by design (7-day TTLs, 256 MB home-wide budget, content-addressed snapshots), messages and sessions grow with use (that is the record), pre-migration snapshots are safe to delete once an upgrade is confirmed good, and `logs/` is intentionally empty — the daemon writes no log files.

## 0.21.0-beta.3

### Patch Changes

- [`ddafd9f`](https://github.com/rullopat/bazilion/commit/ddafd9f6d282c6b66bf882e76efb0ae0f0307c8c) Thanks [@rullopat](https://github.com/rullopat)! - BAZ-051: failure-mode visibility audit — no recoverable failure may stay silent. New Attention kind `queue_interrupted`: after a daemon restart interrupts queue processing, the affected Agent's paused queue now appears in the Attention Center (action required, naming the uncertain count) instead of silently buffering messages until someone noticed. A failed OpenAI ChatGPT OAuth refresh now surfaces an actionable re-login error instead of the raw upstream failure. The remaining failure modes (provider outage mid-turn, bounded trigger retries, Telegram delivery failures, loop breaches, failed backups) are pinned by deterministic fault-injection tests asserting the operator-visible surface.

## 0.21.0-beta.2

### Patch Changes

- [`9c2dae4`](https://github.com/rullopat/bazilion/commit/9c2dae41e9dcac0198ed2d2e8518986321ef21bb) Thanks [@rullopat](https://github.com/rullopat)! - BAZ-049: cross-platform hardening from the new macOS/Windows CI matrix and the fresh-machine installer E2E. Fixes that Windows/macOS users hit: directory fsync on Windows failed every conversation write (chat was broken); fsync on a read-only handle failed bootstrap rotation; symlinked session files were followed on Windows despite the no-follow boundary (now rejected explicitly); the root build's `'./packages/*'` pnpm filters matched nothing on Windows, so `pnpm pack` silently produced an empty tarball; symlinked `BAZILION_HOME` roots broke uninstall's keep-the-root semantics. The workspace-claim identity is now portable off-Linux (same dev/ino semantics without the fd-pinned ancestry window), and the off-Linux turn refusal names its boundary (`safe_reads_unavailable`) as a structured 422 instead of a plain-text 500. Agent turns still require Linux — content-read portability is BAZ-057.

## 0.21.0-beta.1

### Minor Changes

- [`0dd314d`](https://github.com/rullopat/bazilion/commit/0dd314dd9ee3f51e5f6c00acc3feff87ca23a9a5) Thanks [@rullopat](https://github.com/rullopat)! - BAZ-047: stable schema contract — homes upgrade in place. Forward-only prefix migrations with a receipt ledger, numeric refuse-newer (`PRAGMA user_version`), automatic verified pre-migration snapshots beside the database, and a CI release-upgrade matrix proven against real prior releases. Retires the alpha clean-install (wipe-on-change) contract.

- [`0dd314d`](https://github.com/rullopat/bazilion/commit/0dd314dd9ee3f51e5f6c00acc3feff87ca23a9a5) Thanks [@rullopat](https://github.com/rullopat)! - BAZ-053: the Expo mobile app is removed. Mobile is responsive web over the private gateway with named device credentials — the auth path future native clients will use.

- [`0dd314d`](https://github.com/rullopat/bazilion/commit/0dd314dd9ee3f51e5f6c00acc3feff87ca23a9a5) Thanks [@rullopat](https://github.com/rullopat)! - BAZ-055: per-device scopes on web tokens (`read`/`write`/`approvals`/`admin`, enforced in the auth middleware with structured 403s; bootstrap keeps implicit full access; sessions inherit device scopes), one-paste `bazilion-pair://` pairing setup codes (10-minute, single-use, scoped), and an auth-posture probe on `GET /api/health`. Token minting accepts optional scope subsets; existing credentials keep full access.

- [`0dd314d`](https://github.com/rullopat/bazilion/commit/0dd314dd9ee3f51e5f6c00acc3feff87ca23a9a5) Thanks [@rullopat](https://github.com/rullopat)! - BAZ-056: the interactive chat REPL is removed from `bazilion agent chat`; one-shot mode (`--message`, `--image`, `--file`), piped stdin (fail-closed `auto_deny`), and the chat management commands remain.

## 0.20.0

### Minor Changes

- [`ad3b780`](https://github.com/rullopat/bazilion/commit/ad3b780db700c6ed7a180a6cbdd9215cde0e1705) Thanks [@rullopat](https://github.com/rullopat)! - Publish a reviewed revision to a code host, and observe the boundary claims where they are claimed.

  **Publication to a code host.** An operator publishes a **reviewed** packet's revision: the daemon commits it
  to a new branch and opens a pull request. It is a decision, not a workflow — nothing an Agent does causes a
  publication, and there is no publication tool, worker or capability, because publishing is deterministic and
  no model needs to be in the path at all.

  - **Content is the reviewed revision, or nothing.** A snapshot stores digests, never bytes, so every path is
    read from the working tree and checked against the digest the capture recorded. A mismatch refuses and says
    which path; current bytes are never committed under a reviewed packet's name.
  - **A refusal sends nothing.** `refused` means no commit, no push, no pull request, and it is the only state
    the schema allows to carry a reason. No host configured, no credential, a protected head branch, a branch
    name that is not a valid ref, an incomplete or unreproducible revision: each is a reason, not an error.
  - **Never a force push.** A head branch that already exists on the remote is refused before the commit is
    built, and protected branches are never the head branch.
  - **Signed is stated, not assumed.** Commits are unsigned, the record says `signed: false`, and the schema
    refuses to store anything else.
  - **The credential is never an argument or a URL** — it travels in the environment as a Git `http.extraheader`
    — and **the remote comes from configuration**, never from the Team repository's own `origin`.
  - **The outcome is what the host said.** A pull request is recorded only when the host returned one. A push
    that succeeded without one is a published branch with a note. An interrupted attempt becomes `uncertain`
    and is never replayed, because a push may already have landed.
  - Nothing is merged or deployed, and the record never claims otherwise.

  Surfaces: `/api/teams/:id/publications`, `bazilion team publish create|list|show`, and a **Publications**
  panel on the Team Review page. Configure with `PUBLICATION_HOST` (`github`, or `local` for a bare repository
  path), `PUBLICATION_REPOSITORY`, `PUBLICATION_BASE_BRANCH` and the `GITHUB_TOKEN` secret. See
  `docs/publication.md`.

  **Boundary claims observed where they are claimed.** Three guards existed and were asserted; none was observed
  where the product claims it.

  - A check's working directory was scoped only in the executor, so a `cwd` outside the workspace was accepted,
    had rows written, and surfaced later as a check that mysteriously did not execute. It is refused at capture
    now, naming the value, before any row exists.
  - The rule that an unverified finding cannot be resolved held for Agents and not for the operator: the
    operator route stored every finding as `open`, so a finding about a revision nobody could read was
    resolvable. Both entry points now ask one shared question.
  - The web verification panel stated none of the limits the result message states, so "all inside the declared
    paths" read as confinement and a completed request as an approval. One shared definition now renders on both
    surfaces, always rather than only after a check has run.
  - A review turn is observed to run nothing with isolation switched on, with a control proving the "no
    container" measurement is not simply always true.
  - Every declaration-refusal branch is covered on both producers, with zero rows written.

  **Also fixed:** recording a conclusion now settles an `open` packet to `reviewed`, whichever entry point
  recorded it. Before, an operator could conclude a packet and it stayed `open` while the same report's
  `facts.reviewed` said otherwise — one report, two answers, found by building the feature that first consumes
  the state.

  **Schema change: 0.19.x homes cannot be upgraded in place.** This release adds the `publications` table and
  three indexes; the alpha contract remains clean-install only. Take a `bazilion backup` if you need the state.

## 0.19.1

### Patch Changes

- [`70df0da`](https://github.com/rullopat/bazilion/commit/70df0da244405a8e6509cabfba14a509011dfa15) Thanks [@rullopat](https://github.com/rullopat)! - Fix the endpoint used for a model newer than the bundled catalogue.

  Two defects, both introduced with the Fireworks endpoint in 0.19.0:

  - An uncatalogued model id is built for the OpenAI-compatible adapter, and the OpenAI SDK appends only
    `/chat/completions` to the base URL it is given. The pinned endpoint was the provider's catalogue base
    (`…/inference`, correct for its `anthropic-messages` entries), so the fallback called
    `…/inference/chat/completions` and got a **404** instead of `…/inference/v1/chat/completions`. The
    translation is now applied only to the fallback, explicitly per provider, and catalogued models keep
    their own endpoint and API type.
  - The provider registry carried only the API key, so `bazilion provider test` and any other registry
    consumer failed closed with "configure an endpoint for a custom one" for exactly the models that
    endpoint was meant to admit. The default endpoint now travels in the provider config from the same
    single source, and an explicit `FIREWORKS_BASE_URL` still wins.

  Verified against your own model (`accounts/fireworks/models/deepseek-v4p1-flash`, newer than this build's
  catalogue): `provider test` answers, a real turn produces a visible reply, and both live loops — specialist
  verification and specialist review — complete on it, with the reviewer stating in its own words that it has
  no shell and cannot run anything.

  No schema change: a 0.19.0 home upgrades in place. Both live-run harnesses additionally assert that a turn
  actually put an assistant message in the transcript, so a turn that does nothing can no longer read as one
  that succeeded.

## 0.19.0

### Minor Changes

- [`478f6b9`](https://github.com/rullopat/bazilion/commit/478f6b9eee21ce8345839041c30255efb16c1030) Thanks [@rullopat](https://github.com/rullopat)! - Revision-bound coding review and handoff (BAZ-043).

  A coder can ask an existing same-Team member to read one captured change and say what they think of
  it, and get the findings back — with the reviewer unable to run, change or publish anything.

  - One packet binds one captured change. Editing the repository afterwards does not rewrite it; it
    makes the packet **stale** for the current code, which is shown as a fact rather than smoothed over.
  - A coder asks from inside its turn with `request_review`, naming a teammate by name or id. The daemon
    captures the revision at that moment and binds the requester from the turn.
  - The reviewer's whole capability is four read-only tools — read the packet, read a changed path's
    patch, record a finding, record a conclusion. There is no shell, editor, browser, network or
    publication verb, and the daemon refuses each of them rather than trusting a prompt.
  - A patch is offered only while the tree still matches the capture, because a snapshot stores paths and
    digests, never bytes. Once it has moved, the reviewer is told the content is not reproducible and a
    finding recorded then is `unverified` and cannot be resolved.
  - Findings are append-only and about `(packet, path, revision)`. Resolution requires an explicit
    decision or a named later revision — a moved line proves nothing.
  - Completion is a set of separate facts. Committed, pushed, pull request, merged, deployed and
    production accepted are **operator-reported and never verified**: there is no code-host integration.
  - Exports are publications, not downloads: the bytes are held in the durable results store until the
    shipped egress authorizer releases them, so an export cannot bypass an approval-held delivery.
  - File links name the daemon host, offer a copyable location, distinguish the reviewed revision from the
    live file, and run a configured editor as argv without a shell.

  Also closes three gaps in the previous release's specialist verification: a container check now runs
  with the posture its receipt claims (read-only Team memory, recovery-registered container); declared
  output paths are **checked** rather than trusted; and — the substantive one — a coding Agent can ask
  for verification at all, which is what makes the result delivery reachable in production.

  This release changes the alpha schema: four review tables, and result provenance widened so an artifact
  can come from a review packet as well as a turn's tool call. A 0.18.x home cannot be upgraded in place.

## 0.18.0

### Minor Changes

- [`ada3154`](https://github.com/rullopat/bazilion/commit/ada31548592b4aede043fcffb865046827848508) Thanks [@rullopat](https://github.com/rullopat)! - Specialist verification of a captured code change (BAZ-044).

  A coder can hand one captured change — a BAZ-042 snapshot of a dirty tree — to an existing
  same-Team specialist with up to eight exact, task-selected commands, and get back executor-owned
  evidence identifying the code, commands, environment and outcomes it was verified against.

  - One typed request per verification, bound to an immutable captured contract. The specialist's
    capability is two tools: read the request, and run one declared check once. No command, cwd,
    timeout or environment argument exists to pass.
  - Admission revalidates membership, the evidence window and directed policy on every attempt,
    reserves the workspace exclusively, and refuses drift with a fresh capture as the remedy.
  - Checks run through the same shell posture, redaction and BAZ-041 receipt path as a coding turn,
    never with the daemon's ambient environment. A check needing an approval an unattended turn
    cannot obtain is blocked, not auto-approved.
  - A non-zero exit is a result about the commands that ran, reported per check; settling reports
    evidence availability rather than a verdict, and an interrupted attempt is `uncertain` and never
    replayed.
  - The result returns to the requester through the canonical messenger, carrying receipt references
    that grant exactly that peer read access.
  - Surfaces: `/api/teams/:id/verifications[/:requestId[/cancel]]`, `bazilion team verify
create|list|show|cancel`, and a Team **Verifications** section.

  This release changes the alpha schema: four new tables. A 0.17.x home cannot be upgraded in place.

## 0.17.0

### Minor Changes

- [`1d5ac1f`](https://github.com/rullopat/bazilion/commit/1d5ac1f0e6a077a700e5f1f2322ca954086d163e) Thanks [@rullopat](https://github.com/rullopat)! - Live coding progress and retained diagnostics (BAZ-041), and read-only Git change review with bounded
  source snapshots (BAZ-042).

  - Coding commands stream bounded live progress, and their diagnostics are retained for seven days with
    explicit truncation, expiry and disclosure states. Released output can be reopened after navigation
    or a daemon restart.
  - Git change review: list changes since a pinned baseline, read one file's bounded diff, and capture
    source snapshots — HEAD, the index and digests of changed files, never file content. Feedback is
    tied to the snapshot it was written against and is marked stale when that source moves.
  - Coding receipts record the source state at their execution boundary, and a receipt's applicability is
    shown on the chat card as unchanged, changed or unknown — never as a pass.
  - Model resolution fails closed: an unknown model id is refused instead of being sent to a provider
    default carrying another provider's credential.
  - CLI: `team review show|capture|snapshots|snapshot`; repeated flags such as `agent chat --image` and
    `team review capture --include` now honour every occurrence instead of only the last.

## 0.16.0

### Minor Changes

- [#46](https://github.com/rullopat/bazilion/pull/46) [`81aaa31`](https://github.com/rullopat/bazilion/commit/81aaa31d115b777c948473de35aac5564a596c78) Thanks [@rullopat](https://github.com/rullopat)! - Let Agents inspect their admitted runtime, prepare local prerequisites and run scoped coding commands
  during ordinary tasks. Bounded command results appear in chat, and policy-authorized teammates can
  share receipts through existing messages. Team runtime defaults are optional; there is no operator
  check dashboard.

  Coordinate overlapping Agent workspaces through cancellation and restart recovery. Restored active work
  is interrupted, and copied resource identities cannot terminate the original home's workers. This
  changes the canonical alpha database schema and requires the existing clean-install/reset workflow for
  older homes.

- [#46](https://github.com/rullopat/bazilion/pull/46) [`0832ce9`](https://github.com/rullopat/bazilion/commit/0832ce9b2ddd78d9c30d9ad9195775d6ec0971a3) Thanks [@rullopat](https://github.com/rullopat)! - Add Team repository inspection, scoped AGENTS.md context for coding Agents, and passive command
  suggestions with source provenance. Inspect and refresh through the Team page,
  `bazilion team context`, or the authenticated client/API. Repository discovery remains
  daemon-owned, bounded, and separate from execution permission.

## 0.15.0

### Minor Changes

- [#44](https://github.com/rullopat/bazilion/pull/44) [`624b731`](https://github.com/rullopat/bazilion/commit/624b7318babf8bba4fc68a132983f1c831dfd0b1) Thanks [@rullopat](https://github.com/rullopat)! - Save explicitly delivered Agent files as immutable Team-owned results. Chat cards survive completion,
  reload and restart; the Team Results view and `bazilion result` commands provide authenticated lookup,
  safe previews, downloads and explicit deletion. Native chat preserves the browser handoff, and Telegram
  sends the captured bytes through existing communication authorization and approvals.

  Results retain source provenance and verified hashes in backup/restore. Released bytes remain until
  explicit deletion, within a 25 MiB per-file and 1 GiB retained-byte limit. This changes the canonical alpha
  database schema and requires the existing clean-install/reset workflow for older homes.

- [#44](https://github.com/rullopat/bazilion/pull/44) [`fa126ac`](https://github.com/rullopat/bazilion/commit/fa126acbdd315ccb6208da0bee7b69be1bd6ab3b) Thanks [@rullopat](https://github.com/rullopat)! - Queue follow-up instructions while an Agent works, with durable input and original attachment
  bytes shared across web, CLI and Telegram. Inspect, edit or remove pending input; pause, resume,
  or stop without losing the remaining queue. Stable request identities reconcile lost acknowledgements.
  Interrupted and restored work remains visibly uncertain until reviewed, with no automatic replay.
  The canonical alpha schema changes require the documented clean-install workflow for older homes.

- [#44](https://github.com/rullopat/bazilion/pull/44) [`0af1061`](https://github.com/rullopat/bazilion/commit/0af106176d01ecb958162e5bd81aec879ebaca13) Thanks [@rullopat](https://github.com/rullopat)! - Retain Agent conversations with list, read, rename and New conversation controls in web and CLI.
  Daemon-owned selection and explicit foreground/background targets prevent stale clients or file
  activity from redirecting work. Saved results keep their original conversation links. Missing history
  has an explicit recovery path; ordinary destructive chat reset is removed. The canonical alpha
  schema changes and older homes require the documented clean-install workflow.

- [#44](https://github.com/rullopat/bazilion/pull/44) [`6e37e77`](https://github.com/rullopat/bazilion/commit/6e37e77f4a9340253ef911b2803a9e33277e52f7) Thanks [@rullopat](https://github.com/rullopat)! - Let eligible interactive Agents ask a bounded question with choices, Other and Skip across web,
  terminal and paired-owner Telegram. Recover live cards after reload, reconcile exact answer retries,
  and distinguish accepted answers from verified consumption in the original conversation. Existing
  communication approvals remain authoritative; expired, interrupted and restored questions never
  restart a turn. Native mobile shows an explicit web handoff. The canonical alpha schema changes
  require the documented clean-install workflow for older homes.

- [#44](https://github.com/rullopat/bazilion/pull/44) [`4f34efc`](https://github.com/rullopat/bazilion/commit/4f34efce254b3daa6744aae6b54209c5b683367d) Thanks [@rullopat](https://github.com/rullopat)! - Add opt-in Telegram notifications for existing Attention items, with explicit service-topic
  selection, quiet hours, old-item previews and shared web/CLI controls. Durable receipts distinguish
  confirmed, failed and uncertain sends; explicit retries acknowledge possible duplication. Current
  source, pairing and egress policy remain authoritative, and restored backups pause notifications
  for reconciliation. The canonical alpha schema changes require the documented clean-install workflow.

### Patch Changes

- [#44](https://github.com/rullopat/bazilion/pull/44) [`b213880`](https://github.com/rullopat/bazilion/commit/b213880b04079c956a20735ac23edbd2105443e2) Thanks [@rullopat](https://github.com/rullopat)! - Polish conversation, follow-up queue, live question and notification layouts across desktop and
  narrow screens. Align form controls, improve card spacing and choice selection, remove nested queue
  scrolling, and explain notification destinations and uncertain delivery while keeping technical
  identifiers available in expandable details.

## 0.14.2

### Patch Changes

- Upgrade the bundled Pi packages from 0.84.3 to 0.85.1, making GPT-6 Astra (`gpt-6-astra`) available in the OpenAI and OpenAI Codex catalogs. Refresh setup examples and verify catalog coverage for both API-key and ChatGPT OAuth selection.

## 0.14.1

### Patch Changes

- Fail fast with actionable recovery for incompatible alpha databases and mismatched bootstrap
  identity, keep database and auth resets paired across interruption, make ChatGPT OAuth callback
  cancellation and device-code fallback reliable, propagate abandoned gateway requests, and surface
  sanitized native-module ABI recovery guidance across chat and memory.

## 0.14.0

### Minor Changes

- Overhaul the web and mobile operator experience with secure first-run browser bootstrap, correct
  native chat streaming and pairing, safer durable edits and destructive actions, searchable provider
  setup, responsive management surfaces, accessible navigation and dialogs, and clearer information
  architecture.

## 0.13.0

### Minor Changes

- Add credential-minimal protected execution for Telegram and autonomous Agent work, including
  fail-closed Docker isolation, trusted invocation identity, guarded web fetching, and restricted
  review workers. Replace Telegram first-sender ownership with authenticated one-time owner pairing
  and add privacy, membership, identity, and secret-safe diagnostic checks.

- Add a loopback-only private web gateway profile with Tailscale Serve preflight, expiring device
  credentials, bounded hashed browser sessions, session-bound CSRF, strict origin/header policy,
  protected identity, and CLI, web, mobile, backup, and restore parity.

- Add recipient-encrypted age backups, authenticated staged restore, secret-name-only inventories,
  crash-safe bootstrap rotation, non-bootstrap token revocation, and explicit credential recovery
  guidance. Plaintext backups now require `--plaintext`.

- Add a deterministic 60-case adversarial security acceptance gate covering the composed private
  gateway, credential recovery, Telegram ingress, protected workers, SSRF, and Docker boundaries.

- Extend protected and restricted-review workers across the complete pinned Pi provider catalog
  with exhaustive drift checks and fail-closed provider-specific credential projections.

- Update the bundled Pi agent engine to 0.84.3, add Baseten and Qwen Token Plan Individual, adapt
  OAuth cancellation and prompt normalization, and refresh curated model examples.

## 0.12.2

### Patch Changes

- Update the bundled Pi agent engine to 0.83.0, adapt OAuth and session runtime integration to its
  public provider APIs, add Qwen Token Plan providers, and refresh curated model examples.

## 0.12.1

### Patch Changes

- Pin the Pi dependency family to the tested 0.80.6 release so clean npm installs cannot resolve a
  newer incompatible OAuth API and crash the Bazilion CLI at startup.

## 0.12.0

### Minor Changes

- Add the Operator Attention Center: one source-owned queue and navigation badge for pending
  communication approvals, reviewed-learning proposals, terminal review and trigger failures, and
  Agent message loop breaks. Operators can filter the queue, navigate to canonical decision screens,
  and acknowledge or restore informational failures through authenticated HTTP, CLI, and responsive
  web surfaces without copying payloads into a second audit store.

- [`6991fde`](https://github.com/rullopat/bazilion/commit/6991fdebd44cca2b7bd82079dd418fa75c20d2aa) Thanks [@rullopat](https://github.com/rullopat)! - Add an opt-in reviewed learning loop for long-lived Agents. Successful user turns can enqueue
  durable, restricted background reviews that produce evidence-backed private or shared lesson
  proposals. Operators can configure cadence/model/reasoning, inspect and edit proposals, approve or
  reject them, and later revoke approved lessons through authenticated HTTP, CLI, and the Agent
  Learning web tab. Approved private lessons enter only that Agent's prompt; shared lessons become
  deterministic Team-memory notes.

- [`f0395a7`](https://github.com/rullopat/bazilion/commit/f0395a7df7388ef8ca19ebda51053c0fc90e11ad) Thanks [@rullopat](https://github.com/rullopat)! - Add a durable agent-message loop circuit breaker. Messages now retain causal
  chain and hop metadata, inbox wake turns propagate that ancestry even when an
  Agent omits `reply_to`, and the daemon rejects over-budget sends before they can
  wake another LLM turn. Configure the ceiling with
  `BAZILION_AGENT_LOOP_MAX_HOPS`; inspect payload-free stop events through the
  Agent API, `bazilion inbox loop-breaks`, or the web inbox.

## 0.11.0

### Minor Changes

- [`e63f48a`](https://github.com/rullopat/bazilion/commit/e63f48a9c15e12f3dc7e5f204fc060abb0f2aa7e) Thanks [@rullopat](https://github.com/rullopat)! - Add opt-in Docker isolation and dangerous-command approval for agent shell commands. Docker mode runs a same-name Pi
  `bash` replacement with scrubbed image and worker environments, no network, a read-only root, one
  writable team workspace, and non-recursive bounded read-only memory, skill, and attachment mounts;
  host-backed coding tools are hidden so absolute paths cannot bypass the container boundary. Reject
  remote Docker contexts and implicit image volumes, surface the posture through shared service
  configuration and `bazilion doctor`, and harden host-side memory and file delivery against symlink
  escapes. Dangerous mode gates classified commands through turn-scoped daemon IPC, inline web and
  TTY CLI decisions, timeout/cancellation cleanup, and non-interactive auto-denial.

- [`675200b`](https://github.com/rullopat/bazilion/commit/675200b019957f3406820aa47976f6b3633c3777) Thanks [@rullopat](https://github.com/rullopat)! - Make scheduled triggers durable across agent contention, retries, and daemon restarts. Add
  coalesced dispatch persistence, bounded retry with lease recovery, API and CLI diagnostics, and
  recent dispatch status in the web UI. Provider errors now enter the retry state machine, while
  approval-gated occurrences remain pending until a durable grant is executed by the scheduler.

- [`1dc56d0`](https://github.com/rullopat/bazilion/commit/1dc56d01522bbacb5212a0d9f30fa00403667552) Thanks [@rullopat](https://github.com/rullopat)! - Make online backups use a verified SQLite snapshot instead of archiving live WAL state, and harden
  restore with archive/link validation, auth-to-database checks, offline-daemon detection, staged
  atomic installation, exact-schema verification, destination path rebasing, exclusive
  daemon/restore ownership, crash-phase recovery markers, rollback, and failed-download cleanup.
  Contained relative symlinks in work product are preserved while escaping targets remain rejected.

### Patch Changes

- [`1dc56d0`](https://github.com/rullopat/bazilion/commit/1dc56d01522bbacb5212a0d9f30fa00403667552) Thanks [@rullopat](https://github.com/rullopat)! - Refresh expiring ChatGPT OAuth access tokens during worker turns through provider-, Agent-, and
  turn-bound daemon IPC. Keep refresh credentials DB-owned, redact upstream failures, clean pending
  IPC calls on cancellation or disconnect, and single-flight concurrent rotating-token refreshes.

## 0.10.0

### Minor Changes

- [`b4c5b07`](https://github.com/rullopat/bazilion/commit/b4c5b0790153c33d81b2a532e8451902d0f86b3c) Thanks [@rullopat](https://github.com/rullopat)! - Refresh the web application shell and responsive management surfaces, strengthen Team Policy
  lifecycle handling, and replace the optional `HEARTBEAT.md` profile convention with explicit
  interval and cron trigger instructions.

## 0.9.0

### Breaking Changes

- Replace Group, Profile Group, and Harness commands/routes with canonical `team`,
  `team-template`, and `team policy` surfaces. Remove compatibility aliases and require a fresh
  alpha data bootstrap for the consolidated `0001_init.sql` schema.

### Minor Changes

- [#37](https://github.com/rullopat/bazilion/pull/37) [`6e65d3e`](https://github.com/rullopat/bazilion/commit/6e65d3e97ceb0c4bfdbf996eda3ae194ddc4890a) Thanks [@rullopat](https://github.com/rullopat)! - Update the bundled Pi agent packages to 0.80.6 and refresh provider examples for the GPT-5.6
  Luna, Terra, and Sol model family.

### Patch Changes

- [#26](https://github.com/rullopat/bazilion/pull/26) [`1989c29`](https://github.com/rullopat/bazilion/commit/1989c29feaa60a3f4f26e2e640ca04507664fe0f) Thanks [@rullopat](https://github.com/rullopat)! - Complete the breaking alpha cleanup to canonical Teams, Team Templates, and Team Policy. Remove
  Group, Profile Group, Harness prototype, compatibility API/URL, and incremental migration
  surfaces; consolidate fresh installs into the final `0001_init.sql` schema.

## 0.8.0

### Minor Changes

- Add static skill content scanning for prompt-injection, credential access, exfiltration wording, and stealth Unicode. Risky skills now require explicit confirmation on import and per-agent attach, with findings surfaced in CLI, API, and web UI.

## 0.7.0

### Minor Changes

- Update pi agent packages to 0.79.10 and refresh provider/model setup.

  Adds Bazilion config support for the new pi-ai providers, refreshes model catalog examples, and improves first-run setup guidance for enabling providers and saving curated models.

## 0.6.0

### Minor Changes

- Bundle the production web UI into the published CLI package and add `bazilion dashboard` to start or reuse the local daemon, run the bundled web server, and open the dashboard.

## 0.5.1

### Patch Changes

- [#22](https://github.com/rullopat/bazilion/pull/22) [`8099ddb`](https://github.com/rullopat/bazilion/commit/8099ddbb4d500b16da1cec8ae25a3a6256b3e2a4) Thanks [@rullopat](https://github.com/rullopat)! - Telegram now renders agent replies with the same Markdown formatting as the Web UI.

  Replies previously arrived as plain text (no `parse_mode`), so `**bold**`, `# headings`, and `` `code` `` showed up as literal syntax, and long replies were truncated. A new converter reuses `marked`'s lexer (the same parse the Web UI uses) and walks the tokens into Telegram's supported HTML entity set (`<b>`/`<i>`/`<s>`/`<code>`/`<pre>`/`<a>`/`<blockquote>`), approximating the features Telegram has no entity for: headings → emoji-prefixed bold (`▎`/`▸`/`·` by level, since Telegram has no font sizing), tables → aligned monospace `<pre>` block, lists → `•`/`1.` bullets with indent and `☐`/`☑` task items, `---` → a box-char rule. A tag-aware splitter replaces truncation, chunking long replies under Telegram's 4096-char limit while keeping every entity balanced across the cut; if Telegram rejects a chunk's entities the mirror retries it once as plain text so a reply is never dropped. Error and verbose tool-trace lines stay plain text.

## 0.5.0

### Minor Changes

- [#9](https://github.com/rullopat/bazilion/pull/9) [`2ab6537`](https://github.com/rullopat/bazilion/commit/2ab6537a227422c7e3fb063458b75a7ac72faf82) Thanks [@rullopat](https://github.com/rullopat)! - Agent templates refresh: a two-sided bootstrap, a seeded USER.md, a richer workspace manual, and agent identity (avatar + creature) in the web UI.

  **Two-phase bootstrap + seeded USER.md.** The first-run ritual now asks about _you_ as well as the agent. Phase 1 fills IDENTITY.md (name, creature, vibe, emoji, optional avatar); phase 2 reads `user_md_get` → writes USER.md → `bootstrap_done`. New teams are seeded with a starter `USER.md` instead of an empty string, and a one-shot migration backfills existing teams whose `user_md` is still empty.

  **Richer default templates.** SOUL.md, AGENTS.md (now a full workspace operating manual — memory discipline, red lines, and external-channel etiquette for Telegram + future channels), and TOOLS.md are substantially expanded. IDENTITY.md gains **Creature** and **Avatar** fields.

  **Default-on templates, HEARTBEAT opt-in.** AGENTS.md and TOOLS.md now ship with every profile by default (previously opt-in); HEARTBEAT.md stays opt-in. Pass `null` to opt any of them out. The bazilion-managed `default` profile is brought in sync with the shipped templates on boot (operator edits to custom profiles are never touched).

  **Agent identity in the web UI.** Agents now expose a parsed `identity` (name, creature, vibe, avatar) read from their own IDENTITY.md. The agent list and detail pages render an avatar (http(s):// or data: URIs only) and creature, falling back to the emoji.

  **Profile create form redesign.** The two collapsible template teams are replaced by a tab per template plus a "templates to include" checklist — SOUL/IDENTITY are always included; BOOTSTRAP/AGENTS/TOOLS default on; HEARTBEAT defaults off. Disabling a template greys out its tab. The profile-team create form now prefills the starter USER.md.

  Strictly additive: existing endpoints, profiles, and agents behave unchanged. `Agent`/`ResolvedAgent` gain an optional `identity`, and `CreateProfileRequest` accepts `null` for `agents`/`tools`/`heartbeat` to skip those files.

## 0.4.0

### Minor Changes

- [#19](https://github.com/rullopat/bazilion/pull/19) [`a9715c2`](https://github.com/rullopat/bazilion/commit/a9715c2b90aba9933affc9e77b19495791f93694) Thanks [@rullopat](https://github.com/rullopat)! - Add Playwright browser automation and MCP client support.

  **Browser automation** — agents get a `browser_*` tool suite (navigate, snapshot, click, type, hover, select, fill_form, press_key, go_back, tabs, take_screenshot, console, network) backed by a persistent per-agent Playwright session that survives across turns. Perception is accessibility-tree-first (`browser_snapshot` returns an aria tree with `[ref=eN]` element refs — no vision model needed); screenshots are a secondary, multimodal escape hatch rendered inline in chat. A network-layer SSRF guard blocks loopback/private targets (override with `BROWSER_ALLOW_PRIVATE_NETWORK` for local dev). Configure on `/config` (Browser Automation) or via env. Run `pnpm exec playwright install chromium` once.

  **MCP client** — connect the daemon to Model Context Protocol servers over stdio (local subprocess), Streamable-HTTP, or SSE (with optional bearer auth). Each enabled server's tools are discovered and injected into every agent turn, namespaced `mcp__<server>__<tool>`. Manage with `bazilion mcp add|list|show|rm|enable|disable|test` or the `/config/mcp` page.

  Both run as long-lived daemon-side resources (idle-reaped, closed on shutdown) reached from the stateless per-turn worker over IPC. Tool results are now multimodal (text + images).

  **Bidirectional attachments across all clients** — send any file _in_ and receive any file _out_, on web, Telegram, and CLI. Inbound files travel as one generic `Attachment {name?, mimeType, data}`; the daemon classifies each at turn assembly: `image/*` goes to the model as **vision** (pi `prompt({images})`), everything else is **stored under the agent's home and referenced by path** so the agent opens/processes it with its tools. Attach via the web composer (📎 / paste / **drag-and-drop**), a Telegram photo/document/voice/etc., or `bazilion agent chat <id> --image <path>` / `--file <path>`.

  Outbound: tool-produced images (browser screenshots, MCP image results) surface as first-class deliverables — a standalone image block in the web chat (not buried in the tool call) and a photo on Telegram (regardless of mirror mode). Agents send arbitrary files back with a new **`deliver_file`** tool — a download link in the web chat, a document on Telegram, saved to disk on the CLI.

  Audio and video are intentionally deferred: pi and every wired provider are text+image only, so the model can't perceive non-image media as input yet (it gets a stored file + path) — revisit when a provider exposes those modalities. 25 MB per file.

### Patch Changes

- [#19](https://github.com/rullopat/bazilion/pull/19) [`a9715c2`](https://github.com/rullopat/bazilion/commit/a9715c2b90aba9933affc9e77b19495791f93694) Thanks [@rullopat](https://github.com/rullopat)! - Upgrade dependencies and refresh the model catalog examples.

  **pi 0.75.4 → 0.77.0** — bump `@earendil-works/pi-agent-core`, `pi-ai`, and `pi-coding-agent`, which ships an expanded built-in LLM model catalog. The `/config` provider catalog is already data-driven off pi's `getModels()`, so the new models surface automatically; the hardcoded per-provider example hints (`exampleModelFor` on `/config`, plus the `welcome` page and the `profile`/`provider`/`auth` CLI help) were refreshed to mirror the 0.77 catalog (e.g. `claude-opus-4-8`, `gpt-5.5`, `gemini-3-pro-preview`) and drop entries pi no longer lists.

  Also picked up in-range patch/minor updates across the tree (`@tobilu/qmd`, `hono`, `@hono/node-server`, `playwright`, `typebox`, `@biomejs/biome`, `tsup`, and the web/mobile toolchains). Mobile's Expo-pinned native modules (`react-native-reanimated`, `react-native-gesture-handler`, `react-native-worklets`) were intentionally held at the versions Expo SDK 56 blesses.

## 0.3.0

### Minor Changes

- **Telegram integration.** Agents can now live in a Telegram forum supergroup — one topic per agent, two-way chat, and a ⚙ bazilion control-plane topic.

  - **Connect** a bot + forum supergroup via the web (`/config/integrations/telegram`) or CLI (`bazilion telegram config set`), with a preflight health check (bot identity, supergroup reachable, forum topics enabled, Manage Topics permission, Privacy Mode off).
  - **Spawn and bind** agents from Telegram (`/spawn`, `/spawn_team`, `/talk`), the web agent page, or `bazilion telegram bind`. Each agent gets its own named topic with a profile-derived icon; per-team templates control topic naming and rename propagation.
  - **Two-way chat:** type in an agent's topic to run a turn; replies mirror back with a typing indicator and a 👀 reaction. Messages sent while the agent is busy are queued and answered together. Inbound photos/documents/voice are downloaded (≤20 MB) and referenced for the agent.
  - **Access control** with trust-on-first-use: the first user to message the bot becomes owner; owners manage members with `/allow` / `/deny` (also the web Access control card and `bazilion telegram allow`).
  - **Resilience:** per-agent inbound/outbound rate budgets, an outbound send queue, a polling stall-watchdog auto-restart, supergroup-migration reconnect, and lazy reconciliation when a topic is deleted in Telegram.

  New Telegram wire types in `@bazilion/api-types`; `@bazilion/client` and `bazilion` bump in lockstep (fixed team).

## 0.2.1

### Patch Changes

- [#5](https://github.com/rullopat/bazilion/pull/5) [`9707acc`](https://github.com/rullopat/bazilion/commit/9707acceb58983b6fc83be2accba1312d5ac00f3) Thanks [@rullopat](https://github.com/rullopat)! - **Fix `bazilion@0.2.0` crash on `serve`** — the npm package was broken; `npx bazilion serve` exited with `ERR_MODULE_NOT_FOUND: Cannot find package 'sqlite'` before the daemon could bind a port.

  Two build-pipeline bugs in `apps/cli/tsup.config.ts`:

  - esbuild's hardcoded known-builtins list predates `node:sqlite` (Node 22+). It auto-externalizes `node:` imports before plugin `onResolve` hooks can intercept them, then strips the `node:` prefix at print time — so `from 'node:sqlite'` shipped as `from "sqlite"` in the bundle, which Node tried to resolve from `node_modules` and failed. There's no esbuild flag to force-keep the prefix; the fix is a post-build string replace in tsup's `onSuccess` hook.
  - SQL migration files weren't being staged into `dist/`. `migrate.ts` reads them relative to `import.meta.url` (i.e. `dist/migrations/`), but tsup only emits JS. The published 0.2.0 has this bug too — the sqlite crash just masked it. The same `onSuccess` hook now copies `apps/daemon/src/core/db/migrations/*.sql` into `dist/migrations/`.

  Verified with a clean `BAZILION_HOME`: `node dist/cli.js serve` boots, auto-bootstraps `~/.bazilion`, writes `auth.json`, listens on the port, and `/api/health` returns 200.

  No source changes; no API or wire-shape changes. The `@bazilion/client` and `@bazilion/api-types` bumps are lockstep-fixed by `.changeset/config.json`.

## 0.2.0

### Minor Changes

- [#1](https://github.com/rullopat/bazilion/pull/1) [`27a0456`](https://github.com/rullopat/bazilion/commit/27a0456d244361fbab9c79a61491b00c23727cfb) Thanks [@rullopat](https://github.com/rullopat)! - **Profile Teams (BAZ-002)** — preconfigured team templates that spawn N agents into a target team in one atomic call.

  - New `profile_groups` + `profile_group_members` schema; CRUD via `GET|POST|PATCH|DELETE /api/profile-teams` and `PUT /api/profile-teams/:id/members`.
  - `POST /api/profile-teams/:id/spawn` resolves member name collisions with `-2`, `-3`, … suffixes, auto-creates the target team when its slug doesn't exist, and rolls back the whole batch on any failure (with retry-with-backoff cleanup of orphan agent dirs).
  - CLI: `bazilion profile-team create/list/show/update/edit/delete/spawn`.
  - Web UI: `/profile-teams` list + detail pages under a new "templates" tab that shares space with profiles; the sidebar `+ new ▾` menu has two sections (spawn agent from template / spawn team from template); empty teams show a "spawn team from template" CTA.
  - Wire types: `ProfileGroup`, `ProfileGroupMember`, `ProfileTeamDetail`, `ProfileGroupWithCount`, plus `Create|Update|PutMembers|SpawnProfileGroupRequest` and `SpawnProfileGroupResponse` in `@bazilion/api-types`.

  **Other fixes shipped with this release**

  - Friendly error when deleting a profile that's still referenced by a profile team (was a raw SQLite FK error).
  - Web UI now surfaces daemon errors on profile delete (was silently swallowed).
  - New shared `<Button variant="primary|ghost|danger">` component + `.danger-btn` CSS class — prevents the "bare `<button type='button'>` lost all styling" class of bug.
  - Theme flash on navigation fixed (root layout now uses `data-layout` instead of `className` so the pre-paint `.dark` class survives reconciliation).

## 0.1.1

### Patch Changes

- Release v0.1.1.

  - **Shared USER.md editing for agents.** New `user_md_get` / `user_md_write` tools let any agent in a team update the shared USER.md with optimistic-etag concurrency control. Previously agents could only read it. USER.md is capped at 12 KB (it's inlined into every system prompt).
  - **Provider expansion.** Switched the underlying pi-ai package from `@mariozechner/pi-ai` to `@earendil-works/pi-ai`. New providers wired through `loadProviderConfigFromEnv`: DeepSeek, Fireworks, Together, Moonshot AI, Kimi Coding, MiniMax, Xiaomi MiMo, OpenCode, GitHub Copilot, Cloudflare AI Gateway, Cloudflare Workers AI, llama.cpp.
  - **Web fetch tool hardened.** Readability extraction + markdown output, SSRF guard with DNS-rebinding re-validation, 15-min LRU per `${mode}|${url}`. UA spoofs desktop Safari.
  - **Worker IPC protocol extended.** `UserMdHost` joins `MessagingHost` as a daemon-side RPC surface; the worker no longer needs a SQLite handle to touch shared state.
  - **Web UI polish.** Services config page, root chat layout, theme tokens, FieldRow component.
  - **Backlog system grows.** BAZ-002 (Profile Teams — preconfigured team templates) and BAZ-003 (Hermes-style self-learning loop) added as drafts under `docs/backlog/draft/`.
