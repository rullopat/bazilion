---
id: BAZ-116
title: "Phone and tablet: on the home screen, notified while closed"
status: done
created: 2026-11-30
shipped: 2026-11-30
release: v0.71.0
---

# BAZ-116 — Phone and tablet: on the home screen, notified while closed

## Outcome

The first part of [BAZ-110](../draft/BAZ-110-machines-phone-tablet.md) and item 8 of the 1.0
epic ([BAZ-112](../draft/BAZ-112-bazilion-1-0.md)), asked for on 2026-11-30 as the next
version. Before, a phone opened the web UI in a browser tab, and a notification came only while
a Bazilion tab was open, or through Telegram.

## As built

- **Installable:** a web app manifest, icons made from the logo (`scripts/web-icons.sh`) and the
  head tags that put Bazilion on a home screen in its own window.
- **Notifications while closed** (web push): a browser subscribes with this home's key, the
  daemon encrypts each notification for it (RFC 8291) and signs it (RFC 8292), and a service
  worker that does nothing else shows it and opens the conversation on a tap.
- **When:** an Agent starts waiting (a question, a secret, an action, a command or tool to
  approve), or ends a turn of a conversation with the owner: their message or follow-up, and
  what goes on with that work (a job or helper that ended, a teammate's reply).
- **Not while someone is looking:** a page that has the focus says so every 30 seconds; while
  any does, on any device, nothing is sent. An Agent that still waits when nobody looks any
  more is announced then, as is a turn that ended with no page there for it.
- **One switch per device:** **Notify me on this device** in the person menu, and a card under
  **Setup → Access** that lists the devices, with **Send a test** and **Remove**;
  `bazilion notification devices|test|remove-device`. A device is its browser session and ends
  with it.
- **Without a push service** the open page notifies as before, for what waits.
- Schema 9: `push_subscriptions`. Guide: [phone and tablet](../../phone.md).

## Decided while building (not asked)

- Web push through the browser vendors' services, not a native app or a service of ours.
- Presence across devices decides, not each device for itself: a phone stays quiet while you
  chat at the desktop. A window left in front on an unlocked computer counts as looking.
- "Finished work" is a turn of a conversation with the owner; schedules, Agent-to-Agent
  messages and Telegram turns notify nobody here.
- A finished turn says the start of the reply, on the lock screen too.
- The sender's contact is the project's address: a push service is told nothing of the owner.
- A device removed from elsewhere comes back when Bazilion is opened on it, still switched on.

## Limits

- The push services see that, when and how much is sent, never what.
- No notification for failed schedules and background turns or for a new release; no quiet
  hours of Bazilion's own; a notification is not taken back when answered elsewhere.
- Delivery was tried in Chrome against a stand-in push service and the service worker with
  pushes handed to it; not on a real iPhone, iPad or Android device.

## Not done

The rest of BAZ-110 (other servers, installs talking to each other), a native app, offline use.
