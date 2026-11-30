---
"bazilion": patch
---

**A backup that meets a file it cannot read no longer ends the daemon.** A file in a Team folder that its owner may not read, or a folder removed while the archive was being made, could end the daemon during **Download backup** or `bazilion backup create`. The backup now fails and says which file; an archive that leaves a file out is never handed over as whole.
