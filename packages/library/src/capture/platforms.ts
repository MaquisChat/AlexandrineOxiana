/**
 * The address classifier lives in @ao/core (packages/core/src/capture/platforms.ts): one definition
 * for the library and the interface (R146, Task 63). Re-exported here for the capture modules.
 */
export { addressHeldSecret, classifyUrl, isCollectionLink, isPostLink, isWebAddress, leadsToOnePost } from "@ao/core";
export type { ClassifiedUrl, LinkKind, Platform } from "@ao/core";
