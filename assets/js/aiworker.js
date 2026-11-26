// Nexus AI — runs the on-device image model (aiimage.js) in its own thread, so the page never freezes.
// The page terminates this worker when it has been idle for a while, which frees all RAM / GPU memory.
import * as M from './aiimage.js?v=5.1';

self.onmessage = async e => {
    const { id, op, args } = e.data || {};
    try {
        if (op === 'supported') { self.postMessage({ id, result: await M.supported() }); return; }
        if (op === 'generate') {
            const buf = await M.generate(args || {}, text => self.postMessage({ id, progress: text }));
            self.postMessage({ id, result: buf }, [buf]);
            return;
        }
        throw new Error('unknown op ' + op);
    } catch (err) {
        self.postMessage({ id, error: String((err && err.message) || err) });
    }
};
