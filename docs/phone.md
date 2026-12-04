# Phone and tablet

Bazilion on a phone or tablet is its web UI: on the home screen like an app, with notifications
that arrive also while it is closed. There is no native app.

## On the home screen

1. Reach Bazilion from the device over the [private gateway](private-gateway.md) (Tailscale
   Serve): the device needs the `https://` address, which Bazilion is given once on its own
   computer, under **Setup → Access**, **From other devices**. Sign in with a device token of
   its own.
2. Add it to the home screen:
   - **iPhone and iPad:** in Safari, **Share**, then **Add to Home Screen**.
   - **Android:** in Chrome, the menu, then **Install app** (or **Add to Home screen**).
3. Open it from there. It has its own window, without the browser's bars, and stays signed in
   as any browser does: a session ends after 30 days without use.

On a narrow screen the list, the conversation and the panel take turns
([the workspace](workspace.md)).

## Notifications

They are off until you turn them on, on each device, from that device: the person menu, **Notify
me on this device**, or **Setup → Access**, **Notifications on your devices**. The browser asks
you once. On an iPhone or iPad this works for the installed app only, not in a Safari tab. A
browser that never did this before first signs on to its push service, which can take half a
minute: the device is listed once that is done, and an open page notifies meanwhile.

A device is notified when:

- **an Agent starts waiting for you:** a question, a secret or something it asks you to do, a
  command or a tool call to approve. Tapping it opens the conversation, where you answer;
- **an Agent ends a turn of a conversation with you:** your own message or follow-up from the web
  or a terminal, and what the Agent goes on with by itself afterwards for that work: a
  background job, a helper or a picture that ended, your answer to something it asked you to
  do, a teammate's reply to what it asked;
- **a schedule's run ends:** every schedule, whoever set it, unless it is made quiet: **Stop
  notifying me** in its menu under Schedules, the switch when adding or changing it, or
  `bazilion schedule notify <id> off`. What the run starts in the background tells you too.

The notification starts with what the Agent said, or says why it stopped. Not: a turn you
stopped, a Telegram turn (its reply is in Telegram), a quiet schedule, a request from another
Agent, nor what any of those start in the background. Failed schedules and background turns are
in **Attention** too, and [Telegram can send those](attention-notifications.md).

**Nothing is sent while a Bazilion page has the focus, on any device.** What a page in front of
you shows needs no notification. It is held back instead:

- an Agent that still waits when you stop looking is announced then;
- a turn that ended while a page was in front of you is not announced at all.

A page that is behind another window, a locked phone or a closed laptop does not count as
looking: a page says it has the focus every 30 seconds and is believed for 75, so a phone
locked without a word delays what follows by up to that long. A turn that ends in the second
or two between your looking away and the page's word reaching Bazilion counts as seen. A
Bazilion window left in front on a computer you walked away from does count, until its screen
locks.

A newer notification of the same Agent's finished turn takes the place of the older one. A
notification is kept for a device that is off for a day, a question no longer than it waits.

### Devices

**Setup → Access** lists the devices that are notified, with when each last was, and has **Send a
test** and **Remove** for each. From a terminal:

```sh
bazilion notification device list
bazilion notification test                  # to every device; --device <id> for one
bazilion notification device rm <id>
```

A device belongs to the browser session that turned it on. Logging out there, revoking that
session or its token, or 30 days without opening Bazilion on it ends its notifications. A
device removed from elsewhere asks again the next time Bazilion is opened on it with
notifications still on: turn them off on the device, or end its session, to stop it for good.

### What leaves this computer

A notification that arrives while Bazilion is closed travels through the push service of the
device's browser: Google's for Chrome and Android, Apple's for Safari, iPhone and iPad,
Mozilla's for Firefox. So this is the one part of Bazilion that uses a service you did not
choose, and it is off until you turn it on.

- Bazilion encrypts each notification for the one browser that asked (RFC 8291). The push
  service carries it and can read none of it: not the Agent's name, not the question.
- The push service does see that a message goes to that browser, when, and how large it is, and
  the daemon's address as any server it connects to sees it.
- It names no contact of yours: the sender is identified by a key made for this home, kept
  encrypted with the other secrets, and by the project's address.
- What a notification shows is on the device's lock screen, as its settings allow.

A browser without a push service (some Chromium builds, Brave unless you allow it) is notified
by an open Bazilion tab instead: for what waits for you, while that tab is open and Bazilion is
in the background. So is a browser that had notifications on before 0.71.0: nothing of it goes
through a push service until you press **Also while Bazilion is closed** on the card, which
says which of the two a device has.

## Limits

- No notification for a quiet schedule's failed run, a failed background turn or a new release:
  see **Attention** and the notice in the header.
- No quiet hours of Bazilion's own: use the device's Focus or Do Not Disturb.
- A notification is not taken back when you answer elsewhere; tapping it then opens a
  conversation that is no longer waiting.
- Which work is yours is kept in memory for a teammate's reply: one that comes after Bazilion
  was restarted tells no device. A background job remembers it across a restart.
- Nothing works offline: the app is the web UI of your daemon and needs to reach it.
- A restored home keeps its key, so its devices go on being notified; a home that lost it makes
  a new one, and each device subscribes again the next time Bazilion is opened on it.
