#!/usr/bin/env node
import { runCli } from './index.js';

// A caller that closed stderr (a launcher that reads only the URL, then closes the pipe of the
// errors) makes a late write fail with EPIPE: the server keeps running, the text is lost.
process.stderr.on('error', () => {});

process.exitCode = await runCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  env: process.env,
  cwd: process.cwd(),
});
