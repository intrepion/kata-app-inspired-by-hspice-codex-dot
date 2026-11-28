import { simulate } from './engine.js';
self.onmessage = ({data}: MessageEvent<{netlist: string; analysis: string}>) => {
  try { self.postMessage({result:simulate(data.netlist,data.analysis)}); }
  catch(error) { self.postMessage({error:(error as Error).message}); }
};
