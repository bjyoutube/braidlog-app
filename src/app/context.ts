// The composition of one app instance: the per-app state and every helper a route
// module can ask for. Route modules receive this object and never build their own.
import { createAuthHelpers } from "./auth.js";
import { createWikilinkSync } from "./notes/graph.js";
import { createNoteWriteHelpers } from "./notes/write.js";
import { createRealtime } from "./realtime.js";
import { createAppState } from "./state.js";
import type { AppDeps } from "./types.js";

export function createAppContext(deps: AppDeps) {
  const state = createAppState(deps);
  const wikilinks = createWikilinkSync(deps);
  const noteWrite = createNoteWriteHelpers(deps);
  const auth = createAuthHelpers(deps, { forgetHumanActorCache: state.forgetHumanActorCache });
  const realtime = createRealtime(deps);
  return {
    deps,
    ...state,
    ...wikilinks,
    ...noteWrite,
    ...auth,
    ...realtime,
  };
}

export type AppContext = ReturnType<typeof createAppContext>;
