// Part C: serves the repo so the audio test page works with no game server.
//   node client/test/c-serve.js [port]
// then open the printed URL. ES modules need http://, not file://.
// Same URL layout as the real server (shared/node/static.js).

import http from "node:http";
import { createStaticHandler } from "../../shared/node/static.js";

const port = Number(process.argv[2]) || 3001;
const serve = createStaticHandler();

http
  .createServer(async (req, res) => {
    if (!(await serve(req, res))) {
      res.writeHead(404);
      res.end("Not found");
    }
  })
  .listen(port, () => {
    console.log(`Audio test page: http://localhost:${port}/test/audio-test.html`);
  });
