# Backlog

One file per user story, `BAZ-NNN-short-slug.md`, in `draft/` (an idea), `in_progress/` or
`done/`; move the file when its state changes. A story holds the outcome, the scope, a short
as-built summary and the known limits, in 25 to 60 lines. Current behaviour belongs in the
[guides](../README.md). Stories of removed features are deleted (Git history keeps them), and IDs
are never reused, so the gaps below are deliberate. An epic is a story that lists the stories of
one goal.

## Planned

Planned after comparing OpenClaw's tools with Bazilion's (2026-11-26). 0.63.0 improved the tools
Agents already had (BAZ-086 to BAZ-088, with background commands) and 0.64.0 added the missing ones
that are useful (BAZ-089 to BAZ-092). 0.65.0 (2026-11-27) brought video, music and speech, the Agent
in the workspace, and three changes to the workspace itself (BAZ-095 to BAZ-099). 0.66.0
(2026-11-28) brought tool search and Code Mode, message times, and the browser chosen in the
conversation (BAZ-100 to BAZ-102), and removed reviewed learning (BAZ-103). 0.67.0 (2026-11-28)
removed AGENTS.md and TOOLS.md from Agent homes, leaving SOUL.md for who an Agent is and how it
works (BAZ-105), kept secrets out of background job logs (BAZ-106) and added searching posts on X
(BAZ-107). Three ideas of 2026-11-29 are drafts with their research and the choices still open: more
than one person (BAZ-109), other machines, phone and tablet (BAZ-110), and databases and apps Agents
make (BAZ-111). The 1.0 epic (BAZ-112, drafted on 2026-11-29) lists what 1.0 takes: BAZ-110,
updating from the web UI (BAZ-113, shipped in 0.68.0), a safe start and a replaceable bootstrap
token (BAZ-114 and BAZ-115, shipped in 0.69.0), skills Agents write for themselves, which replace
reviewed learning, and About you shared by every Team (BAZ-104 and BAZ-108, shipped in 0.70.0), the
phone part of BAZ-110, backups on a schedule and an Agent's browser without an open debugging port
(BAZ-116 to BAZ-118, shipped in 0.71.0), and items that get a story when picked. On 2026-12-03 the
rest of BAZ-110 left 1.0, and your Chrome allowed once (BAZ-119) joined it and shipped in 0.75.0. On
2026-12-08 three more joined it, one release each: Setup → Models by what
Agents can do, with a fallback model (BAZ-127, BAZ-128, shipped in 0.85.0), files shown as what they
are (BAZ-129, shipped in 0.86.0) and a Markdown editor (BAZ-130, shipped in 0.87.0), then on
2026-12-09 a viewer that fills the screen and goes from one file to the next (BAZ-139, shipped in
0.88.0) and Agents and Teams saved as templates as they have become (BAZ-140, in 0.89.0). 0.90.0
(2026-12-09) brought updates that install the packages a release was checked with (BAZ-141), and
0.91.0 (2026-12-10) what came up while using it.
Team memory searched by meaning with qmd's whole pipeline joined 1.0 on 2026-12-14 (BAZ-142,
0.94.0), and Windows in beta on 2026-12-15 (BAZ-143, 0.95.0). 0.96.0 (2026-12-17) trims what every
request carries to what its Agent needs (BAZ-144), and 0.97.0 keeps a conversation cached for longer
where a provider lets it and the owner's account name out of the prompt (BAZ-145). 0.98.0 reads a
local server's list again (BAZ-147) and adds multi-gufo, a local server for chat and media
(BAZ-148). Requests between Agents with a state, a conversation of their own, files and a
cancel joined 1.0 on 2026-12-23 (BAZ-151, 0.99.0), with an Agent's role in ROLE.md and the card
its teammates look up (BAZ-152). 0.99.4 rebuilds Setup with one line per thing, and gives every
ability a model and a fallback per Agent (BAZ-153). What comes after
1.0 was drafted on 2026-12-08: views beside the chat (BAZ-131), a terminal for you and for Agents
(BAZ-132), and Bazilion as a building block for custom solutions (BAZ-134, MIT always), with
packages, a public API, events, an MCP server and many Bazilions run from one place (BAZ-133,
BAZ-135 to BAZ-138). Working with other agents both ways through ACP, the Agent Client Protocol, was
drafted on 2026-12-18 (BAZ-146), and on 2026-12-23 its client side built on acpx, a ready-made
ACP client (BAZ-149), and Agents of several Bazilions on one server working together through A2A,
the Agent2Agent protocol (BAZ-150). Memory search on an index of Bazilion's own, with models from
your providers in place of qmd's, was drafted and built on 2026-12-30 (BAZ-155, 0.101.0), measured
against qmd with `pnpm eval:memory`, which searches a made-up home every way there is. 0.102.0
gives memory search's two models, the review model and the model that searches X what chat and
the media models have: a menu of what the connected accounts offer, and a fallback (BAZ-157);
and the same search finds what an Agent's own conversations said, every message of them
(BAZ-156, drafted with BAZ-155). 0.103.0 calls the local server of BAZ-148 llama-swap, which it
is, and lists llama-swap's selectors as chat models: a name for several models, answered by
whichever of them is loaded (BAZ-158). 0.104.0 makes a turn last, five stories drafted and built
on 2026-12-31: a message told to a working Agent, which reads it after the step it is at
(BAZ-159); a reply in progress on every page that shows its conversation, wherever the turn
started (BAZ-160); approvals and questions that wait as long as it takes, a restart included
(BAZ-161); a turn that a stop of Bazilion cut short and the next start goes on with (BAZ-162);
and a long conversation's summary made ahead of time, between two turns (BAZ-163). 0.105.0 says
what a working Agent is at, drafted and built on 2027-01-01: what its model is doing, with how
far a server of one's own has read what it was sent, and what a script is for (BAZ-164). 0.106.0,
of the same day, deletes a Team with the Agents it has, after saying what goes (BAZ-165), and
sets a Team apart from its Agents in the list (BAZ-166). 0.107.0 gives the models only a server
of one's own serves their place: a voice described or cloned, a picture written as SVG, decisions
and moderation (BAZ-167). 0.108.0 (2027-01-02) has connecting such a server take all of it: every
chat model, and each line of What Agents can do that had no model (BAZ-168).

| ID | Story | Release |
| --- | --- | --- |
| [BAZ-112](draft/BAZ-112-bazilion-1-0.md) | Bazilion 1.0 (epic) | 1.0 |
| [BAZ-131](draft/BAZ-131-views-beside-the-chat.md) | Views beside the chat: ones Bazilion ships, ones Agents make | later |
| [BAZ-132](draft/BAZ-132-a-terminal-for-you-and-agents.md) | A terminal for you and for Agents | later |
| [BAZ-134](draft/BAZ-134-bazilion-as-a-building-block.md) | Bazilion as a building block for custom solutions (epic) | later |
| [BAZ-133](draft/BAZ-133-packages.md) | Packages: a solution as one installable thing | later |
| [BAZ-135](draft/BAZ-135-a-public-api-that-stays.md) | A public API that stays | later |
| [BAZ-136](draft/BAZ-136-events-in-and-out.md) | Events out to other software, wakes in from it | later |
| [BAZ-137](draft/BAZ-137-bazilion-as-an-mcp-server.md) | Bazilion as an MCP server | later |
| [BAZ-138](draft/BAZ-138-managed-by-other-software.md) | Many Bazilions run from one place | later |
| [BAZ-146](draft/BAZ-146-other-agents-through-acp.md) | Other agents through ACP, both ways | later |
| [BAZ-149](draft/BAZ-149-other-agents-through-acpx.md) | Other agents through acpx, a ready-made ACP client | later |
| [BAZ-150](draft/BAZ-150-agents-across-bazilions-through-a2a.md) | Agents across Bazilions through A2A | later |
| [BAZ-109](draft/BAZ-109-more-than-one-person.md) | More than one person | later |
| [BAZ-110](draft/BAZ-110-machines-phone-tablet.md) | Other machines; its phone and tablet part is BAZ-116 | later |
| [BAZ-111](draft/BAZ-111-agents-own-apps.md) | Databases and apps Agents make | later |
| [BAZ-093](draft/BAZ-093-later-tools.md) | The rest of OpenClaw's tool list | later |

**Schema.** Since 0.63.0 (BAZ-094) an upgrade migrates the home instead of needing a fresh one
([upgrading](../upgrades.md)); each schema change ships with its own migration.

## Done

| ID | Story | Release | Guide |
| --- | --- | --- | --- |
| [BAZ-005](done/BAZ-005-agent-templates-refresh.md) | Agent templates with a two-sided first run | 0.5.0 | |
| [BAZ-006](done/BAZ-006-shell-sandbox-and-approval.md) | Docker shell sandbox and dangerous-command approval | 0.11.0 | [coding](../coding-environments.md) |
| [BAZ-007](done/BAZ-007-simple-installer-and-dashboard.md) | One-command install and dashboard launch | 0.6.0 | [README](../../README.md) |
| [BAZ-008](done/BAZ-008-skill-content-scan.md) | Skill content scan | 0.8.0 | |
| [BAZ-015](done/BAZ-015-team-templates.md) | Team templates | 0.9.0 | [Team Policy](../team-policy.md) |
| [BAZ-016](done/BAZ-016-team-policy.md) | Team Policy | 0.9.0 | [Team Policy](../team-policy.md) |
| [BAZ-018](done/BAZ-018-canonical-teams-cleanup.md) | One Team vocabulary and a clean-install schema | 0.9.0 | [upgrades](../upgrades.md) |
| [BAZ-019](done/BAZ-019-scheduled-triggers.md) | Scheduled triggers | 0.10.0 | [agent engine](../agent-engine.md#9-scheduler) |
| [BAZ-023](done/BAZ-023-worker-oauth-refresh.md) | ChatGPT token refresh during long turns | 0.11.0 | |
| [BAZ-024](done/BAZ-024-consistent-backup-restore.md) | Consistent backup and checked restore | 0.11.0 | [backup](../backup.md) |
| [BAZ-025](done/BAZ-025-agent-loop-circuit-breaker.md) | Agent-message loop breaker | 0.12.0 | |
| [BAZ-026](done/BAZ-026-operator-attention-center.md) | Attention | 0.12.0 | [attention](../attention-notifications.md) |
| [BAZ-028](done/BAZ-028-private-web-gateway.md) | Private web gateway | 0.13.0 | [private gateway](../private-gateway.md) |
| [BAZ-029](done/BAZ-029-single-owner-telegram-pairing.md) | Telegram owner pairing | 0.13.0 | [Telegram](../telegram.md) |
| [BAZ-030](done/BAZ-030-encrypted-backups.md) | Encrypted backups | 0.13.0 | [backup](../backup.md) |
| [BAZ-034](done/BAZ-034-durable-agent-deliverables.md) | Saved results | 0.15.0 | [results](../results.md) |
| [BAZ-035](done/BAZ-035-conversation-library.md) | Conversation library | 0.15.0 | [conversations](../conversations.md) |
| [BAZ-036](done/BAZ-036-visible-follow-up-queue.md) | Follow-up queue | 0.15.0 | [follow-up queue](../follow-up-queue.md) |
| [BAZ-037](done/BAZ-037-structured-agent-questions.md) | Agent questions | 0.15.0 | [questions](../questions.md) |
| [BAZ-038](done/BAZ-038-telegram-attention-notifications.md) | Attention notifications on Telegram | 0.15.0 | [attention](../attention-notifications.md) |
| [BAZ-039](done/BAZ-039-repository-instructions.md) | Repository instructions | 0.16.0 | [coding](../coding-environments.md) |
| [BAZ-041](done/BAZ-041-live-tool-output.md) | Live tool output | 0.17.0 | [change review](../change-review.md) |
| [BAZ-042](done/BAZ-042-git-change-review.md) | Change review | 0.17.0 | [change review](../change-review.md) |
| [BAZ-053](done/BAZ-053-remove-expo-mobile-app.md) | Remove the Expo mobile app | 0.21.0-beta.1 | |
| [BAZ-056](done/BAZ-056-remove-cli-chat-repl.md) | Remove the interactive CLI chat loop | 0.21.0-beta.1 | |
| [BAZ-059](done/BAZ-059-pi-image-generation.md) | Image generation | 0.22.0 | [image generation](../image-generation.md) |
| [BAZ-069](done/BAZ-069-web-research-and-managed-browser.md) | Web research and the managed browser | 0.23.0 | [web research](../web-research.md), [browser](../browser-research.md) |
| [BAZ-071](done/BAZ-071-installation-diagnostics.md) | Installation diagnostics | 0.24.0 | |
| [BAZ-072](done/BAZ-072-web-workspace.md) | One web workspace | 0.50.0 | [workspace](../workspace.md) |
| [BAZ-073](done/BAZ-073-models-by-function.md) | Models by function, connected in one step | 0.51.0 | [models and providers](../models-and-providers.md) |
| [BAZ-074](done/BAZ-074-tools-and-model-names.md) | Tools with typed settings, model names in the menus | 0.52.0 | [tools](../tools.md) |
| [BAZ-075](done/BAZ-075-manage-pages.md) | Manage pages on the shared parts | 0.53.0 | [manage](../manage.md) |
| [BAZ-076](done/BAZ-076-ux-walkthrough.md) | The walkthrough's changes to the web app | 0.54.0 | [workspace](../workspace.md), [attention](../attention-notifications.md) |
| [BAZ-077](done/BAZ-077-live-and-away.md) | Live updates, reaching the operator when away, browser tests | 0.55.0 | [workspace](../workspace.md#live), [coding environments](../coding-environments.md) |
| [BAZ-078](done/BAZ-078-cost-search-and-checks.md) | Usage and cost, failed turns in Attention, conversation search, checks on CI | 0.56.0 | [usage](../usage.md), [Attention](../attention-notifications.md#failed-background-turns), [conversations](../conversations.md#search) |
| [BAZ-079](done/BAZ-079-polish-and-fixes.md) | Polish and fixes: teammates, live lists, kept places, a bug hunt | 0.57.0 | [Team Policy](../team-policy.md), [agent engine](../agent-engine.md#5-tools), [workspace](../workspace.md#live) |
| [BAZ-080](done/BAZ-080-say-what-it-does.md) | Say what it does: connections, roles, names, a Team's day, common connections | 0.58.0 | [MCP](../mcp.md#common-connections), [Team Policy](../team-policy.md), [manage](../manage.md#agents), [workspace](../workspace.md) |
| [BAZ-081](done/BAZ-081-full-conversations.md) | Full conversations: automatic compaction, the whole history, a window meter | 0.59.0 | [conversations](../conversations.md), [agent engine](../agent-engine.md#2-the-worker) |
| [BAZ-082](done/BAZ-082-recall.md) | Recall: the Agent rereads what a summary replaced | 0.60.0 | [conversations](../conversations.md), [agent engine](../agent-engine.md#5-tools) |
| [BAZ-083](done/BAZ-083-mac-app-install.md) | Install without Node: one line, then the Bazilion app | 0.61.0 | [installing](../install.md) |
| [BAZ-084](done/BAZ-084-context-windows.md) | Context windows: from the server or set by hand, never assumed | 0.62.0 | [models and providers](../models-and-providers.md#context-windows), [agent engine](../agent-engine.md#2-the-worker) |
| [BAZ-085](done/BAZ-085-exchanges.md) | Exchanges between Agents: no length limit, stopped by repetition or by you | 0.62.0 | [Team Policy](../team-policy.md#exchanges-between-agents) |
| [BAZ-094](done/BAZ-094-migrations.md) | Upgrades keep your home: database migrations | 0.63.0 | [upgrading](../upgrades.md) |
| [BAZ-086](done/BAZ-086-commands-and-files.md) | Commands that keep running, approvals that remember, file tools in Docker | 0.63.0 | [coding](../coding-environments.md), [tools](../tools.md) |
| [BAZ-087](done/BAZ-087-search-pages-browser.md) | Search filters, long pages kept whole, a browser for checking web apps | 0.63.0 | [web research](../web-research.md), [browser research](../browser-research.md) |
| [BAZ-088](done/BAZ-088-questions-messages-recall-pictures.md) | Questions in one card, quiet messages, recall across conversations, pictures from pictures | 0.63.0 | [questions](../questions.md), [image generation](../image-generation.md) |
| [BAZ-089](done/BAZ-089-schedules-agents-set.md) | Schedules an Agent sets itself | 0.64.0 | [agent engine](../agent-engine.md#9-scheduler) |
| [BAZ-090](done/BAZ-090-secrets-asked-for.md) | Secrets an Agent asks for, kept out of the conversation | 0.64.0 | [questions](../questions.md#secrets-an-agent-asks-for) |
| [BAZ-091](done/BAZ-091-images-pdfs-voice.md) | Images, PDFs and voice notes an Agent can read | 0.64.0 | [speech](../speech.md#transcription), [Telegram](../telegram.md) |
| [BAZ-092](done/BAZ-092-helpers.md) | Helpers: short runs of the same Agent | 0.64.0 | [agent engine](../agent-engine.md#helpers) |
| [BAZ-095](done/BAZ-095-video-music-sound.md) | Videos, music and sound an Agent makes | 0.65.0 | [video and sound](../video-and-sound.md) |
| [BAZ-096](done/BAZ-096-speech.md) | Speech: Agents that talk, dictation, any audio transcribed | 0.65.0 | [speech](../speech.md), [Telegram](../telegram.md) |
| [BAZ-097](done/BAZ-097-agent-in-the-workspace.md) | The Agent in the workspace: views, theme, progress, a canvas | 0.65.0 | [workspace](../workspace.md#the-agent-in-the-workspace), [results](../results.md) |
| [BAZ-098](done/BAZ-098-list-order-and-width.md) | The list on the left: your order, your width | 0.65.0 | [workspace](../workspace.md), [manage](../manage.md) |
| [BAZ-099](done/BAZ-099-messages-show-at-once.md) | What happens elsewhere shows in the conversation at once | 0.65.0 | [workspace](../workspace.md#live) |
| [BAZ-100](done/BAZ-100-tool-search-and-code-mode.md) | Tool search and Code Mode | 0.66.0 | [agent engine](../agent-engine.md#tool-search-and-code-mode), [MCP](../mcp.md#tools-found-when-needed) |
| [BAZ-101](done/BAZ-101-message-times.md) | When each message was sent, and a line for each day | 0.66.0 | [workspace](../workspace.md) |
| [BAZ-102](done/BAZ-102-browser-per-conversation.md) | Which browser, chosen in the conversation | 0.66.0 | [managed browser](../browser-research.md#its-own-or-yours-per-conversation) |
| [BAZ-103](done/BAZ-103-reviewed-learning-removed.md) | Reviewed learning removed | 0.66.0 | [upgrading](../upgrades.md) |
| [BAZ-105](done/BAZ-105-soul-only.md) | One file for who an Agent is: AGENTS.md and TOOLS.md removed | 0.67.0 | [upgrading](../upgrades.md), [agent engine](../agent-engine.md) |
| [BAZ-106](done/BAZ-106-job-logs-without-secrets.md) | Background job logs without secrets | 0.67.0 | [coding](../coding-environments.md#background-jobs) |
| [BAZ-107](done/BAZ-107-x-search.md) | Search posts on X | 0.67.0 | [web research](../web-research.md) |
| [BAZ-113](done/BAZ-113-updating-from-the-web-ui.md) | Updating from the web UI | 0.68.0 | [upgrading](../upgrades.md), [installing](../install.md) |
| [BAZ-114](done/BAZ-114-safe-to-start.md) | Safe to start: first run asks where commands run, and a security page | 0.69.0 | [security](../security.md), [coding](../coding-environments.md#host-or-docker) |
| [BAZ-115](done/BAZ-115-replaceable-bootstrap-token.md) | A bootstrap token that can be replaced | 0.69.0 | [security](../security.md#when-something-leaked), [private gateway](../private-gateway.md#lost-device) |
| [BAZ-104](done/BAZ-104-skills-agents-write.md) | Skills Agents write for themselves | 0.70.0 | [skills](../skills.md) |
| [BAZ-108](done/BAZ-108-about-you-shared.md) | About you, shared by every Team | 0.70.0 | [About you](../about-you.md) |
| [BAZ-116](done/BAZ-116-phone-and-tablet.md) | Phone and tablet: on the home screen, notified while closed | 0.71.0 | [phone and tablet](../phone.md) |
| [BAZ-117](done/BAZ-117-scheduled-backups.md) | Backups on a schedule | 0.71.0 | [backup](../backup.md#on-a-schedule) |
| [BAZ-118](done/BAZ-118-browser-without-open-port.md) | An Agent's browser without an open debugging port | 0.71.0 | [security](../security.md#who-can-reach-bazilion) |
| [BAZ-119](done/BAZ-119-chrome-extension.md) | Your Chrome, allowed once: the Bazilion extension | 0.75.0 | [browser](../browser-research.md#your-running-browser) |
| [BAZ-120](done/BAZ-120-requests-to-the-model.md) | Requests to the model, in Developer tools | 0.79.0 | [developer tools](../developer-tools.md) |
| [BAZ-121](done/BAZ-121-the-page-stays-quick.md) | The page stays quick with a lot in it | 0.80.0 | [workspace](../workspace.md) |
| [BAZ-122](done/BAZ-122-quick-with-a-lot-part-two.md) | Quick with a lot in it, part two | 0.81.0 | [agent engine](../agent-engine.md) |
| [BAZ-123](done/BAZ-123-finding-your-way-in-a-long-conversation.md) | Finding your way in a long conversation: a timeline, and earlier messages a line each | 0.83.0 | [workspace](../workspace.md), [conversations](../conversations.md) |
| [BAZ-124](done/BAZ-124-the-timeline-is-the-scroll-bar.md) | The timeline is the conversation's scroll bar | 0.84.0 | [workspace](../workspace.md) |
| [BAZ-125](done/BAZ-125-a-connection-for-answers-only.md) | A connection for answers only | 0.84.0 | [team policy](../team-policy.md) |
| [BAZ-126](done/BAZ-126-files-given-to-a-page.md) | Files given to a page: an upload without you | 0.84.0 | [browser](../browser-research.md) |
| [BAZ-127](done/BAZ-127-models-by-what-agents-can-do.md) | Setup → Models by what Agents can do | 0.85.0 | [models](../models-and-providers.md) |
| [BAZ-128](done/BAZ-128-a-fallback-model.md) | A fallback model when a provider refuses a reply | 0.85.0 | [models](../models-and-providers.md#the-fallback-model), [conversations](../conversations.md) |
| [BAZ-129](done/BAZ-129-files-shown-as-what-they-are.md) | Files shown as what they are, in Files and in the chat | 0.86.0 | [results](../results.md#the-viewer), [workspace](../workspace.md) |
| [BAZ-130](done/BAZ-130-a-markdown-editor.md) | A Markdown editor wherever Markdown is written | 0.87.0 | [workspace](../workspace.md#writing-markdown) |
| [BAZ-139](done/BAZ-139-a-viewer-that-fills-the-screen.md) | A viewer that fills the screen, from one file to the next | 0.88.0 | [results](../results.md#the-viewer) |
| [BAZ-140](done/BAZ-140-agents-and-teams-saved-as-templates.md) | An Agent or a Team saved as a template, as it has become | 0.89.0 | [manage](../manage.md#agent-templates), [team policy](../team-policy.md) |
| [BAZ-141](done/BAZ-141-an-update-installs-what-was-checked.md) | An update installs the packages its release was checked with | 0.90.0 | [upgrades](../upgrades.md#from-bazilion-itself) |
| [BAZ-142](done/BAZ-142-memory-searched-by-meaning.md) | Team memory searched by meaning, with qmd's whole pipeline | 0.94.0 | [memory](../schedules-and-messages.md#how-notes-are-found) |
| [BAZ-143](done/BAZ-143-windows-in-beta.md) | Windows, in beta | 0.95.0 | [install](../install.md#windows-beta) |
| [BAZ-144](done/BAZ-144-what-an-agent-is-told.md) | What an Agent is told is Bazilion's, and what it needs | 0.96.0 | [agent engine](../agent-engine.md), [browser](../browser-research.md) |
| [BAZ-145](done/BAZ-145-cached-for-an-hour.md) | A conversation kept cached for an hour, and no account name in what is sent | 0.97.0 | [models and providers](../models-and-providers.md#what-stays-cached), [agent engine](../agent-engine.md) |
| [BAZ-147](done/BAZ-147-a-local-servers-list-read-again.md) | A local server's list of models read again | 0.98.0 | [models and providers](../models-and-providers.md#chat-models) |
| [BAZ-148](done/BAZ-148-multi-gufo.md) | multi-gufo, a local server for chat and media | 0.98.0 | [models and providers](../models-and-providers.md#a-llama-swap-server) |
| [BAZ-151](done/BAZ-151-requests-between-agents.md) | Requests between Agents: a state, a conversation of their own, files, a cancel | 0.99.0 | [messages](../schedules-and-messages.md#messages-between-agents), [conversations](../conversations.md) |
| [BAZ-152](done/BAZ-152-role-and-agent-card.md) | An Agent's role in ROLE.md, and its card | 0.99.0 | [agent engine](../agent-engine.md), [upgrades](../upgrades.md) |
| [BAZ-153](done/BAZ-153-setup-one-line-per-thing.md) | Setup with one line per thing, and models per ability | 0.99.4 | [models and providers](../models-and-providers.md), [apps](../mcp.md) |
| [BAZ-154](done/BAZ-154-local-models-see-pictures.md) | Local models see pictures | 0.99.5 | [models and providers](../models-and-providers.md#pictures) |
| [BAZ-155](done/BAZ-155-memory-on-an-index-of-our-own.md) | Memory search on an index of Bazilion's own | 0.101.0 | [memory](../schedules-and-messages.md#how-notes-are-found), [upgrades](../upgrades.md#the-database) |
| [BAZ-157](done/BAZ-157-a-menu-and-a-fallback-for-every-model.md) | A menu and a fallback for every model Agents' tools use | 0.102.0 | [memory](../schedules-and-messages.md#how-notes-are-found), [coding](../coding-environments.md), [web research](../web-research.md) |
| [BAZ-156](done/BAZ-156-conversations-in-the-memory-search.md) | What was said in conversations, in the memory search | 0.102.0 | [memory](../schedules-and-messages.md#what-was-said-in-conversations), [conversations](../conversations.md) |
| [BAZ-158](done/BAZ-158-llama-swap-and-whichever-model-is-loaded.md) | llama-swap by its name, and a model that is whichever one is loaded | 0.103.0 | [models and providers](../models-and-providers.md#a-llama-swap-server), [upgrades](../upgrades.md) |
| [BAZ-159](done/BAZ-159-tell-a-working-agent-now.md) | Tell a working Agent something now | 0.104.0 | [follow-up queue](../follow-up-queue.md#tell-a-working-agent-now) |
| [BAZ-160](done/BAZ-160-a-reply-in-progress-on-every-device.md) | A reply in progress, on every device | 0.104.0 | [conversations](../conversations.md#a-reply-in-progress-on-every-device) |
| [BAZ-161](done/BAZ-161-what-waits-for-you-waits.md) | What waits for you waits as long as it takes | 0.104.0 | [questions](../questions.md#through-a-restart), [coding](../coding-environments.md#dangerous-command-approval), [attention](../attention-notifications.md) |
| [BAZ-162](done/BAZ-162-a-cut-off-turn-goes-on-by-itself.md) | A cut-off turn goes on by itself | 0.104.0 | [upgrades](../upgrades.md#what-a-stop-does-to-running-work), [agent engine](../agent-engine.md#what-a-start-goes-on-with) |
| [BAZ-163](done/BAZ-163-summaries-made-ahead-of-time.md) | Summaries made ahead of time | 0.104.0 | [conversations](../conversations.md#summaries-ahead-of-time) |
| [BAZ-164](done/BAZ-164-what-an-agent-is-doing.md) | What an Agent is doing | 0.105.0 | [workspace](../workspace.md#what-an-agent-is-doing), [agent engine](../agent-engine.md#while-a-turn-runs) |
| [BAZ-165](done/BAZ-165-delete-a-team-with-its-agents.md) | Delete a Team with its Agents | 0.106.0 | [manage](../manage.md#teams) |
| [BAZ-166](done/BAZ-166-a-team-stands-out-in-the-list.md) | A Team stands out in the list | 0.106.0 | [workspace](../workspace.md) |
| [BAZ-167](done/BAZ-167-more-kinds-of-models.md) | More kinds of models: voices made, pictures as SVG, decisions, moderation | 0.107.0 | [more kinds of models](../more-kinds-of-models.md) |
| [BAZ-168](done/BAZ-168-connecting-takes-all-of-it.md) | Connecting a llama-swap server takes all of it | 0.108.0 | [models and providers](../models-and-providers.md#connecting-takes-all-of-it) |
