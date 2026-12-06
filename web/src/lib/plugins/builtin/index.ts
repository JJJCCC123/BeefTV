import "./editor/editor-shell";
import "./character-library";
import "./local-creative-tools";
import "./film-workbench";
import "./redraw-flow";
import "./laoli-flow";
import { syncActiveClientPlugins } from "../plugin-client-loader";

// Start loading enabled client packages immediately once registered builtins settle.
syncActiveClientPlugins();
