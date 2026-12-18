// Owned by workstream: social-graph. Wiring into other workstreams' registries, run once at load
// (imported by routes/social.ts, which the Worker always loads).
import { safety } from "./deps";
import { severFollows } from "./graph";

// A new block removes follows and requests both ways (moderation runs every hook once per block).
safety.registerBlockHook((env, blocker, blocked) => severFollows(env, blocker, blocked));
