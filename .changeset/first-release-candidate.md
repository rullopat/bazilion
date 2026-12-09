---
"bazilion": minor
---

The first release candidate for 1.0. From here to 1.0.0 only fixes come, each as the next
candidate, and 1.0.0 is the code of the last one.

An update installs exactly the packages its release was checked with. The package now carries
`npm-shrinkwrap.json`, and npm installs from it for **Update now**, the installer and
`npm install -g` alike. Before, every install chose its own versions of some 400 dependencies at
that moment, so a slip by any publisher could break it: on 2026-12-09 an update from 0.89.0
failed with `ETARGET`, because an AWS package asked for a version of another that was published
four minutes after it. That update put 0.89.0 back, as it should, and a retry worked.

While a Markdown editor's code was still on its way, its Formatting toolbar named a text that was not there yet, which assistive technology could not follow and the accessibility check refused (seen on the Team save page on a slow Mac). The toolbar now names the text once the editor has made it.
