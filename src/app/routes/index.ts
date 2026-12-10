// The route table in the order it was registered before the split. Hono matches in
// registration order, so this sequence is behaviour, not style.
import type { AppContext } from "../context.js";
import type { App, ApiPrefix } from "../types.js";
import { registerAgentGuideRoute, registerAgentStatsRoute, registerInsightRoute, registerMcpRoute } from "./agent.js";
import { registerCommentShareRoutes } from "./comments.js";
import { registerChangesRoute, registerEventStreamRoutes } from "./events.js";
import { registerFileRoutes } from "./files.js";
import { registerGraphNodeRoute, registerGraphRoutes } from "./graph.js";
import { registerHealthRoute } from "./health.js";
import { registerIdentityRoutes, registerTokenRoutes } from "./identity.js";
import { registerIngestRoute } from "./ingest.js";
import { registerLibraryRoutes } from "./library.js";
import { registerNoteBlockRoutes, registerNoteDeleteRoutes, registerNoteReadRoute, registerNoteWriteRoutes } from "./notes.js";
import { registerQueryRoute } from "./query.js";
import { registerExportRoute, registerImportRoute } from "./transfer.js";

export function registerApiRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  registerHealthRoute(app, prefix, ctx);
  registerIdentityRoutes(app, prefix, ctx);
  registerTokenRoutes(app, prefix, ctx);
  registerLibraryRoutes(app, prefix, ctx);
  registerCommentShareRoutes(app, prefix, ctx);
  registerFileRoutes(app, prefix, ctx);
  registerAgentGuideRoute(app, prefix, ctx);
  registerIngestRoute(app, prefix, ctx);
  registerQueryRoute(app, prefix, ctx);
  registerChangesRoute(app, prefix, ctx);
  registerNoteReadRoute(app, prefix, ctx);
  registerNoteBlockRoutes(app, prefix, ctx);
  registerNoteWriteRoutes(app, prefix, ctx);
  registerNoteDeleteRoutes(app, prefix, ctx);
  registerGraphRoutes(app, prefix, ctx);
  registerEventStreamRoutes(app, prefix, ctx);
  registerGraphNodeRoute(app, prefix, ctx);
  registerAgentStatsRoute(app, prefix, ctx);
  registerImportRoute(app, prefix, ctx);
  registerExportRoute(app, prefix, ctx);
  registerInsightRoute(app, prefix, ctx);
  registerMcpRoute(app, prefix, ctx);
}
