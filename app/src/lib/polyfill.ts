// web3.js expects a global Buffer in the browser; this module must load first.
import { Buffer } from "buffer";
(globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;
