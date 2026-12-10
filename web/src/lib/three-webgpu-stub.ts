/**
 * The WebGL-only answer to `three/webgpu`.
 *
 * `three-render-objects` (inside `3d-force-graph`) imports three's WebGPU renderer at the top of
 * its module, but only ever constructs it when the caller asks for `rendererType: 'webgpu'`. The
 * graph is WebGL, so that import is dead weight twice over: it pulls `three.webgpu.js` and
 * `three.webgpu.nodes.js` — 3.7MB of source — into the 3D chunk, and it pushed the production
 * rollup past the memory this build is allowed.
 *
 * `vite.config.ts` sends the specifier here instead. Reaching this class means something asked
 * for WebGPU after all, which this build does not ship, so it fails loudly rather than drawing
 * nothing.
 */

export class WebGPURenderer {
  constructor() {
    throw new Error("braidlog: WebGPU rendering is not part of this build (WebGL only)");
  }
}

export default WebGPURenderer;
