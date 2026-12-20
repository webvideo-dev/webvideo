#!/usr/bin/env node
import { runExportCli } from './export.js';

runExportCli(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
