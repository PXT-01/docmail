import http from 'node:http';
import { Duplex } from 'node:stream';

class MockSocket extends Duplex {
  constructor() {
    super();
    this.remoteAddress = '127.0.0.1';
    this.encrypted = false;
  }
  _read() {}
  _write(_chunk, _encoding, callback) {
    callback();
  }
  setTimeout() {}
  setNoDelay() {}
  setKeepAlive() {}
  destroy() {}
}

/**
 * Invoke an Express app in-memory through real Node http.IncomingMessage & http.ServerResponse
 * without opening any TCP network sockets (works in restricted CI & sandboxes).
 */
export async function invokeApp(app, urlPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new MockSocket();
    const req = new http.IncomingMessage(socket);
    req.method = method.toUpperCase();
    req.url = urlPath;
    req.httpVersion = '1.1';
    req.httpVersionMajor = 1;
    req.httpVersionMinor = 1;

    const normalizedHeaders = { host: '127.0.0.1:3000' };
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined && v !== null) {
        normalizedHeaders[k.toLowerCase()] = String(v);
      }
    }

    let bodyBuf = null;
    if (body !== undefined && body !== null) {
      const rawStr = typeof body === 'string' ? body : JSON.stringify(body);
      bodyBuf = Buffer.from(rawStr, 'utf8');
      if (!normalizedHeaders['content-type']) {
        normalizedHeaders['content-type'] = 'application/json';
      }
      normalizedHeaders['content-length'] = String(bodyBuf.length);
    }

    req.headers = normalizedHeaders;

    const res = new http.ServerResponse(req);
    res.assignSocket(socket);

    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      return origWrite(chunk, encoding, cb);
    };

    res.end = (chunk, encoding, cb) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      origEnd(chunk, encoding, cb);

      const fullBuf = Buffer.concat(chunks);
      const rawText = fullBuf.toString('utf8');
      const resHeaders = res.getHeaders();

      resolve({
        status: res.statusCode,
        headers: {
          get(name) {
            const val = resHeaders[name.toLowerCase()];
            if (Array.isArray(val)) return val.join('; ');
            return val !== undefined ? String(val) : null;
          },
          raw: resHeaders,
        },
        text: async () => rawText,
        json: async () => JSON.parse(rawText),
      });
    };

    try {
      app(req, res);
      // Push request body ticks after Express attaches body-parser listeners
      process.nextTick(() => {
        if (bodyBuf) {
          req.push(bodyBuf);
        }
        req.push(null);
      });
    } catch (err) {
      reject(err);
    }
  });
}
