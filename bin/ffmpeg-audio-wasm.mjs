#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

try {
  process.exitCode = runCli(process.argv);
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
}
