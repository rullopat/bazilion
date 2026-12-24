---
"bazilion": patch
---

A conversation could fill its whole window with the declarations of the tools `tool_search` loaded, and stay full after it was compacted: every reply was then cut at once, so each tool call failed with "the response hit the output token limit". A connection's tools can have schemas that share many definitions, which OpenAI writes out in full for its models, so a search for eight of them could add several hundred thousand tokens, and a loaded tool stayed for the rest of the conversation. Now a search loads only the tools whose declarations fit in what the conversation has left before it is compacted, and names the others, with their size, for a `codemode` script to call. A compaction takes away the tools the searches before it loaded, which frees that room, and the Agent searches again for one it still needs. A conversation stuck this way no longer declares those tools at its next message, and goes on.
