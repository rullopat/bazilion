---
"bazilion": patch
---

**Your running Chrome asks you to allow Bazilion once.** Chrome asks for every new connection and keeps no answer, and Bazilion let go of its connection whenever no Agent had used the browser for a while (15 minutes by default), so Chrome asked again each time an Agent started browsing after a pause. Bazilion now keeps the connection you allowed until Chrome quits, Bazilion stops (an update restarts it) or another browser is set. Chrome's "controlled by automated test software" banner stays while the connection is open.
