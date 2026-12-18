// Owned by workstream: ai-market-community. Public surface of the community AI code.
export { aiCommunityJob, communityAiOn, runCommunityTick } from "./job";
export { latestDigest } from "./digest";
export { latestTopics } from "./topics";
export { ensureClassifier } from "./classifier";
export { aiNotes, recordFeedback } from "./modnotes";
export { askSearch } from "./search";

import { ensureClassifier } from "./classifier";

// The moderation seam only calls it when MODERATION_CLASSIFIER is "ai", so registering is safe.
ensureClassifier();
