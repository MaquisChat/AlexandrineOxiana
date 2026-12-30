/**
 * Preloaded (`--import`) into a spawned command line by cli-spawn-secrets.test.ts (FR-1270), for its two reading
 * runs only: every request through the global dispatcher is refused, so that child reaches no host whatever key
 * its store holds. It writes and prints nothing.
 */
import { MockAgent, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";

const refuseAll = new MockAgent();
refuseAll.disableNetConnect();
setGlobalDispatcher(refuseAll);
