---
"bazilion": minor
---

New: Bazilion on Windows, in beta. In PowerShell, `powershell -c "irm https://bazilion.com/install.ps1 | iex"` installs it with its own Node.js and puts Bazilion in the Start menu, which starts it in a window of its own and opens it in your browser, signed in. Agents run their commands in Git for Windows' bash. The beta runs while its window is open (no background service), updates by running the installer again, runs commands on the computer (Docker is not offered there) and does not review changes yet; it is checked on GitHub's Windows runners and is outside the compatibility promise while in beta.
